import type { DepositCluster, MatchSummary, MemberStatusRow, ReviewTxRow } from '../types';
import { type BankTx, dateStrToEndMs, dateStrToStartMs } from './parsers';

export const DEFAULT_EXCLUDE_KEYWORDS = [
  '후원',
  '뮤캠',
  '음캠',
  '활동비',
  '지각비',
  '굿즈',
  '반환',
  '이자',
] as const;

export interface ManualLinkEntry {
  member: string;
  amount: number | null;
}

export interface MatchConfig {
  round_name: string;
  target_amount: number;
  start_date: string;
  end_date: string;
  surcharge_amount?: number;
  tolerance?: number;
  exclude_keywords?: readonly string[];
  auto_hide_non_roster_excluded?: boolean;
  manual_links?: Record<number, ManualLinkEntry>;
  ignored_tx_ids?: Set<number>;
  member_overrides?: Record<string, 'paid' | 'unpaid'>;
}

export interface MatchedTxRow extends Record<string, unknown> {
  tx_id: number;
  거래일시: string;
  단원명: string;
  기재내용: string;
  입금액: number;
  메모: string;
  구분: string;
  매칭방식: string;
}

export interface MatchResult {
  member_status: MemberStatusRow[];
  matched_tx: MatchedTxRow[];
  review_tx: ReviewTxRow[];
  unpaid_members: string[];
  summary: MatchSummary;
}

function cleanText(text: string): string {
  return String(text ?? '').replace(/\s+/g, '');
}

function fmtComma(n: number): string {
  return Math.trunc(n).toLocaleString('en-US');
}

function fmtSignedComma(n: number): string {
  const v = Math.trunc(n);
  return `${v >= 0 ? '+' : '-'}${Math.abs(v).toLocaleString('en-US')}`;
}

export function detectDepositClusters(
  bankTxs: BankTx[],
  targetAmount: number,
  surchargeAmount = 0,
  gapDays = 4,
  minCount = 5,
): DepositCluster[] {
  const amts = new Set<number>([targetAmount]);
  if (surchargeAmount > 0) amts.add(targetAmount + surchargeAmount);

  const sub = bankTxs.filter((tx) => amts.has(tx.deposit)).sort((a, b) => a.dtMs - b.dtMs);
  if (sub.length === 0) return [];

  const clusters: DepositCluster[] = [];
  let curStart = sub[0];
  let curEnd = sub[0];
  let curCnt = 1;

  const pushCluster = () => {
    if (curCnt >= minCount) {
      const startIso = curStart.date_str.slice(0, 10);
      const endIso = curEnd.date_str.slice(0, 10);
      const startMmDd = `${startIso.slice(5, 7)}/${startIso.slice(8, 10)}`;
      const endMmDd = `${endIso.slice(5, 7)}/${endIso.slice(8, 10)}`;
      clusters.push({
        start: startIso,
        end: endIso,
        count: curCnt,
        label: `${startMmDd}~${endMmDd} (${curCnt}건)`,
      });
    }
  };

  for (let i = 1; i < sub.length; i++) {
    const tx = sub[i];
    const diffDays = Math.floor((tx.dtMs - curEnd.dtMs) / 86_400_000);
    if (diffDays <= gapDays) {
      curEnd = tx;
      curCnt += 1;
    } else {
      pushCluster();
      curStart = tx;
      curEnd = tx;
      curCnt = 1;
    }
  }
  pushCluster();

  return clusters;
}

export function findRosterMatches(depositor: string, roster: string[]): string[] {
  const cleanDep = cleanText(depositor);
  if (!cleanDep) return [];

  for (const name of roster) {
    if (cleanDep === cleanText(name)) {
      return [name];
    }
  }

  return roster.filter((name) => {
    const cn = cleanText(name);
    return cn.length > 0 && cleanDep.includes(cn);
  });
}

function detectKeywordConflict(depositor: string, memo: string, keywords: readonly string[]): string[] {
  const combined = `${depositor} ${memo}`;
  return keywords.filter((kw) => kw.length > 0 && combined.includes(kw));
}

function amountMatches(amount: number, target: number, tolerance: number): boolean {
  if (tolerance <= 0) return amount === target;
  return amount >= target && amount <= target + tolerance;
}

function findSubsetSum(
  txRows: BankTx[],
  validTargets: Array<[number, string]>,
  tolerance = 0,
  maxCombo = 3,
): [BankTx[], string] | null {
  const n = txRows.length;
  const maxK = Math.min(maxCombo, n);

  const search = (k: number, startIdx: number, acc: BankTx[]): [BankTx[], string] | null => {
    if (acc.length === k) {
      const total = acc.reduce((sum, item) => sum + item.deposit, 0);
      for (const [targetVal, label] of validTargets) {
        if (amountMatches(total, targetVal, tolerance)) {
          return [[...acc], label];
        }
      }
      return null;
    }
    for (let i = startIdx; i <= n - (k - acc.length); i++) {
      acc.push(txRows[i]);
      const hit = search(k, i + 1, acc);
      if (hit) return hit;
      acc.pop();
    }
    return null;
  };

  for (let k = 2; k <= maxK; k++) {
    const hit = search(k, 0, []);
    if (hit) return hit;
  }
  return null;
}

export function reconcilePayments(bankTxs: BankTx[], roster: string[], config: MatchConfig): MatchResult {
  const surchargeAmount = config.surcharge_amount ?? 0;
  const tolerance = config.tolerance ?? 0;
  const excludeKeywords = config.exclude_keywords ?? DEFAULT_EXCLUDE_KEYWORDS;
  const autoHideNonRoster = config.auto_hide_non_roster_excluded ?? true;
  const manualLinks = config.manual_links ?? {};
  const ignoredTxIds = config.ignored_tx_ids ?? new Set<number>();

  const startMs = dateStrToStartMs(config.start_date);
  const endMs = dateStrToEndMs(config.end_date);

  const windowTxs = bankTxs.filter(
    (tx) => tx.deposit > 0 && tx.dtMs >= startMs && tx.dtMs <= endMs,
  );
  const windowById = new Map<number, BankTx>(windowTxs.map((tx) => [tx.tx_id, tx]));

  const lateTarget = surchargeAmount > 0 ? config.target_amount + surchargeAmount : null;

  const memberRecords = new Map<string, MemberStatusRow>();
  for (const name of roster) {
    memberRecords.set(name, {
      이름: name,
      납부여부: 'x',
      구분: '미납',
      납부금액: 0,
      입금일시: '',
      '입금자명(원본)': '',
      기재내용: '',
      매칭방식: '',
      비고: '',
    });
  }

  const matchedTxRecords: MatchedTxRow[] = [];
  const reviewTxRecords: ReviewTxRow[] = [];
  const usedTxIds = new Set<number>(ignoredTxIds);

  const registerPayment = (
    member: string,
    txList: BankTx[],
    statusLabel: string,
    methodLabel: string,
    note = '',
  ) => {
    const totalAmt = txList.reduce((sum, t) => sum + t.deposit, 0);
    const rec = memberRecords.get(member)!;
    const origDeps = txList.map((t) => t.depositor).join(' / ');
    rec.납부여부 = 'o';
    rec.구분 = statusLabel;
    rec.납부금액 = totalAmt;
    rec.입금일시 = txList.map((t) => t.date_str).join(' / ');
    rec['입금자명(원본)'] = origDeps;
    rec.기재내용 = origDeps;
    rec.매칭방식 = methodLabel;
    rec.비고 = note;

    for (const t of txList) {
      usedTxIds.add(t.tx_id);
      matchedTxRecords.push({
        tx_id: t.tx_id,
        거래일시: t.date_str,
        단원명: member,
        기재내용: t.depositor,
        입금액: t.deposit,
        메모: t.memo,
        구분: statusLabel,
        매칭방식: methodLabel,
      });
    }
  };

  // 0단계: 수동 연결 우선 반영
  for (const [txIdKey, linkInfo] of Object.entries(manualLinks)) {
    const txId = Number(txIdKey);
    const linkedMember = linkInfo.member;
    const recognizedAmt = linkInfo.amount;
    if (ignoredTxIds.has(txId) || !memberRecords.has(linkedMember)) continue;
    const row = windowById.get(txId);
    if (!row) continue;

    const origAmt = row.deposit;
    const effAmt = recognizedAmt !== null && recognizedAmt !== undefined ? Math.trunc(recognizedAmt) : origAmt;
    const rowForReg: BankTx = { ...row, deposit: effAmt };

    let label = '수동완납';
    if (lateTarget !== null && amountMatches(effAmt, lateTarget, tolerance)) {
      label = '할증완납(수동)';
    } else if (amountMatches(effAmt, config.target_amount, tolerance)) {
      label = '정상완납(수동)';
    }
    const extraNote =
      effAmt !== origAmt ? `원본입금 ${fmtComma(origAmt)}원 중 ${fmtComma(effAmt)}원 인정` : row.memo;
    registerPayment(linkedMember, [rowForReg], label, '수동연결', extraNote);
  }

  // 1단계: 단건 금액 일치 매칭
  for (const row of windowTxs) {
    if (usedTxIds.has(row.tx_id)) continue;

    const amt = row.deposit;
    const isNormal = amountMatches(amt, config.target_amount, tolerance);
    const isLate = lateTarget !== null && amountMatches(amt, lateTarget, tolerance);
    if (!isNormal && !isLate) continue;

    const statusLabel = isLate ? '할증완납' : '정상완납';
    const conflicts = detectKeywordConflict(row.depositor, row.memo, excludeKeywords);
    const candidates = findRosterMatches(row.depositor, roster);

    if (conflicts.length > 0) {
      if (autoHideNonRoster && candidates.length === 0) {
        usedTxIds.add(row.tx_id);
        continue;
      }
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: candidates.length > 0 ? '1순위(단원)' : '2순위(외부/후원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: amt,
        메모: row.memo,
        추정단원: candidates.length > 0 ? candidates.join(', ') : '-',
        격리사유: `제외 키워드 감지(${conflicts.join(', ')}) — 회비 여부 확인 필요`,
      });
      usedTxIds.add(row.tx_id);
      continue;
    }

    if (candidates.length === 1) {
      const member = candidates[0];
      if (memberRecords.get(member)!.납부여부 === 'o') {
        reviewTxRecords.push({
          tx_id: row.tx_id,
          우선순위: '1순위(단원)',
          거래일시: row.date_str,
          기재내용: row.depositor,
          입금액: amt,
          메모: row.memo,
          추정단원: member,
          격리사유: '중복 입금 의심 (이미 완납 처리된 단원)',
        });
        usedTxIds.add(row.tx_id);
      } else {
        const method = cleanText(row.depositor) === cleanText(member) ? '정확일치' : '부분일치(노이즈제거)';
        const baseRef = isLate && lateTarget !== null ? lateTarget : config.target_amount;
        const note = tolerance > 0 && amt !== baseRef ? `오차 +${fmtComma(amt - baseRef)}원` : '';
        registerPayment(member, [row], statusLabel, method, note);
      }
    } else if (candidates.length > 1) {
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: '1순위(단원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: amt,
        메모: row.memo,
        추정단원: candidates.join(', '),
        격리사유: '복수 단원 매칭 (동명이인/부분중복 확인 필요)',
      });
      usedTxIds.add(row.tx_id);
    } else {
      // 회비 기준금액(또는 할증금액)과 정확히 일치하는 명단 미일치 건은
      // 부모님/가족 명의 대리입금 가능성이 높으므로 1순위로 올려 일괄 제외 사고 방지
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: '1순위(단원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: amt,
        메모: row.memo,
        추정단원: '-',
        격리사유: '대리입금 의심 (회비 금액 일치 · 타인명의/오타 확인 필요)',
      });
      usedTxIds.add(row.tx_id);
    }
  }

  // 2-A: 정상완납 후 할증금 별도 입금 결합
  if (surchargeAmount > 0) {
    for (const row of windowTxs) {
      if (usedTxIds.has(row.tx_id)) continue;
      if (row.deposit !== surchargeAmount) continue;
      if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;
      const candidates = findRosterMatches(row.depositor, roster);
      if (candidates.length === 1) {
        const member = candidates[0];
        const rec = memberRecords.get(member)!;
        if (rec.납부여부 === 'o' && rec.구분 === '정상완납') {
          rec.구분 = '할증완납(분할)';
          rec.납부금액 += row.deposit;
          rec.입금일시 += ` / ${row.date_str}`;
          const nextOrig = `${String(rec['입금자명(원본)'] ?? '')} / ${row.depositor}`;
          rec['입금자명(원본)'] = nextOrig;
          rec.기재내용 = nextOrig;
          rec.매칭방식 = '분할할증결합';
          usedTxIds.add(row.tx_id);
          matchedTxRecords.push({
            tx_id: row.tx_id,
            거래일시: row.date_str,
            단원명: member,
            기재내용: row.depositor,
            입금액: row.deposit,
            메모: row.memo,
            구분: '할증완납(분할)',
            매칭방식: '분할할증결합',
          });
        }
      }
    }
  }

  // 2-B: 미납 단원 분할 입금 합산 탐색
  const validTargets: Array<[number, string]> = [];
  if (lateTarget !== null) validTargets.push([lateTarget, '할증완납(분할)']);
  validTargets.push([config.target_amount, '분할완납']);

  for (const member of roster) {
    if (memberRecords.get(member)!.납부여부 === 'o') continue;
    const memberTxs: BankTx[] = [];
    for (const row of windowTxs) {
      if (usedTxIds.has(row.tx_id)) continue;
      if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;
      if (findRosterMatches(row.depositor, roster).includes(member)) {
        memberTxs.push(row);
      }
    }
    if (memberTxs.length >= 2) {
      const found = findSubsetSum(memberTxs, validTargets, tolerance);
      if (found) {
        const [comboRows, label] = found;
        registerPayment(member, comboRows, label, '분할입금합산', `${comboRows.length}건 합산`);
      }
    }
  }

  // 2-C: 미납 단원의 초과/합산 입금 의심 건 검토함 자동 격리
  for (const row of windowTxs) {
    if (usedTxIds.has(row.tx_id) || row.deposit <= config.target_amount) continue;
    if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;
    const candidates = findRosterMatches(row.depositor, roster);
    const unpaidCands = candidates.filter((c) => memberRecords.get(c)!.납부여부 === 'x');
    if (unpaidCands.length > 0) {
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: '1순위(단원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: row.deposit,
        메모: row.memo,
        추정단원: unpaidCands.join(', '),
        격리사유: `합산 입금 의심 (1+2차 일괄납부 등 초과금액 +${fmtComma(row.deposit - config.target_amount)}원)`,
      });
      usedTxIds.add(row.tx_id);
    }
  }

  // 3단계: 단원별 수동 완납/미납 오버라이드 적용
  const overrides = config.member_overrides ?? {};
  for (const [member, status] of Object.entries(overrides)) {
    const rec = memberRecords.get(member);
    if (!rec) continue;
    if (status === 'paid' && rec.납부여부 === 'x') {
      rec.납부여부 = 'o';
      rec.구분 = '수동완납';
      rec.납부금액 = config.target_amount;
      rec.매칭방식 = '수동조정';
      rec.비고 = '직접 완납 처리';
    } else if (status === 'unpaid' && rec.납부여부 === 'o') {
      rec.납부여부 = 'x';
      rec.구분 = '미납(수동조정)';
      rec.납부금액 = 0;
      rec.입금일시 = '';
      rec['입금자명(원본)'] = '';
      rec.기재내용 = '';
      rec.매칭방식 = '수동조정';
      rec.비고 = '직접 미납 처리';
      for (let i = matchedTxRecords.length - 1; i >= 0; i--) {
        if (matchedTxRecords[i].단원명 === member) {
          matchedTxRecords.splice(i, 1);
        }
      }
    }
  }

  const memberStatus = Array.from(memberRecords.values());
  const unpaidMembers = memberStatus.filter((r) => r.납부여부 === 'x').map((r) => r.이름);
  const paidRows = memberStatus.filter((r) => r.납부여부 === 'o');
  const lateCnt = paidRows.filter((r) => r.구분.includes('할증')).length;
  const splitCnt = paidRows.filter((r) => r.구분.includes('분할')).length;
  const collected = paidRows.reduce((sum, r) => sum + r.납부금액, 0);

  return {
    member_status: memberStatus,
    matched_tx: matchedTxRecords,
    review_tx: reviewTxRecords,
    unpaid_members: unpaidMembers,
    summary: {
      total_members: roster.length,
      paid_count: paidRows.length,
      unpaid_count: unpaidMembers.length,
      late_count: lateCnt,
      split_count: splitCnt,
      review_count: reviewTxRecords.length,
      collected_amount: collected,
      expected_base_amount: roster.length * config.target_amount,
    },
  };
}

export function reconcilePersonalizedPayments(
  bankTxs: BankTx[],
  memberTargets: Record<string, number>,
  _roundName: string,
  startDate: string,
  endDate: string,
  tolerance = 500,
  excludeKeywords: readonly string[] = ['후원', '지각비', '굿즈', '반환', '이자'],
  manualLinks: Record<number, ManualLinkEntry> = {},
  ignoredTxIds: Set<number> = new Set<number>(),
  memberOverrides: Record<string, 'paid' | 'unpaid'> = {},
): MatchResult {
  const roster = Object.keys(memberTargets);
  const startMs = dateStrToStartMs(startDate);
  const endMs = dateStrToEndMs(endDate);

  const windowTxs = bankTxs.filter(
    (tx) => tx.deposit > 0 && tx.dtMs >= startMs && tx.dtMs <= endMs,
  );
  const windowById = new Map<number, BankTx>(windowTxs.map((tx) => [tx.tx_id, tx]));

  const memberRecords = new Map<string, MemberStatusRow>();
  for (const [name, targetAmt] of Object.entries(memberTargets)) {
    const t = Math.trunc(targetAmt);
    memberRecords.set(name, {
      이름: name,
      청구금액: t,
      납부여부: 'x',
      구분: '미납',
      납부금액: 0,
      차액: -t,
      입금일시: '',
      '입금자명(원본)': '',
      기재내용: '',
      매칭방식: '',
      비고: '',
    });
  }

  const matchedTxRecords: MatchedTxRow[] = [];
  const reviewTxRecords: ReviewTxRow[] = [];
  const usedTxIds = new Set<number>(ignoredTxIds);

  const register = (member: string, txList: BankTx[], status: string, method: string, note = '') => {
    const totalAmt = txList.reduce((sum, t) => sum + t.deposit, 0);
    const rec = memberRecords.get(member)!;
    const origDeps = txList.map((t) => t.depositor).join(' / ');
    rec.납부여부 = 'o';
    rec.구분 = status;
    rec.납부금액 = totalAmt;
    rec.차액 = totalAmt - Number(rec.청구금액 ?? 0);
    rec.입금일시 = txList.map((t) => t.date_str).join(' / ');
    rec['입금자명(원본)'] = origDeps;
    rec.기재내용 = origDeps;
    rec.매칭방식 = method;
    rec.비고 = note;

    for (const t of txList) {
      usedTxIds.add(t.tx_id);
      matchedTxRecords.push({
        tx_id: t.tx_id,
        거래일시: t.date_str,
        단원명: member,
        기재내용: t.depositor,
        입금액: t.deposit,
        메모: t.memo,
        구분: status,
        매칭방식: method,
      });
    }
  };

  // 0단계: 수동 연결
  for (const [txIdKey, linkInfo] of Object.entries(manualLinks)) {
    const txId = Number(txIdKey);
    const linkedMember = linkInfo.member;
    const recAmt = linkInfo.amount;
    if (ignoredTxIds.has(txId) || !memberRecords.has(linkedMember)) continue;
    const row = windowById.get(txId);
    if (!row) continue;

    const origAmt = row.deposit;
    const effAmt = recAmt !== null && recAmt !== undefined ? Math.trunc(recAmt) : origAmt;
    const rowReg: BankTx = { ...row, deposit: effAmt };
    const note = effAmt !== origAmt ? `원본입금 ${fmtComma(origAmt)}원 중 ${fmtComma(effAmt)}원 인정` : row.memo;
    register(linkedMember, [rowReg], '수동완납', '수동연결', note);
  }

  // 1단계: 개인 청구금액 단건 매칭
  for (const row of windowTxs) {
    if (usedTxIds.has(row.tx_id)) continue;
    if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;

    const candidates = findRosterMatches(row.depositor, roster);
    if (candidates.length !== 1) continue;

    const member = candidates[0];
    if (memberRecords.get(member)!.납부여부 === 'o') continue;

    const amt = row.deposit;
    const target = Math.trunc(memberTargets[member]);
    if (amountMatches(amt, target, tolerance)) {
      const diff = amt - target;
      const method = cleanText(row.depositor) === cleanText(member) ? '정확일치' : '부분일치(노이즈제거)';
      const status = diff === 0 ? '완납' : '완납(반올림)';
      const note = diff > 0 ? `반올림 +${fmtComma(diff)}원` : '';
      register(member, [row], status, method, note);
    }
  }

  // 2단계: 미납 단원 분할 입금 합산
  for (const member of roster) {
    if (memberRecords.get(member)!.납부여부 === 'o') continue;
    const target = Math.trunc(memberTargets[member]);
    const memberTxs: BankTx[] = [];
    for (const row of windowTxs) {
      if (usedTxIds.has(row.tx_id)) continue;
      if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;
      if (findRosterMatches(row.depositor, roster).includes(member)) {
        memberTxs.push(row);
      }
    }
    if (memberTxs.length >= 2) {
      const found = findSubsetSum(memberTxs, [[target, '분할완납']], tolerance);
      if (found) {
        const [comboRows, label] = found;
        register(member, comboRows, label, '분할입금합산', `${comboRows.length}건 합산`);
      }
    }
  }

  // 3단계: 초과/합산 또는 유사 금액 입금 1순위 검토함 격리
  for (const row of windowTxs) {
    if (usedTxIds.has(row.tx_id)) continue;
    if (detectKeywordConflict(row.depositor, row.memo, excludeKeywords).length > 0) continue;
    const candidates = findRosterMatches(row.depositor, roster);
    const unpaidCands = candidates.filter((c) => memberRecords.get(c)!.납부여부 === 'x');
    if (unpaidCands.length === 0) continue;

    const member = unpaidCands[0];
    const target = Math.trunc(memberTargets[member]);
    const amt = row.deposit;

    if (amt > target + tolerance) {
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: '1순위(단원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: amt,
        메모: row.memo,
        추정단원: member,
        격리사유: `합산/초과 입금 의심 (청구 ${fmtComma(target)}원 대비 +${fmtComma(amt - target)}원)`,
      });
      usedTxIds.add(row.tx_id);
    } else if (Math.abs(amt - target) <= 5000) {
      reviewTxRecords.push({
        tx_id: row.tx_id,
        우선순위: '1순위(단원)',
        거래일시: row.date_str,
        기재내용: row.depositor,
        입금액: amt,
        메모: row.memo,
        추정단원: member,
        격리사유: `소액 차액 입금 (청구 ${fmtComma(target)}원 대비 ${fmtSignedComma(amt - target)}원)`,
      });
      usedTxIds.add(row.tx_id);
    }
  }

  // 4단계: 단원별 수동 완납/미납 오버라이드 적용
  for (const [member, status] of Object.entries(memberOverrides)) {
    const rec = memberRecords.get(member);
    if (!rec) continue;
    const target = Number(rec.청구금액 ?? 0);
    if (status === 'paid' && rec.납부여부 === 'x') {
      rec.납부여부 = 'o';
      rec.구분 = '수동완납';
      rec.납부금액 = target;
      rec.차액 = 0;
      rec.매칭방식 = '수동조정';
      rec.비고 = '직접 완납 처리';
    } else if (status === 'unpaid' && rec.납부여부 === 'o') {
      rec.납부여부 = 'x';
      rec.구분 = '미납(수동조정)';
      rec.납부금액 = 0;
      rec.차액 = -target;
      rec.입금일시 = '';
      rec['입금자명(원본)'] = '';
      rec.기재내용 = '';
      rec.매칭방식 = '수동조정';
      rec.비고 = '직접 미납 처리';
      for (let i = matchedTxRecords.length - 1; i >= 0; i--) {
        if (matchedTxRecords[i].단원명 === member) {
          matchedTxRecords.splice(i, 1);
        }
      }
    }
  }

  const memberStatus = Array.from(memberRecords.values());
  const unpaidMembers = memberStatus.filter((r) => r.납부여부 === 'x').map((r) => r.이름);
  const paidRows = memberStatus.filter((r) => r.납부여부 === 'o');
  const splitCnt = paidRows.filter((r) => r.구분.includes('분할')).length;
  const roundCnt = paidRows.filter((r) => r.구분.includes('반올림')).length;
  const collected = paidRows.reduce((sum, r) => sum + r.납부금액, 0);
  const expectedBase = Object.values(memberTargets).reduce((sum, v) => sum + Math.trunc(v), 0);

  return {
    member_status: memberStatus,
    matched_tx: matchedTxRecords,
    review_tx: reviewTxRecords,
    unpaid_members: unpaidMembers,
    summary: {
      total_members: roster.length,
      paid_count: paidRows.length,
      unpaid_count: unpaidMembers.length,
      late_count: roundCnt,
      split_count: splitCnt,
      review_count: reviewTxRecords.length,
      collected_amount: collected,
      expected_base_amount: expectedBase,
    },
  };
}

export function generateReminderMessage(
  roundName: string,
  targetAmount: number,
  unpaidMembers: string[],
  deadlineNote = '',
  surchargeNote = '',
  accountNote = '우리 1005-903-992337 (성균관대 오케스트라)',
): string {
  if (!unpaidMembers.length) {
    return `[${roundName}] 전원 완납되었습니다! 수고하셨습니다.`;
  }

  const lines: string[] = [
    '안녕하세요, SKKUO 회계부입니다!',
    `다름이 아니라 이번 ${roundName}(${fmtComma(targetAmount)}원) 입금 내역이 아직 확인되지 않아 개인적으로 연락드렸습니다.`,
    '',
  ];
  if (deadlineNote) lines.push(`- 마감 기한: ${deadlineNote}`);
  if (surchargeNote) lines.push(`- 안내 사항: ${surchargeNote}`);
  if (accountNote) lines.push(`- 입금 계좌: ${accountNote}`);
  if (deadlineNote || surchargeNote || accountNote) lines.push('');
  lines.push(
    '혹시 이미 입금하셨는데 누락된 경우(타인 명의·분할 입금 등) 편하게 말씀해 주세요! 감사합니다 :)',
  );
  return lines.join('\n');
}
