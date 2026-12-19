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

export const EXPENSE_CATEGORY_OPTIONS: string[] = [
  ...EXPENSE_RULES.map(([cat]) => cat),
  '기타 지출',
];

export const INCOME_CATEGORY_OPTIONS: string[] = [
  '1차 연주회비',
  '2차 연주회비',
  '3차 연주회비',
  '연주회비/정기회비',
  '뮤캠/음캠 정산',
  '후원금',
  '후원금 (미표기 추정)',
  '학교 지원금',
  '티켓/아트센터 정산',
  '굿즈 판매',
  '지각비/활동비',
  '예금 이자',
  '뒤풀이/기타 입금',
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
  isIgnoredFromDues = false,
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

  // 명단에 없는 OB 기수 표기('32기김철수' 등)는 연주회비보다 후원금(미표기 추정) 우선
  if (rosterSet && rosterSet.size > 0 && !inRoster && /\d+기/.test(depositor)) {
    return '후원금 (미표기 추정)';
  }

  // 연주회비에서 '회비 제외'로 명시한 거래가 아닌 경우, 연주회비 기준·할증 금액 우선 분류
  if (!isIgnoredFromDues && duesAmountMap !== null && duesAmountMap.has(amount)) {
    return duesAmountMap.get(amount)!;
  }

  // 뮤캠 금액 매칭은 단원이거나 연주회비와 겹치지 않는 금액일 때만 적용 (연주회비 납치 방지)
  if (musicCampAmounts && musicCampAmounts.size > 0 && (inRoster || !duesAmountMap?.has(amount))) {
    for (const mc of musicCampAmounts) {
      if (amount - mc >= 0 && amount - mc <= 500) {
        return '뮤캠/음캠 정산';
      }
    }
  }

  if (rosterSet && rosterSet.size > 0 && !inRoster) {
    if (amount >= 50000 && amount % 10000 === 0) {
      return '후원금 (미표기 추정)';
    }
  }

  if (duesAmountMap !== null) {
    return '뒤풀이/기타 입금';
  }

  if (!isIgnoredFromDues && [70000, 77000, 50000, 55000, 54800].includes(amount)) {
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
  categoryOverrides?: Record<string, string> | null,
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
    tx_id: tx.tx_id,
    거래일시: tx.date_str,
    카테고리:
      categoryOverrides?.[tx.tx_key] ||
      categoryOverrides?.[String(tx.tx_id)] ||
      classifyExpense(tx.depositor, tx.memo, tx.type),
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
  categoryOverrides?: Record<string, string> | null,
  manualLinkedRoundByTxKey?: Record<string, string> | null,
  ignoredDuesTxKeys?: Set<string> | null,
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
    tx_id: tx.tx_id,
    거래일시: tx.date_str,
    카테고리:
      categoryOverrides?.[tx.tx_key] ||
      categoryOverrides?.[String(tx.tx_id)] ||
      manualLinkedRoundByTxKey?.[tx.tx_key] ||
      classifyIncome(
        tx.depositor,
        tx.memo,
        tx.deposit,
        rosterSet,
        mcSet,
        duesMap,
        Boolean(ignoredDuesTxKeys?.has(tx.tx_key)),
      ),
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
    let maxLen = 6;
    for (let r = 0; r < aoa.length; r++) {
      const v = aoa[r]?.[c];
      const text = v && typeof v === 'object' && 'f' in (v as object) ? '00,000,000' : String(v ?? '');
      maxLen = Math.max(maxLen, text.length);
    }
    widths.push({ wch: Math.min(Math.max(Math.round(maxLen * 1.45) + 3, 9), 42) });
  }
  ws['!cols'] = widths;

  for (let r = 0; r < aoa.length; r++) {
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

/**
 * SKKUO 정통 회계 양식과 동일한 구조의 연주회비/뮤캠 정산 엑셀 생성:
 * - (균등 연주회비일 때) 시트 1: 기존 SKKUO 2단 명단(A:B, C:D o/x) + F열 마지막 체크(미납자) + H~J열 우측 요약 박스
 * - 시트 2: 단원별 상세현황 (COUNTIF / SUM 수식 포함)
 * - 시트 3: 매칭된 입금내역 (SUM 수식 포함)
 * - 시트 4: 확인필요 예외함
 */
export function exportReconciliationExcel(
  roundName: string,
  memberStatus: MemberStatusRow[],
  matchedTx: MatchedTxRow[],
  reviewTx: ReviewTxRow[],
  targetAmount = 0,
  surchargeAmount = 0,
): Uint8Array {
  const wb = XLSX.utils.book_new();
  const isPersonalized = memberStatus.length > 0 && memberStatus[0].청구금액 !== undefined;
  const RESERVED_SHEETS = new Set(['단원별_상세현황', '매칭된_입금내역', '확인필요_예외함', 'history', '_skkuo_sync']);
  let safeRound = (roundName || '정산결과')
    .replace(/[\\/?*[\]:]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!safeRound) safeRound = '정산결과';
  if (RESERVED_SHEETS.has(safeRound.toLowerCase())) safeRound = `${safeRound}_명단`;
  safeRound = safeRound.slice(0, 25);

  // (균등 연주회비) Sheet 1: SKKUO 정통 2단 양식 (40th_autumn_concert.xlsx 동일 레이아웃)
  if (!isPersonalized && memberStatus.length > 0) {
    const amtLabel = targetAmount > 0 ? `${roundName}(${targetAmount.toLocaleString('ko-KR')})` : roundName;
    const half = Math.ceil(memberStatus.length / 2);
    const leftList = memberStatus.slice(0, half);
    const rightList = memberStatus.slice(half);
    const unpaidList = memberStatus.filter((r) => r.납부여부 === 'x').map((r) => r.이름);
    const paidRows = memberStatus.filter((r) => r.납부여부 === 'o');
    const lateCount = paidRows.filter((r) => r.구분.includes('할증')).length;
    const totalCollected = paidRows.reduce((s, r) => s + Number(r.납부금액 ?? 0), 0);
    const surchargeCollected = lateCount * surchargeAmount;
    const baseCollected = totalCollected - surchargeCollected;

    const totalRows = Math.max(half + 1, unpaidList.length + 2, 7);
    const aoa2Col: unknown[][] = Array.from({ length: totalRows }, () => new Array(10).fill(''));

    // 1행 헤더 (A:B, C:D)
    aoa2Col[0][0] = '이름';
    aoa2Col[0][1] = amtLabel;
    aoa2Col[0][2] = '이름';
    aoa2Col[0][3] = amtLabel;

    // 2단 명단 채우기 (o / x)
    for (let i = 0; i < half; i++) {
      const L = leftList[i];
      if (L) {
        aoa2Col[i + 1][0] = L.이름;
        aoa2Col[i + 1][1] = L.납부여부;
      }
      const R = rightList[i];
      if (R) {
        aoa2Col[i + 1][2] = R.이름;
        aoa2Col[i + 1][3] = R.납부여부;
      }
    }

    // F열: 마지막 체크 (미납자 명단)
    aoa2Col[1][5] = '마지막 체크(미납)';
    if (unpaidList.length === 0) {
      aoa2Col[2][5] = '전원 완납';
    } else {
      unpaidList.forEach((nm, idx) => {
        aoa2Col[idx + 2][5] = nm;
      });
    }

    // H~J열: 우측 요약 박스 (기존 40회 양식과 동일한 위치/수식)
    const lastMemberRow = half + 1;
    aoa2Col[1][7] = roundName;
    aoa2Col[1][8] = '할증(10%)';
    aoa2Col[1][9] = '총 수납액';

    // 3행: 완납 인원 (살아있는 COUNTIF 수식) / 할증 인원
    aoa2Col[2][7] = {
      t: 'n',
      f: `COUNTIF(B2:B${lastMemberRow},"o")+COUNTIF(D2:D${lastMemberRow},"o")`,
    };
    aoa2Col[2][8] = lateCount;
    aoa2Col[2][9] = '명';

    // 4행: 단가 (기준액 / 할증액)
    aoa2Col[3][7] = targetAmount;
    aoa2Col[3][8] = surchargeAmount;
    aoa2Col[3][9] = '원(단가)';

    // 5행: 합계 (정상 + 할증 = 총 수납액 SUM 수식)
    aoa2Col[4][7] = baseCollected;
    aoa2Col[4][8] = surchargeCollected;
    aoa2Col[4][9] = { t: 'n', f: 'SUM(H5:I5)' };

    const ws2Col = aoaToSheetWithFormulas(aoa2Col, [7, 8, 9]);
    XLSX.utils.book_append_sheet(wb, ws2Col, safeRound);
  }

  // Sheet 2 (또는 뮤캠 시트 1): 단원별 상세현황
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
  const lastDataRow1 = aoa1.length;
  const statusCol0 = cols1.indexOf('납부여부');
  const amtCol0 = cols1.indexOf('납부금액');
  const totalRow1: unknown[] = new Array(cols1.length).fill('');
  totalRow1[0] = '합계 / 완납인원';
  if (memberStatus.length > 0) {
    if (isPersonalized) {
      totalRow1[1] = { t: 'n', f: `SUM(B2:B${lastDataRow1})` };
      totalRow1[statusCol0] = {
        t: 'n',
        f: `COUNTIF(${colLetter(statusCol0)}2:${colLetter(statusCol0)}${lastDataRow1},"o")`,
      };
      totalRow1[amtCol0] = {
        t: 'n',
        f: `SUM(${colLetter(amtCol0)}2:${colLetter(amtCol0)}${lastDataRow1})`,
      };
      const diffCol0 = cols1.indexOf('차액');
      if (diffCol0 >= 0) {
        totalRow1[diffCol0] = {
          t: 'n',
          f: `SUM(${colLetter(diffCol0)}2:${colLetter(diffCol0)}${lastDataRow1})`,
        };
      }
    } else {
      totalRow1[1] = {
        t: 'n',
        f: `COUNTIF(${colLetter(statusCol0)}2:${colLetter(statusCol0)}${lastDataRow1},"o")`,
      };
      totalRow1[amtCol0] = {
        t: 'n',
        f: `SUM(${colLetter(amtCol0)}2:${colLetter(amtCol0)}${lastDataRow1})`,
      };
    }
  }
  aoa1.push(totalRow1);

  const amountCols1 = isPersonalized
    ? [cols1.indexOf('청구금액'), amtCol0, cols1.indexOf('차액')]
    : [amtCol0];
  const ws1 = aoaToSheetWithFormulas(aoa1, amountCols1);
  XLSX.utils.book_append_sheet(wb, ws1, isPersonalized ? `${safeRound}_납부현황` : '단원별_상세현황');

  // 매칭된 입금내역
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

  // 확인필요 예외함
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

/**
 * SKKUO 정통 결산 양식(40th_autumn_concert.xlsx) 기반 전체 결산 엑셀 생성:
 * - 시트 1: 지출 내역 (카테고리별 그룹화 + F열 항목별 총액 =SUM(E{start}:E{end}) + 2행 총 지출 =SUM(F4:F{end}))
 * - 시트 2: 후원 목록 (이름 | 금액 + 우측 총 후원금 =SUM(B2:B{end}) 요약 박스)
 * - 시트 3: 지출_카테고리요약
 * - 시트 4: 수입_카테고리요약
 * - 시트 5: 수입_상세내역
 */
export function exportSettlementExcel(
  expenseDetail: ExpenseDetailRow[],
  expenseSummary: CategorySummaryRow[],
  incomeDetail: IncomeDetailRow[],
  incomeSummary: CategorySummaryRow[],
): Uint8Array {
  const wb = XLSX.utils.book_new();

  // 1) 지출 내역 (기존 SKKUO 양식: 카테고리별 그룹화 + F열 소계 SUM + 2행 총 지출 SUM)
  const aoaExpForm: unknown[][] = [
    ['', '', 'SKKUO 연주회 지출 내역', '', '', ''],
    ['', '', '', '', '총 지출', ''],
    ['거래일시', '항목(카테고리)', '거래처·기재내용', '메모', '상세금액(₩)', '항목별 총액(₩)'],
  ];

  // 카테고리 요약 순서(합계금액 큰 순)대로 그룹화
  const catOrder = expenseSummary.map((s) => s.카테고리);
  const groupedExp = new Map<string, ExpenseDetailRow[]>();
  for (const row of expenseDetail) {
    const list = groupedExp.get(row.카테고리) ?? [];
    list.push(row);
    groupedExp.set(row.카테고리, list);
  }
  const orderedCats = [
    ...catOrder.filter((c) => groupedExp.has(c)),
    ...Array.from(groupedExp.keys()).filter((c) => !catOrder.includes(c)),
  ];

  for (const cat of orderedCats) {
    const items = groupedExp.get(cat) ?? [];
    if (items.length === 0) continue;
    const startRow1Based = aoaExpForm.length + 1;
    const endRow1Based = startRow1Based + items.length - 1;
    items.forEach((item, idx) => {
      aoaExpForm.push([
        item.거래일시,
        idx === 0 ? cat : '',
        item.기재내용,
        item.메모,
        item.지출금액,
        idx === 0 ? { t: 'n', f: `SUM(E${startRow1Based}:E${endRow1Based})` } : '',
      ]);
    });
  }

  const lastExpRow = aoaExpForm.length;
  if (lastExpRow >= 4) {
    aoaExpForm[1][5] = { t: 'n', f: `SUM(F4:F${lastExpRow})` };
  } else {
    aoaExpForm[1][5] = 0;
  }
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaExpForm, [4, 5]), '지출 내역');

  // 2) 후원 목록 (기존 SKKUO 양식: 이름 | 금액 + 우측 총 후원금 SUM 박스)
  const donors = incomeDetail.filter((r) => r.카테고리.includes('후원'));
  const donorRowsCount = Math.max(donors.length + 1, 5);
  const aoaDonors: unknown[][] = Array.from({ length: donorRowsCount }, () => new Array(8).fill(''));
  aoaDonors[0][0] = '이름(입금자)';
  aoaDonors[0][1] = '금액';
  aoaDonors[0][2] = '구분';
  aoaDonors[0][3] = '거래일시';
  aoaDonors[0][4] = '메모';
  donors.forEach((d, idx) => {
    aoaDonors[idx + 1][0] = d.기재내용;
    aoaDonors[idx + 1][1] = d.입금액;
    aoaDonors[idx + 1][2] = d.카테고리;
    aoaDonors[idx + 1][3] = d.거래일시;
    aoaDonors[idx + 1][4] = d.메모;
  });
  aoaDonors[1][6] = '총 후원 건수';
  aoaDonors[1][7] = donors.length > 0 ? { t: 'n', f: `COUNTA(A2:A${donors.length + 1})` } : 0;
  aoaDonors[2][6] = '총 후원금';
  aoaDonors[2][7] = donors.length > 0 ? { t: 'n', f: `SUM(B2:B${donors.length + 1})` } : 0;
  XLSX.utils.book_append_sheet(wb, aoaToSheetWithFormulas(aoaDonors, [1, 7]), '후원 목록');

  // 3) 지출_카테고리요약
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

  // 4) 수입_카테고리요약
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

  // 5) 수입_상세내역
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
