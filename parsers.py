"""
parsers.py - 우리은행 기업뱅킹(우리WON기업) 거래내역 및 SKKUO 단원 명단 파서

핵심 문제 해결:
1. 우리은행 기업뱅킹 엑셀(.xlsx) 원본의 xl/styles.xml에 표준 aRGB 규격에 어긋나는
   색상 코드가 포함되어 openpyxl/pandas가 ValueError를 발생시키는 문제를
   메모리 상에서 XML 색상 속성을 정규화하여 해결.
2. 상단 메타정보(1~3행)와 하단 합계행('총 N건')을 자동 제거하고 정형 DataFrame으로 변환.
3. SKKUO 기존 2단 명단 엑셀(A:B, C:D) 및 일반 1단 명단·텍스트 붙여넣기를 모두 지원.
"""

from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path
from typing import BinaryIO, Union

import openpyxl
import pandas as pd

FileInput = Union[str, Path, bytes, BinaryIO]

# 우리은행 거래내역 표준 헤더 키워드
REQUIRED_BANK_COLUMNS = ("거래일시", "기재내용", "지급(원)", "입금(원)")

# 명단에서 실제 단원이 아닌 상태/헤더 텍스트
IGNORED_ROSTER_TOKENS = {"이름", "성명", "단원명", "하차", "미참여", "합계", "총원", "비고", "none", "nan", ""}


def _normalize_rgb(match: re.Match[str]) -> str:
    """xl/styles.xml 내 비표준 rgb 속성을 openpyxl이 읽을 수 있는 8자리 aRGB로 보정."""
    val = match.group(1).strip().lstrip("#").upper()
    if re.fullmatch(r"[0-9A-F]{8}", val):
        return f'rgb="{val}"'
    if re.fullmatch(r"[0-9A-F]{6}", val):
        return f'rgb="FF{val}"'
    return 'rgb="FF000000"'


def _read_raw_bytes(source: FileInput) -> bytes:
    if isinstance(source, (str, Path)):
        return Path(source).read_bytes()
    if isinstance(source, bytes):
        return source
    pos = source.tell() if hasattr(source, "tell") else None
    data = source.read()
    if pos is not None and hasattr(source, "seek"):
        source.seek(pos)
    return data


def load_xlsx_safe(source: FileInput) -> openpyxl.Workbook:
    """스타일시트 XML 오류가 있는 은행 엑셀 파일도 안전하게 여는 로더."""
    raw = _read_raw_bytes(source)
    try:
        return openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
    except ValueError as exc:
        msg = str(exc).lower()
        if "stylesheet" not in msg and "argb" not in msg and "color" not in msg:
            raise
        sanitized = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(raw), "r") as zin, zipfile.ZipFile(sanitized, "w") as zout:
            for item in zin.infolist():
                payload = zin.read(item.filename)
                if item.filename == "xl/styles.xml":
                    text = payload.decode("utf-8", errors="ignore")
                    text = re.sub(r'rgb="([^"]*)"', _normalize_rgb, text)
                    payload = text.encode("utf-8")
                zout.writestr(item, payload)
        sanitized.seek(0)
        return openpyxl.load_workbook(sanitized, data_only=True)


def parse_amount(value: object) -> int:
    """'54,800', '54800원', 54800.0 등 다양한 금액 표현을 정수(원)로 변환."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return 0
    cleaned = str(value).replace(",", "").replace("원", "").strip()
    if not cleaned:
        return 0
    try:
        return int(round(float(cleaned)))
    except ValueError:
        return 0


def parse_woori_bank_excel(source: FileInput, filename: str = "") -> tuple[pd.DataFrame, dict[str, str]]:
    """
    우리은행 기업뱅킹 거래내역 엑셀(.xlsx/.xls/.csv)을 정형 DataFrame으로 파싱.

    Returns:
        df: 컬럼 ['no', 'dt', 'date_str', 'type', 'depositor', 'withdrawal', 'deposit', 'balance', 'branch', 'memo']
        meta: 계좌 메타정보 dict (조회기간 등, 개인정보 노출 방지를 위해 계좌번호는 마스킹)
    """
    ext = Path(filename).suffix.lower() if filename else (
        Path(source).suffix.lower() if isinstance(source, (str, Path)) else ".xlsx"
    )

    if ext == ".csv":
        raw = _read_raw_bytes(source)
        for enc in ("utf-8-sig", "cp949", "euc-kr"):
            try:
                raw_df = pd.read_csv(io.BytesIO(raw), header=None, encoding=enc)
                rows = [tuple(r) for r in raw_df.itertuples(index=False, name=None)]
                break
            except UnicodeDecodeError:
                continue
        else:
            raise ValueError("CSV 인코딩을 인식하지 못했습니다 (UTF-8 또는 CP949 필요).")
    elif ext == ".xls":
        raw = _read_raw_bytes(source)
        raw_df = pd.read_excel(io.BytesIO(raw), header=None, engine="xlrd")
        rows = [tuple(r) for r in raw_df.itertuples(index=False, name=None)]
    else:
        wb = load_xlsx_safe(source)
        ws = wb.active
        rows = list(ws.iter_rows(values_only=True))

    # 1) 헤더 행 자동 탐색 (상위 20행 이내)
    header_idx = None
    for idx, row in enumerate(rows[:20]):
        cells = [str(c).strip() if c is not None else "" for c in row]
        if all(req in cells for req in REQUIRED_BANK_COLUMNS):
            header_idx = idx
            break
    if header_idx is None:
        raise ValueError(
            "우리은행 거래내역 헤더('거래일시', '기재내용', '지급(원)', '입금(원)')를 찾을 수 없습니다."
        )

    # 2) 상단 메타정보 추출 (계좌번호는 마스킹)
    meta: dict[str, str] = {}
    for row in rows[:header_idx]:
        line = " ".join(str(c).strip() for c in row if c is not None and str(c).strip())
        if "조회기간" in line:
            m = re.search(r"조회기간\s*:\s*([0-9.~\-]+)", line)
            if m:
                meta["period"] = m.group(1)
        if "예금주" in line:
            m = re.search(r"예금주\s*:\s*(.+)$", line)
            if m:
                meta["holder"] = m.group(1).strip()

    headers = [str(c).strip() if c is not None else f"col_{i}" for i, c in enumerate(rows[header_idx])]
    col_map = {name: i for i, name in enumerate(headers)}

    def _get(row: tuple, col_name: str, default: object = "") -> object:
        i = col_map.get(col_name)
        if i is None or i >= len(row):
            return default
        val = row[i]
        return default if val is None or (isinstance(val, float) and pd.isna(val)) else val

    # 3) 거래 행 파싱 (하단 '총 N건' 합계행 및 빈 행 자동 제외)
    records = []
    for row in rows[header_idx + 1 :]:
        if not row:
            continue
        no_raw = str(_get(row, "No.", "")).strip()
        dt_raw = str(_get(row, "거래일시", "")).strip()
        if "총" in dt_raw and "건" in dt_raw:
            continue
        if no_raw and not re.fullmatch(r"\d+(\.0+)?", no_raw):
            continue
        if not dt_raw:
            continue

        dt = pd.to_datetime(dt_raw, format="%Y.%m.%d %H:%M:%S", errors="coerce")
        if pd.isna(dt):
            dt = pd.to_datetime(dt_raw, errors="coerce")
        if pd.isna(dt):
            continue

        records.append(
            {
                "no": int(float(no_raw)) if no_raw else len(records) + 1,
                "dt": dt,
                "date_str": dt.strftime("%Y-%m-%d %H:%M:%S"),
                "type": str(_get(row, "적요", "")).strip(),
                "depositor": str(_get(row, "기재내용", "")).strip(),
                "withdrawal": parse_amount(_get(row, "지급(원)", 0)),
                "deposit": parse_amount(_get(row, "입금(원)", 0)),
                "balance": parse_amount(_get(row, "거래후 잔액(원)", 0)),
                "branch": str(_get(row, "취급점", "")).strip(),
                "memo": str(_get(row, "메모", "")).strip(),
            }
        )

    df = pd.DataFrame(records)
    if df.empty:
        raise ValueError("파싱된 유효 거래내역이 0건입니다. 파일 형식을 확인해 주세요.")

    df = df.sort_values("dt", ascending=True).reset_index(drop=True)
    df["tx_id"] = df.index + 1
    meta["count"] = str(len(df))
    meta["min_date"] = df["dt"].min().strftime("%Y-%m-%d")
    meta["max_date"] = df["dt"].max().strftime("%Y-%m-%d")
    return df, meta


def list_excel_sheets(source: FileInput) -> list[str]:
    wb = load_xlsx_safe(source)
    return list(wb.sheetnames)


def parse_roster_excel(source: FileInput, sheet_name: str | None = None) -> tuple[list[str], list[str]]:
    """
    단원 명단 엑셀 파싱.
    - SKKUO 기존 2단 레이아웃(A열 이름 + C열 이름)과 일반 1단 레이아웃(A열 이름)을 자동 감지.
    - '하차' 및 빈 셀은 자동으로 제외하고, 제외된 항목 수도 별도로 반환.

    Returns:
        (active_members, excluded_entries)
    """
    wb = load_xlsx_safe(source)
    ws = wb[sheet_name] if sheet_name and sheet_name in wb.sheetnames else wb.active

    # 1행 헤더 확인: C1에 '이름'이 있거나 D1에 '회비'/'차(' 등이 있으면 2단 레이아웃으로 판별
    row1 = [str(ws.cell(1, c).value or "").strip() for c in range(1, 6)]
    is_two_col = (
        row1[2] in ("이름", "성명", "단원명")
        or ("차(" in row1[3])
        or ("회비" in row1[3])
        or (ws.cell(2, 3).value is not None and _looks_like_korean_name(str(ws.cell(2, 3).value)))
    )
    name_cols = (1, 3) if is_two_col else (1,)

    # 시작 행 결정 (1행이 헤더면 2행부터)
    start_row = 2 if row1[0] in ("이름", "성명", "단원명") or "회비" in row1[1] else 1

    members: list[str] = []
    excluded: list[str] = []
    empty_streak = 0

    for r in range(start_row, ws.max_row + 1):
        vals = [ws.cell(r, c).value for c in name_cols]
        if all(v is None or str(v).strip() == "" for v in vals):
            empty_streak += 1
            if empty_streak >= 10:
                break
            continue
        empty_streak = 0

        for v in vals:
            if v is None:
                continue
            name = str(v).strip()
            if not name:
                continue
            if name.lower() in IGNORED_ROSTER_TOKENS or "하차" in name:
                if name and name not in ("이름", "성명"):
                    excluded.append(name)
                continue
            if name not in members:
                members.append(name)

    return members, excluded


def parse_roster_text(raw_text: str) -> list[str]:
    """줄바꿈/쉼표/공백으로 구분된 단원 이름 텍스트를 리스트로 변환."""
    tokens = re.split(r"[\n,\t]+", raw_text)
    members: list[str] = []
    for tok in tokens:
        name = tok.strip()
        if not name or name.lower() in IGNORED_ROSTER_TOKENS or "하차" in name:
            continue
        if name not in members:
            members.append(name)
    return members


def parse_personalized_roster_excel(
    source: FileInput,
    sheet_name: str | None = None,
    amount_col_name: str | None = None,
) -> tuple[dict[str, int], list[str], str]:
    """
    뮤직캠프 등 개인별 청구 금액이 다른 정산 엑셀 파싱.
    ('이름' 열과 '이번에 내셔야 하는 금액'/'청구금액'/'잔금' 등 금액 열을 자동 탐색)

    Returns:
        (member_targets: {이름: 청구금액}, numeric_col_candidates, chosen_col_name)
    """
    wb = load_xlsx_safe(source)
    ws = wb[sheet_name] if sheet_name and sheet_name in wb.sheetnames else wb.active

    # 헤더 행 탐색 (상위 10행 중 '이름'/'성명'이 포함된 행)
    header_row_idx = 1
    for r in range(1, min(11, ws.max_row + 1)):
        vals = [str(ws.cell(r, c).value or "").strip() for c in range(1, ws.max_column + 1)]
        if any(v in ("이름", "성명", "단원명") for v in vals):
            header_row_idx = r
            break

    headers: dict[int, str] = {}
    name_col = 1
    for c in range(1, ws.max_column + 1):
        v = str(ws.cell(header_row_idx, c).value or "").strip()
        if v:
            headers[c] = v
            if v in ("이름", "성명", "단원명"):
                name_col = c

    # 금액 후보 열 목록
    col_candidates = [h for c, h in headers.items() if c != name_col]
    chosen_col_idx = None
    chosen_col_label = ""

    if amount_col_name and amount_col_name in headers.values():
        for c, h in headers.items():
            if h == amount_col_name:
                chosen_col_idx = c
                chosen_col_label = h
                break

    if chosen_col_idx is None:
        priority_keywords = ("내셔야", "청구", "잔금", "납부금액", "입금액", "총비용", "금액")
        for kw in priority_keywords:
            for c, h in headers.items():
                if c != name_col and kw in h:
                    chosen_col_idx = c
                    chosen_col_label = h
                    break
            if chosen_col_idx is not None:
                break

    if chosen_col_idx is None:
        # 헤더 매칭이 안 되면 마지막 숫자 열 자동 선택
        for c in range(ws.max_column, name_col, -1):
            sample_val = ws.cell(header_row_idx + 1, c).value
            if isinstance(sample_val, (int, float)) and sample_val > 0:
                chosen_col_idx = c
                chosen_col_label = headers.get(c, f"열 {c}")
                break

    if chosen_col_idx is None:
        raise ValueError("개인별 청구 금액 열을 찾지 못했습니다. '이름'과 금액 열이 포함된 시트를 선택해 주세요.")

    member_targets: dict[str, int] = {}
    for r in range(header_row_idx + 1, ws.max_row + 1):
        nm_raw = ws.cell(r, name_col).value
        if nm_raw is None:
            continue
        name = str(nm_raw).strip()
        if not name or name.lower() in IGNORED_ROSTER_TOKENS or "하차" in name:
            continue
        amt = parse_amount(ws.cell(r, chosen_col_idx).value)
        if amt > 0:
            member_targets[name] = amt

    if not member_targets:
        raise ValueError("유효한 (이름, 청구금액) 행을 찾지 못했습니다. 엑셀 수식이 저장된 파일인지 확인해 주세요.")

    return member_targets, col_candidates, chosen_col_label


def _looks_like_korean_name(text: str) -> bool:
    s = text.strip()
    return bool(re.fullmatch(r"[가-힣]{2,4}", s))
