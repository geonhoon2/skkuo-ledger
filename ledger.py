"""
ledger.py - SKKUO 수입·지출 자동 분류 집계 및 결산 엑셀 리포트 생성기

기존 수기 엑셀의 오류(예: 3차 시트 총액 수식 누락, 지휘자 음료/주차비 옆셀 수기 덧셈)를 없애기 위해
거래내역의 메모·적요·기재내용을 규칙 기반으로 자동 분류하고,
엑셀 내보내기 시 살아있는 SUM 수식이 적용된 결산 보고서를 생성한다.
"""

from __future__ import annotations

import io
import re
from typing import Iterable, Optional

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
import pandas as pd

# 지출 자동 분류 규칙 (위에서부터 우선 매칭)
EXPENSE_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("대관료/연습실", ("대관", "부아센", "부대시설", "메종데쟈", "연습실", "더 홀")),
    ("객원/협연/합창단 페이", ("페이", "솔리", "합창단", "객원", "지휘자감사패", "감사패")),
    ("악보/악기/조율", ("악보", "대여비", "타악기", "베이스", "콘트라바순", "조율", "피아노")),
    ("대홍부/홍보/촬영/굿즈", ("대홍", "팜플렛", "포스터", "스티커", "뱃지", "굿즈", "미리캔버스", "후원문자", "촬영")),
    ("뮤캠(음악캠프)", ("뮤캠", "버스비", "버스대절")),
    ("지휘자 의전(음료/주차/꽃)", ("지휘자", "주차권", "지휘자꽃")),
    ("식비/뒤풀이", ("뒤풀이", "식사", "맥주", "포차", "한쌈", "김밥", "돼지마을", "철문집", "상록회관", "동네아저씨", "샤브")),
    ("동방/운영/수수료", ("동방", "홍보부스", "인증서", "수수료", "반환", "아성다", "홈플러스", "이마트")),
]

# 수입 자동 분류 규칙
INCOME_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("후원금", ("후원",)),
    ("학교 지원금", ("성대학생지원", "학생지원", "동아리연합회")),
    ("티켓/아트센터 정산", ("부천아트센", "티켓", "예매")),
    ("굿즈 판매", ("굿즈",)),
    ("뮤캠/음캠 정산", ("뮤캠", "음캠")),
    ("지각비/활동비", ("지각비", "활동비")),
    ("예금 이자", ("이자",)),
]


def classify_expense(depositor: str, memo: str, tx_type: str = "") -> str:
    text = f"{memo} {depositor} {tx_type}"
    for category, keywords in EXPENSE_RULES:
        if any(kw in text for kw in keywords):
            return category
    return "기타 지출"


def _build_dues_amount_map(dues_rounds: Optional[list[dict]]) -> Optional[dict[int, str]]:
    """차수별 연주회비 금액(기준액·할증 포함액) → 카테고리명 매핑 생성."""
    if dues_rounds is None:
        return None
    bucket: dict[int, list[str]] = {}
    for item in dues_rounds:
        label = str(item.get("label") or "연주회비").strip()
        base = int(item.get("amount") or 0)
        surcharge = int(item.get("surcharge") or 0)
        if base <= 0:
            continue
        bucket.setdefault(base, [])
        if label not in bucket[base]:
            bucket[base].append(label)
        if surcharge > 0:
            total = base + surcharge
            bucket.setdefault(total, [])
            if label not in bucket[total]:
                bucket[total].append(label)
    out: dict[int, str] = {}
    for amt, labels in bucket.items():
        if len(labels) == 1:
            out[amt] = labels[0]
        else:
            out[amt] = "연주회비 (" + "·".join(l.replace(" 연주회비", "") for l in labels) + ")"
    return out


def classify_income(
    depositor: str,
    memo: str,
    amount: int,
    roster_set: Optional[set[str]] = None,
    music_camp_amounts: Optional[set[int]] = None,
    dues_amount_map: Optional[dict[int, str]] = None,
) -> str:
    text = f"{memo} {depositor}"
    for category, keywords in INCOME_RULES:
        if any(kw in text for kw in keywords):
            return category

    in_roster = False
    if roster_set:
        clean_dep = "".join(str(depositor).split())
        in_roster = any(m in clean_dep for m in roster_set if m)

    # 뮤캠 정산표가 연동된 경우, 해당 청구금액(±500원) 입금을 뮤캠/음캠 정산으로 자동 분류
    if music_camp_amounts and any(0 <= amount - mc <= 500 for mc in music_camp_amounts):
        return "뮤캠/음캠 정산"

    # '후원' 미표기 OB/외부 후원금 자동 추정:
    # 단원 명단에 없는 사람이 만 원 단위로 5만 원 이상 입금했거나 기수('4기', '29기')가 포함된 경우
    if roster_set and not in_roster:
        if (amount >= 50000 and amount % 10000 == 0) or re.search(r"\d+기", depositor):
            return "후원금 (미표기 추정)"

    if dues_amount_map is not None:
        if amount in dues_amount_map:
            return dues_amount_map[amount]
        return "뒤풀이/기타 입금"

    if amount in (70000, 77000, 50000, 55000, 54800):
        return "연주회비/정기회비"
    return "뒤풀이/기타 입금"


def build_expense_ledger(
    bank_df: pd.DataFrame,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    memo_prefix: str = "",
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """
    지출 내역을 자동 분류하여 상세표 + 카테고리별 요약표를 반환.
    """
    df = bank_df[bank_df["withdrawal"] > 0].copy()
    if start_date:
        df = df[df["dt"] >= pd.Timestamp(start_date)]
    if end_date:
        df = df[df["dt"] <= pd.Timestamp(end_date) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)]
    if memo_prefix.strip():
        df = df[df["memo"].str.contains(memo_prefix.strip(), na=False)]

    if df.empty:
        empty_detail = pd.DataFrame(columns=["거래일시", "카테고리", "기재내용", "메모", "적요", "지출금액"])
        empty_sum = pd.DataFrame(columns=["카테고리", "건수", "합계금액", "비중(%)"])
        return empty_detail, empty_sum

    df["카테고리"] = df.apply(lambda r: classify_expense(r["depositor"], r["memo"], r["type"]), axis=1)
    detail_df = df[["date_str", "카테고리", "depositor", "memo", "type", "withdrawal"]].rename(
        columns={
            "date_str": "거래일시",
            "depositor": "기재내용",
            "memo": "메모",
            "type": "적요",
            "withdrawal": "지출금액",
        }
    ).reset_index(drop=True)

    summary_df = (
        detail_df.groupby("카테고리", as_index=False)
        .agg(건수=("지출금액", "count"), 합계금액=("지출금액", "sum"))
        .sort_values("합계금액", ascending=False)
        .reset_index(drop=True)
    )
    total = int(summary_df["합계금액"].sum())
    summary_df["비중(%)"] = (summary_df["합계금액"] / total * 100).round(1) if total > 0 else 0.0
    return detail_df, summary_df


def build_income_summary(
    bank_df: pd.DataFrame,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    roster: Optional[Iterable[str]] = None,
    music_camp_amounts: Optional[Iterable[int]] = None,
    dues_rounds: Optional[list[dict]] = None,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """수입 내역을 자동 분류하여 상세표 + 카테고리별 요약표를 반환."""
    df = bank_df[bank_df["deposit"] > 0].copy()
    if start_date:
        df = df[df["dt"] >= pd.Timestamp(start_date)]
    if end_date:
        df = df[df["dt"] <= pd.Timestamp(end_date) + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)]

    if df.empty:
        return (
            pd.DataFrame(columns=["거래일시", "카테고리", "기재내용", "메모", "입금액"]),
            pd.DataFrame(columns=["카테고리", "건수", "합계금액", "비중(%)"]),
        )

    roster_set = {"".join(str(m).split()) for m in roster} if roster else None
    mc_set = {int(a) for a in music_camp_amounts} if music_camp_amounts else None
    dues_map = _build_dues_amount_map(dues_rounds)
    df["카테고리"] = df.apply(
        lambda r: classify_income(
            r["depositor"],
            r["memo"],
            int(r["deposit"]),
            roster_set=roster_set,
            music_camp_amounts=mc_set,
            dues_amount_map=dues_map,
        ),
        axis=1,
    )
    detail_df = df[["date_str", "카테고리", "depositor", "memo", "deposit"]].rename(
        columns={
            "date_str": "거래일시",
            "depositor": "기재내용",
            "memo": "메모",
            "deposit": "입금액",
        }
    ).reset_index(drop=True)

    summary_df = (
        detail_df.groupby("카테고리", as_index=False)
        .agg(건수=("입금액", "count"), 합계금액=("입금액", "sum"))
        .sort_values("합계금액", ascending=False)
        .reset_index(drop=True)
    )
    total = int(summary_df["합계금액"].sum())
    summary_df["비중(%)"] = (summary_df["합계금액"] / total * 100).round(1) if total > 0 else 0.0
    return detail_df, summary_df


def _style_sheet(ws: openpyxl.worksheet.worksheet.Worksheet, amount_cols: tuple[int, ...] = ()) -> None:
    header_fill = PatternFill("solid", fgColor="1F3864")
    header_font = Font(name="맑은 고딕", size=10, bold=True, color="FFFFFF")
    body_font = Font(name="맑은 고딕", size=10)
    thin = Side(border_style="thin", color="D9D9D9")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    for c in range(1, ws.max_column + 1):
        cell = ws.cell(1, c)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = border

    for r in range(2, ws.max_row + 1):
        for c in range(1, ws.max_column + 1):
            cell = ws.cell(r, c)
            cell.font = body_font
            cell.border = border
            if c in amount_cols:
                cell.number_format = "#,##0"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center")

    for c in range(1, ws.max_column + 1):
        col_letter = get_column_letter(c)
        max_len = max((len(str(ws.cell(r, c).value or "")) for r in range(1, ws.max_row + 1)), default=8)
        ws.column_dimensions[col_letter].width = min(max(max_len * 1.4 + 4, 10), 42)


def export_reconciliation_excel(
    round_name: str,
    member_status_df: pd.DataFrame,
    matched_tx_df: pd.DataFrame,
    review_tx_df: pd.DataFrame,
) -> bytes:
    """회비 대조 결과를 살아있는 SUM 수식이 포함된 엑셀(.xlsx) 바이트로 내보내기."""
    wb = openpyxl.Workbook()

    # Sheet 1: 단원별 납부현황
    ws1 = wb.active
    ws1.title = f"{round_name[:25]}_납부현황"
    cols1 = list(member_status_df.columns)
    ws1.append(cols1)
    for row in member_status_df.itertuples(index=False, name=None):
        ws1.append(list(row))

    last_data_row = ws1.max_row
    amt_col_idx = cols1.index("납부금액") + 1
    amt_letter = get_column_letter(amt_col_idx)
    status_letter = get_column_letter(cols1.index("납부여부") + 1)

    total_row = last_data_row + 1
    ws1.cell(total_row, 1, "합계 / 완납인원")
    ws1.cell(total_row, 2, f'=COUNTIF({status_letter}2:{status_letter}{last_data_row},"o")')
    ws1.cell(total_row, amt_col_idx, f"=SUM({amt_letter}2:{amt_letter}{last_data_row})")
    _style_sheet(ws1, amount_cols=(amt_col_idx,))
    ws1.cell(total_row, 1).font = Font(name="맑은 고딕", size=10, bold=True)
    ws1.cell(total_row, amt_col_idx).font = Font(name="맑은 고딕", size=10, bold=True)

    # Sheet 2: 매칭된 입금내역
    ws2 = wb.create_sheet("매칭된_입금내역")
    if not matched_tx_df.empty:
        ws2.append(list(matched_tx_df.columns))
        for row in matched_tx_df.itertuples(index=False, name=None):
            ws2.append(list(row))
        amt_c2 = list(matched_tx_df.columns).index("입금액") + 1
        ws2.append(["합계"] + [""] * (amt_c2 - 2) + [f"=SUM({get_column_letter(amt_c2)}2:{get_column_letter(amt_c2)}{ws2.max_row})"])
        _style_sheet(ws2, amount_cols=(amt_c2,))
    else:
        ws2.append(["매칭된 입금내역이 없습니다."])

    # Sheet 3: 확인 필요(격리함)
    ws3 = wb.create_sheet("확인필요_예외함")
    if not review_tx_df.empty:
        ws3.append(list(review_tx_df.columns))
        for row in review_tx_df.itertuples(index=False, name=None):
            ws3.append(list(row))
        amt_c3 = list(review_tx_df.columns).index("입금액") + 1
        _style_sheet(ws3, amount_cols=(amt_c3,))
    else:
        ws3.append(["확인 필요한 예외 거래가 없습니다."])

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_settlement_excel(
    expense_detail: pd.DataFrame,
    expense_summary: pd.DataFrame,
    income_detail: pd.DataFrame,
    income_summary: pd.DataFrame,
) -> bytes:
    """수입·지출 전체 결산 리포트를 SUM 수식이 살아있는 엑셀(.xlsx)로 내보내기."""
    wb = openpyxl.Workbook()

    ws_sum = wb.active
    ws_sum.title = "지출_카테고리요약"
    ws_sum.append(list(expense_summary.columns))
    for row in expense_summary.itertuples(index=False, name=None):
        ws_sum.append(list(row))
    if not expense_summary.empty:
        r_end = ws_sum.max_row
        ws_sum.append(["총 지출 합계", f"=SUM(B2:B{r_end})", f"=SUM(C2:C{r_end})", 100.0])
        _style_sheet(ws_sum, amount_cols=(2, 3))

    ws_exp = wb.create_sheet("지출_상세내역")
    ws_exp.append(list(expense_detail.columns))
    for row in expense_detail.itertuples(index=False, name=None):
        ws_exp.append(list(row))
    if not expense_detail.empty:
        r_end = ws_exp.max_row
        ws_exp.append(["합계", "", "", "", "", f"=SUM(F2:F{r_end})"])
        _style_sheet(ws_exp, amount_cols=(6,))

    ws_inc_sum = wb.create_sheet("수입_카테고리요약")
    ws_inc_sum.append(list(income_summary.columns))
    for row in income_summary.itertuples(index=False, name=None):
        ws_inc_sum.append(list(row))
    if not income_summary.empty:
        r_end = ws_inc_sum.max_row
        ws_inc_sum.append(["총 수입 합계", f"=SUM(B2:B{r_end})", f"=SUM(C2:C{r_end})", 100.0])
        _style_sheet(ws_inc_sum, amount_cols=(2, 3))

    ws_inc = wb.create_sheet("수입_상세내역")
    ws_inc.append(list(income_detail.columns))
    for row in income_detail.itertuples(index=False, name=None):
        ws_inc.append(list(row))
    if not income_detail.empty:
        r_end = ws_inc.max_row
        ws_inc.append(["합계", "", "", "", f"=SUM(E2:E{r_end})"])
        _style_sheet(ws_inc, amount_cols=(5,))

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
