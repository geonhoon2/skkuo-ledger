import * as XLSX from 'xlsx';
import type {
  CategorySummaryRow,
  ExpenseDetailRow,
  IncomeDetailRow,
  MemberStatusRow,
  ReviewTxRow,
} from '../types';
import type { MatchedTxRow } from './matcher';
import { type BankTx, dateStrToEndMs, dateStrToStartMs } from './parsers';

export interface DuesRoundRule {
  label: string;
  amount: number;
  surcharge?: number;
}

export const EXPENSE_RULES: Array<[string, string[]]> = [
  ['대관료/연습실', ['대관', '부아센', '부대시설', '메종데쟈', '연습실', '더 홀']],
  ['객원/협연/합창단 페이', ['페이', '솔리', '합창단', '객원', '지휘자감사패', '감사패']],
  ['악보/악기/조율', ['악보', '대여비', '타악기', '베이스', '콘트라바순', '조율', '피아노']],
  ['대홍부/홍보/촬영/굿즈', ['대홍', '팜플렛', '포스터', '스티커', '뱃지', '굿즈', '미리캔버스', '후원문자', '촬영']],
  ['뮤캠(음악캠프)', ['뮤캠', '버스비', '버스대절']],
  ['지휘자 의전(음료/주차/꽃)', ['지휘자', '주차권', '지휘자꽃']],
  ['식비/뒤풀이', ['뒤풀이', '식사', '맥주', '포차', '한쌈', '김밥', '돼지마을', '철문집', '상록회관', '동네아저씨', '샤브']],
  ['동방/운영/수수료', ['동방', '홍보부스', '인증서', '수수료', '반환', '아성다', '홈플러스', '이마트']],
];

export const INCOME_RULES: Array<[string, string[]]> = [
  ['후원금', ['후원']],
  ['학교 지원금', ['성대학생지원', '학생지원', '동아리연합회']],
  ['티켓/아트센터 정산', ['부천아트센', '티켓', '예매']],
  ['굿즈 판매', ['굿즈']],
  ['뮤캠/음캠 정산', ['뮤캠', '음캠']],
  ['지각비/활동비', ['지각비', '활동비']],
  ['예금 이자', ['이자']],
];

export function classifyExpense(depositor: string, memo: string, txType = ''): string {
  const text = `${memo} ${depositor} ${txType}`;
  for (const [category, keywords] of EXPENSE_RULES) {
    if (keywords.some((kw) => text.includes(kw))) return category;
  }
  return '기타 지출';
}

function buildDuesAmountMap(duesRounds?: DuesRoundRule[] | null): Map<number, string> | null {
  if (!duesRounds) return null;
  const bucket = new Map<number, string[]>();
  for (const item of duesRounds) {
    const label = String(item.label || '연주회비').trim();
    const base = Math.trunc(Number(item.amount || 0));
    const surcharge = Math.trunc(Number(item.surcharge || 0));
    if (base <= 0) continue;

    const add = (amt: number) => {
      const list = bucket.get(amt) ?? [];
      if (!list.includes(label)) list.push(label);
      bucket.set(amt, list);
    };
    add(base);
    if (surcharge > 0) add(base + surcharge);
  }

  const out = new Map<number, string>();
  bucket.forEach((labels, amt) => {
    if (labels.length === 1) {
      out.set(amt, labels[0]);
    } else {
      out.set(amt, `연주회비 (${labels.map((l) => l.replace(' 연주회비', '')).join('·')})`);
    }
  });
  return out;
}

export function classifyIncome(
  depositor: string,
  memo: string,
  amount: number,
  rosterSet: Set<string> | null = null,
  musicCampAmounts: Set<number> | null = null,
  duesAmountMap: Map<number, string> | null = null,
): string {
  const text = `${memo} ${depositor}`;
  for (const [category, keywords] of INCOME_RULES) {
    if (keywords.some((kw) => text.includes(kw))) return category;
  }

  let inRoster = false;
  if (rosterSet && rosterSet.size > 0) {
    const cleanDep = String(depositor ?? '').replace(/\s+/g, '');
    for (const m of rosterSet) {
      if (m && cleanDep.includes(m)) {
        inRoster = true;
        break;
      }
    }
  }

  if (musicCampAmounts && musicCampAmounts.size > 0) {
    for (const mc of musicCampAmounts) {
      if (amount - mc >= 0 && amount - mc <= 500) {
        return '뮤캠/음캠 정산';
      }
    }
  }

  if (rosterSet && rosterSet.size > 0 && !inRoster) {
    if ((amount >= 50000 && amount % 10000 === 0) || /\d+기/.test(depositor)) {
      return '후원금 (미표기 추정)';
    }
  }

  if (duesAmountMap !== null) {
    return duesAmountMap.get(amount) ?? '뒤풀이/기타 입금';
  }

  if ([70000, 77000, 50000, 55000, 54800].includes(amount)) {
    return '연주회비/정기회비';
  }
  return '뒤풀이/기타 입금';
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function buildExpenseLedger(
  bankTxs: BankTx[],
  startDate = '',
  endDate = '',
  memoPrefix = '',
): { detail: ExpenseDetailRow[]; summary: CategorySummaryRow[] } {
  const startMs = startDate ? dateStrToStartMs(startDate) : 0;
  const endMs = endDate ? dateStrToEndMs(endDate) : Number.MAX_SAFE_INTEGER;
  const prefix = memoPrefix.trim();

  const filtered = bankTxs.filter((tx) => {
    if (tx.withdrawal <= 0) return false;
    if (startDate && tx.dtMs < startMs) return false;
    if (endDate && tx.dtMs > endMs) return false;
    if (prefix && !tx.memo.includes(prefix)) return false;
    return true;
  });

  if (filtered.length === 0) {
    return { detail: [], summary: [] };
  }

  const detail: ExpenseDetailRow[] = filtered.map((tx) => ({
    거래일시: tx.date_str,
    카테고리: classifyExpense(tx.depositor, tx.memo, tx.type),
    기재내용: tx.depositor,
    메모: tx.memo,
    적요: tx.type,
    지출금액: tx.withdrawal,
  }));

  const agg = new Map<string, { count: number; sum: number }>();
  for (const row of detail) {
    const cur = agg.get(row.카테고리) ?? { count: 0, sum: 0 };
    cur.count += 1;
    cur.sum += row.지출금액;
    agg.set(row.카테고리, cur);
  }

  const total = Array.from(agg.values()).reduce((s, v) => s + v.sum, 0);
  const summary: CategorySummaryRow[] = Array.from(agg.entries())
    .map(([cat, v]) => ({
      카테고리: cat,
      건수: v.count,
      합계금액: v.sum,
      '비중(%)': total > 0 ? round1((v.sum / total) * 100) : 0,
    }))
    .sort((a, b) => b.합계금액 - a.합계금액);

  return { detail, summary };
}

export function buildIncomeSummary(
  bankTxs: BankTx[],
  startDate = '',
  endDate = '',
  roster?: string[] | null,
  musicCampAmounts?: number[] | null,
  duesRounds?: DuesRoundRule[] | null,
): { detail: IncomeDetailRow[]; summary: CategorySummaryRow[] } {
  const startMs = startDate ? dateStrToStartMs(startDate) : 0;
  const endMs = endDate ? dateStrToEndMs(endDate) : Number.MAX_SAFE_INTEGER;

  const filtered = bankTxs.filter((tx) => {
    if (tx.deposit <= 0) return false;
    if (startDate && tx.dtMs < startMs) return false;
    if (endDate && tx.dtMs > endMs) return false;
    return true;
  });

  if (filtered.length === 0) {
    return { detail: [], summary: [] };
  }

  const rosterSet = roster && roster.length > 0 ? new Set(roster.map((m) => m.replace(/\s+/g, ''))) : null;
  const mcSet = musicCampAmounts && musicCampAmounts.length > 0 ? new Set(musicCampAmounts.map((a) => Math.trunc(a))) : null;
  const duesMap = buildDuesAmountMap(duesRounds);

  const detail: IncomeDetailRow[] = filtered.map((tx) => ({
    거래일시: tx.date_str,
    카테고리: classifyIncome(tx.depositor, tx.memo, tx.deposit, rosterSet, mcSet, duesMap),
    기재내용: tx.depositor,
    메모: tx.memo,
    입금액: tx.deposit,
  }));

  const agg = new Map<string, { count: number; sum: number }>();
  for (const row of detail) {
    const cur = agg.get(row.카테고리) ?? { count: 0, sum: 0 };
    cur.count += 1;
    cur.sum += row.입금액;
    agg.set(row.카테고리, cur);
  }

  const total = Array.from(agg.values()).reduce((s, v) => s + v.sum, 0);
  const summary: CategorySummaryRow[] = Array.from(agg.entries())
    .map(([cat, v]) => ({
      카테고리: cat,
      건수: v.count,
      합계금액: v.sum,
      '비중(%)': total > 0 ? round1((v.sum / total) * 100) : 0,
    }))
    .sort((a, b) => b.합계금액 - a.합계금액);

  return { detail, summary };
}

function colLetter(colIdx0: number): string {
  return XLSX.utils.encode_col(colIdx0);
}

function applyColumnWidthsAndFormats(
  ws: XLSX.WorkSheet,
  aoa: unknown[][],
  amountCols0: number[],
): void {
  const colCount = aoa.reduce((m, row) => Math.max(m, row.length), 0);
  const widths: XLSX.ColInfo[] = [];
  for (let c = 0; c < colCount; c++) {
    let maxLen = 8;
    for (let r = 0; r < aoa.length; r++) {
      const v = aoa[r]?.[c];
      const text = v && typeof v === 'object' && 'f' in (v as object) ? '0,000,000' : String(v ?? '');
      maxLen = Math.max(maxLen, text.length);
    }
    widths.push({ wch: Math.min(Math.max(Math.round(maxLen * 1.45) + 4, 10), 42) });
  }
  ws['!cols'] = widths;

  for (let r = 1; r < aoa.length; r++) {
    for (const c of amountCols0) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && (cell.t === 'n' || cell.f)) {
        cell.z = '#,##0';
      }
    }
  }
}

function aoaToSheetWithFormulas(aoa: unknown[][], amountCols0: number[]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  applyColumnWidthsAndFormats(ws, aoa, amountCols0);
  return ws;
}

export function exportReconciliationExcel(
  roundName: string,
  memberStatus: MemberStatusRow[],
  matchedTx: MatchedTxRow[],
  reviewTx: ReviewTxRow[],
): Uint8Array {
  const wb = XLSX.utils.book_new();

  // Sheet 1: 단원별 납부현황
  const isPersonalized = memberStatus.length > 0 && memberStatus[0].청구금액 !== undefined;
  const cols1 = isPersonalized
    ? ['이름', '청구금액', '납부여부', '구분', '납부금액', '차액', '입금일시', '입금자명(원본)', '매칭방식', '비고']
    : ['이름', '납부여부', '구분', '납부금액', '입금일시', '입금자명(원본)', '매칭방식', '비고'];

  const aoa1: unknown[][] = [cols1];
  for (const row of memberStatus) {
    aoa1.push(
      cols1.map((k) => {
        if (k === '입금자명(원본)') return row['입금자명(원본)'] ?? row.기재내용 ?? '';
        return row[k] ?? '';
      }),
    );
  }
  const lastDataRow1 = aoa1.length; // 1-based Excel row index
  const statusCol0 = cols1.indexOf('납부여부');
  const amtCol0 = cols1.indexOf('납부금액');
  const totalRow1: unknown[] = new Array(cols1.length).fill('');
  totalRow1[0] = '합계 / 완납인원';
  totalRow1[1] = {
    t: 'n',
    f: `COUNTIF(${colLetter(statusCol0)}2:${colLetter(statusCol0)}${lastDataRow1},"o")`,
  };
  totalRow1[amtCol0] = {
    t: 'n',
    f: `SUM(${colLetter(amtCol0)}2:${colLetter(amtCol0)}${lastDataRow1})`,
  };
  aoa1.push(totalRow1);

  const amountCols1 = isPersonalized
    ? [cols1.indexOf('청구금액'), amtCol0, cols1.indexOf('차액')]
    : [amtCol0];
  const ws1 = aoaToSheetWithFormulas(aoa1, amountCols1);
  const safeSheet1 = `${roundName.slice(0, 25)}_납부현황`.replace(/[\\/?*[\]:]/g, '_');
  XLSX.utils.book_append_sheet(wb, ws1, safeSheet1);

  // Sheet 2: 매칭된 입금내역
  if (matchedTx.length > 0) {
    const cols2 = ['tx_id', '거래일시', '단원명', '기재내용', '입금액', '메모', '구분', '매칭방식'];
    const aoa2: unknown[][] = [cols2];
    for (const r of matchedTx) {
      aoa2.push(cols2.map((k) => r[k] ?? ''));
    }
    const lastRow2 = aoa2.length;
    const amtCol2 = cols2.indexOf('입금액');
    const totRow2: unknown[] = new Array(cols2.length).fill('');
    totRow2[0] = '합계';
    totRow2[amtCol2] = { t: 'n', f: `SUM(${colLetter(amtCol2)}2:${colLetter(amtCol2)}${lastRow2})` };
    aoa2.push(totRow2);
    XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoa2, [amtCol2]), '매칭된_입금내역');
  } else {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['매칭된 입금내역이 없습니다.']]), '매칭된_입금내역');
  }

  // Sheet 3: 확인필요 예외함
  if (reviewTx.length > 0) {
    const cols3 = ['tx_id', '우선순위', '거래일시', '기재내용', '입금액', '메모', '추정단원', '격리사유'];
    const aoa3: unknown[][] = [cols3];
    for (const r of reviewTx) {
      aoa3.push(cols3.map((k) => r[k] ?? ''));
    }
    XLSX.utils.book_append_sheet(
      wb,
      aoaToSheetWithFormulas(aoa3, [cols3.indexOf('입금액')]),
      '확인필요_예외함',
    );
  } else {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['확인 필요한 예외 거래가 없습니다.']]), '확인필요_예외함');
  }

  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

export function exportSettlementExcel(
  expenseDetail: ExpenseDetailRow[],
  expenseSummary: CategorySummaryRow[],
  incomeDetail: IncomeDetailRow[],
  incomeSummary: CategorySummaryRow[],
): Uint8Array {
  const wb = XLSX.utils.book_new();

  // 1) 지출_카테고리요약
  const expSumCols = ['카테고리', '건수', '합계금액', '비중(%)'];
  const aoaExpSum: unknown[][] = [expSumCols];
  for (const r of expenseSummary) {
    aoaExpSum.push([r.카테고리, r.건수, r.합계금액, r['비중(%)']]);
  }
  if (expenseSummary.length > 0) {
    const endR = aoaExpSum.length;
    aoaExpSum.push(['총 지출 합계', { t: 'n', f: `SUM(B2:B${endR})` }, { t: 'n', f: `SUM(C2:C${endR})` }, 100.0]);
  }
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaExpSum, [1, 2]), '지출_카테고리요약');

  // 2) 지출_상세내역
  const expDetCols = ['거래일시', '카테고리', '기재내용', '메모', '적요', '지출금액'];
  const aoaExpDet: unknown[][] = [expDetCols];
  for (const r of expenseDetail) {
    aoaExpDet.push([r.거래일시, r.카테고리, r.기재내용, r.메모, r.적요, r.지출금액]);
  }
  if (expenseDetail.length > 0) {
    const endR = aoaExpDet.length;
    aoaExpDet.push(['합계', '', '', '', '', { t: 'n', f: `SUM(F2:F${endR})` }]);
  }
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaExpDet, [5]), '지출_상세내역');

  // 3) 수입_카테고리요약
  const incSumCols = ['카테고리', '건수', '합계금액', '비중(%)'];
  const aoaIncSum: unknown[][] = [incSumCols];
  for (const r of incomeSummary) {
    aoaIncSum.push([r.카테고리, r.건수, r.합계금액, r['비중(%)']]);
  }
  if (incomeSummary.length > 0) {
    const endR = aoaIncSum.length;
    aoaIncSum.push(['총 수입 합계', { t: 'n', f: `SUM(B2:B${endR})` }, { t: 'n', f: `SUM(C2:C${endR})` }, 100.0]);
  }
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaIncSum, [1, 2]), '수입_카테고리요약');

  // 4) 수입_상세내역
  const incDetCols = ['거래일시', '카테고리', '기재내용', '메모', '입금액'];
  const aoaIncDet: unknown[][] = [incDetCols];
  for (const r of incomeDetail) {
    aoaIncDet.push([r.거래일시, r.카테고리, r.기재내용, r.메모, r.입금액]);
  }
  if (incomeDetail.length > 0) {
    const endR = aoaIncDet.length;
    aoaIncDet.push(['합계', '', '', '', { t: 'n', f: `SUM(E2:E${endR})` }]);
  }
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaIncDet, [4]), '수입_상세내역');

  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}
