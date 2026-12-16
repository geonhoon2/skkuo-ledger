"""
api.py - SKKUO 회계 장부 FastAPI 백엔드 서버

검증된 Python 핵심 엔진(parsers.py, matcher.py, ledger.py, storage.py)을 그대로 감싸
React + Meta Astryx 프론트엔드(web/dist)에 JSON API 및 엑셀 다운로드를 제공한다.
업로드된 모든 파일은 외부로 전송되지 않고 로컬 PC 메모리 및 .local_cache/에서만 처리된다.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
import pandas as pd
from pydantic import BaseModel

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

BASE_DIR = Path(__file__).parent
SAMPLE_BANK_PATH = BASE_DIR / "sample_data" / "sample_woori_bank.xlsx"
SAMPLE_ROSTER_PATH = BASE_DIR / "sample_data" / "sample_roster.xlsx"
WEB_DIST_DIR = BASE_DIR / "web" / "dist"


@dataclass
class AppRuntimeState:
    data_mode: Literal["real", "sample"] = "real"
    roster_input_mode: Literal["excel", "text"] = "excel"
    roster_sheet: str | None = None
    roster_text_raw: str = ""
    mc_sheet: str | None = None
    mc_amount_col: str | None = None
    mc_amounts_cache: list[int] = field(default_factory=list)
    manual_links: dict[int, object] = field(default_factory=dict)
    ignored_tx_ids: set[int] = field(default_factory=set)
    mc_manual_links: dict[int, object] = field(default_factory=dict)
    mc_ignored_tx_ids: set[int] = field(default_factory=set)

    def load_persisted_work(self) -> None:
        ml, ig, mc_ml, mc_ig = load_work_state()
        self.manual_links = ml
        self.ignored_tx_ids = ig
        self.mc_manual_links = mc_ml
        self.mc_ignored_tx_ids = mc_ig

    def save_persisted_work(self) -> None:
        save_work_state(
            self.manual_links,
            self.ignored_tx_ids,
            self.mc_manual_links,
            self.mc_ignored_tx_ids,
        )


STATE = AppRuntimeState()
STATE.load_persisted_work()

app = FastAPI(title="SKKUO Ledger API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _df_to_records(df: pd.DataFrame) -> list[dict[str, Any]]:
    if df is None or df.empty:
        return []
    cleaned = df.where(pd.notnull(df), "")
    records: list[dict[str, Any]] = []
    for row in cleaned.to_dict(orient="records"):
        norm: dict[str, Any] = {}
        for k, v in row.items():
            if hasattr(v, "item"):
                norm[str(k)] = v.item()
            else:
                norm[str(k)] = v
        records.append(norm)
    return records


def _serialize_links(d: dict[int, object]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for k, v in d.items():
        if isinstance(v, tuple) and len(v) == 2:
            out[str(k)] = {"member": str(v[0]), "amount": int(v[1])}
        else:
            out[str(k)] = {"member": str(v), "amount": None}
    return out


def _get_active_bank() -> tuple[pd.DataFrame | None, dict[str, str], str]:
    if STATE.data_mode == "sample":
        if not SAMPLE_BANK_PATH.exists():
            return None, {}, ""
        df, meta = parse_woori_bank_excel(SAMPLE_BANK_PATH)
        return df, meta, SAMPLE_BANK_PATH.name

    cached = load_slot("bank")
    if cached is None:
        return None, {}, ""
    raw, fname = cached
    df, meta = parse_woori_bank_excel(raw, filename=fname)
    return df, meta, fname


def _get_active_roster() -> tuple[list[str], list[str], dict[str, Any]]:
    if STATE.data_mode == "sample":
        if not SAMPLE_ROSTER_PATH.exists():
            return [], [], {"loaded": False, "source": "sample", "filename": "", "sheets": [], "selected_sheet": None}
        sheets = list_excel_sheets(SAMPLE_ROSTER_PATH)
        members, excluded = parse_roster_excel(SAMPLE_ROSTER_PATH)
        return members, excluded, {
            "loaded": True,
            "source": "sample",
            "filename": SAMPLE_ROSTER_PATH.name,
            "sheets": sheets,
            "selected_sheet": sheets[0] if sheets else None,
            "count": len(members),
            "excluded_count": len(excluded),
        }

    if STATE.roster_input_mode == "text":
        members = parse_roster_text(STATE.roster_text_raw)
        return members, [], {
            "loaded": len(members) > 0,
            "source": "text",
            "filename": "직접 입력",
            "sheets": [],
            "selected_sheet": None,
            "count": len(members),
            "excluded_count": 0,
        }

    cached = load_slot("roster")
    if cached is None:
        return [], [], {
            "loaded": False,
            "source": "excel",
            "filename": "",
            "sheets": [],
            "selected_sheet": None,
            "count": 0,
            "excluded_count": 0,
        }
    raw, fname = cached
    sheets = list_excel_sheets(raw)
    sel_sheet = STATE.roster_sheet if STATE.roster_sheet in sheets else (sheets[0] if sheets else None)
    STATE.roster_sheet = sel_sheet
    members, excluded = parse_roster_excel(raw, sheet_name=sel_sheet)
    return members, excluded, {
        "loaded": True,
        "source": "excel",
        "filename": fname,
        "sheets": sheets,
        "selected_sheet": sel_sheet,
        "count": len(members),
        "excluded_count": len(excluded),
    }


def _get_mc_info() -> dict[str, Any]:
    cached = load_slot("music_camp")
    if cached is None:
        return {
            "loaded": False,
            "filename": "",
            "sheets": [],
            "selected_sheet": None,
            "amount_cols": [],
            "chosen_col": None,
            "count": 0,
        }
    raw, fname = cached
    try:
        sheets = list_excel_sheets(raw)
        sel_sheet = STATE.mc_sheet if STATE.mc_sheet in sheets else (sheets[0] if sheets else None)
        STATE.mc_sheet = sel_sheet
        targets, cols, default_col = parse_personalized_roster_excel(
            raw, sheet_name=sel_sheet, amount_col_name=STATE.mc_amount_col
        )
        STATE.mc_amount_col = default_col
        STATE.mc_amounts_cache = list(set(targets.values()))
        return {
            "loaded": True,
            "filename": fname,
            "sheets": sheets,
            "selected_sheet": sel_sheet,
            "amount_cols": cols,
            "chosen_col": default_col,
            "count": len(targets),
        }
    except Exception as exc:
        return {
            "loaded": False,
            "filename": fname,
            "error": str(exc),
            "sheets": [],
            "selected_sheet": None,
            "amount_cols": [],
            "chosen_col": None,
            "count": 0,
        }


def _build_state_payload() -> dict[str, Any]:
    bank_df, bank_meta, bank_fname = _get_active_bank()
    roster, _, roster_info = _get_active_roster()
    mc_info = _get_mc_info()

    return {
        "data_mode": STATE.data_mode,
        "roster_input_mode": STATE.roster_input_mode,
        "roster_text_raw": STATE.roster_text_raw,
        "sample_available": SAMPLE_BANK_PATH.exists() and SAMPLE_ROSTER_PATH.exists(),
        "bank": {
            "loaded": bank_df is not None,
            "filename": bank_fname,
            "count": int(len(bank_df)) if bank_df is not None else 0,
            "min_date": bank_meta.get("min_date", ""),
            "max_date": bank_meta.get("max_date", ""),
            "holder": bank_meta.get("holder", ""),
        },
        "roster": {
            **roster_info,
            "members": roster,
        },
        "music_camp": mc_info,
        "default_exclude_keywords": list(DEFAULT_EXCLUDE_KEYWORDS),
        "work_state": {
            "manual_links": _serialize_links(STATE.manual_links),
            "ignored_tx_ids": sorted(STATE.ignored_tx_ids),
            "mc_manual_links": _serialize_links(STATE.mc_manual_links),
            "mc_ignored_tx_ids": sorted(STATE.mc_ignored_tx_ids),
        },
    }


def _xlsx_response(data: bytes, filename: str) -> Response:
    encoded = quote(filename)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename=\"export.xlsx\"; filename*=UTF-8''{encoded}",
        },
    )


# ----------------------------------------------------------------------
# Request Schemas
# ----------------------------------------------------------------------
class ModeReq(BaseModel):
    mode: Literal["real", "sample"]


class RosterModeReq(BaseModel):
    mode: Literal["excel", "text"]


class RosterSheetReq(BaseModel):
    sheet_name: str


class RosterTextReq(BaseModel):
    raw_text: str


class ManualLinkReq(BaseModel):
    scope: Literal["dues", "mc"]
    tx_id: int
    member: str
    amount: int


class IgnoreReq(BaseModel):
    scope: Literal["dues", "mc"]
    tx_ids: list[int]


class UndoWorkReq(BaseModel):
    scope: Literal["dues", "mc"]
    tx_id: int


class DuesReconcileReq(BaseModel):
    round_name: str = "연주회비 정산"
    target_amount: int = 50000
    surcharge_amount: int = 0
    tolerance: int = 0
    start_date: str = ""
    end_date: str = ""
    exclude_keywords: list[str] = list(DEFAULT_EXCLUDE_KEYWORDS)
    auto_hide_non_roster_excluded: bool = True


class ReminderReq(BaseModel):
    round_name: str
    target_amount: int
    unpaid_members: list[str]
    deadline_note: str = ""
    surcharge_note: str = ""
    account_note: str = ""


class McReconcileReq(BaseModel):
    sheet_name: str | None = None
    amount_col_name: str | None = None
    tolerance: int = 500
    start_date: str = ""
    end_date: str = ""


class DuesRoundRule(BaseModel):
    label: str
    amount: int = 0
    surcharge: int = 0


class LedgerReq(BaseModel):
    start_date: str = ""
    end_date: str = ""
    memo_prefix: str = ""
    dues_rounds: list[DuesRoundRule] | None = None


class SearchReq(BaseModel):
    query: str = ""
    amount: int = 0
    direction: Literal["all", "deposit", "withdrawal"] = "all"


# ----------------------------------------------------------------------
# State & File Management Routes
# ----------------------------------------------------------------------
@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/state")
def get_state() -> dict[str, Any]:
    return _build_state_payload()


@app.post("/api/mode")
def set_mode(req: ModeReq) -> dict[str, Any]:
    STATE.data_mode = req.mode
    return _build_state_payload()


@app.post("/api/roster/mode")
def set_roster_mode(req: RosterModeReq) -> dict[str, Any]:
    STATE.roster_input_mode = req.mode
    return _build_state_payload()


@app.post("/api/roster/sheet")
def set_roster_sheet(req: RosterSheetReq) -> dict[str, Any]:
    STATE.roster_sheet = req.sheet_name
    return _build_state_payload()


@app.post("/api/roster/text")
def set_roster_text(req: RosterTextReq) -> dict[str, Any]:
    STATE.roster_input_mode = "text"
    STATE.roster_text_raw = req.raw_text
    return _build_state_payload()


@app.post("/api/upload/bank")
async def upload_bank(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    fname = file.filename or "bank.xlsx"
    try:
        parse_woori_bank_excel(raw, filename=fname)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"거래내역 파일을 읽지 못했습니다: {exc}") from exc
    save_uploaded_slot("bank", fname, raw)
    STATE.data_mode = "real"
    return _build_state_payload()


@app.delete("/api/upload/bank")
def remove_bank() -> dict[str, Any]:
    delete_slot("bank")
    return _build_state_payload()


@app.post("/api/upload/roster")
async def upload_roster(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    fname = file.filename or "roster.xlsx"
    try:
        sheets = list_excel_sheets(raw)
        parse_roster_excel(raw, sheet_name=sheets[0] if sheets else None)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"명단 파일을 읽지 못했습니다: {exc}") from exc
    save_uploaded_slot("roster", fname, raw)
    STATE.roster_input_mode = "excel"
    STATE.roster_sheet = sheets[0] if sheets else None
    STATE.data_mode = "real"
    return _build_state_payload()


@app.delete("/api/upload/roster")
def remove_roster() -> dict[str, Any]:
    delete_slot("roster")
    STATE.roster_sheet = None
    STATE.roster_text_raw = ""
    return _build_state_payload()


@app.post("/api/upload/music-camp")
async def upload_music_camp(file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read()
    fname = file.filename or "music_camp.xlsx"
    try:
        sheets = list_excel_sheets(raw)
        first_sheet = sheets[0] if sheets else None
        targets, _, chosen_col = parse_personalized_roster_excel(raw, sheet_name=first_sheet)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"차등 정산표를 읽지 못했습니다: {exc}") from exc
    save_uploaded_slot("music_camp", fname, raw)
    STATE.mc_sheet = first_sheet
    STATE.mc_amount_col = chosen_col
    STATE.mc_amounts_cache = list(set(targets.values()))
    return _build_state_payload()


@app.delete("/api/upload/music-camp")
def remove_music_camp() -> dict[str, Any]:
    delete_slot("music_camp")
    STATE.mc_sheet = None
    STATE.mc_amount_col = None
    STATE.mc_amounts_cache = []
    return _build_state_payload()


# ----------------------------------------------------------------------
# Work State Persistence Routes
# ----------------------------------------------------------------------
@app.post("/api/work-state/manual-link")
def add_manual_link(req: ManualLinkReq) -> dict[str, Any]:
    if req.scope == "dues":
        STATE.manual_links[req.tx_id] = (req.member, int(req.amount))
        STATE.ignored_tx_ids.discard(req.tx_id)
    else:
        STATE.mc_manual_links[req.tx_id] = (req.member, int(req.amount))
        STATE.mc_ignored_tx_ids.discard(req.tx_id)
    STATE.save_persisted_work()
    return _build_state_payload()


@app.post("/api/work-state/ignore")
def ignore_transactions(req: IgnoreReq) -> dict[str, Any]:
    if req.scope == "dues":
        for tid in req.tx_ids:
            STATE.ignored_tx_ids.add(int(tid))
            STATE.manual_links.pop(int(tid), None)
    else:
        for tid in req.tx_ids:
            STATE.mc_ignored_tx_ids.add(int(tid))
            STATE.mc_manual_links.pop(int(tid), None)
    STATE.save_persisted_work()
    return _build_state_payload()


@app.post("/api/work-state/undo")
def undo_work_item(req: UndoWorkReq) -> dict[str, Any]:
    if req.scope == "dues":
        STATE.manual_links.pop(req.tx_id, None)
        STATE.ignored_tx_ids.discard(req.tx_id)
    else:
        STATE.mc_manual_links.pop(req.tx_id, None)
        STATE.mc_ignored_tx_ids.discard(req.tx_id)
    STATE.save_persisted_work()
    return _build_state_payload()


@app.post("/api/work-state/reset")
def reset_work_state() -> dict[str, Any]:
    STATE.manual_links = {}
    STATE.ignored_tx_ids = set()
    STATE.mc_manual_links = {}
    STATE.mc_ignored_tx_ids = set()
    STATE.save_persisted_work()
    return _build_state_payload()


@app.post("/api/cache/clear-all")
def wipe_all_cache() -> dict[str, Any]:
    clear_all_cache()
    STATE.manual_links = {}
    STATE.ignored_tx_ids = set()
    STATE.mc_manual_links = {}
    STATE.mc_ignored_tx_ids = set()
    STATE.roster_sheet = None
    STATE.roster_text_raw = ""
    STATE.mc_sheet = None
    STATE.mc_amount_col = None
    STATE.mc_amounts_cache = []
    return _build_state_payload()


# ----------------------------------------------------------------------
# Tab 1: Dues Reconciliation
# ----------------------------------------------------------------------
def _run_dues(req: DuesReconcileReq):
    bank_df, bank_meta, _ = _get_active_bank()
    if bank_df is None:
        raise HTTPException(status_code=400, detail="거래내역 엑셀을 먼저 불러와 주세요.")
    roster, _, _ = _get_active_roster()
    if not roster:
        raise HTTPException(status_code=400, detail="단원 명단을 먼저 불러오거나 입력해 주세요.")

    start_date = req.start_date or bank_meta.get("min_date", "")
    end_date = req.end_date or bank_meta.get("max_date", "")
    cfg = MatchConfig(
        round_name=req.round_name,
        target_amount=int(req.target_amount),
        surcharge_amount=int(req.surcharge_amount),
        tolerance=int(req.tolerance),
        start_date=start_date,
        end_date=end_date,
        exclude_keywords=tuple(k.strip() for k in req.exclude_keywords if k.strip()),
        auto_hide_non_roster_excluded=req.auto_hide_non_roster_excluded,
        manual_links=dict(STATE.manual_links),
        ignored_tx_ids=set(STATE.ignored_tx_ids),
    )
    res = reconcile_payments(bank_df, roster, cfg)
    clusters = detect_deposit_clusters(bank_df, int(req.target_amount), int(req.surcharge_amount))
    clusters_json = [
        {
            "start": cl["start"].strftime("%Y-%m-%d"),
            "end": cl["end"].strftime("%Y-%m-%d"),
            "count": int(cl["count"]),
            "label": str(cl["label"]),
        }
        for cl in clusters
    ]
    return res, clusters_json, roster


@app.post("/api/dues/reconcile")
def reconcile_dues(req: DuesReconcileReq) -> dict[str, Any]:
    res, clusters, roster = _run_dues(req)
    return {
        "summary": res.summary,
        "clusters": clusters,
        "member_status": _df_to_records(res.member_status_df),
        "matched_tx": _df_to_records(res.matched_tx_df),
        "review_tx": _df_to_records(res.review_tx_df),
        "unpaid_members": res.unpaid_members,
        "roster": roster,
    }


@app.post("/api/dues/reminder")
def build_reminder(req: ReminderReq) -> dict[str, str]:
    msg = generate_reminder_message(
        round_name=req.round_name,
        target_amount=int(req.target_amount),
        unpaid_members=req.unpaid_members,
        deadline_note=req.deadline_note,
        surcharge_note=req.surcharge_note,
        account_note=req.account_note,
    )
    return {"message": msg}


@app.post("/api/dues/export")
def export_dues(req: DuesReconcileReq) -> Response:
    res, _, _ = _run_dues(req)
    xlsx = export_reconciliation_excel(
        round_name=req.round_name,
        member_status_df=res.member_status_df,
        matched_tx_df=res.matched_tx_df,
        review_tx_df=res.review_tx_df,
    )
    return _xlsx_response(xlsx, f"{req.round_name}_정산결과.xlsx")


# ----------------------------------------------------------------------
# Tab 2: Music Camp Personalized Settlement
# ----------------------------------------------------------------------
def _run_mc(req: McReconcileReq):
    bank_df, bank_meta, _ = _get_active_bank()
    if bank_df is None:
        raise HTTPException(status_code=400, detail="거래내역 엑셀을 먼저 불러와 주세요.")
    cached_mc = load_slot("music_camp")
    if cached_mc is None:
        raise HTTPException(status_code=400, detail="차등 정산표 엑셀을 먼저 올려주세요.")

    raw_mc, fname_mc = cached_mc
    sheets = list_excel_sheets(raw_mc)
    sheet = req.sheet_name if req.sheet_name in sheets else (STATE.mc_sheet if STATE.mc_sheet in sheets else sheets[0])
    STATE.mc_sheet = sheet

    _, col_cands, default_col = parse_personalized_roster_excel(raw_mc, sheet_name=sheet)
    chosen_col = req.amount_col_name if req.amount_col_name in col_cands else default_col
    STATE.mc_amount_col = chosen_col

    targets, col_cands, chosen_col = parse_personalized_roster_excel(
        raw_mc, sheet_name=sheet, amount_col_name=chosen_col
    )
    STATE.mc_amounts_cache = list(set(targets.values()))

    start_date = req.start_date or bank_meta.get("min_date", "")
    end_date = req.end_date or bank_meta.get("max_date", "")
    res = reconcile_personalized_payments(
        bank_df=bank_df,
        member_targets=targets,
        round_name="뮤직캠프 정산",
        start_date=start_date,
        end_date=end_date,
        tolerance=int(req.tolerance),
        manual_links=dict(STATE.mc_manual_links),
        ignored_tx_ids=set(STATE.mc_ignored_tx_ids),
    )
    return res, targets, sheets, sheet, col_cands, chosen_col, fname_mc


@app.post("/api/music-camp/reconcile")
def reconcile_mc(req: McReconcileReq) -> dict[str, Any]:
    res, targets, sheets, sheet, col_cands, chosen_col, fname_mc = _run_mc(req)
    return {
        "filename": fname_mc,
        "sheets": sheets,
        "selected_sheet": sheet,
        "amount_cols": col_cands,
        "chosen_col": chosen_col,
        "member_targets": {k: int(v) for k, v in targets.items()},
        "summary": res.summary,
        "member_status": _df_to_records(res.member_status_df),
        "matched_tx": _df_to_records(res.matched_tx_df),
        "review_tx": _df_to_records(res.review_tx_df),
        "unpaid_members": res.unpaid_members,
    }


@app.post("/api/music-camp/export")
def export_mc(req: McReconcileReq) -> Response:
    res, *_ = _run_mc(req)
    xlsx = export_reconciliation_excel(
        round_name="뮤직캠프_정산",
        member_status_df=res.member_status_df,
        matched_tx_df=res.matched_tx_df,
        review_tx_df=res.review_tx_df,
    )
    return _xlsx_response(xlsx, "뮤직캠프_정산결과.xlsx")


# ----------------------------------------------------------------------
# Tab 3: Income & Expense Ledger Settlement
# ----------------------------------------------------------------------
def _run_ledger(req: LedgerReq):
    bank_df, bank_meta, _ = _get_active_bank()
    if bank_df is None:
        raise HTTPException(status_code=400, detail="거래내역 엑셀을 먼저 불러와 주세요.")
    roster, _, _ = _get_active_roster()
    _get_mc_info()  # refresh mc_amounts_cache if music camp uploaded

    start_date = req.start_date or bank_meta.get("min_date", "")
    end_date = req.end_date or bank_meta.get("max_date", "")
    exp_detail, exp_sum = build_expense_ledger(
        bank_df,
        start_date=start_date,
        end_date=end_date,
        memo_prefix=req.memo_prefix,
    )
    inc_detail, inc_sum = build_income_summary(
        bank_df,
        start_date=start_date,
        end_date=end_date,
        roster=roster if roster else None,
        music_camp_amounts=STATE.mc_amounts_cache or None,
        dues_rounds=[r.model_dump() for r in req.dues_rounds] if req.dues_rounds is not None else None,
    )
    return exp_detail, exp_sum, inc_detail, inc_sum, start_date, end_date


@app.post("/api/ledger/summary")
def ledger_summary(req: LedgerReq) -> dict[str, Any]:
    exp_detail, exp_sum, inc_detail, inc_sum, start_date, end_date = _run_ledger(req)
    tot_inc = int(inc_sum["합계금액"].sum()) if not inc_sum.empty else 0
    tot_exp = int(exp_sum["합계금액"].sum()) if not exp_sum.empty else 0
    donor_df = inc_detail[inc_detail["카테고리"].str.contains("후원", na=False)] if not inc_detail.empty else pd.DataFrame()
    unlabeled_cnt = int((donor_df["카테고리"] == "후원금 (미표기 추정)").sum()) if not donor_df.empty else 0
    donor_total = int(donor_df["입금액"].sum()) if not donor_df.empty else 0

    return {
        "start_date": start_date,
        "end_date": end_date,
        "totals": {
            "total_income": tot_inc,
            "total_expense": tot_exp,
            "net_diff": tot_inc - tot_exp,
            "income_count": int(len(inc_detail)),
            "expense_count": int(len(exp_detail)),
            "donor_count": int(len(donor_df)),
            "donor_total": donor_total,
            "donor_unlabeled_count": unlabeled_cnt,
        },
        "expense_summary": _df_to_records(exp_sum),
        "expense_detail": _df_to_records(exp_detail),
        "income_summary": _df_to_records(inc_sum),
        "income_detail": _df_to_records(inc_detail),
        "donors": _df_to_records(donor_df),
    }


@app.post("/api/ledger/export")
def export_ledger(req: LedgerReq) -> Response:
    exp_detail, exp_sum, inc_detail, inc_sum, start_date, end_date = _run_ledger(req)
    xlsx = export_settlement_excel(exp_detail, exp_sum, inc_detail, inc_sum)
    return _xlsx_response(xlsx, f"SKKUO_결산집계_{start_date}_{end_date}.xlsx")


# ----------------------------------------------------------------------
# Tab 4: Raw Transactions Search
# ----------------------------------------------------------------------
@app.post("/api/transactions/search")
def search_transactions(req: SearchReq) -> dict[str, Any]:
    bank_df, _, _ = _get_active_bank()
    if bank_df is None:
        raise HTTPException(status_code=400, detail="거래내역 엑셀을 먼저 불러와 주세요.")

    filtered = bank_df.copy()
    q = req.query.strip()
    if q:
        mask = filtered["depositor"].str.contains(q, na=False, regex=False) | filtered["memo"].str.contains(
            q, na=False, regex=False
        )
        filtered = filtered[mask]
    if req.amount > 0:
        filtered = filtered[(filtered["deposit"] == req.amount) | (filtered["withdrawal"] == req.amount)]
    if req.direction == "deposit":
        filtered = filtered[filtered["deposit"] > 0]
    elif req.direction == "withdrawal":
        filtered = filtered[filtered["withdrawal"] > 0]

    out_df = filtered[["tx_id", "date_str", "type", "depositor", "withdrawal", "deposit", "balance", "memo"]].copy()
    return {
        "count": int(len(out_df)),
        "total_deposit": int(filtered["deposit"].sum()),
        "total_withdrawal": int(filtered["withdrawal"].sum()),
        "rows": _df_to_records(out_df),
    }


# ----------------------------------------------------------------------
# Frontend SPA Static Serving (web/dist)
# ----------------------------------------------------------------------
if (WEB_DIST_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(WEB_DIST_DIR / "assets")), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str) -> Response:
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    if full_path:
        candidate = (WEB_DIST_DIR / full_path).resolve()
        if candidate.is_file() and WEB_DIST_DIR.resolve() in candidate.parents:
            return FileResponse(str(candidate))
    index_file = WEB_DIST_DIR / "index.html"
    if not index_file.exists():
        return Response(
            content=(
                "<html><body style='font-family:sans-serif;padding:2rem'>"
                "<h2>SKKUO Ledger 프론트엔드 빌드가 필요합니다.</h2>"
                "<p><code>cd web && npm run build</code> 실행 후 새로고침하세요.</p>"
                "</body></html>"
            ),
            media_type="text/html",
        )
    target = WEB_DIST_DIR / full_path
    if full_path and target.exists() and target.is_file():
        return FileResponse(target)
    return FileResponse(index_file)
