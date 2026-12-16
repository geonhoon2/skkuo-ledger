"""
storage.py - 로컬 전용 파일·작업상태 캐시 (.local_cache/)

새로고침(F5)이나 브라우저 재접속 시에도 마지막으로 올린 거래내역·단원 명단·뮤캠 정산표와
수동 반영/제외 기록을 자동 복원하며, 원터치 버튼으로 디스크에서 즉시 완전 삭제한다.
(.local_cache/는 .gitignore에 등록되어 Git에 절대 올라가지 않는다.)
"""

from __future__ import annotations

import json
from pathlib import Path
import shutil

CACHE_DIR = Path(__file__).parent / ".local_cache"
META_FILE = CACHE_DIR / "cache_meta.json"
STATE_FILE = CACHE_DIR / "work_state.json"

SLOT_PREFIX = {
    "bank": "cached_bank",
    "roster": "cached_roster",
    "music_camp": "cached_music_camp",
}


def _ensure_dir() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)


def _read_meta() -> dict[str, dict[str, str]]:
    if not META_FILE.exists():
        return {}
    try:
        return json.loads(META_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _write_meta(meta: dict[str, dict[str, str]]) -> None:
    _ensure_dir()
    META_FILE.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def save_uploaded_slot(slot: str, filename: str, raw_bytes: bytes) -> Path:
    """업로드된 파일 바이트를 로컬 캐시 슬롯에 저장."""
    _ensure_dir()
    # 같은 슬롯의 이전 확장자 파일이 있으면 정리
    delete_slot(slot)
    ext = Path(filename).suffix.lower() or ".xlsx"
    target = CACHE_DIR / f"{SLOT_PREFIX[slot]}{ext}"
    target.write_bytes(raw_bytes)
    meta = _read_meta()
    meta[slot] = {"filename": filename, "stored_as": target.name}
    _write_meta(meta)
    return target


def load_slot(slot: str) -> tuple[bytes, str] | None:
    """캐시된 슬롯이 있으면 (raw_bytes, original_filename) 반환, 없으면 None."""
    meta = _read_meta()
    info = meta.get(slot)
    if not info:
        return None
    path = CACHE_DIR / info["stored_as"]
    if not path.exists():
        return None
    return path.read_bytes(), info["filename"]


def delete_slot(slot: str) -> None:
    """특정 슬롯의 캐시 파일만 즉시 삭제."""
    meta = _read_meta()
    info = meta.pop(slot, None)
    if info:
        path = CACHE_DIR / info["stored_as"]
        if path.exists():
            path.unlink()
    # 혹시 남아있는 동일 접두사 파일도 정리
    if CACHE_DIR.exists():
        for p in CACHE_DIR.glob(f"{SLOT_PREFIX[slot]}.*"):
            p.unlink(missing_ok=True)
    if META_FILE.exists() or meta:
        _write_meta(meta)


def clear_all_cache() -> None:
    """로컬 캐시 폴더의 모든 파일과 수동 작업 기록을 즉시 완전 삭제."""
    if CACHE_DIR.exists():
        shutil.rmtree(CACHE_DIR, ignore_errors=True)


def save_work_state(
    manual_links: dict[int, object],
    ignored_tx_ids: set[int],
    mc_manual_links: dict[int, object],
    mc_ignored_tx_ids: set[int],
) -> None:
    """수동 완납 반영 / 회비 제외 기록을 로컬 JSON에 저장."""
    _ensure_dir()

    def _ser_links(d: dict[int, object]) -> dict[str, list | str]:
        out: dict[str, list | str] = {}
        for k, v in d.items():
            out[str(k)] = list(v) if isinstance(v, tuple) else str(v)
        return out

    payload = {
        "manual_links": _ser_links(manual_links),
        "ignored_tx_ids": sorted(int(x) for x in ignored_tx_ids),
        "mc_manual_links": _ser_links(mc_manual_links),
        "mc_ignored_tx_ids": sorted(int(x) for x in mc_ignored_tx_ids),
    }
    STATE_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def load_work_state() -> tuple[dict[int, object], set[int], dict[int, object], set[int]]:
    """저장된 수동 작업 기록 복원."""
    if not STATE_FILE.exists():
        return {}, set(), {}, set()
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))

        def _deser_links(raw: dict) -> dict[int, object]:
            out: dict[int, object] = {}
            for k, v in raw.items():
                out[int(k)] = (str(v[0]), int(v[1])) if isinstance(v, list) and len(v) == 2 else str(v)
            return out

        return (
            _deser_links(data.get("manual_links", {})),
            {int(x) for x in data.get("ignored_tx_ids", [])},
            _deser_links(data.get("mc_manual_links", {})),
            {int(x) for x in data.get("mc_ignored_tx_ids", [])},
        )
    except Exception:
        return {}, set(), {}, set()
