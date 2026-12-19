import {
  buildExpenseLedger,
  buildIncomeSummary,
  type DuesRoundRule,
  exportReconciliationExcel,
  exportSettlementExcel,
} from './engine/ledger';
import {
  DEFAULT_EXCLUDE_KEYWORDS,
  detectDepositClusters,
  generateReminderMessage,
  type ManualLinkEntry,
  reconcilePayments,
  reconcilePersonalizedPayments,
} from './engine/matcher';
import {
  type BankTx,
  listExcelSheets,
  type ParsedBankResult,
  parsePersonalizedRosterExcel,
  parseRosterExcel,
  parseRosterText,
  parseWooriBankExcel,
} from './engine/parsers';
import {
  clearAllBrowserCache,
  defaultPersistedMeta,
  deleteFileSlot,
  loadFileSlot,
  loadPersistedMeta,
  type PersistedMetaState,
  saveFileSlot,
  savePersistedMeta,
} from './engine/storage';
import type {
  AppStatePayload,
  DuesReconcileResponse,
  LedgerResponse,
  McReconcileResponse,
  MusicCampMeta,
  RawTxRow,
  RosterMeta,
  SearchResponse,
  WorkState,
} from './types';

// ----------------------------------------------------------------------
// In-memory runtime state (100% client-side, zero network upload)
// ----------------------------------------------------------------------
interface CachedSlotBytes {
  filename: string;
  bytes: Uint8Array;
}

let initialized = false;
let metaState: PersistedMetaState = defaultPersistedMeta();

let realBankSlot: CachedSlotBytes | null = null;
let realBankParsed: ParsedBankResult | null = null;

// 샘플 체험 모드 전용 작업 상태 (실제 파일 work_state 오염 원천 차단)
let sampleManualLinksByRound: Record<string, Record<string, ManualLinkEntry>> = {};
let sampleIgnoredByRound: Record<string, string[]> = {};
let sampleDuesOverrides: Record<string, 'paid' | 'unpaid'> = {};
let sampleSettledByRound: Record<string, string[]> = {};
let sampleRosterSnapshotByRound: Record<string, string[]> = {};

function findTxKeyById(txId: number): string | null {
  const { parsed } = getActiveBank();
  if (!parsed) return null;
  const hit = parsed.txs.find((t) => t.tx_id === txId);
  return hit ? hit.tx_key : null;
}

function mapKeyLinksToTxIds(
  bankTxs: BankTx[],
  linksByKey?: Record<string, ManualLinkEntry>,
): Record<number, ManualLinkEntry> {
  const out: Record<number, ManualLinkEntry> = {};
  if (!linksByKey) return out;
  const keyToId = new Map<string, number>(bankTxs.map((t) => [t.tx_key, t.tx_id]));
  for (const [k, v] of Object.entries(linksByKey)) {
    const mappedId = keyToId.get(k);
    if (mappedId !== undefined) {
      out[mappedId] = v;
    } else if (/^\d+$/.test(k)) {
      // 레거시 tx_id 키 하위 호환
      out[Number(k)] = v;
    }
  }
  return out;
}

function mapKeysToTxIdSet(bankTxs: BankTx[], keys?: string[]): Set<number> {
  const out = new Set<number>();
  if (!keys || keys.length === 0) return out;
  const keyToId = new Map<string, number>(bankTxs.map((t) => [t.tx_key, t.tx_id]));
  for (const k of keys) {
    const mappedId = keyToId.get(k);
    if (mappedId !== undefined) out.add(mappedId);
  }
  return out;
}

let realRosterSlot: CachedSlotBytes | null = null;
let realMcSlot: CachedSlotBytes | null = null;
let mcAmountsCache: number[] = [];

let sampleBankParsed: ParsedBankResult | null = null;
let sampleRosterParsed: {
  members: string[];
  excluded: string[];
  sheets: string[];
  selectedSheet: string | null;
} | null = null;
let sampleLoaded = false;
let sampleAvailable = true;

function baseUrl(relPath: string): string {
  const base = (import.meta.env.BASE_URL || './').replace(/\/+$/, '');
  return `${base}/${relPath.replace(/^\/+/, '')}`;
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  initialized = true;
  metaState = loadPersistedMeta();

  const [bSlot, rSlot, mSlot] = await Promise.all([
    loadFileSlot('bank').catch(() => null),
    loadFileSlot('roster').catch(() => null),
    loadFileSlot('music_camp').catch(() => null),
  ]);

  if (bSlot) {
    try {
      realBankParsed = await parseWooriBankExcel(bSlot.bytes, bSlot.filename);
      realBankSlot = bSlot;
    } catch {
      realBankSlot = null;
      realBankParsed = null;
    }
  }
  if (rSlot) {
    realRosterSlot = rSlot;
  }
  if (mSlot) {
    realMcSlot = mSlot;
  }

  if (metaState.data_mode === 'sample') {
    await ensureSampleLoaded();
  }
}

async function ensureSampleLoaded(): Promise<void> {
  if (sampleLoaded) return;
  try {
    const [bRes, rRes] = await Promise.all([
      fetch(baseUrl('sample_data/sample_woori_bank.xlsx')),
      fetch(baseUrl('sample_data/sample_roster.xlsx')),
    ]);
    if (!bRes.ok || !rRes.ok) {
      sampleAvailable = false;
      return;
    }
    const [bBuf, rBuf] = await Promise.all([bRes.arrayBuffer(), rRes.arrayBuffer()]);
    const bBytes = new Uint8Array(bBuf);
    const rBytes = new Uint8Array(rBuf);
    sampleBankParsed = await parseWooriBankExcel(bBytes, 'sample_woori_bank.xlsx');
    sampleRosterParsed = await parseRosterExcel(rBytes, null, 'sample_roster.xlsx');
    sampleLoaded = true;
    sampleAvailable = true;
  } catch {
    sampleAvailable = false;
  }
}

function getActiveBank(): { parsed: ParsedBankResult | null; filename: string } {
  if (metaState.data_mode === 'sample') {
    return {
      parsed: sampleBankParsed,
      filename: sampleBankParsed ? 'sample_woori_bank.xlsx' : '',
    };
  }
  return {
    parsed: realBankParsed,
    filename: realBankSlot?.filename ?? '',
  };
}

function applyRosterEdits(baseMembers: string[], roundName?: string): string[] {
  const removed = new Set<string>([
    ...(metaState.roster_removed ?? []),
    ...(roundName ? (metaState.roster_removed_by_round?.[roundName] ?? []) : []),
  ]);
  const added = [
    ...(metaState.roster_added ?? []),
    ...(roundName ? (metaState.roster_added_by_round?.[roundName] ?? []) : []),
  ];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of baseMembers) {
    if (!removed.has(m) && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  for (const m of added) {
    if (!removed.has(m) && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

async function getActiveRoster(): Promise<{ members: string[]; info: RosterMeta }> {
  if (metaState.data_mode === 'sample') {
    if (!sampleRosterParsed) {
      return {
        members: [],
        info: {
          loaded: false,
          source: 'sample',
          filename: '',
          sheets: [],
          selected_sheet: null,
          count: 0,
          excluded_count: 0,
          members: [],
        },
      };
    }
    const members = applyRosterEdits(sampleRosterParsed.members);
    return {
      members,
      info: {
        loaded: true,
        source: 'sample',
        filename: 'sample_roster.xlsx',
        sheets: sampleRosterParsed.sheets,
        selected_sheet: sampleRosterParsed.selectedSheet,
        count: members.length,
        excluded_count: sampleRosterParsed.excluded.length + (metaState.roster_removed?.length ?? 0),
        members,
      },
    };
  }

  if (metaState.roster_input_mode === 'text') {
    const members = applyRosterEdits(parseRosterText(metaState.roster_text_raw));
    return {
      members,
      info: {
        loaded: members.length > 0,
        source: 'text',
        filename: '직접 입력',
        sheets: [],
        selected_sheet: null,
        count: members.length,
        excluded_count: metaState.roster_removed?.length ?? 0,
        members,
      },
    };
  }

  if (!realRosterSlot) {
    const members = applyRosterEdits([]);
    return {
      members,
      info: {
        loaded: members.length > 0,
        source: 'excel',
        filename: members.length > 0 ? '수기 추가 명단' : '',
        sheets: [],
        selected_sheet: null,
        count: members.length,
        excluded_count: 0,
        members,
      },
    };
  }

  const parsed = await parseRosterExcel(realRosterSlot.bytes, metaState.roster_sheet, realRosterSlot.filename);
  metaState.roster_sheet = parsed.selectedSheet;
  const members = applyRosterEdits(parsed.members);
  return {
    members,
    info: {
      loaded: true,
      source: 'excel',
      filename: realRosterSlot.filename,
      sheets: parsed.sheets,
      selected_sheet: parsed.selectedSheet,
      count: members.length,
      excluded_count: parsed.excluded.length + (metaState.roster_removed?.length ?? 0),
      members,
    },
  };
}

async function getMcInfo(): Promise<MusicCampMeta> {
  if (!realMcSlot) {
    mcAmountsCache = [];
    return {
      loaded: false,
      filename: '',
      sheets: [],
      selected_sheet: null,
      amount_cols: [],
      chosen_col: null,
      count: 0,
    };
  }

  const sheets = await listExcelSheets(realMcSlot.bytes, realMcSlot.filename);
  const selSheet =
    metaState.mc_sheet && sheets.includes(metaState.mc_sheet) ? metaState.mc_sheet : (sheets[0] ?? null);
  metaState.mc_sheet = selSheet;

  try {
    const parsed = await parsePersonalizedRosterExcel(
      realMcSlot.bytes,
      selSheet,
      metaState.mc_amount_col,
      realMcSlot.filename,
    );
    metaState.mc_amount_col = parsed.chosenCol;
    mcAmountsCache = Object.values(parsed.memberTargets);
    return {
      loaded: true,
      filename: realMcSlot.filename,
      sheets: parsed.sheets,
      selected_sheet: parsed.selectedSheet,
      amount_cols: parsed.colCandidates,
      chosen_col: parsed.chosenCol,
      count: Object.keys(parsed.memberTargets).length,
    };
  } catch (err) {
    return {
      loaded: true,
      filename: realMcSlot.filename,
      error: (err as Error).message,
      sheets,
      selected_sheet: selSheet,
      amount_cols: [],
      chosen_col: null,
      count: 0,
    };
  }
}

function serializeLinksStr(
  d?: Record<string, ManualLinkEntry>,
): Record<string, { member: string; amount: number | null }> {
  const out: Record<string, { member: string; amount: number | null }> = {};
  if (!d) return out;
  for (const [k, v] of Object.entries(d)) {
    out[String(k)] = { member: v.member, amount: v.amount };
  }
  return out;
}

function serializeLinksByRound(
  src?: Record<string, Record<string, ManualLinkEntry>>,
): Record<string, Record<string, { member: string; amount: number | null }>> {
  const out: Record<string, Record<string, { member: string; amount: number | null }>> = {};
  if (!src) return out;
  for (const [r, map] of Object.entries(src)) {
    out[r] = serializeLinksStr(map);
  }
  return out;
}

async function buildStatePayload(): Promise<AppStatePayload> {
  const { parsed: bankParsed, filename: bankFilename } = getActiveBank();
  const { info: rosterInfo } = await getActiveRoster();
  const mcInfo = await getMcInfo();

  const isSample = metaState.data_mode === 'sample';
  const activeManualLinksByRound = isSample
    ? sampleManualLinksByRound
    : (metaState.manual_links_by_round ?? {});
  const activeIgnoredByRound = isSample
    ? sampleIgnoredByRound
    : (metaState.ignored_tx_by_round ?? {});
  const activeDuesOverrides = isSample ? sampleDuesOverrides : metaState.dues_member_overrides;
  const activeSettledByRound = isSample
    ? sampleSettledByRound
    : (metaState.settled_tx_by_round ?? {});
  const activeSnapshots = isSample
    ? sampleRosterSnapshotByRound
    : (metaState.roster_snapshot_by_round ?? {});

  return {
    data_mode: metaState.data_mode,
    roster_input_mode: metaState.roster_input_mode,
    roster_text_raw: metaState.roster_text_raw,
    sample_available: sampleAvailable,
    bank: {
      loaded: bankParsed !== null,
      filename: bankFilename,
      count: bankParsed ? bankParsed.txs.length : 0,
      min_date: bankParsed ? bankParsed.meta.min_date : '',
      max_date: bankParsed ? bankParsed.meta.max_date : '',
      holder: bankParsed ? (bankParsed.meta.holder ?? '') : '',
    },
    roster: rosterInfo,
    music_camp: mcInfo,
    default_exclude_keywords: [...DEFAULT_EXCLUDE_KEYWORDS],
    work_state: {
      manual_links: {},
      ignored_tx_ids: [],
      manual_links_by_round: serializeLinksByRound(activeManualLinksByRound),
      ignored_tx_by_round: { ...activeIgnoredByRound },
      mc_manual_links: serializeLinksStr(metaState.mc_manual_links),
      mc_ignored_tx_ids: [...(metaState.mc_ignored_tx_ids ?? [])].sort((a, b) => a - b),
      mc_ignored_tx_keys: [...(metaState.mc_ignored_tx_keys ?? [])],
      dues_member_overrides: { ...activeDuesOverrides },
      mc_member_overrides: { ...metaState.mc_member_overrides },
      expense_cat_overrides: { ...(metaState.expense_cat_overrides ?? {}) },
      income_cat_overrides: { ...(metaState.income_cat_overrides ?? {}) },
      roster_added_by_round: { ...(metaState.roster_added_by_round ?? {}) },
      roster_removed_by_round: { ...(metaState.roster_removed_by_round ?? {}) },
      roster_snapshot_by_round: { ...activeSnapshots },
      settled_tx_by_round: { ...activeSettledByRound },
    },
  };
}

function triggerXlsxDownload(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ----------------------------------------------------------------------
// Public client-side API (drop-in replacement for FastAPI endpoints)
// ----------------------------------------------------------------------
export const api = {
  getState: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    return buildStatePayload();
  },

  setMode: async (mode: 'real' | 'sample'): Promise<AppStatePayload> => {
    await ensureInitialized();
    metaState.data_mode = mode;
    if (mode === 'sample') {
      await ensureSampleLoaded();
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  setRosterMode: async (mode: 'excel' | 'text'): Promise<AppStatePayload> => {
    await ensureInitialized();
    metaState.roster_input_mode = mode;
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  setRosterSheet: async (sheet_name: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    metaState.roster_sheet = sheet_name;
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  setRosterText: async (raw_text: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    metaState.roster_input_mode = 'text';
    metaState.roster_text_raw = raw_text;
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  uploadBank: async (file: File): Promise<AppStatePayload> => {
    await ensureInitialized();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = await parseWooriBankExcel(bytes, file.name);
    // 레거시 숫자 tx_id 기반 기록만 비우고, tx_key(거래 고유 지문) 기반 수동 연결·제외·카테고리 수정은 영구 보존!
    metaState.manual_links = {};
    metaState.ignored_tx_ids = [];
    metaState.mc_ignored_tx_ids = [];
    realBankSlot = { filename: file.name, bytes };
    realBankParsed = parsed;
    metaState.data_mode = 'real';
    await saveFileSlot('bank', file.name, bytes);
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  deleteBank: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    realBankSlot = null;
    realBankParsed = null;
    await deleteFileSlot('bank');
    return buildStatePayload();
  },

  uploadRoster: async (file: File): Promise<AppStatePayload> => {
    await ensureInitialized();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = await parseRosterExcel(bytes, null, file.name);
    realRosterSlot = { filename: file.name, bytes };
    metaState.roster_input_mode = 'excel';
    metaState.roster_sheet = parsed.selectedSheet;
    metaState.roster_added = [];
    metaState.roster_removed = [];
    // 이미 고정(스냅샷)해 둔 이전 차수 명단과 차수별 편집 기록은 보존
    await saveFileSlot('roster', file.name, bytes);
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  lockRoundRoster: async (roundName: string, members: string[]): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample') {
      sampleRosterSnapshotByRound[roundName] = [...members];
      return buildStatePayload();
    }
    metaState.roster_snapshot_by_round = metaState.roster_snapshot_by_round ?? {};
    metaState.roster_snapshot_by_round[roundName] = [...members];
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  unlockRoundRoster: async (roundName: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample') {
      delete sampleRosterSnapshotByRound[roundName];
      return buildStatePayload();
    }
    if (metaState.roster_snapshot_by_round) {
      delete metaState.roster_snapshot_by_round[roundName];
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  deleteRoster: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    realRosterSlot = null;
    metaState.roster_sheet = null;
    metaState.roster_text_raw = '';
    metaState.roster_added = [];
    metaState.roster_removed = [];
    metaState.roster_added_by_round = {};
    metaState.roster_removed_by_round = {};
    metaState.roster_snapshot_by_round = {};
    await deleteFileSlot('roster');
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  addRosterMembers: async (rawInput: string, roundName?: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample') return buildStatePayload();
    const names = rawInput
      .split(/[\n,\t]+/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !/^#?\d+(\.\d+)?\.?$/.test(s) && !/^(이름|성명|단원명|합계|총원|비고)$/.test(s));
    if (names.length === 0) return buildStatePayload();

    if (roundName) {
      metaState.roster_added_by_round = metaState.roster_added_by_round ?? {};
      metaState.roster_removed_by_round = metaState.roster_removed_by_round ?? {};
      const removedSet = new Set(metaState.roster_removed_by_round[roundName] ?? []);
      const addedSet = new Set(metaState.roster_added_by_round[roundName] ?? []);
      for (const n of names) {
        removedSet.delete(n);
        addedSet.add(n);
      }
      metaState.roster_removed_by_round[roundName] = Array.from(removedSet);
      metaState.roster_added_by_round[roundName] = Array.from(addedSet);
    } else {
      const removedSet = new Set(metaState.roster_removed ?? []);
      const addedSet = new Set(metaState.roster_added ?? []);
      for (const n of names) {
        removedSet.delete(n);
        addedSet.add(n);
      }
      metaState.roster_removed = Array.from(removedSet);
      metaState.roster_added = Array.from(addedSet);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  removeRosterMember: async (name: string, roundName?: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample') return buildStatePayload();
    const clean = name.trim();
    if (!clean) return buildStatePayload();

    if (roundName) {
      metaState.roster_added_by_round = metaState.roster_added_by_round ?? {};
      metaState.roster_removed_by_round = metaState.roster_removed_by_round ?? {};
      metaState.roster_added_by_round[roundName] = (metaState.roster_added_by_round[roundName] ?? []).filter(
        (m) => m !== clean,
      );
      const removedSet = new Set(metaState.roster_removed_by_round[roundName] ?? []);
      removedSet.add(clean);
      metaState.roster_removed_by_round[roundName] = Array.from(removedSet);
    } else {
      metaState.roster_added = (metaState.roster_added ?? []).filter((m) => m !== clean);
      const removedSet = new Set(metaState.roster_removed ?? []);
      removedSet.add(clean);
      metaState.roster_removed = Array.from(removedSet);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  uploadMusicCamp: async (file: File): Promise<AppStatePayload> => {
    await ensureInitialized();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = await parsePersonalizedRosterExcel(bytes, null, null, file.name);
    realMcSlot = { filename: file.name, bytes };
    metaState.mc_sheet = parsed.selectedSheet;
    metaState.mc_amount_col = parsed.chosenCol;
    mcAmountsCache = Object.values(parsed.memberTargets);
    await saveFileSlot('music_camp', file.name, bytes);
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  deleteMusicCamp: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    realMcSlot = null;
    metaState.mc_sheet = null;
    metaState.mc_amount_col = null;
    mcAmountsCache = [];
    await deleteFileSlot('music_camp');
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  manualLink: async (
    scope: 'dues' | 'mc',
    tx_id: number,
    member: string,
    amount: number,
    roundName = '1차 연주회비',
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    const entry: ManualLinkEntry = { member, amount: Math.trunc(amount) };
    const txKey = findTxKeyById(tx_id) ?? String(tx_id);

    if (metaState.data_mode === 'sample' && scope === 'dues') {
      sampleManualLinksByRound[roundName] = sampleManualLinksByRound[roundName] ?? {};
      sampleManualLinksByRound[roundName][txKey] = entry;
      sampleIgnoredByRound[roundName] = (sampleIgnoredByRound[roundName] ?? []).filter((k) => k !== txKey);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      metaState.manual_links_by_round = metaState.manual_links_by_round ?? {};
      metaState.ignored_tx_by_round = metaState.ignored_tx_by_round ?? {};
      metaState.manual_links_by_round[roundName] = metaState.manual_links_by_round[roundName] ?? {};
      metaState.manual_links_by_round[roundName][txKey] = entry;
      metaState.ignored_tx_by_round[roundName] = (metaState.ignored_tx_by_round[roundName] ?? []).filter(
        (k) => k !== txKey,
      );
    } else {
      metaState.mc_manual_links = metaState.mc_manual_links ?? {};
      metaState.mc_manual_links[txKey] = entry;
      metaState.mc_ignored_tx_keys = (metaState.mc_ignored_tx_keys ?? []).filter((k) => k !== txKey);
      metaState.mc_ignored_tx_ids = (metaState.mc_ignored_tx_ids ?? []).filter((id) => id !== tx_id);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  ignoreTx: async (
    scope: 'dues' | 'mc',
    tx_ids: number[],
    roundName = '1차 연주회비',
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    const txKeys = tx_ids.map((id) => findTxKeyById(id) ?? String(id));

    if (metaState.data_mode === 'sample' && scope === 'dues') {
      const set = new Set(sampleIgnoredByRound[roundName] ?? []);
      sampleManualLinksByRound[roundName] = sampleManualLinksByRound[roundName] ?? {};
      for (const k of txKeys) {
        set.add(k);
        delete sampleManualLinksByRound[roundName][k];
      }
      sampleIgnoredByRound[roundName] = Array.from(set);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      metaState.ignored_tx_by_round = metaState.ignored_tx_by_round ?? {};
      metaState.manual_links_by_round = metaState.manual_links_by_round ?? {};
      const set = new Set(metaState.ignored_tx_by_round[roundName] ?? []);
      metaState.manual_links_by_round[roundName] = metaState.manual_links_by_round[roundName] ?? {};
      for (const k of txKeys) {
        set.add(k);
        delete metaState.manual_links_by_round[roundName][k];
      }
      metaState.ignored_tx_by_round[roundName] = Array.from(set);
    } else {
      const set = new Set(metaState.mc_ignored_tx_keys ?? []);
      metaState.mc_manual_links = metaState.mc_manual_links ?? {};
      for (const k of txKeys) {
        set.add(k);
        delete metaState.mc_manual_links[k];
      }
      metaState.mc_ignored_tx_keys = Array.from(set);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  undoWork: async (
    scope: 'dues' | 'mc',
    tx_id: number,
    roundName = '1차 연주회비',
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    const txKey = findTxKeyById(tx_id) ?? String(tx_id);

    if (metaState.data_mode === 'sample' && scope === 'dues') {
      if (sampleManualLinksByRound[roundName]) {
        delete sampleManualLinksByRound[roundName][txKey];
      }
      sampleIgnoredByRound[roundName] = (sampleIgnoredByRound[roundName] ?? []).filter((k) => k !== txKey);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      if (metaState.manual_links_by_round?.[roundName]) {
        delete metaState.manual_links_by_round[roundName][txKey];
      }
      if (metaState.ignored_tx_by_round?.[roundName]) {
        metaState.ignored_tx_by_round[roundName] = metaState.ignored_tx_by_round[roundName].filter(
          (k) => k !== txKey,
        );
      }
    } else {
      delete metaState.mc_manual_links[txKey];
      metaState.mc_ignored_tx_keys = (metaState.mc_ignored_tx_keys ?? []).filter((k) => k !== txKey);
      metaState.mc_ignored_tx_ids = (metaState.mc_ignored_tx_ids ?? []).filter((id) => id !== tx_id);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  undoByTxKey: async (
    scope: 'dues' | 'mc',
    txKey: string,
    roundName?: string,
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample' && scope === 'dues') {
      if (roundName) {
        if (sampleManualLinksByRound[roundName]) delete sampleManualLinksByRound[roundName][txKey];
        sampleIgnoredByRound[roundName] = (sampleIgnoredByRound[roundName] ?? []).filter((k) => k !== txKey);
      }
      return buildStatePayload();
    }
    if (scope === 'dues' && roundName) {
      if (metaState.manual_links_by_round?.[roundName]) {
        delete metaState.manual_links_by_round[roundName][txKey];
      }
      if (metaState.ignored_tx_by_round?.[roundName]) {
        metaState.ignored_tx_by_round[roundName] = metaState.ignored_tx_by_round[roundName].filter(
          (k) => k !== txKey,
        );
      }
    } else if (scope === 'mc') {
      delete metaState.mc_manual_links[txKey];
      metaState.mc_ignored_tx_keys = (metaState.mc_ignored_tx_keys ?? []).filter((k) => k !== txKey);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  clearCategoryOverrideByKey: async (
    kind: 'expense' | 'income',
    txKey: string,
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    const target = kind === 'expense' ? metaState.expense_cat_overrides : metaState.income_cat_overrides;
    delete target[txKey];
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  resetWork: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    sampleManualLinksByRound = {};
    sampleIgnoredByRound = {};
    sampleDuesOverrides = {};
    sampleSettledByRound = {};
    sampleRosterSnapshotByRound = {};
    // 샘플 체험 모드에서 초기화 시 실제(real) 데이터는 보호
    if (metaState.data_mode === 'sample') {
      return buildStatePayload();
    }
    metaState.manual_links = {};
    metaState.ignored_tx_ids = [];
    metaState.manual_links_by_round = {};
    metaState.ignored_tx_by_round = {};
    metaState.mc_manual_links = {};
    metaState.mc_ignored_tx_keys = [];
    metaState.mc_ignored_tx_ids = [];
    metaState.dues_member_overrides = {};
    metaState.mc_member_overrides = {};
    metaState.expense_cat_overrides = {};
    metaState.income_cat_overrides = {};
    metaState.roster_added_by_round = {};
    metaState.roster_removed_by_round = {};
    metaState.roster_snapshot_by_round = {};
    metaState.settled_tx_by_round = {};
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  setMemberOverride: async (
    scope: 'dues' | 'mc',
    key: string,
    status: 'paid' | 'unpaid' | null,
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample' && scope === 'dues') {
      if (status === null) {
        delete sampleDuesOverrides[key];
      } else {
        sampleDuesOverrides[key] = status;
      }
      return buildStatePayload();
    }
    const target = scope === 'dues' ? metaState.dues_member_overrides : metaState.mc_member_overrides;
    if (status === null) {
      delete target[key];
    } else {
      target[key] = status;
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  setCategoryOverride: async (
    kind: 'expense' | 'income',
    tx_id: number,
    category: string | null,
  ): Promise<AppStatePayload> => {
    await ensureInitialized();
    const target = kind === 'expense' ? metaState.expense_cat_overrides : metaState.income_cat_overrides;
    const txKey = findTxKeyById(tx_id) ?? String(tx_id);
    if (!category) {
      delete target[txKey];
      delete target[String(tx_id)];
    } else {
      target[txKey] = category;
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  clearAllCache: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    await clearAllBrowserCache();
    sampleManualLinksByRound = {};
    sampleIgnoredByRound = {};
    sampleDuesOverrides = {};
    sampleSettledByRound = {};
    sampleRosterSnapshotByRound = {};
    realBankSlot = null;
    realBankParsed = null;
    realRosterSlot = null;
    realMcSlot = null;
    mcAmountsCache = [];
    metaState = defaultPersistedMeta();
    return buildStatePayload();
  },

  importFromSheet: async (payload: {
    members?: string[];
    workState?: WorkState | null;
  }): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (payload.members && payload.members.length > 0) {
      metaState.roster_input_mode = 'text';
      metaState.roster_text_raw = payload.members.join('\n');
    }
    if (payload.workState) {
      const ws = payload.workState;
      const toStrLinks = (src?: Record<string, { member: string; amount: number | null }>) => {
        const out: Record<string, ManualLinkEntry> = {};
        if (!src) return out;
        for (const [k, v] of Object.entries(src)) {
          out[String(k)] = { member: String(v.member), amount: v.amount === null ? null : Number(v.amount) };
        }
        return out;
      };
      const toStrStr = (src?: Record<string, string>) => {
        const out: Record<string, string> = {};
        if (!src) return out;
        for (const [k, v] of Object.entries(src)) {
          out[String(k)] = String(v);
        }
        return out;
      };
      metaState.manual_links_by_round = {};
      if (ws.manual_links_by_round) {
        for (const [r, map] of Object.entries(ws.manual_links_by_round)) {
          metaState.manual_links_by_round[r] = toStrLinks(map);
        }
      }
      metaState.ignored_tx_by_round = { ...(ws.ignored_tx_by_round ?? {}) };
      metaState.mc_manual_links = toStrLinks(ws.mc_manual_links);
      metaState.mc_ignored_tx_keys = Array.isArray(ws.mc_ignored_tx_keys)
        ? ws.mc_ignored_tx_keys.map(String)
        : [];
      metaState.mc_ignored_tx_ids = Array.isArray(ws.mc_ignored_tx_ids) ? ws.mc_ignored_tx_ids.map(Number) : [];
      metaState.dues_member_overrides = { ...(ws.dues_member_overrides ?? {}) };
      metaState.mc_member_overrides = { ...(ws.mc_member_overrides ?? {}) };
      metaState.expense_cat_overrides = toStrStr(ws.expense_cat_overrides);
      metaState.income_cat_overrides = toStrStr(ws.income_cat_overrides);
      metaState.roster_added_by_round = { ...(ws.roster_added_by_round ?? {}) };
      metaState.roster_removed_by_round = { ...(ws.roster_removed_by_round ?? {}) };
      metaState.roster_snapshot_by_round = { ...(ws.roster_snapshot_by_round ?? {}) };
      metaState.settled_tx_by_round = { ...(ws.settled_tx_by_round ?? {}) };
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  reconcileDues: async (payload: {
    round_name: string;
    target_amount: number;
    surcharge_amount: number;
    tolerance: number;
    start_date: string;
    end_date: string;
    exclude_keywords: string[];
    auto_hide_non_roster_excluded: boolean;
    exclude_other_rounds?: boolean;
  }): Promise<DuesReconcileResponse> => {
    await ensureInitialized();
    const { parsed: bankParsed } = getActiveBank();
    if (!bankParsed) throw new Error('거래내역 엑셀을 먼저 불러와 주세요.');
    const isSample = metaState.data_mode === 'sample';
    const snapshots = isSample
      ? sampleRosterSnapshotByRound
      : (metaState.roster_snapshot_by_round ?? {});
    const lockedRoster = snapshots[payload.round_name];
    const { members: baseRoster } = await getActiveRoster();
    const roster = lockedRoster
      ? applyRosterEdits(lockedRoster, payload.round_name)
      : applyRosterEdits(baseRoster, payload.round_name);
    if (roster.length === 0) throw new Error('단원 명단을 먼저 불러와 주세요.');

    const startDate = payload.start_date || bankParsed.meta.min_date;
    const endDate = payload.end_date || bankParsed.meta.max_date;

    const roundPrefix = `${payload.round_name}::`;
    const activeDuesOverrides = isSample ? sampleDuesOverrides : metaState.dues_member_overrides;
    const roundOverrides: Record<string, 'paid' | 'unpaid'> = {};
    for (const [k, v] of Object.entries(activeDuesOverrides)) {
      if (k.startsWith(roundPrefix)) {
        roundOverrides[k.slice(roundPrefix.length)] = v;
      }
    }

    const linksByRound = isSample
      ? sampleManualLinksByRound
      : (metaState.manual_links_by_round ?? {});
    const ignoredByRound = isSample
      ? sampleIgnoredByRound
      : (metaState.ignored_tx_by_round ?? {});
    const settledMap = isSample
      ? sampleSettledByRound
      : (metaState.settled_tx_by_round ?? (metaState.settled_tx_by_round = {}));

    const activeLinks = mapKeyLinksToTxIds(bankParsed.txs, linksByRound[payload.round_name]);
    const activeIgnoredSet = mapKeysToTxIdSet(bankParsed.txs, ignoredByRound[payload.round_name]);

    // 다른 차수에서 이미 전액 완납 매칭된 거래 지문(tx_key) 수집
    const excludeOtherRounds = payload.exclude_other_rounds ?? true;
    const otherRoundKeys: string[] = [];
    if (excludeOtherRounds) {
      for (const [rName, keys] of Object.entries(settledMap)) {
        if (rName === payload.round_name) continue;
        for (const k of keys) {
          otherRoundKeys.push(k);
        }
      }
    }
    const otherRoundTxIds = mapKeysToTxIdSet(bankParsed.txs, otherRoundKeys);
    const mergedIgnored = new Set<number>(activeIgnoredSet);
    for (const id of otherRoundTxIds) {
      mergedIgnored.add(id);
    }

    const clusters = detectDepositClusters(bankParsed.txs, payload.target_amount, payload.surcharge_amount);
    const res = reconcilePayments(bankParsed.txs, roster, {
      round_name: payload.round_name,
      target_amount: payload.target_amount,
      surcharge_amount: payload.surcharge_amount,
      tolerance: payload.tolerance,
      start_date: startDate,
      end_date: endDate,
      exclude_keywords: payload.exclude_keywords,
      auto_hide_non_roster_excluded: payload.auto_hide_non_roster_excluded,
      manual_links: activeLinks,
      ignored_tx_ids: mergedIgnored,
      member_overrides: roundOverrides,
    });

    // 이번 차수에서 전액 귀속된 거래 고유 키(tx_key) 기록
    // 주의: exclude_other_rounds=false(잠시 끄고 확인)이거나 날짜가 역전된 경우,
    //       또는 표준 차수(1·2·3차)가 아닌 '기타(직접 입력)' 임시 탐색 중에는 자동 덮어쓰기를 막아 유령 차수/상호 잠식 방지
    const STANDARD_ROUNDS = new Set(['1차 연주회비', '2차 연주회비', '3차 연주회비']);
    if (excludeOtherRounds && startDate <= endDate && STANDARD_ROUNDS.has(payload.round_name)) {
      const txById = new Map<number, BankTx>(bankParsed.txs.map((t) => [t.tx_id, t]));
      const currentSettledKeys: string[] = [];
      for (const m of res.matched_tx) {
        const txId = Number(m.tx_id);
        const txObj = txById.get(txId);
        if (!txObj) continue;
        const matchedAmt = Number(m.입금액 ?? 0);
        if (matchedAmt < txObj.deposit) {
          continue;
        }
        currentSettledKeys.push(txObj.tx_key);
      }
      const prevKeys = settledMap[payload.round_name] ?? [];
      const changed =
        prevKeys.length !== currentSettledKeys.length ||
        prevKeys.some((v, idx) => v !== currentSettledKeys[idx]);
      if (changed) {
        settledMap[payload.round_name] = currentSettledKeys;
        if (!isSample) {
          savePersistedMeta(metaState);
        }
      }
    }

    const removedMembers = Array.from(
      new Set([
        ...(metaState.roster_removed ?? []),
        ...(metaState.roster_removed_by_round?.[payload.round_name] ?? []),
      ]),
    );

    return {
      summary: res.summary,
      clusters,
      member_status: res.member_status,
      matched_tx: res.matched_tx,
      review_tx: res.review_tx,
      unpaid_members: res.unpaid_members,
      roster,
      excluded_other_round_count: otherRoundTxIds.size,
      roster_locked: Boolean(lockedRoster),
      removed_members: removedMembers,
    };
  },

  buildReminder: async (payload: {
    round_name: string;
    target_amount: number;
    unpaid_members: string[];
    deadline_note: string;
    surcharge_note: string;
    account_note: string;
  }): Promise<{ message: string }> => {
    return {
      message: generateReminderMessage(
        payload.round_name,
        payload.target_amount,
        payload.unpaid_members,
        payload.deadline_note,
        payload.surcharge_note,
        payload.account_note,
      ),
    };
  },

  exportDues: async (payload: {
    round_name: string;
    target_amount: number;
    surcharge_amount: number;
    tolerance: number;
    start_date: string;
    end_date: string;
    exclude_keywords: string[];
    auto_hide_non_roster_excluded: boolean;
    exclude_other_rounds?: boolean;
  }): Promise<void> => {
    const res = await api.reconcileDues(payload);
    const bytes = exportReconciliationExcel(
      payload.round_name,
      res.member_status,
      res.matched_tx as never[],
      res.review_tx,
      payload.target_amount,
      payload.surcharge_amount,
    );
    triggerXlsxDownload(bytes, `${payload.round_name}_정산결과.xlsx`);
  },

  reconcileMusicCamp: async (payload: {
    sheet_name?: string | null;
    amount_col_name?: string | null;
    tolerance: number;
    start_date: string;
    end_date: string;
  }): Promise<McReconcileResponse> => {
    await ensureInitialized();
    const { parsed: bankParsed } = getActiveBank();
    if (!bankParsed) throw new Error('거래내역 엑셀을 먼저 불러와 주세요.');
    if (!realMcSlot) throw new Error('뮤직캠프 개인별 차등 정산표 엑셀을 먼저 업로드해 주세요.');

    const parsed = await parsePersonalizedRosterExcel(
      realMcSlot.bytes,
      payload.sheet_name ?? metaState.mc_sheet,
      payload.amount_col_name ?? metaState.mc_amount_col,
      realMcSlot.filename,
    );
    metaState.mc_sheet = parsed.selectedSheet;
    metaState.mc_amount_col = parsed.chosenCol;
    mcAmountsCache = Object.values(parsed.memberTargets);
    savePersistedMeta(metaState);

    const startDate = payload.start_date || bankParsed.meta.min_date;
    const endDate = payload.end_date || bankParsed.meta.max_date;

    const mcLinks = mapKeyLinksToTxIds(bankParsed.txs, metaState.mc_manual_links);
    const mcIgnored = mapKeysToTxIdSet(bankParsed.txs, metaState.mc_ignored_tx_keys);
    for (const id of metaState.mc_ignored_tx_ids ?? []) mcIgnored.add(id);

    const res = reconcilePersonalizedPayments(
      bankParsed.txs,
      parsed.memberTargets,
      '뮤직캠프 정산',
      startDate,
      endDate,
      payload.tolerance,
      undefined,
      mcLinks,
      mcIgnored,
      metaState.mc_member_overrides,
    );

    return {
      filename: realMcSlot.filename,
      sheets: parsed.sheets,
      selected_sheet: parsed.selectedSheet,
      amount_cols: parsed.colCandidates,
      chosen_col: parsed.chosenCol,
      member_targets: parsed.memberTargets,
      summary: res.summary,
      member_status: res.member_status,
      matched_tx: res.matched_tx,
      review_tx: res.review_tx,
      unpaid_members: res.unpaid_members,
    };
  },

  exportMusicCamp: async (payload: {
    sheet_name?: string | null;
    amount_col_name?: string | null;
    tolerance: number;
    start_date: string;
    end_date: string;
  }): Promise<void> => {
    const res = await api.reconcileMusicCamp(payload);
    const bytes = exportReconciliationExcel(
      '뮤직캠프_정산',
      res.member_status,
      res.matched_tx as never[],
      res.review_tx,
    );
    triggerXlsxDownload(bytes, '뮤직캠프_정산결과.xlsx');
  },

  ledgerSummary: async (payload: {
    start_date: string;
    end_date: string;
    memo_prefix: string;
    dues_rounds?: DuesRoundRule[];
  }): Promise<LedgerResponse> => {
    await ensureInitialized();
    const { parsed: bankParsed } = getActiveBank();
    if (!bankParsed) throw new Error('거래내역 엑셀을 먼저 불러와 주세요.');
    const { members: roster } = await getActiveRoster();
    await getMcInfo();

    const startDate = payload.start_date || bankParsed.meta.min_date;
    const endDate = payload.end_date || bankParsed.meta.max_date;

    const exp = buildExpenseLedger(
      bankParsed.txs,
      startDate,
      endDate,
      payload.memo_prefix,
      metaState.expense_cat_overrides,
    );
    // 연주회비 탭에서 수동 연결(대리입금 등)된 거래 및 '회비 제외'된 거래를 결산 카테고리에도 자동 반영
    const isSampleMode = metaState.data_mode === 'sample';
    const linksByRound = isSampleMode
      ? sampleManualLinksByRound
      : (metaState.manual_links_by_round ?? {});
    const ignoredByRound = isSampleMode
      ? sampleIgnoredByRound
      : (metaState.ignored_tx_by_round ?? {});
    const manualLinkedRoundByTxKey: Record<string, string> = {};
    for (const [rName, map] of Object.entries(linksByRound)) {
      if (!map || typeof map !== 'object') continue;
      for (const txKey of Object.keys(map)) {
        if (!manualLinkedRoundByTxKey[txKey]) {
          manualLinkedRoundByTxKey[txKey] = rName;
        }
      }
    }
    const ignoredDuesTxKeys = new Set<string>();
    for (const keys of Object.values(ignoredByRound)) {
      if (!Array.isArray(keys)) continue;
      for (const k of keys) ignoredDuesTxKeys.add(k);
    }

    const inc = buildIncomeSummary(
      bankParsed.txs,
      startDate,
      endDate,
      roster.length > 0 ? roster : null,
      mcAmountsCache.length > 0 ? mcAmountsCache : null,
      payload.dues_rounds ?? null,
      metaState.income_cat_overrides,
      manualLinkedRoundByTxKey,
      ignoredDuesTxKeys,
    );

    const totInc = inc.summary.reduce((s, r) => s + r.합계금액, 0);
    const totExp = exp.summary.reduce((s, r) => s + r.합계금액, 0);
    const donors = inc.detail.filter((r) => r.카테고리.includes('후원'));
    const unlabeledCnt = donors.filter((r) => r.카테고리 === '후원금 (미표기 추정)').length;
    const donorTotal = donors.reduce((s, r) => s + r.입금액, 0);

    return {
      start_date: startDate,
      end_date: endDate,
      totals: {
        total_income: totInc,
        total_expense: totExp,
        net_diff: totInc - totExp,
        income_count: inc.detail.length,
        expense_count: exp.detail.length,
        donor_count: donors.length,
        donor_total: donorTotal,
        donor_unlabeled_count: unlabeledCnt,
      },
      expense_summary: exp.summary,
      expense_detail: exp.detail,
      income_summary: inc.summary,
      income_detail: inc.detail,
      donors,
    };
  },

  exportLedger: async (payload: {
    start_date: string;
    end_date: string;
    memo_prefix: string;
    dues_rounds?: DuesRoundRule[];
  }): Promise<void> => {
    const res = await api.ledgerSummary(payload);
    const bytes = exportSettlementExcel(
      res.expense_detail,
      res.expense_summary,
      res.income_detail,
      res.income_summary,
    );
    triggerXlsxDownload(bytes, `SKKUO_결산집계_${res.start_date || '전체'}_${res.end_date || '전체'}.xlsx`);
  },

  searchTransactions: async (payload: {
    query: string;
    amount: number;
    direction: 'all' | 'deposit' | 'withdrawal';
  }): Promise<SearchResponse> => {
    await ensureInitialized();
    const { parsed: bankParsed } = getActiveBank();
    if (!bankParsed) throw new Error('거래내역 엑셀을 먼저 불러와 주세요.');

    let filtered: BankTx[] = bankParsed.txs;
    const q = payload.query.trim();
    if (q) {
      filtered = filtered.filter((tx) => tx.depositor.includes(q) || tx.memo.includes(q));
    }
    if (payload.amount > 0) {
      filtered = filtered.filter((tx) => tx.deposit === payload.amount || tx.withdrawal === payload.amount);
    }
    if (payload.direction === 'deposit') {
      filtered = filtered.filter((tx) => tx.deposit > 0);
    } else if (payload.direction === 'withdrawal') {
      filtered = filtered.filter((tx) => tx.withdrawal > 0);
    }

    const rows: RawTxRow[] = filtered.map((tx) => ({
      tx_id: tx.tx_id,
      date_str: tx.date_str,
      type: tx.type,
      depositor: tx.depositor,
      withdrawal: tx.withdrawal,
      deposit: tx.deposit,
      balance: tx.balance,
      memo: tx.memo,
    }));

    return {
      count: rows.length,
      total_deposit: filtered.reduce((s, tx) => s + tx.deposit, 0),
      total_withdrawal: filtered.reduce((s, tx) => s + tx.withdrawal, 0),
      rows,
    };
  },
};

export type ISODateString = `${number}${number}${number}${number}-${number}${number}-${number}${number}`;

export function asIsoDate(s: string | null | undefined): ISODateString | undefined {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  return s as ISODateString;
}

export function fmtKRW(n: number | undefined | null, signed = false): string {
  const v = Number(n ?? 0);
  if (Number.isNaN(v)) return '0원';
  const abs = Math.abs(v).toLocaleString('ko-KR');
  if (signed) {
    if (v > 0) return `+${abs}원`;
    if (v < 0) return `-${abs}원`;
    return '0원';
  }
  return `${v < 0 ? '-' : ''}${abs}원`;
}
