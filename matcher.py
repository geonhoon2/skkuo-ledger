"""
matcher.py - SKKUO 연주회비·뒤풀이 정산 자동 대조 엔진

실제 제40회 가을연주회 거래내역(786건)에서 발견한 5가지 예외를 안전하게 처리:
1. 동일 금액 충돌(예: 50,000원이 뮤캠 예약금·후원금·2차 회비로 3번 등장) → 기간 필터 + 제외 키워드 경보
2. 비정형 입금자명(예: '비올라김수현', '첼로12기조정연', '거지배강희', '윤하람(1차)') → 명단 기반 부분일치 매칭
3. 분할 입금(예: 54,000 + 800 = 54,800 / 70,000 + 7,000 = 77,000) → 미납자 대상 2단계 합산 탐색
4. 소액 반올림 오차(예: 뒤풀이 31,640원 → 31,700원/32,000원 입금) → 선택적 허용 오차(tolerance) 지원
5. 불명확/충돌 거래(명단에 없는 이름, 2명 이상 중복 매칭, 메모에 '후원' 포함) → 자동 오기재 방지, 검토함 격리
"""

from __future__ import annotations

from dataclasses import dataclass, field
from itertools import combinations
from typing import Iterable

import pandas as pd

DEFAULT_EXCLUDE_KEYWORDS = ("후원", "뮤캠", "음캠", "활동비", "지각비", "굿즈", "반환", "이자")


@dataclass
class MatchConfig:
    round_name: str
    target_amount: int
    start_date: str  # YYYY-MM-DD
    end_date: str  # YYYY-MM-DD
    surcharge_amount: int = 0  # 예: 10% 할증 (70,000 -> 7,000)
    tolerance: int = 0  # 뒤풀이 반올림 허용 오차 (예: 500원). 회비는 0 권장
    exclude_keywords: tuple[str, ...] = DEFAULT_EXCLUDE_KEYWORDS
    auto_hide_non_roster_excluded: bool = True  # 명단 미일치 + 제외키워드(예: OB 후원)는 검토함에도 띄우지 않고 자동 제외
    # {tx_id: member_name} 또는 {tx_id: (member_name, 인정금액)} (합산 입금 중 회비 해당분만 분리 인정 가능)
    manual_links: dict[int, object] = field(default_factory=dict)
    ignored_tx_ids: set[int] = field(default_factory=set)  # 검토함에서 '무시(회비 아님)' 처리한 tx_id


def detect_deposit_clusters(
    bank_df: pd.DataFrame,
    target_amount: int,
    surcharge_amount: int = 0,
    gap_days: int = 4,
    min_count: int = 5,
) -> list[dict]:
    """
    특정 금액(및 할증 금액)이 집중적으로 입금된 기간(클러스터)을 자동 탐지.
    예: 50,000원은 8/7~8/15(뮤캠 53건)와 9/3~9/10(2차 회비 70건)으로 자동 분리 제안.
    """
    amts = [target_amount] + ([target_amount + surcharge_amount] if surcharge_amount > 0 else [])
    sub = bank_df[bank_df["deposit"].isin(amts)].sort_values("dt")
    if sub.empty:
        return []

    clusters: list[dict] = []
    cur_start = sub.iloc[0]["dt"]
    cur_end = cur_start
    cur_cnt = 1

    for dt in sub["dt"].iloc[1:]:
        if (dt - cur_end).days <= gap_days:
            cur_end = dt
            cur_cnt += 1
        else:
            if cur_cnt >= min_count:
                clusters.append(
                    {
                        "start": cur_start.date(),
                        "end": cur_end.date(),
                        "count": cur_cnt,
                        "label": f"{cur_start.strftime('%m/%d')}~{cur_end.strftime('%m/%d')} ({cur_cnt}건)",
                    }
                )
            cur_start = dt
            cur_end = dt
            cur_cnt = 1

    if cur_cnt >= min_count:
        clusters.append(
            {
                "start": cur_start.date(),
                "end": cur_end.date(),
                "count": cur_cnt,
                "label": f"{cur_start.strftime('%m/%d')}~{cur_end.strftime('%m/%d')} ({cur_cnt}건)",
            }
        )
    return clusters


@dataclass
class MatchResult:
    member_status_df: pd.DataFrame  # 단원별 o/x 결과표
    matched_tx_df: pd.DataFrame  # 매칭 완료된 거래내역
    review_tx_df: pd.DataFrame  # 확인 필요(격리된 예외) 거래내역
    unpaid_members: list[str]
    summary: dict[str, int]


def _clean_text(text: str) -> str:
    return "".join(str(text).split())


def find_roster_matches(depositor: str, roster: list[str]) -> list[str]:
    """
    입금자명(기재내용)에서 단원 명단과 일치하는 후보 반환.
    1) 공백 제거 후 완전 일치 우선
    2) 없으면 명단 이름이 기재내용에 포함된 후보 탐색 (긴 이름 우선, 오탐 방지)
    """
    clean_dep = _clean_text(depositor)
    if not clean_dep:
        return []

    for name in roster:
        if clean_dep == _clean_text(name):
            return [name]

    candidates = [name for name in roster if _clean_text(name) and _clean_text(name) in clean_dep]
    return candidates


def _detect_keyword_conflict(depositor: str, memo: str, keywords: Iterable[str]) -> list[str]:
    combined = f"{depositor} {memo}"
    return [kw for kw in keywords if kw and kw in combined]


def _amount_matches(amount: int, target: int, tolerance: int) -> bool:
    if tolerance <= 0:
        return amount == target
    # 반올림 입금(예: 31,640 -> 32,000) 허용: target <= amount <= target + tolerance
    return target <= amount <= target + tolerance


def _find_subset_sum(
    tx_rows: list[dict],
    valid_targets: list[tuple[int, str]],
    tolerance: int = 0,
    max_combo: int = 3,
) -> tuple[list[dict], str] | None:
    """동일 단원의 분할 입금(최대 3건 합산)이 정상금액 또는 할증금액과 일치하는지 탐색."""
    n = len(tx_rows)
    for k in range(2, min(max_combo, n) + 1):
        for combo in combinations(tx_rows, k):
            total = sum(item["deposit"] for item in combo)
            for target_val, label in valid_targets:
                if _amount_matches(total, target_val, tolerance):
                    return list(combo), label
    return None


def reconcile_payments(
    bank_df: pd.DataFrame,
    roster: list[str],
    config: MatchConfig,
) -> MatchResult:
    """
    기간·금액·명단·분할입금·충돌키워드를 종합하여 입금 대조를 수행.
    """
    start_ts = pd.Timestamp(config.start_date)
    end_ts = pd.Timestamp(config.end_date) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)

    window_df = bank_df[
        (bank_df["deposit"] > 0) & (bank_df["dt"] >= start_ts) & (bank_df["dt"] <= end_ts)
    ].copy()

    late_target = config.target_amount + config.surcharge_amount if config.surcharge_amount > 0 else None

    # 결과 누적 구조
    member_records: dict[str, dict] = {
        name: {
            "이름": name,
            "납부여부": "x",
            "구분": "미납",
            "납부금액": 0,
            "입금일시": "",
            "입금자명(원본)": "",
            "매칭방식": "",
            "비고": "",
        }
        for name in roster
    }
    matched_tx_records: list[dict] = []
    review_tx_records: list[dict] = []
    used_tx_ids: set[int] = set(config.ignored_tx_ids)

    def _register_payment(
        member: str,
        tx_list: list[dict],
        status_label: str,
        method_label: str,
        note: str = "",
    ) -> None:
        total_amt = sum(int(t["deposit"]) for t in tx_list)
        rec = member_records[member]
        rec["납부여부"] = "o"
        rec["구분"] = status_label
        rec["납부금액"] = total_amt
        rec["입금일시"] = " / ".join(t["date_str"] for t in tx_list)
        rec["입금자명(원본)"] = " / ".join(t["depositor"] for t in tx_list)
        rec["매칭방식"] = method_label
        rec["비고"] = note
        for t in tx_list:
            used_tx_ids.add(int(t["tx_id"]))
            matched_tx_records.append(
                {
                    "tx_id": int(t["tx_id"]),
                    "거래일시": t["date_str"],
                    "단원명": member,
                    "기재내용": t["depositor"],
                    "입금액": int(t["deposit"]),
                    "메모": t["memo"],
                    "구분": status_label,
                    "매칭방식": method_label,
                }
            )

    # ------------------------------------------------------------------
    # 0단계: 사용자가 검토함에서 수동 연결(manual_links)한 거래 우선 반영
    # ------------------------------------------------------------------
    for tx_id, link_info in config.manual_links.items():
        if isinstance(link_info, tuple):
            linked_member, recognized_amt = link_info
        else:
            linked_member, recognized_amt = str(link_info), None
        if tx_id in config.ignored_tx_ids or linked_member not in member_records:
            continue
        sub = window_df[window_df["tx_id"] == tx_id]
        if sub.empty:
            continue
        row = sub.iloc[0].to_dict()
        orig_amt = int(row["deposit"])
        eff_amt = int(recognized_amt) if recognized_amt is not None else orig_amt
        row_for_reg = dict(row)
        row_for_reg["deposit"] = eff_amt
        if late_target and _amount_matches(eff_amt, late_target, config.tolerance):
            label = "할증완납(수동)"
        elif _amount_matches(eff_amt, config.target_amount, config.tolerance):
            label = "정상완납(수동)"
        else:
            label = "수동완납"
        extra_note = f"원본입금 {orig_amt:,}원 중 {eff_amt:,}원 인정" if eff_amt != orig_amt else row["memo"]
        _register_payment(linked_member, [row_for_reg], label, "수동연결", note=extra_note)

    # ------------------------------------------------------------------
    # 1단계: 단건 금액 일치 거래 매칭 (정상금액 또는 할증금액)
    # ------------------------------------------------------------------
    for _, row_s in window_df.iterrows():
        row = row_s.to_dict()
        tx_id = int(row["tx_id"])
        if tx_id in used_tx_ids:
            continue

        amt = int(row["deposit"])
        is_normal = _amount_matches(amt, config.target_amount, config.tolerance)
        is_late = late_target is not None and _amount_matches(amt, late_target, config.tolerance)
        if not (is_normal or is_late):
            continue

        status_label = "할증완납" if is_late else "정상완납"
        conflicts = _detect_keyword_conflict(row["depositor"], row["memo"], config.exclude_keywords)
        candidates = find_roster_matches(row["depositor"], roster)

        # 충돌 키워드(예: 메모 '40가연)후원') 처리:
        # 명단에도 없는 외부인(OB 후원 등)이면 옵션에 따라 아예 검토함에서 제외해 노이즈 차단
        if conflicts:
            if config.auto_hide_non_roster_excluded and not candidates:
                used_tx_ids.add(tx_id)
                continue
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "1순위(단원)" if candidates else "2순위(외부/후원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": ", ".join(candidates) if candidates else "-",
                    "격리사유": f"제외 키워드 감지({', '.join(conflicts)}) — 회비 여부 확인 필요",
                }
            )
            used_tx_ids.add(tx_id)
            continue

        if len(candidates) == 1:
            member = candidates[0]
            if member_records[member]["납부여부"] == "o":
                review_tx_records.append(
                    {
                        "tx_id": tx_id,
                        "우선순위": "1순위(단원)",
                        "거래일시": row["date_str"],
                        "기재내용": row["depositor"],
                        "입금액": amt,
                        "메모": row["memo"],
                        "추정단원": member,
                        "격리사유": "중복 입금 의심 (이미 완납 처리된 단원)",
                    }
                )
                used_tx_ids.add(tx_id)
            else:
                method = "정확일치" if _clean_text(row["depositor"]) == _clean_text(member) else "부분일치(노이즈제거)"
                note = f"오차 +{amt - (late_target if is_late else config.target_amount):,}원" if (
                    config.tolerance > 0 and amt != (late_target if is_late else config.target_amount)
                ) else ""
                _register_payment(member, [row], status_label, method, note=note)
        elif len(candidates) > 1:
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "1순위(단원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": ", ".join(candidates),
                    "격리사유": "복수 단원 매칭 (동명이인/부분중복 확인 필요)",
                }
            )
            used_tx_ids.add(tx_id)
        else:
            # 명단에 없는 외부 입금 (후원 미표기 OB 선배님 / 외부 기관 / 부모님 대납 등)
            reason = (
                "외부/후원 추정 (명단 미일치 · 만원 단위 입금)"
                if amt >= 30000 and amt % 10000 == 0
                else "명단 미일치 (외부 입금/타인명의/오타 확인 필요)"
            )
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "2순위(외부/후원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": "-",
                    "격리사유": reason,
                }
            )
            used_tx_ids.add(tx_id)

    # ------------------------------------------------------------------
    # 2단계: 분할 입금 탐지
    #   (A) 이미 정상완납한 단원이 기간 내 할증액(surcharge)을 별도 입금한 경우 (예: 이지완 70,000 + 7,000)
    #   (B) 아직 미납인 단원이 기간 내 2~3회로 나누어 목표금액을 맞춘 경우 (예: 안재영 54,000 + 800)
    # ------------------------------------------------------------------
    remaining_df = window_df[~window_df["tx_id"].isin(used_tx_ids)].copy()

    # 2-A: 정상완납 후 할증금 별도 입금 결합
    if config.surcharge_amount > 0:
        for _, row_s in remaining_df.iterrows():
            row = row_s.to_dict()
            tx_id = int(row["tx_id"])
            if tx_id in used_tx_ids:
                continue
            if int(row["deposit"]) != config.surcharge_amount:
                continue
            if _detect_keyword_conflict(row["depositor"], row["memo"], config.exclude_keywords):
                continue
            candidates = find_roster_matches(row["depositor"], roster)
            if len(candidates) == 1:
                member = candidates[0]
                rec = member_records[member]
                if rec["납부여부"] == "o" and rec["구분"] == "정상완납":
                    rec["구분"] = "할증완납(분할)"
                    rec["납부금액"] += int(row["deposit"])
                    rec["입금일시"] += f" / {row['date_str']}"
                    rec["입금자명(원본)"] += f" / {row['depositor']}"
                    rec["매칭방식"] = "분할할증결합"
                    used_tx_ids.add(tx_id)
                    matched_tx_records.append(
                        {
                            "tx_id": tx_id,
                            "거래일시": row["date_str"],
                            "단원명": member,
                            "기재내용": row["depositor"],
                            "입금액": int(row["deposit"]),
                            "메모": row["memo"],
                            "구분": "할증완납(분할)",
                            "매칭방식": "분할할증결합",
                        }
                    )

    # 2-B: 미납 단원 분할 입금 합산 탐색
    remaining_df = window_df[~window_df["tx_id"].isin(used_tx_ids)].copy()
    valid_targets: list[tuple[int, str]] = []
    if late_target:
        valid_targets.append((late_target, "할증완납(분할)"))
    valid_targets.append((config.target_amount, "분할완납"))

    for member in roster:
        if member_records[member]["납부여부"] == "o":
            continue
        member_txs = []
        for _, row_s in remaining_df.iterrows():
            row = row_s.to_dict()
            if int(row["tx_id"]) in used_tx_ids:
                continue
            if _detect_keyword_conflict(row["depositor"], row["memo"], config.exclude_keywords):
                continue
            if member in find_roster_matches(row["depositor"], roster):
                member_txs.append(row)
        if len(member_txs) >= 2:
            found = _find_subset_sum(member_txs, valid_targets, tolerance=config.tolerance)
            if found:
                combo_rows, label = found
                _register_payment(member, combo_rows, label, "분할입금합산", note=f"{len(combo_rows)}건 합산")

    # 2-C: 미납 단원의 초과/합산 입금 의심 건 검토함 자동 격리
    # (예: 다른 정산금과 회비를 한 번에 묶어서 보낸 120,000원, 173,193원 등)
    remaining_df = window_df[~window_df["tx_id"].isin(used_tx_ids)].copy()
    for _, row_s in remaining_df.iterrows():
        row = row_s.to_dict()
        tx_id = int(row["tx_id"])
        amt = int(row["deposit"])
        if tx_id in used_tx_ids or amt <= config.target_amount:
            continue
        if _detect_keyword_conflict(row["depositor"], row["memo"], config.exclude_keywords):
            continue
        candidates = find_roster_matches(row["depositor"], roster)
        unpaid_cands = [c for c in candidates if member_records[c]["납부여부"] == "x"]
        if unpaid_cands:
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "1순위(단원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": ", ".join(unpaid_cands),
                    "격리사유": f"합산 입금 의심 (미납 단원의 초과금액 +{amt - config.target_amount:,}원)",
                }
            )
            used_tx_ids.add(tx_id)

    # 3) 결과 DataFrame 및 요약 통계 정리
    member_status_df = pd.DataFrame(list(member_records.values()))
    matched_tx_df = pd.DataFrame(matched_tx_records)
    review_tx_df = pd.DataFrame(review_tx_records)

    unpaid_members = member_status_df.loc[member_status_df["납부여부"] == "x", "이름"].tolist()
    paid_df = member_status_df[member_status_df["납부여부"] == "o"]
    late_cnt = int(paid_df["구분"].str.contains("할증").sum())
    split_cnt = int(paid_df["구분"].str.contains("분할").sum())

    summary = {
        "total_members": len(roster),
        "paid_count": int(len(paid_df)),
        "unpaid_count": len(unpaid_members),
        "late_count": late_cnt,
        "split_count": split_cnt,
        "review_count": int(len(review_tx_df)),
        "collected_amount": int(paid_df["납부금액"].sum()),
        "expected_base_amount": len(roster) * config.target_amount,
    }

    return MatchResult(
        member_status_df=member_status_df,
        matched_tx_df=matched_tx_df,
        review_tx_df=review_tx_df,
        unpaid_members=unpaid_members,
        summary=summary,
    )


def reconcile_personalized_payments(
    bank_df: pd.DataFrame,
    member_targets: dict[str, int],
    round_name: str,
    start_date: str,
    end_date: str,
    tolerance: int = 500,
    exclude_keywords: tuple[str, ...] = ("후원", "지각비", "굿즈", "반환", "이자"),
    manual_links: dict[int, object] | None = None,
    ignored_tx_ids: set[int] | None = None,
) -> MatchResult:
    """
    뮤직캠프 등 단원마다 청구 금액이 다른 정산표를 은행 거래내역과 자동 대조.
    - 각 단원의 개별 목표 금액(member_targets[name])과 반올림 오차(tolerance)를 기준으로 1:1 매칭
    - 분할 입금 합산(2~3건 합 == 개인 청구액) 자동 탐지
    - 미납 단원의 초과/합산 입금(예: 뮤캠 잔금 + 2차 연주회비 일괄 송금)은 1순위 검토함으로 격리
    """
    manual_links = manual_links or {}
    ignored_tx_ids = ignored_tx_ids or set()
    roster = list(member_targets.keys())

    start_ts = pd.Timestamp(start_date)
    end_ts = pd.Timestamp(end_date) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)
    window_df = bank_df[
        (bank_df["deposit"] > 0) & (bank_df["dt"] >= start_ts) & (bank_df["dt"] <= end_ts)
    ].copy()

    member_records: dict[str, dict] = {
        name: {
            "이름": name,
            "청구금액": int(target_amt),
            "납부여부": "x",
            "구분": "미납",
            "납부금액": 0,
            "차액": -int(target_amt),
            "입금일시": "",
            "입금자명(원본)": "",
            "매칭방식": "",
            "비고": "",
        }
        for name, target_amt in member_targets.items()
    }
    matched_tx_records: list[dict] = []
    review_tx_records: list[dict] = []
    used_tx_ids: set[int] = set(ignored_tx_ids)

    def _register(member: str, tx_list: list[dict], status: str, method: str, note: str = "") -> None:
        total_amt = sum(int(t["deposit"]) for t in tx_list)
        rec = member_records[member]
        rec["납부여부"] = "o"
        rec["구분"] = status
        rec["납부금액"] = total_amt
        rec["차액"] = total_amt - int(rec["청구금액"])
        rec["입금일시"] = " / ".join(t["date_str"] for t in tx_list)
        rec["입금자명(원본)"] = " / ".join(t["depositor"] for t in tx_list)
        rec["매칭방식"] = method
        rec["비고"] = note
        for t in tx_list:
            used_tx_ids.add(int(t["tx_id"]))
            matched_tx_records.append(
                {
                    "tx_id": int(t["tx_id"]),
                    "거래일시": t["date_str"],
                    "단원명": member,
                    "기재내용": t["depositor"],
                    "입금액": int(t["deposit"]),
                    "메모": t["memo"],
                    "구분": status,
                    "매칭방식": method,
                }
            )

    # 0단계: 수동 연결 우선 반영
    for tx_id, link_info in manual_links.items():
        if isinstance(link_info, tuple):
            linked_member, rec_amt = link_info
        else:
            linked_member, rec_amt = str(link_info), None
        if tx_id in ignored_tx_ids or linked_member not in member_records:
            continue
        sub = window_df[window_df["tx_id"] == tx_id]
        if sub.empty:
            continue
        row = sub.iloc[0].to_dict()
        orig_amt = int(row["deposit"])
        eff_amt = int(rec_amt) if rec_amt is not None else orig_amt
        row_reg = dict(row)
        row_reg["deposit"] = eff_amt
        note = f"원본입금 {orig_amt:,}원 중 {eff_amt:,}원 인정" if eff_amt != orig_amt else row["memo"]
        _register(linked_member, [row_reg], "수동완납", "수동연결", note=note)

    # 1단계: 단원별 개인 청구금액 단건 매칭 (정확 + 반올림 허용 오차)
    for _, row_s in window_df.iterrows():
        row = row_s.to_dict()
        tx_id = int(row["tx_id"])
        if tx_id in used_tx_ids:
            continue
        if _detect_keyword_conflict(row["depositor"], row["memo"], exclude_keywords):
            continue

        candidates = find_roster_matches(row["depositor"], roster)
        if len(candidates) != 1:
            continue

        member = candidates[0]
        if member_records[member]["납부여부"] == "o":
            continue

        amt = int(row["deposit"])
        target = int(member_targets[member])
        if _amount_matches(amt, target, tolerance):
            diff = amt - target
            method = "정확일치" if _clean_text(row["depositor"]) == _clean_text(member) else "부분일치(노이즈제거)"
            status = "완납" if diff == 0 else "완납(반올림)"
            note = f"반올림 +{diff:,}원" if diff > 0 else ""
            _register(member, [row], status, method, note=note)

    # 2단계: 미납 단원 분할 입금 합산 탐색
    remaining_df = window_df[~window_df["tx_id"].isin(used_tx_ids)].copy()
    for member in roster:
        if member_records[member]["납부여부"] == "o":
            continue
        target = int(member_targets[member])
        member_txs = []
        for _, row_s in remaining_df.iterrows():
            row = row_s.to_dict()
            if int(row["tx_id"]) in used_tx_ids:
                continue
            if _detect_keyword_conflict(row["depositor"], row["memo"], exclude_keywords):
                continue
            if member in find_roster_matches(row["depositor"], roster):
                member_txs.append(row)
        if len(member_txs) >= 2:
            found = _find_subset_sum(member_txs, [(target, "분할완납")], tolerance=tolerance)
            if found:
                combo_rows, label = found
                _register(member, combo_rows, label, "분할입금합산", note=f"{len(combo_rows)}건 합산")

    # 3단계: 미납 단원의 초과/합산 입금 또는 유사 금액 입금을 1순위 검토함으로 격리
    remaining_df = window_df[~window_df["tx_id"].isin(used_tx_ids)].copy()
    for _, row_s in remaining_df.iterrows():
        row = row_s.to_dict()
        tx_id = int(row["tx_id"])
        amt = int(row["deposit"])
        if tx_id in used_tx_ids:
            continue
        if _detect_keyword_conflict(row["depositor"], row["memo"], exclude_keywords):
            continue
        candidates = find_roster_matches(row["depositor"], roster)
        unpaid_cands = [c for c in candidates if member_records[c]["납부여부"] == "x"]
        if not unpaid_cands:
            continue
        member = unpaid_cands[0]
        target = int(member_targets[member])
        # 미납 단원이 본인 청구액보다 많이 보냈거나(합산 입금 의심), 50,000원 등 다른 정산금과 헷갈리지 않는 비정형 금액을 보낸 경우
        if amt > target + tolerance:
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "1순위(단원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": member,
                    "격리사유": f"합산/초과 입금 의심 (청구 {target:,}원 대비 +{amt - target:,}원)",
                }
            )
            used_tx_ids.add(tx_id)
        elif abs(amt - target) <= 5000:
            review_tx_records.append(
                {
                    "tx_id": tx_id,
                    "우선순위": "1순위(단원)",
                    "거래일시": row["date_str"],
                    "기재내용": row["depositor"],
                    "입금액": amt,
                    "메모": row["memo"],
                    "추정단원": member,
                    "격리사유": f"소액 차액 입금 (청구 {target:,}원 대비 {amt - target:+,}원)",
                }
            )
            used_tx_ids.add(tx_id)

    member_status_df = pd.DataFrame(list(member_records.values()))
    matched_tx_df = pd.DataFrame(matched_tx_records)
    review_tx_df = pd.DataFrame(review_tx_records)

    unpaid_members = member_status_df.loc[member_status_df["납부여부"] == "x", "이름"].tolist()
    paid_df = member_status_df[member_status_df["납부여부"] == "o"]
    split_cnt = int(paid_df["구분"].str.contains("분할").sum())
    round_cnt = int(paid_df["구분"].str.contains("반올림").sum())

    summary = {
        "total_members": len(roster),
        "paid_count": int(len(paid_df)),
        "unpaid_count": len(unpaid_members),
        "late_count": round_cnt,
        "split_count": split_cnt,
        "review_count": int(len(review_tx_df)),
        "collected_amount": int(paid_df["납부금액"].sum()),
        "expected_base_amount": int(sum(member_targets.values())),
    }

    return MatchResult(
        member_status_df=member_status_df,
        matched_tx_df=matched_tx_df,
        review_tx_df=review_tx_df,
        unpaid_members=unpaid_members,
        summary=summary,
    )


def generate_reminder_message(
    round_name: str,
    target_amount: int,
    unpaid_members: list[str],
    deadline_note: str = "",
    surcharge_note: str = "",
    account_note: str = "",
) -> str:
    """미납자 1:1 개인톡 복붙용 안내 문구 생성 (이름 칸 비움)."""
    if not unpaid_members:
        return f"[{round_name}] 전원 완납되었습니다! 수고하셨습니다."

    lines = [
        "안녕하세요, SKKUO 회계부입니다!",
        f"다름이 아니라 이번 {round_name}({target_amount:,}원) 입금 내역이 아직 확인되지 않아 개인적으로 연락드렸습니다.",
        "",
    ]
    if deadline_note:
        lines.append(f"- 마감 기한: {deadline_note}")
    if surcharge_note:
        lines.append(f"- 안내 사항: {surcharge_note}")
    if account_note:
        lines.append(f"- 입금 계좌: {account_note}")
    if deadline_note or surcharge_note or account_note:
        lines.append("")
    lines.append("혹시 이미 입금하셨는데 누락된 경우(타인 명의·분할 입금 등) 편하게 말씀해 주세요! 감사합니다 :)")
    return "\n".join(lines)
