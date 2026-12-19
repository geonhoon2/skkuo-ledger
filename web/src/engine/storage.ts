import type { ManualLinkEntry } from './matcher';

export type SlotKey = 'bank' | 'roster' | 'music_camp';

export interface StoredFileSlot {
  slot: SlotKey;
  filename: string;
  bytes: ArrayBuffer;
  savedAt: number;
}

export interface PersistedMetaState {
  data_mode: 'real' | 'sample';
  roster_input_mode: 'excel' | 'text';
  roster_sheet: string | null;
  roster_text_raw: string;
  mc_sheet: string | null;
  mc_amount_col: string | null;
  // 레거시 전역 필드 (하위 호환용)
  manual_links: Record<number, ManualLinkEntry>;
  ignored_tx_ids: number[];
  // 거래 고유 지문(tx_key) 기반 영구 보존 + 차수별 완전 분리
  manual_links_by_round: Record<string, Record<string, ManualLinkEntry>>;
  ignored_tx_by_round: Record<string, string[]>;
  mc_manual_links: Record<string, ManualLinkEntry>;
  mc_ignored_tx_keys: string[];
  mc_ignored_tx_ids: number[];
  dues_member_overrides: Record<string, 'paid' | 'unpaid'>;
  mc_member_overrides: Record<string, 'paid' | 'unpaid'>;
  expense_cat_overrides: Record<string, string>;
  income_cat_overrides: Record<string, string>;
  roster_added: string[];
  roster_removed: string[];
  roster_added_by_round: Record<string, string[]>;
  roster_removed_by_round: Record<string, string[]>;
  roster_snapshot_by_round: Record<string, string[]>;
  settled_tx_by_round: Record<string, string[]>;
}

const DB_NAME = 'skkuo_ledger_local_db';
const DB_VERSION = 1;
const STORE_NAME = 'file_slots';
const META_KEY = 'skkuo_ledger_state_v2';

export function defaultPersistedMeta(): PersistedMetaState {
  return {
    data_mode: 'real',
    roster_input_mode: 'excel',
    roster_sheet: null,
    roster_text_raw: '',
    mc_sheet: null,
    mc_amount_col: null,
    manual_links: {},
    ignored_tx_ids: [],
    manual_links_by_round: {},
    ignored_tx_by_round: {},
    mc_manual_links: {},
    mc_ignored_tx_keys: [],
    mc_ignored_tx_ids: [],
    dues_member_overrides: {},
    mc_member_overrides: {},
    expense_cat_overrides: {},
    income_cat_overrides: {},
    roster_added: [],
    roster_removed: [],
    roster_added_by_round: {},
    roster_removed_by_round: {},
    roster_snapshot_by_round: {},
    settled_tx_by_round: {},
  };
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveFileSlot(slot: SlotKey, filename: string, bytes: Uint8Array): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const record: StoredFileSlot = {
    slot,
    filename,
    bytes: copy.buffer,
    savedAt: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadFileSlot(slot: SlotKey): Promise<{ filename: string; bytes: Uint8Array } | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(slot);
    req.onsuccess = () => {
      const rec = req.result as StoredFileSlot | undefined;
      if (!rec || !rec.bytes) {
        resolve(null);
      } else {
        resolve({ filename: rec.filename, bytes: new Uint8Array(rec.bytes) });
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteFileSlot(slot: SlotKey): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(slot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function safeRecord<T>(val: unknown): Record<string, T> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
  return val as Record<string, T>;
}

function safeArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

export function loadPersistedMeta(): PersistedMetaState {
  const base = defaultPersistedMeta();
  if (typeof localStorage === 'undefined') return base;
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<PersistedMetaState>;
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      ...base,
      ...parsed,
      manual_links: safeRecord(parsed.manual_links) as Record<number, ManualLinkEntry>,
      ignored_tx_ids: safeArray(parsed.ignored_tx_ids),
      manual_links_by_round: safeRecord(parsed.manual_links_by_round),
      ignored_tx_by_round: safeRecord(parsed.ignored_tx_by_round),
      mc_manual_links: safeRecord(parsed.mc_manual_links),
      mc_ignored_tx_keys: safeArray(parsed.mc_ignored_tx_keys),
      mc_ignored_tx_ids: safeArray(parsed.mc_ignored_tx_ids),
      dues_member_overrides: safeRecord(parsed.dues_member_overrides),
      mc_member_overrides: safeRecord(parsed.mc_member_overrides),
      expense_cat_overrides: safeRecord(parsed.expense_cat_overrides),
      income_cat_overrides: safeRecord(parsed.income_cat_overrides),
      roster_added: safeArray(parsed.roster_added),
      roster_removed: safeArray(parsed.roster_removed),
      roster_added_by_round: safeRecord(parsed.roster_added_by_round),
      roster_removed_by_round: safeRecord(parsed.roster_removed_by_round),
      roster_snapshot_by_round: safeRecord(parsed.roster_snapshot_by_round),
      settled_tx_by_round: safeRecord(parsed.settled_tx_by_round),
    };
  } catch {
    return base;
  }
}

export function savePersistedMeta(meta: PersistedMetaState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {
    // ignore storage quota errors
  }
}

export async function clearAllBrowserCache(): Promise<void> {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(META_KEY);
      localStorage.removeItem('skkuo_ledger_dues_rounds');
    } catch {
      // ignore
    }
  }
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
