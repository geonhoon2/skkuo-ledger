export interface BankMeta {
  loaded: boolean;
  filename: string;
  count: number;
  min_date: string;
  max_date: string;
  holder: string;
}

export interface RosterMeta {
  loaded: boolean;
  source: 'sample' | 'excel' | 'text';
  filename: string;
  sheets: string[];
  selected_sheet: string | null;
  count: number;
  excluded_count: number;
  members: string[];
}

export interface MusicCampMeta {
  loaded: boolean;
  filename: string;
  error?: string;
  sheets: string[];
  selected_sheet: string | null;
  amount_cols: string[];
  chosen_col: string | null;
  count: number;
}

export interface WorkState {
  manual_links: Record<string, { member: string; amount: number | null }>;
  ignored_tx_ids: number[];
  manual_links_by_round?: Record<string, Record<string, { member: string; amount: number | null }>>;
  ignored_tx_by_round?: Record<string, string[]>;
  mc_manual_links: Record<string, { member: string; amount: number | null }>;
  mc_ignored_tx_ids: number[];
  mc_ignored_tx_keys?: string[];
  dues_member_overrides?: Record<string, 'paid' | 'unpaid'>;
  mc_member_overrides?: Record<string, 'paid' | 'unpaid'>;
  expense_cat_overrides?: Record<string, string>;
  income_cat_overrides?: Record<string, string>;
  roster_added_by_round?: Record<string, string[]>;
  roster_removed_by_round?: Record<string, string[]>;
  roster_snapshot_by_round?: Record<string, string[]>;
  settled_tx_by_round?: Record<string, string[]>;
}

export interface AppStatePayload {
  data_mode: 'real' | 'sample';
  roster_input_mode: 'excel' | 'text';
  roster_text_raw: string;
  sample_available: boolean;
  bank: BankMeta;
  roster: RosterMeta;
  music_camp: MusicCampMeta;
  default_exclude_keywords: string[];
  work_state: WorkState;
}

export interface DepositCluster {
  start: string;
  end: string;
  count: number;
  label: string;
}

export interface MatchSummary {
  total_members: number;
  paid_count: number;
  unpaid_count: number;
  late_count: number;
  split_count: number;
  review_count: number;
  collected_amount: number;
  expected_base_amount: number;
}

export interface MemberStatusRow extends Record<string, unknown> {
  이름: string;
  납부여부: 'o' | 'x';
  구분: string;
  청구금액?: number;
  납부금액: number;
  차액?: number;
  매칭방식: string;
  입금일시: string;
  기재내용: string;
  비고: string;
}

export interface ReviewTxRow extends Record<string, unknown> {
  tx_id: number;
  우선순위: string;
  거래일시: string;
  기재내용: string;
  입금액: number;
  메모: string;
  추정단원: string;
  격리사유: string;
}

export interface DuesReconcileResponse {
  summary: MatchSummary;
  clusters: DepositCluster[];
  member_status: MemberStatusRow[];
  matched_tx: Record<string, unknown>[];
  review_tx: ReviewTxRow[];
  unpaid_members: string[];
  roster: string[];
  excluded_other_round_count?: number;
  roster_locked?: boolean;
  removed_members?: string[];
}

export interface McReconcileResponse {
  filename: string;
  sheets: string[];
  selected_sheet: string;
  amount_cols: string[];
  chosen_col: string;
  member_targets: Record<string, number>;
  summary: MatchSummary;
  member_status: MemberStatusRow[];
  matched_tx: Record<string, unknown>[];
  review_tx: ReviewTxRow[];
  unpaid_members: string[];
}

export interface CategorySummaryRow extends Record<string, unknown> {
  카테고리: string;
  건수: number;
  합계금액: number;
  '비중(%)': number;
}

export interface ExpenseDetailRow extends Record<string, unknown> {
  tx_id?: number;
  거래일시: string;
  카테고리: string;
  기재내용: string;
  메모: string;
  적요: string;
  지출금액: number;
}

export interface IncomeDetailRow extends Record<string, unknown> {
  tx_id?: number;
  거래일시: string;
  카테고리: string;
  기재내용: string;
  메모: string;
  입금액: number;
}

export interface LedgerResponse {
  start_date: string;
  end_date: string;
  totals: {
    total_income: number;
    total_expense: number;
    net_diff: number;
    income_count: number;
    expense_count: number;
    donor_count: number;
    donor_total: number;
    donor_unlabeled_count: number;
  };
  expense_summary: CategorySummaryRow[];
  expense_detail: ExpenseDetailRow[];
  income_summary: CategorySummaryRow[];
  income_detail: IncomeDetailRow[];
  donors: IncomeDetailRow[];
}

export interface RawTxRow extends Record<string, unknown> {
  tx_id: number;
  date_str: string;
  type: string;
  depositor: string;
  withdrawal: number;
  deposit: number;
  balance: number;
  memo: string;
}

export interface SearchResponse {
  count: number;
  total_deposit: number;
  total_withdrawal: number;
  rows: RawTxRow[];
}
