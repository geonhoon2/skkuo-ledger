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
let sampleManualLinks: Record<number, ManualLinkEntry> = {};
let sampleIgnoredTxIds: number[] = [];
let sampleDuesOverrides: Record<string, 'paid' | 'unpaid'> = {};
let sampleSettledByRound: Record<string, number[]> = {};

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

function serializeLinks(d: Record<number, ManualLinkEntry>): Record<string, { member: string; amount: number | null }> {
  const out: Record<string, { member: string; amount: number | null }> = {};
  for (const [k, v] of Object.entries(d)) {
    out[String(k)] = { member: v.member, amount: v.amount };
  }
  return out;
}

async function buildStatePayload(): Promise<AppStatePayload> {
  const { parsed: bankParsed, filename: bankFilename } = getActiveBank();
  const { info: rosterInfo } = await getActiveRoster();
  const mcInfo = await getMcInfo();

  const activeManualLinks =
    metaState.data_mode === 'sample' ? sampleManualLinks : metaState.manual_links;
  const activeIgnoredIds =
    metaState.data_mode === 'sample' ? sampleIgnoredTxIds : metaState.ignored_tx_ids;
  const activeDuesOverrides =
    metaState.data_mode === 'sample' ? sampleDuesOverrides : metaState.dues_member_overrides;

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
      manual_links: serializeLinks(activeManualLinks),
      ignored_tx_ids: [...activeIgnoredIds].sort((a, b) => a - b),
      mc_manual_links: serializeLinks(metaState.mc_manual_links),
      mc_ignored_tx_ids: [...metaState.mc_ignored_tx_ids].sort((a, b) => a - b),
      dues_member_overrides: { ...activeDuesOverrides },
      mc_member_overrides: { ...metaState.mc_member_overrides },
      expense_cat_overrides: Object.fromEntries(
        Object.entries(metaState.expense_cat_overrides).map(([k, v]) => [String(k), v]),
      ),
      income_cat_overrides: Object.fromEntries(
        Object.entries(metaState.income_cat_overrides).map(([k, v]) => [String(k), v]),
      ),
      roster_added_by_round: { ...(metaState.roster_added_by_round ?? {}) },
      roster_removed_by_round: { ...(metaState.roster_removed_by_round ?? {}) },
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
    const prevMinDate = realBankParsed?.meta.min_date ?? '';
    // 다른 시작일(다른 기간)의 거래내역 파일로 교체되면 기존 tx_id 기반 수동 링크/제외 기록이
    // 새 파일의 엉뚱한 거래번호와 충돌하므로 자동 초기화 (같은 시작일 누적 파일은 보존)
    if (!prevMinDate || prevMinDate !== parsed.meta.min_date) {
      metaState.manual_links = {};
      metaState.ignored_tx_ids = [];
      metaState.mc_manual_links = {};
      metaState.mc_ignored_tx_ids = [];
      metaState.expense_cat_overrides = {};
      metaState.income_cat_overrides = {};
      metaState.settled_tx_by_round = {};
    }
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
    metaState.roster_added_by_round = {};
    metaState.roster_removed_by_round = {};
    await saveFileSlot('roster', file.name, bytes);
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
    await deleteFileSlot('roster');
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  addRosterMembers: async (rawInput: string, roundName?: string): Promise<AppStatePayload> => {
    await ensureInitialized();
    const names = rawInput
      .split(/[\n,\t]+/)
      .map((s) => s.trim())
      .filter(Boolean);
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

  manualLink: async (scope: 'dues' | 'mc', tx_id: number, member: string, amount: number): Promise<AppStatePayload> => {
    await ensureInitialized();
    const entry: ManualLinkEntry = { member, amount: Math.trunc(amount) };
    if (metaState.data_mode === 'sample' && scope === 'dues') {
      sampleManualLinks[tx_id] = entry;
      sampleIgnoredTxIds = sampleIgnoredTxIds.filter((id) => id !== tx_id);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      metaState.manual_links[tx_id] = entry;
      metaState.ignored_tx_ids = metaState.ignored_tx_ids.filter((id) => id !== tx_id);
    } else {
      metaState.mc_manual_links[tx_id] = entry;
      metaState.mc_ignored_tx_ids = metaState.mc_ignored_tx_ids.filter((id) => id !== tx_id);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  ignoreTx: async (scope: 'dues' | 'mc', tx_ids: number[]): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample' && scope === 'dues') {
      const set = new Set(sampleIgnoredTxIds);
      for (const id of tx_ids) {
        set.add(id);
        delete sampleManualLinks[id];
      }
      sampleIgnoredTxIds = Array.from(set);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      const set = new Set(metaState.ignored_tx_ids);
      for (const id of tx_ids) {
        set.add(id);
        delete metaState.manual_links[id];
      }
      metaState.ignored_tx_ids = Array.from(set);
    } else {
      const set = new Set(metaState.mc_ignored_tx_ids);
      for (const id of tx_ids) {
        set.add(id);
        delete metaState.mc_manual_links[id];
      }
      metaState.mc_ignored_tx_ids = Array.from(set);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  undoWork: async (scope: 'dues' | 'mc', tx_id: number): Promise<AppStatePayload> => {
    await ensureInitialized();
    if (metaState.data_mode === 'sample' && scope === 'dues') {
      delete sampleManualLinks[tx_id];
      sampleIgnoredTxIds = sampleIgnoredTxIds.filter((id) => id !== tx_id);
      return buildStatePayload();
    }
    if (scope === 'dues') {
      delete metaState.manual_links[tx_id];
      metaState.ignored_tx_ids = metaState.ignored_tx_ids.filter((id) => id !== tx_id);
    } else {
      delete metaState.mc_manual_links[tx_id];
      metaState.mc_ignored_tx_ids = metaState.mc_ignored_tx_ids.filter((id) => id !== tx_id);
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  resetWork: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    sampleManualLinks = {};
    sampleIgnoredTxIds = [];
    sampleDuesOverrides = {};
    sampleSettledByRound = {};
    metaState.manual_links = {};
    metaState.ignored_tx_ids = [];
    metaState.mc_manual_links = {};
    metaState.mc_ignored_tx_ids = [];
    metaState.dues_member_overrides = {};
    metaState.mc_member_overrides = {};
    metaState.expense_cat_overrides = {};
    metaState.income_cat_overrides = {};
    metaState.roster_added_by_round = {};
    metaState.roster_removed_by_round = {};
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
    if (!category) {
      delete target[tx_id];
    } else {
      target[tx_id] = category;
    }
    savePersistedMeta(metaState);
    return buildStatePayload();
  },

  clearAllCache: async (): Promise<AppStatePayload> => {
    await ensureInitialized();
    await clearAllBrowserCache();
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
      const toNumLinks = (src?: Record<string, { member: string; amount: number | null }>) => {
        const out: Record<number, ManualLinkEntry> = {};
        if (!src) return out;
        for (const [k, v] of Object.entries(src)) {
          out[Number(k)] = { member: String(v.member), amount: v.amount === null ? null : Number(v.amount) };
        }
        return out;
      };
      const toNumStr = (src?: Record<string, string>) => {
        const out: Record<number, string> = {};
        if (!src) return out;
        for (const [k, v] of Object.entries(src)) {
          out[Number(k)] = String(v);
        }
        return out;
      };
      metaState.manual_links = toNumLinks(ws.manual_links);
      metaState.ignored_tx_ids = Array.isArray(ws.ignored_tx_ids) ? ws.ignored_tx_ids.map(Number) : [];
      metaState.mc_manual_links = toNumLinks(ws.mc_manual_links);
      metaState.mc_ignored_tx_ids = Array.isArray(ws.mc_ignored_tx_ids) ? ws.mc_ignored_tx_ids.map(Number) : [];
      metaState.dues_member_overrides = { ...(ws.dues_member_overrides ?? {}) };
      metaState.mc_member_overrides = { ...(ws.mc_member_overrides ?? {}) };
      metaState.expense_cat_overrides = toNumStr(ws.expense_cat_overrides);
      metaState.income_cat_overrides = toNumStr(ws.income_cat_overrides);
      metaState.roster_added_by_round = { ...(ws.roster_added_by_round ?? {}) };
      metaState.roster_removed_by_round = { ...(ws.roster_removed_by_round ?? {}) };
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
    const { members: baseRoster } = await getActiveRoster();
    const roster = applyRosterEdits(baseRoster, payload.round_name);
    if (roster.length === 0) throw new Error('단원 명단을 먼저 불러와 주세요.');

    const startDate = payload.start_date || bankParsed.meta.min_date;
    const endDate = payload.end_date || bankParsed.meta.max_date;

    const isSample = metaState.data_mode === 'sample';
    const roundPrefix = `${payload.round_name}::`;
    const activeDuesOverrides = isSample ? sampleDuesOverrides : metaState.dues_member_overrides;
    const roundOverrides: Record<string, 'paid' | 'unpaid'> = {};
    for (const [k, v] of Object.entries(activeDuesOverrides)) {
      if (k.startsWith(roundPrefix)) {
        roundOverrides[k.slice(roundPrefix.length)] = v;
      }
    }

    const activeLinks = isSample ? sampleManualLinks : metaState.manual_links;
    const activeIgnored = isSample ? sampleIgnoredTxIds : metaState.ignored_tx_ids;
    const settledMap = isSample
      ? sampleSettledByRound
      : (metaState.settled_tx_by_round ?? (metaState.settled_tx_by_round = {}));

    // 다른 차수에서 이미 전액 완납 매칭된 거래 ID 수집
    const excludeOtherRounds = payload.exclude_other_rounds ?? true;
    const otherRoundTxIds = new Set<number>();
    if (excludeOtherRounds) {
      for (const [rName, ids] of Object.entries(settledMap)) {
        if (rName === payload.round_name) continue;
        for (const id of ids) {
          otherRoundTxIds.add(id);
        }
      }
    }
    const mergedIgnored = new Set<number>(activeIgnored);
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

    // 이번 차수에서 전액 귀속된 거래 ID 기록 (합산 입금 일부 인정 건은 다른 차수에서도 써야 하므로 제외)
    const txOrigDepositById = new Map<number, number>(bankParsed.txs.map((t) => [t.tx_id, t.deposit]));
    const currentSettledIds: number[] = [];
    for (const m of res.matched_tx) {
      const txId = Number(m.tx_id);
      if (!Number.isFinite(txId)) continue;
      const origDep = txOrigDepositById.get(txId);
      const matchedAmt = Number(m.입금액 ?? 0);
      if (origDep !== undefined && matchedAmt < origDep) {
        // 1+2차 일괄납부 등 일부 금액만 인정한 거래는 다른 차수에서도 매칭 가능하도록 유지
        continue;
      }
      currentSettledIds.push(txId);
    }
    const prevIds = settledMap[payload.round_name] ?? [];
    const changed =
      prevIds.length !== currentSettledIds.length ||
      prevIds.some((v, idx) => v !== currentSettledIds[idx]);
    if (changed) {
      settledMap[payload.round_name] = currentSettledIds;
      if (!isSample) {
        savePersistedMeta(metaState);
      }
    }

    return {
      summary: res.summary,
      clusters,
      member_status: res.member_status,
      matched_tx: res.matched_tx,
      review_tx: res.review_tx,
      unpaid_members: res.unpaid_members,
      roster,
      excluded_other_round_count: otherRoundTxIds.size,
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

    const res = reconcilePersonalizedPayments(
      bankParsed.txs,
      parsed.memberTargets,
      '뮤직캠프 정산',
      startDate,
      endDate,
      payload.tolerance,
      undefined,
      metaState.mc_manual_links,
      new Set(metaState.mc_ignored_tx_ids),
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
    const inc = buildIncomeSummary(
      bankParsed.txs,
      startDate,
      endDate,
      roster.length > 0 ? roster : null,
      mcAmountsCache.length > 0 ? mcAmountsCache : null,
      payload.dues_rounds ?? null,
      metaState.income_cat_overrides,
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
