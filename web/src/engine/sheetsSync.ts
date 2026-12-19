import type {
  CategorySummaryRow,
  ExpenseDetailRow,
  IncomeDetailRow,
  MemberStatusRow,
  WorkState,
} from '../types';

export interface SheetsConfig {
  webAppUrl: string;
  connected: boolean;
  spreadsheetTitle: string;
  sheetNames: string[];
  lastSyncedAt?: string;
}

const STORAGE_KEY = 'skkuo_sheets_sync_cfg_v1';

export function defaultSheetsConfig(): SheetsConfig {
  return {
    webAppUrl: '',
    connected: false,
    spreadsheetTitle: '',
    sheetNames: [],
  };
}

export function loadSheetsConfig(): SheetsConfig {
  if (typeof localStorage === 'undefined') return defaultSheetsConfig();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultSheetsConfig();
    return { ...defaultSheetsConfig(), ...(JSON.parse(raw) as Partial<SheetsConfig>) };
  } catch {
    return defaultSheetsConfig();
  }
}

export function saveSheetsConfig(cfg: SheetsConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export function clearSheetsConfig(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isSheetsReady(cfg: SheetsConfig): boolean {
  return Boolean(cfg.connected && cfg.webAppUrl.trim());
}

const CONNECT_HASH_PREFIX = '#connect=';
let pendingAutoConnectUrl: string | null = null;

export function isAllowedGasUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === 'https:' && u.hostname === 'script.google.com' && u.pathname.startsWith('/macros/s/');
  } catch {
    return false;
  }
}

export function extractConnectUrlFromHash(hash: string): string | null {
  if (!hash) return null;
  const idx = hash.toLowerCase().indexOf(CONNECT_HASH_PREFIX);
  if (idx !== 0) return null;
  const raw = hash.slice(CONNECT_HASH_PREFIX.length).trim();
  if (!raw) return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw).trim();
  } catch {
    decoded = raw;
  }
  if (!isAllowedGasUrl(decoded)) return null;
  return decoded;
}

export function consumeAutoConnectUrlFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  if (pendingAutoConnectUrl) return pendingAutoConnectUrl;
  const extracted = extractConnectUrlFromHash(window.location.hash);
  if (extracted) {
    pendingAutoConnectUrl = extracted;
    try {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}`,
      );
    } catch {
      // ignore
    }
  }
  return pendingAutoConnectUrl;
}

export function clearPendingAutoConnectUrl(): void {
  pendingAutoConnectUrl = null;
}

export function buildAutoConnectLink(webAppUrl: string): string {
  const base =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://skkuo-ledger.vercel.app/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${CONNECT_HASH_PREFIX}${encodeURIComponent(webAppUrl.trim())}`;
}

interface GasBaseResponse {
  ok: boolean;
  error?: string;
}

async function callGas<T extends GasBaseResponse>(
  cfg: Pick<SheetsConfig, 'webAppUrl'>,
  body: Record<string, unknown>,
): Promise<T> {
  const url = cfg.webAppUrl.trim();
  if (!isAllowedGasUrl(url)) {
    throw new Error('올바른 Google Apps Script 웹 앱 URL(https://script.google.com/macros/s/...)을 입력해 주세요.');
  }

  // CORS preflight(OPTIONS) 우회를 위해 text/plain으로 JSON 문자열 전송
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`구글 시트 연동 HTTP 오류 (${res.status})`);
  }

  let parsed: T;
  try {
    parsed = (await res.json()) as T;
  } catch {
    throw new Error('구글 Apps Script 응답을 해석할 수 없습니다. 배포 권한이 "모든 사용자(Anyone)"인지 확인해 주세요.');
  }

  if (!parsed.ok) {
    throw new Error(parsed.error || '구글 시트 요청이 거부되었습니다.');
  }
  return parsed;
}

export interface PingResponse extends GasBaseResponse {
  spreadsheetTitle: string;
  sheetNames: string[];
}

export interface ReadRosterResponse extends GasBaseResponse {
  mode: 'dues' | 'music_camp';
  sheetName: string;
  members?: string[];
  excludedCount?: number;
  chosenCol?: string;
  memberTargets?: Record<string, number>;
}

export interface SyncPullResponse extends GasBaseResponse {
  hasSyncData: boolean;
  workState: WorkState | null;
  updatedAt: string;
}

export interface WriteReconciliationResponse extends GasBaseResponse {
  sheetName: string;
  rowCount: number;
  syncMeta?: { updatedAt: string } | null;
}

export interface WriteSettlementResponse extends GasBaseResponse {
  expenseSheetName: string;
  donorSheetName: string;
  expenseCount: number;
  donorCount: number;
  syncMeta?: { updatedAt: string } | null;
}

export const sheetsSync = {
  ping: (cfg: Pick<SheetsConfig, 'webAppUrl'>) =>
    callGas<PingResponse>(cfg, { action: 'ping' }),

  readRoster: (
    cfg: Pick<SheetsConfig, 'webAppUrl'>,
    sheetName: string,
    mode: 'dues' | 'music_camp' = 'dues',
  ) => callGas<ReadRosterResponse>(cfg, { action: 'read_roster', sheetName, mode }),

  pullWorkState: (cfg: Pick<SheetsConfig, 'webAppUrl'>) =>
    callGas<SyncPullResponse>(cfg, { action: 'sync_pull' }),

  pushWorkState: (cfg: Pick<SheetsConfig, 'webAppUrl'>, workState: WorkState) =>
    callGas<GasBaseResponse & { syncMeta?: { updatedAt: string } | null }>(cfg, {
      action: 'sync_push',
      workState,
    }),

  resetSyncState: (cfg: Pick<SheetsConfig, 'webAppUrl'>) =>
    callGas<GasBaseResponse & { cleared: boolean; deletedSheets?: string[]; sheetNames?: string[] }>(cfg, {
      action: 'reset_sync',
    }),

  writeReconciliation: (
    cfg: SheetsConfig,
    payload: {
      sheetName: string;
      roundName: string;
      isPersonalized: boolean;
      targetAmount: number;
      surchargeAmount: number;
      memberStatus: MemberStatusRow[];
      workState: WorkState;
    },
  ) =>
    callGas<WriteReconciliationResponse>(cfg, {
      action: 'write_reconciliation',
      ...payload,
    }),

  writeSettlement: (
    cfg: SheetsConfig,
    payload: {
      expenseSheetName?: string;
      donorSheetName?: string;
      expenseDetail: ExpenseDetailRow[];
      expenseSummary: CategorySummaryRow[];
      incomeDetail: IncomeDetailRow[];
      workState: WorkState;
    },
  ) =>
    callGas<WriteSettlementResponse>(cfg, {
      action: 'write_settlement',
      ...payload,
    }),
};
