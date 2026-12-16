import type {
  CategorySummaryRow,
  ExpenseDetailRow,
  IncomeDetailRow,
  MemberStatusRow,
  WorkState,
} from '../types';

export interface SheetsConfig {
  webAppUrl: string;
  secret: string;
  actorName: string;
  connected: boolean;
  spreadsheetTitle: string;
  sheetNames: string[];
  lastSyncedBy?: string;
  lastSyncedAt?: string;
}

const STORAGE_KEY = 'skkuo_sheets_sync_cfg_v1';

export function defaultSheetsConfig(): SheetsConfig {
  return {
    webAppUrl: '',
    secret: '',
    actorName: '',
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
  return Boolean(cfg.connected && cfg.webAppUrl.trim() && cfg.secret.trim());
}

interface GasBaseResponse {
  ok: boolean;
  error?: string;
}

async function callGas<T extends GasBaseResponse>(
  cfg: Pick<SheetsConfig, 'webAppUrl' | 'secret'>,
  body: Record<string, unknown>,
): Promise<T> {
  const url = cfg.webAppUrl.trim();
  if (!url || !url.startsWith('https://')) {
    throw new Error('올바른 Google Apps Script 웹 앱 URL(https://script.google.com/...)을 입력해 주세요.');
  }
  if (!cfg.secret.trim()) {
    throw new Error('비밀번호(SECRET_KEY)를 입력해 주세요.');
  }

  // CORS preflight(OPTIONS) 우회를 위해 text/plain으로 JSON 문자열 전송
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret: cfg.secret.trim(), ...body }),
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
  updatedBy: string;
  updatedAt: string;
}

export interface WriteReconciliationResponse extends GasBaseResponse {
  sheetName: string;
  rowCount: number;
  syncMeta?: { updatedBy: string; updatedAt: string } | null;
}

export interface WriteSettlementResponse extends GasBaseResponse {
  expenseSheetName: string;
  donorSheetName: string;
  expenseCount: number;
  donorCount: number;
  syncMeta?: { updatedBy: string; updatedAt: string } | null;
}

export const sheetsSync = {
  ping: (cfg: Pick<SheetsConfig, 'webAppUrl' | 'secret'>) =>
    callGas<PingResponse>(cfg, { action: 'ping' }),

  readRoster: (
    cfg: Pick<SheetsConfig, 'webAppUrl' | 'secret'>,
    sheetName: string,
    mode: 'dues' | 'music_camp' = 'dues',
  ) => callGas<ReadRosterResponse>(cfg, { action: 'read_roster', sheetName, mode }),

  pullWorkState: (cfg: Pick<SheetsConfig, 'webAppUrl' | 'secret'>) =>
    callGas<SyncPullResponse>(cfg, { action: 'sync_pull' }),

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
      updatedBy: cfg.actorName.trim() || '회계부',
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
      updatedBy: cfg.actorName.trim() || '회계부',
      ...payload,
    }),
};
