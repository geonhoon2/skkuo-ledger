"""
styles.py - SKKUO 회계 장부 전용 디자인 시스템 (CSS & HTML 컴포넌트)

디자인 방향:
- 성균관대 헤리티지 딥그린(#14452F) + 맑은 악보지(#F7F8F6 / #FFFFFF) + 회계원장 이중선(double-rule)
- Display: Noto Serif KR (오케스트라 프로그램북/총보 헤드라인)
- UI & 금액: Pretendard + tabular-nums (금액 자릿수 세로 정렬)
- 불필요한 이모지·SaaS 카드 남발을 배제하고, 수평 구분선과 좌측 상태선으로 정보 위계를 표현
"""

from __future__ import annotations

import html

CUSTOM_CSS = """
<style>
@import url('https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/static/pretendard.min.css');
@import url('https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@600;700&display=swap');

:root {
    --bg-paper: #F7F8F6;
    --bg-surface: #FFFFFF;
    --bg-subtle: #EEF1EC;
    --ink-primary: #13201A;
    --ink-secondary: #4C5B53;
    --ink-muted: #76847C;
    --skku-green: #14452F;
    --skku-green-soft: #E8F0EC;
    --alert-crimson: #B42318;
    --alert-crimson-soft: #FEF3F2;
    --brass-amber: #9A6700;
    --brass-amber-soft: #FFF8EB;
    --rule-light: #DCE2DC;
    --rule-strong: #14452F;
}

/* 기본 폰트 및 숫자 세로 정렬 */
html, body, [class*="css"], .stApp {
    font-family: 'Pretendard', -apple-system, BlinkMacSystemFont, 'Malgun Gothic', sans-serif;
    color: var(--ink-primary);
    background-color: var(--bg-paper);
    font-feature-settings: "tnum" 1;
}

/* 상단 불필요한 패딩 축소 및 작업 영역 최적화 */
.block-container {
    padding-top: 1.6rem !important;
    padding-bottom: 3rem !important;
    max-width: 1220px !important;
}

/* 사이드바 정돈 */
section[data-testid="stSidebar"] {
    background-color: var(--bg-surface) !important;
    border-right: 1px solid var(--rule-light) !important;
}
section[data-testid="stSidebar"] .block-container {
    padding-top: 1.5rem !important;
}

/* 마스트헤드: 오케스트라 총보 이중선 스타일 */
.skkuo-masthead {
    border-top: 3px solid var(--rule-strong);
    border-bottom: 1px solid var(--rule-light);
    padding: 1.15rem 0 1rem 0;
    margin-bottom: 1.35rem;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 1.5rem;
    flex-wrap: wrap;
}
.skkuo-title {
    font-family: 'Noto Serif KR', Georgia, serif;
    font-size: 1.85rem;
    font-weight: 700;
    letter-spacing: -0.025em;
    color: var(--ink-primary);
    line-height: 1.2;
    margin: 0;
}
.skkuo-subtitle {
    font-size: 0.9rem;
    color: var(--ink-secondary);
    margin: 0.35rem 0 0 0;
    line-height: 1.45;
}
.skkuo-meta-strip {
    display: flex;
    gap: 1.25rem;
    align-items: center;
    font-size: 0.84rem;
    color: var(--ink-secondary);
    font-variant-numeric: tabular-nums;
}
.skkuo-meta-item strong {
    color: var(--skku-green);
    font-weight: 600;
}

/* 회계 전표형 KPI 스트립 (단일 수평 바 + 세로 구분선) */
.ledger-kpi-strip {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    background: var(--bg-surface);
    border: 1px solid var(--rule-light);
    border-top: 2px solid var(--skku-green);
    border-radius: 4px;
    margin: 0.9rem 0 1.25rem 0;
    overflow: hidden;
}
.ledger-kpi-strip.cols-3 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
}
.ledger-kpi-cell {
    padding: 0.95rem 1.1rem;
    border-right: 1px solid var(--rule-light);
}
.ledger-kpi-cell:last-child {
    border-right: none;
}
.ledger-kpi-label {
    font-size: 0.78rem;
    color: var(--ink-secondary);
    margin-bottom: 0.35rem;
    font-weight: 500;
}
.ledger-kpi-value {
    font-size: 1.42rem;
    font-weight: 700;
    color: var(--ink-primary);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
}
.ledger-kpi-value.accent-green { color: var(--skku-green); }
.ledger-kpi-value.accent-red { color: var(--alert-crimson); }
.ledger-kpi-value.accent-amber { color: var(--brass-amber); }
.ledger-kpi-sub {
    font-size: 0.76rem;
    color: var(--ink-muted);
    margin-top: 0.25rem;
    font-variant-numeric: tabular-nums;
}

@media (max-width: 900px) {
    .ledger-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .ledger-kpi-cell { border-bottom: 1px solid var(--rule-light); }
}

/* 섹션 헤더 (번호/장식 제거, 깔끔한 룰 기반) */
.section-heading {
    font-family: 'Noto Serif KR', Georgia, serif;
    font-size: 1.12rem;
    font-weight: 700;
    color: var(--ink-primary);
    letter-spacing: -0.015em;
    margin: 1.2rem 0 0.55rem 0;
    padding-bottom: 0.35rem;
    border-bottom: 1px solid var(--rule-light);
}

/* 검토함 알림 배너 */
.review-banner {
    padding: 0.75rem 1rem;
    border-radius: 4px;
    margin: 0.5rem 0 0.75rem 0;
    font-size: 0.88rem;
    line-height: 1.45;
}
.review-banner.urgent {
    background: var(--alert-crimson-soft);
    border-left: 3px solid var(--alert-crimson);
    color: #7A1811;
}
.review-banner.secondary {
    background: var(--brass-amber-soft);
    border-left: 3px solid var(--brass-amber);
    color: #6B4700;
}

/* 검토함 항목 텍스트 */
.review-tx-title {
    font-size: 0.94rem;
    font-weight: 600;
    color: var(--ink-primary);
    font-variant-numeric: tabular-nums;
}
.review-tx-amount {
    color: var(--skku-green);
    font-weight: 700;
}
.review-tx-reason {
    display: inline-block;
    margin-top: 0.3rem;
    font-size: 0.8rem;
    color: var(--ink-secondary);
    background: var(--bg-subtle);
    padding: 0.15rem 0.5rem;
    border-radius: 3px;
}

/* 빈 상태(파일 미업로드) 온보딩 보드 */
.empty-board {
    background: var(--bg-surface);
    border: 1px solid var(--rule-light);
    border-top: 2px solid var(--skku-green);
    border-radius: 4px;
    padding: 1.8rem 2rem;
    margin-top: 0.75rem;
}
.empty-board h3 {
    font-family: 'Noto Serif KR', Georgia, serif;
    font-size: 1.25rem;
    margin: 0 0 0.5rem 0;
    color: var(--ink-primary);
}
.empty-board p {
    color: var(--ink-secondary);
    font-size: 0.92rem;
    margin: 0 0 1.35rem 0;
    max-width: 66ch;
}
.empty-steps {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 1.25rem;
    border-top: 1px solid var(--rule-light);
    padding-top: 1.2rem;
}
.empty-step-title {
    font-size: 0.9rem;
    font-weight: 700;
    color: var(--skku-green);
    margin-bottom: 0.3rem;
}
.empty-step-desc {
    font-size: 0.84rem;
    color: var(--ink-secondary);
    line-height: 1.5;
}

/* Streamlit 기본 탭 스타일을 깔끔한 언더라인 네비게이션으로 정돈 */
.stTabs [data-baseweb="tab-list"] {
    gap: 0.25rem;
    border-bottom: 1px solid var(--rule-light);
    background: transparent;
}
.stTabs [data-baseweb="tab"] {
    padding: 0.65rem 1.15rem;
    font-size: 0.92rem;
    font-weight: 500;
    color: var(--ink-secondary);
    border-radius: 4px 4px 0 0;
}
.stTabs [aria-selected="true"] {
    color: var(--skku-green) !important;
    font-weight: 700 !important;
}

/* 버튼 위계 정돈 */
.stButton > button {
    border-radius: 4px !important;
    font-weight: 500 !important;
    font-size: 0.86rem !important;
    transition: background-color 0.12s ease, border-color 0.12s ease;
}
.stButton > button[kind="primary"], .stDownloadButton > button[kind="primary"] {
    background-color: var(--skku-green) !important;
    border-color: var(--skku-green) !important;
    color: #FFFFFF !important;
}
.stButton > button[kind="primary"]:hover, .stDownloadButton > button[kind="primary"]:hover {
    background-color: #0E3322 !important;
    border-color: #0E3322 !important;
}

/* 데이터프레임 & 코드블록 테두리 정돈 */
div[data-testid="stDataFrame"] {
    border: 1px solid var(--rule-light);
    border-radius: 4px;
    background: var(--bg-surface);
}
div[data-testid="stCode"] pre {
    background: var(--bg-surface) !important;
    border: 1px solid var(--rule-light) !important;
    border-radius: 4px !important;
    font-family: 'Pretendard', sans-serif !important;
    font-size: 0.88rem !important;
    line-height: 1.6 !important;
}

/* 사이드바 상태 배지 */
.sidebar-status {
    background: var(--skku-green-soft);
    border-left: 3px solid var(--skku-green);
    padding: 0.55rem 0.75rem;
    border-radius: 3px;
    font-size: 0.83rem;
    color: var(--ink-primary);
    margin: 0.4rem 0;
    font-variant-numeric: tabular-nums;
}
</style>
"""


def render_masthead(tx_count: int | None = None, period: str = "", roster_count: int | None = None) -> str:
    meta_parts = []
    if tx_count is not None:
        meta_parts.append(f"<div class='skkuo-meta-item'>거래내역 <strong>{tx_count:,}건</strong></div>")
    if period:
        meta_parts.append(f"<div class='skkuo-meta-item'>기간 <strong>{html.escape(period)}</strong></div>")
    if roster_count is not None and roster_count > 0:
        meta_parts.append(f"<div class='skkuo-meta-item'>명단 <strong>{roster_count}명</strong></div>")
    meta_html = f"<div class='skkuo-meta-strip'>{''.join(meta_parts)}</div>" if meta_parts else ""

    return f"""
    <div class="skkuo-masthead">
        <div>
            <h1 class="skkuo-title">성균관대 오케스트라 회계 장부</h1>
            <p class="skkuo-subtitle">우리은행 기업뱅킹 거래내역을 단원 명단과 대조하고, 회비·뮤직캠프·수입지출 결산을 한곳에서 처리합니다.</p>
        </div>
        {meta_html}
    </div>
    """


def render_kpi_strip(items: list[tuple[str, str, str, str]], cols: int = 5) -> str:
    """
    items: list of (label, value, sub, accent_class)
    accent_class in ("", "accent-green", "accent-red", "accent-amber")
    """
    cells = []
    for label, value, sub, accent in items:
        sub_html = f"<div class='ledger-kpi-sub'>{html.escape(sub)}</div>" if sub else ""
        cls = f"ledger-kpi-value {accent}".strip()
        cells.append(
            f"<div class='ledger-kpi-cell'>"
            f"<div class='ledger-kpi-label'>{html.escape(label)}</div>"
            f"<div class='{cls}'>{html.escape(value)}</div>"
            f"{sub_html}"
            f"</div>"
        )
    grid_cls = "ledger-kpi-strip cols-3" if cols == 3 else "ledger-kpi-strip"
    return f"<div class='{grid_cls}'>{''.join(cells)}</div>"


def render_section_heading(title: str) -> str:
    return f"<div class='section-heading'>{html.escape(title)}</div>"


def render_empty_onboarding() -> str:
    return """
    <div class="empty-board">
        <h3>거래내역 엑셀을 올려 정산을 시작하세요</h3>
        <p>업로드한 파일은 외부 서버로 전송되지 않고 내 PC 메모리에서만 처리됩니다. 바로 살펴보려면 왼쪽에서 <strong>익명 샘플 데이터</strong>를 선택해 볼 수 있습니다.</p>
        <div class="empty-steps">
            <div>
                <div class="empty-step-title">1단계. 거래내역 불러오기</div>
                <div class="empty-step-desc">우리WON기업에서 내려받은 거래내역 엑셀(.xlsx)을 왼쪽 사이드바에 올립니다.</div>
            </div>
            <div>
                <div class="empty-step-title">2단계. 정산 기준 선택</div>
                <div class="empty-step-desc">연주회비·뒤풀이처럼 균등 금액이면 첫 번째 탭, 뮤직캠프처럼 개인별 금액이 다르면 두 번째 탭을 씁니다.</div>
            </div>
            <div>
                <div class="empty-step-title">3단계. 예외 확인 후 엑셀 저장</div>
                <div class="empty-step-desc">분할·합산 입금 등 애매한 건만 한 번에 확인하고, 수식이 살아있는 결산 엑셀을 내려받습니다.</div>
            </div>
        </div>
    </div>
    """
