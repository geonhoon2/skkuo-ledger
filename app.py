"""
app.py - SKKUO 회계 정산 자동화 웹앱 (Streamlit)

실행 방법:
    python -m streamlit run app.py
"""

from __future__ import annotations

from datetime import date
import html
from pathlib import Path

import pandas as pd
import streamlit as st

from ledger import (
    build_expense_ledger,
    build_income_summary,
    export_reconciliation_excel,
    export_settlement_excel,
)
from matcher import (
    DEFAULT_EXCLUDE_KEYWORDS,
    MatchConfig,
    detect_deposit_clusters,
    generate_reminder_message,
    reconcile_payments,
    reconcile_personalized_payments,
)
from parsers import (
    list_excel_sheets,
    parse_personalized_roster_excel,
    parse_roster_excel,
    parse_roster_text,
    parse_woori_bank_excel,
)
from storage import (
    clear_all_cache,
    delete_slot,
    load_slot,
    load_work_state,
    save_uploaded_slot,
    save_work_state,
)
from styles import (
    CUSTOM_CSS,
    render_empty_onboarding,
    render_kpi_strip,
    render_masthead,
    render_section_heading,
)

BASE_DIR = Path(__file__).parent
SAMPLE_BANK_PATH = BASE_DIR / "sample_data" / "sample_woori_bank.xlsx"
SAMPLE_ROSTER_PATH = BASE_DIR / "sample_data" / "sample_roster.xlsx"

st.set_page_config(
    page_title="성균관대 오케스트라 회계 장부",
    layout="wide",
    initial_sidebar_state="expanded",
)
st.markdown(CUSTOM_CSS, unsafe_allow_html=True)

# 세션 상태 초기화 (로컬 저장된 작업 기록 자동 복원)
if "state_loaded" not in st.session_state:
    ml, ig, mc_ml, mc_ig = load_work_state()
    st.session_state["manual_links"] = ml
    st.session_state["ignored_tx_ids"] = ig
    st.session_state["mc_manual_links"] = mc_ml
    st.session_state["mc_ignored_tx_ids"] = mc_ig
    st.session_state["state_loaded"] = True
if "mc_amounts_cache" not in st.session_state:
    st.session_state["mc_amounts_cache"] = []
if "uploader_nonce" not in st.session_state:
    st.session_state["uploader_nonce"] = 0


def _persist_work_state() -> None:
    save_work_state(
        st.session_state["manual_links"],
        st.session_state["ignored_tx_ids"],
        st.session_state["mc_manual_links"],
        st.session_state["mc_ignored_tx_ids"],
    )


def _reset_manual_state() -> None:
    st.session_state["manual_links"] = {}
    st.session_state["ignored_tx_ids"] = set()
    st.session_state["mc_manual_links"] = {}
    st.session_state["mc_ignored_tx_ids"] = set()
    _persist_work_state()


def _wipe_all_files_and_state() -> None:
    clear_all_cache()
    st.session_state["manual_links"] = {}
    st.session_state["ignored_tx_ids"] = set()
    st.session_state["mc_manual_links"] = {}
    st.session_state["mc_ignored_tx_ids"] = set()
    st.session_state["mc_amounts_cache"] = []
    st.session_state["uploader_nonce"] += 1


# ======================================================================
# 사이드바: 데이터 불러오기
# ======================================================================
with st.sidebar:
    st.markdown(render_section_heading("데이터 불러오기"), unsafe_allow_html=True)
    data_mode = st.radio(
        "불러오기 방식",
        ["실제 파일 올리기", "익명 샘플 데이터로 체험"],
        index=0,
        label_visibility="collapsed",
        help="업로드한 파일은 외부로 전송되지 않고 내 PC 메모리에서만 처리됩니다.",
    )

    bank_df: pd.DataFrame | None = None
    bank_meta: dict[str, str] = {}
    roster: list[str] = []
    excluded_roster: list[str] = []

    if data_mode == "익명 샘플 데이터로 체험":
        if SAMPLE_BANK_PATH.exists() and SAMPLE_ROSTER_PATH.exists():
            bank_df, bank_meta = parse_woori_bank_excel(SAMPLE_BANK_PATH)
            roster, excluded_roster = parse_roster_excel(SAMPLE_ROSTER_PATH)
            st.markdown(
                f"<div class='sidebar-status'>샘플 거래내역 <strong>{len(bank_df)}건</strong> · 가상 단원 <strong>{len(roster)}명</strong></div>",
                unsafe_allow_html=True,
            )
            st.caption("2차 회비 프리셋(50,000원, 9/3~9/10)으로 분할 입금·합산 입금·후원 충돌 처리를 바로 체험할 수 있습니다.")
        else:
            st.error("샘플 파일이 없습니다. 터미널에서 `python make_sample_data.py`를 실행해 생성하세요.")
    else:
        nonce = st.session_state["uploader_nonce"]
        bank_file = st.file_uploader(
            "우리은행 거래내역 (.xlsx, .xls, .csv)",
            type=["xlsx", "xls", "csv"],
            key=f"bank_uploader_{nonce}",
        )
        if bank_file is not None:
            raw_b = bank_file.getvalue()
            save_uploaded_slot("bank", bank_file.name, raw_b)

        cached_bank = load_slot("bank")
        if cached_bank is not None:
            b_bytes, b_name = cached_bank
            try:
                bank_df, bank_meta = parse_woori_bank_excel(b_bytes, filename=b_name)
                st.markdown(
                    f"<div class='sidebar-status'><strong>{html.escape(b_name)}</strong><br>"
                    f"거래 <strong>{len(bank_df):,}건</strong> · {bank_meta.get('min_date', '')} ~ {bank_meta.get('max_date', '')}</div>",
                    unsafe_allow_html=True,
                )
                if st.button("거래내역 지우기", key="del_bank_btn", use_container_width=True):
                    delete_slot("bank")
                    st.session_state["uploader_nonce"] += 1
                    st.rerun()
            except Exception as exc:
                st.error(f"거래내역 파일을 읽지 못했습니다: {exc}")

        st.markdown(render_section_heading("단원 명단"), unsafe_allow_html=True)
        roster_mode = st.radio("명단 입력 방식", ["엑셀 파일 올리기", "이름 직접 붙여넣기"], index=0, label_visibility="collapsed")
        if roster_mode == "엑셀 파일 올리기":
            roster_file = st.file_uploader(
                "단원 명단 엑셀 (.xlsx) — 기존 2단 양식 그대로 사용",
                type=["xlsx"],
                key=f"roster_uploader_{nonce}",
            )
            if roster_file is not None:
                save_uploaded_slot("roster", roster_file.name, roster_file.getvalue())

            cached_roster = load_slot("roster")
            if cached_roster is not None:
                r_bytes, r_name = cached_roster
                try:
                    sheets = list_excel_sheets(r_bytes)
                    selected_sheet = st.selectbox("명단 시트", sheets, index=0)
                    roster, excluded_roster = parse_roster_excel(r_bytes, sheet_name=selected_sheet)
                    extra = f" (하차 등 {len(excluded_roster)}건 제외)" if excluded_roster else ""
                    st.markdown(
                        f"<div class='sidebar-status'><strong>{html.escape(r_name)}</strong><br>"
                        f"단원 <strong>{len(roster)}명</strong>{extra}</div>",
                        unsafe_allow_html=True,
                    )
                    if st.button("단원 명단 지우기", key="del_roster_btn", use_container_width=True):
                        delete_slot("roster")
                        st.session_state["uploader_nonce"] += 1
                        st.rerun()
                except Exception as exc:
                    st.error(f"명단 파일을 읽지 못했습니다: {exc}")
        else:
            raw_names = st.text_area(
                "단원 이름 (줄바꿈 또는 쉼표 구분)",
                height=150,
                placeholder="홍길동\n김철수\n이영희",
            )
            roster = parse_roster_text(raw_names)
            if roster:
                st.markdown(
                    f"<div class='sidebar-status'>입력된 단원 <strong>{len(roster)}명</strong></div>",
                    unsafe_allow_html=True,
                )

    st.divider()
    sb1, sb2 = st.columns(2)
    if sb1.button("수동 기록 초기화", use_container_width=True, help="완납 반영·회비 제외 기록만 초기화합니다."):
        _reset_manual_state()
        st.rerun()
    if sb2.button("전체 파일 지우기", use_container_width=True, help="기억된 모든 업로드 파일과 작업 기록을 내 PC에서 즉시 삭제합니다."):
        _wipe_all_files_and_state()
        st.rerun()

# ======================================================================
# 상단 마스트헤드
# ======================================================================
period_txt = f"{bank_meta.get('min_date', '')} ~ {bank_meta.get('max_date', '')}" if bank_meta else ""
st.markdown(
    render_masthead(
        tx_count=len(bank_df) if bank_df is not None else None,
        period=period_txt,
        roster_count=len(roster) if roster else None,
    ),
    unsafe_allow_html=True,
)

if bank_df is None:
    st.markdown(render_empty_onboarding(), unsafe_allow_html=True)
    st.stop()

# ======================================================================
# 업무별 4개 탭 (순서 번호 없이 직관적 업무명 사용)
# ======================================================================
tab_dues, tab_mc, tab_ledger, tab_search = st.tabs([
    "연주회비·뒤풀이 대조",
    "뮤직캠프 차등정산",
    "수입·지출 결산",
    "거래내역 검색",
])

# ----------------------------------------------------------------------
# TAB 1: 연주회비·뒤풀이 균등 대조
# ----------------------------------------------------------------------
with tab_dues:
    if not roster:
        st.info("왼쪽 사이드바에서 단원 명단을 올리거나 붙여넣으면 입금 대조가 시작됩니다.")
    else:
        st.markdown(render_section_heading("정산 기준"), unsafe_allow_html=True)
        min_d = bank_df["dt"].min().date()
        max_d = bank_df["dt"].max().date()

        preset = st.segmented_control(
            "자주 쓰는 기준",
            ["직접 입력", "1차 연주회비", "2차 연주회비", "3차 연주회비", "뒤풀이 정산"],
            default="2차 연주회비" if data_mode == "익명 샘플 데이터로 체험" else "직접 입력",
            label_visibility="collapsed",
        )

        def_name, def_target, def_surcharge, def_tol = "연주회비 정산", 50000, 0, 0
        def_start, def_end = min_d, max_d

        if preset == "1차 연주회비":
            def_name, def_target, def_surcharge, def_tol = "1차 연주회비", 70000, 7000, 0
            def_start = max(min_d, date(2026, 7, 28))
            def_end = min(max_d, date(2026, 8, 8))
        elif preset == "2차 연주회비":
            def_name, def_target, def_surcharge, def_tol = "2차 연주회비", 50000, 5000, 0
            def_start = max(min_d, date(2026, 9, 3))
            def_end = min(max_d, date(2026, 9, 11))
        elif preset == "3차 연주회비":
            def_name, def_target, def_surcharge, def_tol = "3차 연주회비", 54800, 0, 0
            def_start = max(min_d, date(2026, 9, 15))
            def_end = min(max_d, date(2026, 9, 25))
        elif preset == "뒤풀이 정산":
            def_name, def_target, def_surcharge, def_tol = "뒤풀이 정산", 15820, 0, 500

        c1, c2, c3, c4, c5 = st.columns([1.3, 1, 1, 1, 1.4])
        with c1:
            round_name = st.text_input("정산 항목명", value=def_name)
        with c2:
            target_amount = st.number_input("기준 금액 (원)", min_value=0, step=1000, value=def_target)
        with c3:
            surcharge_amount = st.number_input("할증 금액 (+원)", min_value=0, step=1000, value=def_surcharge)
        with c4:
            tolerance = st.number_input(
                "반올림 허용 (+원)",
                min_value=0,
                step=100,
                value=def_tol,
                help="뒤풀이에서 31,640원을 32,000원으로 올려 보낸 경우를 인정할 때 사용합니다. 연주회비는 0원을 권장합니다.",
            )
        with c5:
            override_dates = st.session_state.pop("cluster_date_override", None)
            init_dates = override_dates if override_dates else (def_start, def_end)
            date_range = st.date_input("입금 인정 기간", value=init_dates, min_value=min_d, max_value=max_d)

        # 금액 집중 기간 추천
        clusters = detect_deposit_clusters(bank_df, int(target_amount), int(surcharge_amount))
        if clusters:
            cl_cols = st.columns([1.35] + [1] * min(len(clusters), 4))
            cl_cols[0].caption("이 금액이 몰린 기간 (누르면 자동 적용)")
            for i, cl in enumerate(clusters[:4]):
                if cl_cols[i + 1].button(cl["label"], key=f"cl_{target_amount}_{i}", use_container_width=True):
                    st.session_state["cluster_date_override"] = (cl["start"], cl["end"])
                    st.rerun()

        with st.expander("제외 키워드 및 외부 후원 필터 설정", expanded=False):
            kw_str = st.text_input(
                "제외 키워드 (쉼표 구분 — 감지 시 자동 확정하지 않고 검토함으로 분리)",
                value=", ".join(DEFAULT_EXCLUDE_KEYWORDS),
            )
            exclude_kws = tuple(k.strip() for k in kw_str.split(",") if k.strip())
            auto_hide_ext = st.checkbox(
                "명단에 없고 제외 키워드('후원', '뮤캠' 등)가 포함된 외부 거래는 검토함에서 숨김",
                value=True,
            )

        start_d, end_d = date_range if isinstance(date_range, tuple) and len(date_range) == 2 else (min_d, max_d)

        cfg = MatchConfig(
            round_name=round_name,
            target_amount=int(target_amount),
            surcharge_amount=int(surcharge_amount),
            tolerance=int(tolerance),
            start_date=start_d.strftime("%Y-%m-%d"),
            end_date=end_d.strftime("%Y-%m-%d"),
            exclude_keywords=exclude_kws,
            auto_hide_non_roster_excluded=auto_hide_ext,
            manual_links=dict(st.session_state["manual_links"]),
            ignored_tx_ids=set(st.session_state["ignored_tx_ids"]),
        )
        res = reconcile_payments(bank_df, roster, cfg)

        # 회계 전표형 KPI 스트립
        s = res.summary
        paid_rate = (s["paid_count"] / s["total_members"] * 100) if s["total_members"] else 0.0
        st.markdown(
            render_kpi_strip([
                ("대상 인원", f"{s['total_members']}명", f"기간 {start_d.strftime('%m/%d')}~{end_d.strftime('%m/%d')}", ""),
                ("완납", f"{s['paid_count']}명", f"납부율 {paid_rate:.1f}%", "accent-green"),
                ("미납", f"{s['unpaid_count']}명", "개인톡 안내 대상" if s["unpaid_count"] else "전원 완납", "accent-red" if s["unpaid_count"] else "accent-green"),
                ("확인 필요", f"{s['review_count']}건", "예외·합산 입금 검토", "accent-amber" if s["review_count"] else ""),
                ("총 수납액", f"{s['collected_amount']:,}원", f"할증 {s['late_count']}명 / 분할 {s['split_count']}명", "accent-green"),
            ]),
            unsafe_allow_html=True,
        )

        # 검토함 렌더링 함수
        def _render_review_row(r: pd.Series) -> None:
            tx_id = int(r["tx_id"])
            with st.container(border=True):
                rc1, rc2, rc3, rc4 = st.columns([2.4, 1.35, 1.05, 1.55])
                with rc1:
                    memo_part = f" · 메모: {html.escape(str(r['메모']))}" if r["메모"] else ""
                    st.markdown(
                        f"<div class='review-tx-title'>{html.escape(str(r['기재내용']))} "
                        f"<span class='review-tx-amount'>{int(r['입금액']):,}원</span> "
                        f"<span style='color:#76847C;font-weight:400;font-size:0.82rem;'>{html.escape(str(r['거래일시']))}</span></div>"
                        f"<div class='review-tx-reason'>{html.escape(str(r['격리사유']))}{memo_part}</div>",
                        unsafe_allow_html=True,
                    )
                with rc2:
                    unpaid_opts = ["(단원 선택)"] + res.unpaid_members + [
                        m for m in roster if m not in res.unpaid_members
                    ]
                    est = str(r["추정단원"]).split(",")[0].strip()
                    default_idx = unpaid_opts.index(est) if est in unpaid_opts else 0
                    chosen_member = st.selectbox("완납 처리할 단원", unpaid_opts, index=default_idx, key=f"sel_mem_{tx_id}")
                with rc3:
                    default_rec = (
                        int(target_amount)
                        if int(r["입금액"]) > int(target_amount) + int(surcharge_amount)
                        else int(r["입금액"])
                    )
                    rec_amt = st.number_input(
                        "회비 인정액(원)",
                        min_value=0,
                        value=default_rec,
                        step=1000,
                        key=f"rec_amt_{tx_id}",
                        help="합산 입금 중 이번 회비로 인정할 금액만 입력합니다.",
                    )
                with rc4:
                    st.markdown("<div style='height: 28px;'></div>", unsafe_allow_html=True)
                    b1, b2 = st.columns(2)
                    if b1.button("완납 반영", key=f"link_{tx_id}", type="primary", use_container_width=True):
                        if chosen_member != "(단원 선택)":
                            st.session_state["manual_links"][tx_id] = (chosen_member, int(rec_amt))
                            _persist_work_state()
                            st.rerun()
                    if b2.button("회비 제외", key=f"ign_{tx_id}", use_container_width=True):
                        st.session_state["ignored_tx_ids"].add(tx_id)
                        _persist_work_state()
                        st.rerun()

        if not res.review_tx_df.empty:
            p1_df = res.review_tx_df[res.review_tx_df["우선순위"] == "1순위(단원)"]
            p2_df = res.review_tx_df[res.review_tx_df["우선순위"] != "1순위(단원)"]

            if not p1_df.empty:
                st.markdown(
                    f"<div class='review-banner urgent'><strong>필수 확인 예외 {len(p1_df)}건</strong> — 합산 입금, 중복 입금, 또는 단원 메모 충돌이 감지되었습니다. 확인 후 완납 반영하거나 회비에서 제외하세요.</div>",
                    unsafe_allow_html=True,
                )
                for _, r in p1_df.iterrows():
                    _render_review_row(r)

            if not p2_df.empty:
                with st.expander(
                    f"외부·후원 추정 입금 {len(p2_df)}건 (명단 미일치 — 미표기 후원 또는 부모님 대납 확인)",
                    expanded=(len(p1_df) == 0 and len(p2_df) <= 5),
                ):
                    if st.button(f"외부·후원 추정 {len(p2_df)}건 전체 회비 제외", key="bulk_ignore_p2", use_container_width=True):
                        for tid in p2_df["tx_id"].tolist():
                            st.session_state["ignored_tx_ids"].add(int(tid))
                        _persist_work_state()
                        st.rerun()
                    for _, r in p2_df.iterrows():
                        _render_review_row(r)

        # 단원별 결과표
        st.markdown(render_section_heading("단원별 납부 현황"), unsafe_allow_html=True)
        status_filter = st.radio(
            "보기 필터",
            ["전체", "미납만", "완납만", "특수 매칭 (분할·할증·노이즈·수동)"],
            horizontal=True,
            label_visibility="collapsed",
        )
        view_df = res.member_status_df.copy()
        if status_filter == "미납만":
            view_df = view_df[view_df["납부여부"] == "x"]
        elif status_filter == "완납만":
            view_df = view_df[view_df["납부여부"] == "o"]
        elif status_filter.startswith("특수 매칭"):
            view_df = view_df[
                view_df["매칭방식"].isin(["부분일치(노이즈제거)", "분할할증결합", "분할입금합산", "수동연결"])
                | view_df["구분"].str.contains("할증")
            ]
        st.dataframe(view_df, use_container_width=True, hide_index=True, height=370)

        # 하단: 개인톡 안내문 + 엑셀 저장
        col_msg, col_dl = st.columns([2, 1], gap="large")
        with col_msg:
            st.markdown(render_section_heading("미납자 개인톡 안내문"), unsafe_allow_html=True)
            if res.unpaid_members:
                st.caption(f"연락 대상 {len(res.unpaid_members)}명 — 개인톡을 보낸 단원을 체크해 두세요.")
                chk_cols = st.columns(min(len(res.unpaid_members), 6))
                for idx_u, u_name in enumerate(res.unpaid_members):
                    chk_cols[idx_u % len(chk_cols)].checkbox(u_name, key=f"dm_done_{round_name}_{u_name}")
            mc1, mc2, mc3 = st.columns(3)
            deadline_txt = mc1.text_input("마감 기한 (선택)", placeholder="예: 9월 18일(금)까지")
            surcharge_txt = mc2.text_input("할증 안내 (선택)", placeholder="예: 기한 초과 시 10% 할증")
            account_txt = mc3.text_input("계좌 안내 (선택)", placeholder="예: 우리은행 1005-...")
            msg_text = generate_reminder_message(
                round_name=round_name,
                target_amount=int(target_amount),
                unpaid_members=res.unpaid_members,
                deadline_note=deadline_txt,
                surcharge_note=surcharge_txt,
                account_note=account_txt,
            )
            st.code(msg_text, language=None)
        with col_dl:
            st.markdown(render_section_heading("결산 엑셀 저장"), unsafe_allow_html=True)
            st.caption("단원별 납부현황(SUM·COUNTIF 수식 포함), 매칭된 입금내역, 확인 필요 예외함이 3개 시트로 저장됩니다.")
            excel_bytes = export_reconciliation_excel(
                round_name=round_name,
                member_status_df=res.member_status_df,
                matched_tx_df=res.matched_tx_df,
                review_tx_df=res.review_tx_df,
            )
            st.download_button(
                label=f"{round_name} 정산 엑셀 저장",
                data=excel_bytes,
                file_name=f"{round_name}_정산결과.xlsx",
                mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                type="primary",
                use_container_width=True,
            )

# ----------------------------------------------------------------------
# TAB 2: 뮤직캠프 개인별 차등 정산
# ----------------------------------------------------------------------
with tab_mc:
    st.markdown(render_section_heading("뮤직캠프·MT 개인별 차등 정산"), unsafe_allow_html=True)
    st.caption("공동비용·버스·뒤풀이·선입금에 따라 단원마다 내야 할 금액이 다른 엑셀을 올려 1원 단위로 대조합니다.")

    nonce_mc = st.session_state["uploader_nonce"]
    mc_file = st.file_uploader("차등 정산표 엑셀 (.xlsx)", type=["xlsx"], key=f"mc_uploader_{nonce_mc}")
    if mc_file is not None:
        save_uploaded_slot("music_camp", mc_file.name, mc_file.getvalue())

    cached_mc = load_slot("music_camp")
    if cached_mc is None:
        st.info("'이름' 열과 '이번에 내셔야 하는 금액'(또는 개인별 청구액) 열이 포함된 뮤직캠프 정산표 엑셀을 올려주세요.")
    else:
        mc_bytes, mc_name = cached_mc
        mc_h1, mc_h2 = st.columns([4, 1])
        mc_h1.markdown(
            f"<div class='sidebar-status'>불러온 차등 정산표: <strong>{html.escape(mc_name)}</strong> (새로고침해도 자동 유지)</div>",
            unsafe_allow_html=True,
        )
        if mc_h2.button("정산표 지우기", key="del_mc_btn", use_container_width=True):
            delete_slot("music_camp")
            st.session_state["mc_amounts_cache"] = []
            st.session_state["uploader_nonce"] += 1
            st.rerun()
        try:
            mc_sheets = list_excel_sheets(mc_bytes)
            sc1, sc2, sc3, sc4 = st.columns([1.1, 1.35, 1.0, 1.4])
            with sc1:
                mc_sheet = st.selectbox("정산 시트", mc_sheets, index=0, key="mc_sheet")
            _, col_cands, default_col = parse_personalized_roster_excel(mc_bytes, sheet_name=mc_sheet)
            with sc2:
                col_idx = col_cands.index(default_col) if default_col in col_cands else 0
                chosen_amt_col = st.selectbox("청구 금액 열", col_cands, index=col_idx, key="mc_col")
            mc_targets, _, _ = parse_personalized_roster_excel(
                mc_bytes, sheet_name=mc_sheet, amount_col_name=chosen_amt_col
            )
            st.session_state["mc_amounts_cache"] = list(set(mc_targets.values()))

            min_d = bank_df["dt"].min().date()
            max_d = bank_df["dt"].max().date()
            with sc3:
                mc_tol = st.number_input(
                    "반올림 허용 (+원)",
                    min_value=0,
                    value=500,
                    step=100,
                    key="mc_tol",
                    help="28,515원을 29,000원으로 올려 보낸 소액 반올림 입금을 자동 완납으로 인정합니다.",
                )
            with sc4:
                mc_dates = st.date_input("입금 인정 기간", value=(min_d, max_d), min_value=min_d, max_value=max_d, key="mc_dates")

            mc_s, mc_e = mc_dates if isinstance(mc_dates, tuple) and len(mc_dates) == 2 else (min_d, max_d)
            mc_res = reconcile_personalized_payments(
                bank_df=bank_df,
                member_targets=mc_targets,
                round_name="뮤직캠프 정산",
                start_date=mc_s.strftime("%Y-%m-%d"),
                end_date=mc_e.strftime("%Y-%m-%d"),
                tolerance=int(mc_tol),
                manual_links=dict(st.session_state["mc_manual_links"]),
                ignored_tx_ids=set(st.session_state["mc_ignored_tx_ids"]),
            )

            ms = mc_res.summary
            rate = (ms["paid_count"] / ms["total_members"] * 100) if ms["total_members"] else 0.0
            st.markdown(
                render_kpi_strip([
                    ("정산 인원", f"{ms['total_members']}명", f"청구열: {chosen_amt_col}", ""),
                    ("완납", f"{ms['paid_count']}명", f"납부율 {rate:.1f}% (반올림 {ms['late_count']}명)", "accent-green"),
                    ("미납", f"{ms['unpaid_count']}명", "하차·합산 여부 확인" if ms["unpaid_count"] else "전원 완납", "accent-red" if ms["unpaid_count"] else "accent-green"),
                    ("합산·차액 검토", f"{ms['review_count']}건", "초과·유사 금액 입금", "accent-amber" if ms["review_count"] else ""),
                    ("수납액", f"{ms['collected_amount']:,}원", f"총 청구액 {ms['expected_base_amount']:,}원", "accent-green"),
                ]),
                unsafe_allow_html=True,
            )

            if not mc_res.review_tx_df.empty:
                st.markdown(
                    f"<div class='review-banner urgent'><strong>합산·차액 입금 의심 {len(mc_res.review_tx_df)}건</strong> — 다른 회비와 묶어 보낸 입금을 확인하고 뮤직캠프 해당분만 완납 반영하세요.</div>",
                    unsafe_allow_html=True,
                )
                for _, r in mc_res.review_tx_df.iterrows():
                    tx_id = int(r["tx_id"])
                    est_member = str(r["추정단원"]).split(",")[0].strip()
                    with st.container(border=True):
                        c1, c2, c3, c4 = st.columns([2.4, 1.35, 1.05, 1.55])
                        with c1:
                            st.markdown(
                                f"<div class='review-tx-title'>{html.escape(str(r['기재내용']))} "
                                f"<span class='review-tx-amount'>{int(r['입금액']):,}원</span> "
                                f"<span style='color:#76847C;font-weight:400;font-size:0.82rem;'>{html.escape(str(r['거래일시']))}</span></div>"
                                f"<div class='review-tx-reason'>{html.escape(str(r['격리사유']))}</div>",
                                unsafe_allow_html=True,
                            )
                        with c2:
                            opts = ["(단원 선택)"] + mc_res.unpaid_members + [
                                m for m in mc_targets.keys() if m not in mc_res.unpaid_members
                            ]
                            d_idx = opts.index(est_member) if est_member in opts else 0
                            sel_m = st.selectbox("완납 처리할 단원", opts, index=d_idx, key=f"mc_sel_{tx_id}")
                        with c3:
                            def_rec = int(mc_targets.get(sel_m, int(r["입금액"])))
                            rec_a = st.number_input("뮤캠 인정액(원)", min_value=0, value=def_rec, step=1000, key=f"mc_rec_{tx_id}")
                        with c4:
                            st.markdown("<div style='height: 28px;'></div>", unsafe_allow_html=True)
                            b1, b2 = st.columns(2)
                            if b1.button("완납 반영", key=f"mc_ok_{tx_id}", type="primary", use_container_width=True):
                                if sel_m != "(단원 선택)":
                                    st.session_state["mc_manual_links"][tx_id] = (sel_m, int(rec_a))
                                    _persist_work_state()
                                    st.rerun()
                            if b2.button("뮤캠 제외", key=f"mc_no_{tx_id}", use_container_width=True):
                                st.session_state["mc_ignored_tx_ids"].add(tx_id)
                                _persist_work_state()
                                st.rerun()

            st.markdown(render_section_heading("단원별 정산 현황"), unsafe_allow_html=True)
            mc_filter = st.radio(
                "보기 필터",
                ["전체", "미납만", "완납만", "반올림·분할·수동"],
                horizontal=True,
                key="mc_filter",
                label_visibility="collapsed",
            )
            mc_view = mc_res.member_status_df.copy()
            if mc_filter == "미납만":
                mc_view = mc_view[mc_view["납부여부"] == "x"]
            elif mc_filter == "완납만":
                mc_view = mc_view[mc_view["납부여부"] == "o"]
            elif mc_filter == "반올림·분할·수동":
                mc_view = mc_view[mc_view["구분"].isin(["완납(반올림)", "분할완납", "수동완납"])]
            st.dataframe(mc_view, use_container_width=True, hide_index=True, height=370)

            col_m_msg, col_m_dl = st.columns([2, 1], gap="large")
            with col_m_msg:
                st.markdown(render_section_heading("미납자 개인별 안내문"), unsafe_allow_html=True)
                if mc_res.unpaid_members:
                    pick_u = st.selectbox("안내할 단원 선택 (개인 청구액 자동 반영)", mc_res.unpaid_members, key="mc_dm_pick")
                    u_amt = int(mc_targets[pick_u])
                    st.code(
                        generate_reminder_message(
                            round_name="뮤직캠프 정산금",
                            target_amount=u_amt,
                            unpaid_members=[pick_u],
                        ),
                        language=None,
                    )
                else:
                    st.success("전원 완납되었습니다.")
            with col_m_dl:
                st.markdown(render_section_heading("정산 엑셀 저장"), unsafe_allow_html=True)
                st.caption("개인별 청구액·납부액·차액이 정리된 엑셀 파일을 내려받습니다.")
                mc_xlsx = export_reconciliation_excel(
                    round_name="뮤직캠프_정산",
                    member_status_df=mc_res.member_status_df,
                    matched_tx_df=mc_res.matched_tx_df,
                    review_tx_df=mc_res.review_tx_df,
                )
                st.download_button(
                    label="뮤직캠프 정산 엑셀 저장",
                    data=mc_xlsx,
                    file_name="뮤직캠프_정산결과.xlsx",
                    mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    type="primary",
                    use_container_width=True,
                )
        except Exception as exc:
            st.error(f"차등 정산표를 읽지 못했습니다: {exc}")

# ----------------------------------------------------------------------
# TAB 3: 수입·지출 결산 집계
# ----------------------------------------------------------------------
with tab_ledger:
    st.markdown(render_section_heading("기간별 수입·지출 자동 결산"), unsafe_allow_html=True)
    min_d = bank_df["dt"].min().date()
    max_d = bank_df["dt"].max().date()

    fc1, fc2 = st.columns([1.3, 1.7])
    with fc1:
        ledger_dates = st.date_input("집계 기간", value=(min_d, max_d), min_value=min_d, max_value=max_d, key="ledger_dates")
    with fc2:
        memo_prefix = st.text_input("지출 메모 필터 (비우면 전체 집계)", placeholder="예: 40가연) 또는 뮤캠")

    l_start, l_end = ledger_dates if isinstance(ledger_dates, tuple) and len(ledger_dates) == 2 else (min_d, max_d)
    exp_detail, exp_sum = build_expense_ledger(
        bank_df,
        start_date=l_start.strftime("%Y-%m-%d"),
        end_date=l_end.strftime("%Y-%m-%d"),
        memo_prefix=memo_prefix,
    )
    inc_detail, inc_sum = build_income_summary(
        bank_df,
        start_date=l_start.strftime("%Y-%m-%d"),
        end_date=l_end.strftime("%Y-%m-%d"),
        roster=roster if roster else None,
        music_camp_amounts=st.session_state.get("mc_amounts_cache") or None,
    )

    tot_inc = int(inc_sum["합계금액"].sum()) if not inc_sum.empty else 0
    tot_exp = int(exp_sum["합계금액"].sum()) if not exp_sum.empty else 0
    net_diff = tot_inc - tot_exp

    st.markdown(
        render_kpi_strip(
            [
                ("기간 총 수입", f"{tot_inc:,}원", f"총 {len(inc_detail):,}건", "accent-green"),
                ("기간 총 지출", f"{tot_exp:,}원", f"총 {len(exp_detail):,}건", ""),
                ("순증감 (수입 - 지출)", f"{net_diff:+,}원", f"{l_start.strftime('%Y.%m.%d')} ~ {l_end.strftime('%Y.%m.%d')}", "accent-green" if net_diff >= 0 else "accent-red"),
            ],
            cols=3,
        ),
        unsafe_allow_html=True,
    )

    lc, rc = st.columns(2, gap="large")
    with lc:
        st.markdown(render_section_heading("지출 항목별 집계"), unsafe_allow_html=True)
        st.dataframe(exp_sum, use_container_width=True, hide_index=True)
        if not exp_sum.empty:
            st.bar_chart(exp_sum.set_index("카테고리")["합계금액"], color="#14452F")
    with rc:
        st.markdown(render_section_heading("수입 항목별 집계"), unsafe_allow_html=True)
        st.dataframe(inc_sum, use_container_width=True, hide_index=True)
        if not inc_sum.empty:
            st.bar_chart(inc_sum.set_index("카테고리")["합계금액"], color="#3A6B54")

    with st.expander("후원금 명단 따로 보기 (명시 + 미표기 추정)", expanded=False):
        donor_df = inc_detail[inc_detail["카테고리"].str.contains("후원", na=False)]
        if donor_df.empty:
            st.info("해당 기간에 후원금으로 분류된 거래가 없습니다.")
        else:
            unlabeled_cnt = int((donor_df["카테고리"] == "후원금 (미표기 추정)").sum())
            st.caption(f"총 {len(donor_df)}건 / {int(donor_df['입금액'].sum()):,}원 (미표기 추정 {unlabeled_cnt}건 포함)")
            st.dataframe(donor_df, use_container_width=True, hide_index=True)

    with st.expander("지출 상세 내역 전체 보기", expanded=False):
        st.dataframe(exp_detail, use_container_width=True, hide_index=True)

    settle_bytes = export_settlement_excel(exp_detail, exp_sum, inc_detail, inc_sum)
    st.download_button(
        label="수입·지출 결산 보고서 저장 (.xlsx)",
        data=settle_bytes,
        file_name=f"SKKUO_결산집계_{l_start}_{l_end}.xlsx",
        mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        type="primary",
    )

# ----------------------------------------------------------------------
# TAB 4: 거래내역 원본 검색
# ----------------------------------------------------------------------
with tab_search:
    st.markdown(render_section_heading("거래내역 원본 검색"), unsafe_allow_html=True)
    sc1, sc2, sc3 = st.columns([1.6, 1, 1])
    q_text = sc1.text_input("입금자명 또는 메모", placeholder="이름이나 키워드 입력")
    q_amt = sc2.number_input("금액으로 찾기 (0이면 전체)", min_value=0, step=1000, value=0)
    q_dir = sc3.selectbox("구분", ["전체", "입금만", "지출만"])

    filtered = bank_df.copy()
    if q_text.strip():
        mask = filtered["depositor"].str.contains(q_text.strip(), na=False) | filtered["memo"].str.contains(
            q_text.strip(), na=False
        )
        filtered = filtered[mask]
    if q_amt > 0:
        filtered = filtered[(filtered["deposit"] == q_amt) | (filtered["withdrawal"] == q_amt)]
    if q_dir == "입금만":
        filtered = filtered[filtered["deposit"] > 0]
    elif q_dir == "지출만":
        filtered = filtered[filtered["withdrawal"] > 0]

    st.caption(
        f"검색 결과 {len(filtered):,}건 — 입금 합계 {int(filtered['deposit'].sum()):,}원 / 지출 합계 {int(filtered['withdrawal'].sum()):,}원"
    )
    st.dataframe(
        filtered[["tx_id", "date_str", "type", "depositor", "withdrawal", "deposit", "balance", "memo"]].rename(
            columns={
                "tx_id": "번호",
                "date_str": "거래일시",
                "type": "적요",
                "depositor": "기재내용",
                "withdrawal": "지급(원)",
                "deposit": "입금(원)",
                "balance": "잔액(원)",
                "memo": "메모",
            }
        ),
        use_container_width=True,
        hide_index=True,
        height=460,
    )
