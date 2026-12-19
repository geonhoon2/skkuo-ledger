import JSZip from 'jszip';
import * as XLSX from 'xlsx';

export interface BankTx {
  tx_id: number;
  tx_key: string;
  no: number;
  dtMs: number;
  date_str: string;
  type: string;
  depositor: string;
  withdrawal: number;
  deposit: number;
  balance: number;
  branch: string;
  memo: string;
}

export function buildTxKey(tx: Pick<BankTx, 'date_str' | 'depositor' | 'deposit' | 'withdrawal' | 'balance'>): string {
  return `${tx.date_str}|${tx.depositor}|${tx.deposit}|${tx.withdrawal}|${tx.balance}`;
}

export interface ParsedBankResult {
  txs: BankTx[];
  meta: {
    period?: string;
    holder?: string;
    count: string;
    min_date: string;
    max_date: string;
  };
}

const REQUIRED_BANK_COLUMNS = ['거래일시', '기재내용', '지급(원)', '입금(원)'] as const;

const IGNORED_ROSTER_TOKENS = new Set([
  '이름',
  '성명',
  '단원명',
  '하차',
  '미참여',
  '객원',
  '합계',
  '총원',
  '비고',
  '번호',
  '연번',
  '순번',
  'no',
  'no.',
  '파트',
  '악기',
  '학번',
  '학과',
  '전화번호',
  '연락처',
  'none',
  'nan',
  '',
]);

function isInvalidRosterName(name: string): boolean {
  const s = name.trim();
  if (!s) return true;
  if (IGNORED_ROSTER_TOKENS.has(s.toLowerCase())) return true;
  if (s.includes('하차') || s.includes('객원')) return true;
  // 순수 숫자·번호('1', '12', '1.', '1번', '40기', 학번/전화번호 등) 제외
  if (/^#?\d+(\.\d+)?\.?$/.test(s)) return true;
  if (/^\d+(번|기|명|원|차)$/.test(s)) return true;
  if (/^010[-\s]?\d{3,4}[-\s]?\d{4}$/.test(s)) return true;
  return false;
}

/**
 * 6자리/8자리 hex 색상이 객원 표시용 주황색인지 HSL 기준으로 판별.
 * - Excel 진한 주황(#FFC000: H=45°, L=50%) 및 일반 주황(#FF9900, #ED7D31, #F6B26B 등): H 10°~48°, L 20%~85%
 * - 아주 연한 주황(#FCE5CD, #FCE4D6 등): H 10°~35°, L 20%~93%
 * - 파트장 노란색(#FFFF00: H=60°) 및 40회 체크 연노랑(#FFF2CC: H=44.7°, L=90%)은 정단원으로 유지!
 */
export function isOrangeHex(hexRaw: string | null | undefined): boolean {
  if (!hexRaw) return false;
  let hex = hexRaw.trim().replace(/^#/, '').toUpperCase();
  if (hex.length === 8) hex = hex.slice(2);
  if (!/^[0-9A-F]{6}$/.test(hex)) return false;
  if (hex === '000000' || hex === 'FFFFFF') return false;

  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return false;

  const l = (max + min) / 2;
  const s = d / (1 - Math.abs(2 * l - 1));

  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = Math.round(h * 60);
  if (h < 0) h += 360;

  if (s < 0.3 || l < 0.2) return false;
  // 진한 주황 / Excel #FFC000(H=45, L=50) 포함 (연노랑 #FFF2CC L=90%는 제외하지 않음)
  if (h >= 10 && h <= 48 && l <= 0.85) return true;
  // 연한 주황 (#FCE5CD H=31, #FCE4D6 H=22)
  if (h >= 10 && h <= 35 && l <= 0.93) return true;
  return false;
}

/**
 * .xlsx 내부의 xl/styles.xml + 해당 시트 XML에서 셀별 배경색(6자리 RGB)을 추출.
 * (SheetJS 커뮤니티 버전이 생략하는 셀 fill 색상을 JSZip으로 정확히 읽어냄)
 */
async function extractSheetFillColors(raw: Uint8Array, sheetIdx0: number): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  try {
    const zip = await JSZip.loadAsync(raw);
    const stylesXml = await zip.file('xl/styles.xml')?.async('string');
    if (!stylesXml) return result;

    // 1) <fills> 목록에서 각 fill의 fgColor/bgColor rgb 추출
    const fillsMatch = stylesXml.match(/<fills\b[^>]*>([\s\S]*?)<\/fills>/);
    const fillHexes: Array<string | null> = [];
    if (fillsMatch) {
      const fillBlocks = fillsMatch[1].match(/<fill\b[^>]*>[\s\S]*?<\/fill>/g) ?? [];
      for (const block of fillBlocks) {
        const fg = block.match(/<fgColor\b[^>]*\brgb="([0-9A-Fa-f]{6,8})"/);
        const bg = block.match(/<bgColor\b[^>]*\brgb="([0-9A-Fa-f]{6,8})"/);
        const rgb = fg?.[1] ?? bg?.[1] ?? null;
        if (rgb && !/^00000000$/i.test(rgb)) {
          fillHexes.push(rgb.length === 8 ? rgb.slice(2).toUpperCase() : rgb.toUpperCase());
        } else {
          fillHexes.push(null);
        }
      }
    }

    // 2) <cellXfs>에서 스타일 인덱스(s) -> fillId 매핑
    const xfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
    const xfToHex: Array<string | null> = [];
    if (xfsMatch) {
      const xfTags = xfsMatch[1].match(/<xf\b[^>]*>/g) ?? [];
      for (const tag of xfTags) {
        const fid = tag.match(/\bfillId="(\d+)"/);
        const idx = fid ? Number(fid[1]) : -1;
        xfToHex.push(idx >= 0 ? (fillHexes[idx] ?? null) : null);
      }
    }

    // 3) sheetIdx0에 해당하는 실제 worksheet XML 경로 탐색
    let sheetPath = `xl/worksheets/sheet${sheetIdx0 + 1}.xml`;
    const wbXml = await zip.file('xl/workbook.xml')?.async('string');
    const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
    if (wbXml && relsXml) {
      const sheetTags = wbXml.match(/<sheet\b[^>]*>/g) ?? [];
      const targetTag = sheetTags[sheetIdx0];
      const ridMatch = targetTag?.match(/r:id="([^"]+)"/);
      if (ridMatch) {
        const rid = ridMatch[1];
        const relRegex = new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`);
        const relMatch = relsXml.match(relRegex);
        if (relMatch) {
          const t = relMatch[1].replace(/^\/+/, '');
          sheetPath = t.startsWith('xl/') ? t : `xl/${t}`;
        }
      }
    }

    const sheetXml = await zip.file(sheetPath)?.async('string');
    if (!sheetXml) return result;

    const cellRegex = /<c\b[^>]*\br="([A-Z]+\d+)"[^>]*\bs="(\d+)"/g;
    let m: RegExpExecArray | null;
    while ((m = cellRegex.exec(sheetXml)) !== null) {
      const hex = xfToHex[Number(m[2])];
      if (hex) result.set(m[1], hex);
    }
  } catch {
    // non-xlsx or malformed archive — gracefully return empty map
  }
  return result;
}

function normalizeRgb(_match: string, valRaw: string): string {
  const val = valRaw.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{8}$/.test(val)) return `rgb="${val}"`;
  if (/^[0-9A-F]{6}$/.test(val)) return `rgb="FF${val}"`;
  return 'rgb="FF000000"';
}

/**
 * 우리은행 기업뱅킹 .xlsx 원본의 xl/styles.xml 비표준 RGB 속성을
 * 표준 8자리 aRGB로 메모리 상에서 정규화한다.
 */
export async function sanitizeXlsxStyles(raw: Uint8Array): Promise<Uint8Array> {
  try {
    const zip = await JSZip.loadAsync(raw);
    const stylesFile = zip.file('xl/styles.xml');
    if (!stylesFile) return raw;
    const xml = await stylesFile.async('string');
    const fixed = xml.replace(/rgb="([^"]*)"/g, normalizeRgb);
    if (fixed === xml) return raw;
    zip.file('xl/styles.xml', fixed);
    return await zip.generateAsync({ type: 'uint8array' });
  } catch {
    return raw;
  }
}

export async function loadWorkbookSafe(raw: Uint8Array, filename = ''): Promise<XLSX.WorkBook> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) {
    let text = new TextDecoder('utf-8', { fatal: false }).decode(raw);
    if (text.includes('\uFFFD')) {
      try {
        text = new TextDecoder('euc-kr').decode(raw);
      } catch {
        // fallback to utf-8 decoded text
      }
    }
    return XLSX.read(text, { type: 'string', raw: true });
  }

  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    return XLSX.read(raw, { type: 'array', raw: true });
  }

  // .xlsx (default): sanitize styles.xml first for Woori Bank compatibility
  const sanitized = await sanitizeXlsxStyles(raw);
  try {
    return XLSX.read(sanitized, { type: 'array', raw: true });
  } catch {
    return XLSX.read(raw, { type: 'array', raw: true });
  }
}

export function parseAmount(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value) : 0;
  }
  const cleaned = String(value).replace(/,/g, '').replace(/원/g, '').trim();
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 날짜/시간 문자열 또는 Excel 시리얼 날짜를 UTC 기준 정수 ms와 'YYYY-MM-DD HH:MM:SS'로 변환.
 * (로컬 타임존에 무관하게 순수 벽시계 시각으로 일관 비교하기 위해 Date.UTC 사용)
 */
export function parseBankDateTime(raw: unknown): { dtMs: number; date_str: string } | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000) {
    // Excel serial date (days since 1899-12-30)
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y >= 1900) {
      const dtMs = Date.UTC(parsed.y, parsed.m - 1, parsed.d, parsed.H || 0, parsed.M || 0, Math.floor(parsed.S || 0));
      const date_str = `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)} ${pad2(parsed.H || 0)}:${pad2(parsed.M || 0)}:${pad2(Math.floor(parsed.S || 0))}`;
      return { dtMs, date_str };
    }
  }

  const s = String(raw).trim();
  if (!s) return null;

  // 1) YYYY.MM.DD HH:MM:SS / YYYY-MM-DD HH:MM:SS / YYYY/MM/DD HH:MM:SS (seconds optional)
  const m = s.match(
    /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/,
  );
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const H = Number(m[4] ?? 0);
    const M = Number(m[5] ?? 0);
    const S = Number(m[6] ?? 0);
    const dtMs = Date.UTC(y, mo - 1, d, H, M, S);
    const date_str = `${y}-${pad2(mo)}-${pad2(d)} ${pad2(H)}:${pad2(M)}:${pad2(S)}`;
    return { dtMs, date_str };
  }

  return null;
}

export function dateStrToStartMs(yyyyMmDd: string): number {
  const m = yyyyMmDd.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return 0;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
}

export function dateStrToEndMs(yyyyMmDd: string): number {
  const m = yyyyMmDd.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return Number.MAX_SAFE_INTEGER;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
}

function sheetToRows(ws: XLSX.WorkSheet): unknown[][] {
  return XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true });
}

function cellStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

export async function parseWooriBankExcel(raw: Uint8Array, filename = ''): Promise<ParsedBankResult> {
  const wb = await loadWorkbookSafe(raw, filename);
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('엑셀 파일에 시트가 없습니다.');
  }
  const rows = sheetToRows(wb.Sheets[firstSheetName]);

  // 1) 헤더 행 자동 탐색 (상위 20행 이내)
  let headerIdx = -1;
  const maxScan = Math.min(20, rows.length);
  for (let idx = 0; idx < maxScan; idx++) {
    const row = rows[idx] ?? [];
    const cells = row.map((c) => cellStr(c));
    if (REQUIRED_BANK_COLUMNS.every((req) => cells.includes(req))) {
      headerIdx = idx;
      break;
    }
  }
  if (headerIdx === -1) {
    throw new Error(
      "우리은행 거래내역 헤더('거래일시', '기재내용', '지급(원)', '입금(원)')를 찾을 수 없습니다.",
    );
  }

  // 2) 상단 메타정보 추출
  const meta: ParsedBankResult['meta'] = {
    count: '0',
    min_date: '',
    max_date: '',
  };
  for (let idx = 0; idx < headerIdx; idx++) {
    const row = rows[idx] ?? [];
    // 병합 셀(A2:J2 등)에 동일 문자열이 반복되므로 중복 제거 후 메타 파싱
    const uniqueCells = Array.from(new Set(row.map((c) => cellStr(c)).filter(Boolean)));
    const line = uniqueCells.join(' ');
    if (line.includes('조회기간')) {
      const m = line.match(/조회기간\s*:\s*([0-9.~\-]+)/);
      if (m) meta.period = m[1];
    }
    if (line.includes('예금주')) {
      const m = line.match(/예금주\s*:\s*([^\n]+)$/);
      if (m) meta.holder = m[1].trim();
    }
  }

  const headerRow = rows[headerIdx] ?? [];
  const colMap = new Map<string, number>();
  headerRow.forEach((c, i) => {
    const name = cellStr(c) || `col_${i}`;
    colMap.set(name, i);
  });

  const getCell = (row: unknown[], colName: string): unknown => {
    const i = colMap.get(colName);
    if (i !== undefined && i < row.length) return row[i];
    // 공백 제거 정규화 fallback (예: '거래후잔액(원)')
    const norm = colName.replace(/\s+/g, '');
    for (const [k, idx] of colMap.entries()) {
      if (k.replace(/\s+/g, '') === norm && idx < row.length) return row[idx];
    }
    return null;
  };

  // 3) 거래 행 파싱
  const records: Array<BankTx & { _origIdx: number }> = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    const noRaw = cellStr(getCell(row, 'No.'));
    const dtCell = getCell(row, '거래일시');
    const dtRawStr = cellStr(dtCell);

    if (dtRawStr.includes('총') && dtRawStr.includes('건')) continue;
    if (noRaw && !/^\d+(\.0+)?$/.test(noRaw)) continue;
    if (!dtRawStr) continue;

    const dtParsed = parseBankDateTime(dtCell);
    if (!dtParsed) continue;

    const depositor = cellStr(getCell(row, '기재내용'));
    const withdrawal = parseAmount(getCell(row, '지급(원)'));
    const deposit = parseAmount(getCell(row, '입금(원)'));
    const balance = parseAmount(getCell(row, '거래후 잔액(원)'));

    records.push({
      _origIdx: records.length,
      tx_id: 0,
      tx_key: buildTxKey({
        date_str: dtParsed.date_str,
        depositor,
        deposit,
        withdrawal,
        balance,
      }),
      no: noRaw ? Math.trunc(Number(noRaw)) : records.length + 1,
      dtMs: dtParsed.dtMs,
      date_str: dtParsed.date_str,
      type: cellStr(getCell(row, '적요')),
      depositor,
      withdrawal,
      deposit,
      balance,
      branch: cellStr(getCell(row, '취급점')),
      memo: cellStr(getCell(row, '메모')),
    });
  }

  if (records.length === 0) {
    throw new Error('파싱된 유효 거래내역이 0건입니다. 파일 형식을 확인해 주세요.');
  }

  // dt 오름차순 안정 정렬
  records.sort((a, b) => (a.dtMs !== b.dtMs ? a.dtMs - b.dtMs : a._origIdx - b._origIdx));

  // 동일 시각·입금자·금액·잔액 거래 중복 시 발생 순번(#2, #3...)으로 tx_key 고유성 100% 보장
  const keySeenCount = new Map<string, number>();
  const txs: BankTx[] = records.map((rec, idx) => {
    const seen = (keySeenCount.get(rec.tx_key) ?? 0) + 1;
    keySeenCount.set(rec.tx_key, seen);
    const uniqueKey = seen === 1 ? rec.tx_key : `${rec.tx_key}#${seen}`;
    return {
      tx_id: idx + 1,
      tx_key: uniqueKey,
      no: rec.no,
      dtMs: rec.dtMs,
      date_str: rec.date_str,
      type: rec.type,
      depositor: rec.depositor,
      withdrawal: rec.withdrawal,
      deposit: rec.deposit,
      balance: rec.balance,
      branch: rec.branch,
      memo: rec.memo,
    };
  });

  meta.count = String(txs.length);
  meta.min_date = txs[0].date_str.slice(0, 10);
  meta.max_date = txs[txs.length - 1].date_str.slice(0, 10);

  return { txs, meta };
}

export async function listExcelSheets(raw: Uint8Array, filename = ''): Promise<string[]> {
  const wb = await loadWorkbookSafe(raw, filename);
  return [...wb.SheetNames];
}

function looksLikeKoreanName(text: string): boolean {
  return /^[가-힣]{2,4}$/.test(text.trim());
}

export async function parseRosterExcel(
  raw: Uint8Array,
  sheetName?: string | null,
  filename = '',
): Promise<{ members: string[]; excluded: string[]; sheets: string[]; selectedSheet: string | null }> {
  const wb = await loadWorkbookSafe(raw, filename);
  const sheets = [...wb.SheetNames];
  const selectedSheet = sheetName && sheets.includes(sheetName) ? sheetName : (sheets[0] ?? null);
  if (!selectedSheet) {
    return { members: [], excluded: [], sheets: [], selectedSheet: null };
  }

  const rows = sheetToRows(wb.Sheets[selectedSheet]);
  const sheetIdx0 = Math.max(0, sheets.indexOf(selectedSheet));
  const fillColors = await extractSheetFillColors(raw, sheetIdx0);

  // 1) 상위 5행에서 '이름'/'성명'/'단원명' 헤더 열 자동 탐색
  let headerRowIdx = -1;
  let detectedNameCols: number[] = [];
  for (let r = 0; r < Math.min(5, rows.length); r++) {
    const row = rows[r] ?? [];
    const cols: number[] = [];
    row.forEach((cell, c) => {
      if (['이름', '성명', '단원명'].includes(cellStr(cell))) {
        cols.push(c);
      }
    });
    if (cols.length > 0) {
      headerRowIdx = r;
      detectedNameCols = cols;
      break;
    }
  }

  let nameCols: number[];
  let startRow: number;

  if (detectedNameCols.length > 0) {
    // 예: 1행에 '이름 | 1차(70,000) | (빈칸) | 1차(70,000)'처럼 C1이 비어있는 SKKUO 2단 명단도 보완
    const hRow = rows[headerRowIdx] ?? [];
    const nextRow = rows[headerRowIdx + 1] ?? [];
    if (
      detectedNameCols.length === 1 &&
      detectedNameCols[0] === 0 &&
      (cellStr(hRow[3]).includes('차(') ||
        cellStr(hRow[3]).includes('회비') ||
        looksLikeKoreanName(cellStr(nextRow[2])))
    ) {
      nameCols = [0, 2];
    } else {
      nameCols = detectedNameCols;
    }
    startRow = headerRowIdx + 1;
  } else {
    const r0 = rows[0] ?? [];
    const r1 = rows[1] ?? [];
    const row1 = [0, 1, 2, 3, 4].map((c) => cellStr(r0[c]));
    const isTwoCol =
      row1[3].includes('차(') ||
      row1[3].includes('회비') ||
      (r1[2] !== null && r1[2] !== undefined && looksLikeKoreanName(cellStr(r1[2])));
    nameCols = isTwoCol ? [0, 2] : [0];
    startRow = row1[1].includes('회비') ? 1 : 0;
  }

  const members: string[] = [];
  const memberSet = new Set<string>();
  const excluded: string[] = [];
  let emptyStreak = 0;

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const vals = nameCols.map((c) => row[c]);
    if (vals.every((v) => v === null || v === undefined || cellStr(v) === '')) {
      emptyStreak += 1;
      if (emptyStreak >= 10) break;
      continue;
    }
    emptyStreak = 0;

    for (const c of nameCols) {
      const v = row[c];
      if (v === null || v === undefined) continue;
      const name = cellStr(v);
      if (!name) continue;

      // 주황색 셀(객원, #FFC000 등) 자동 제외 (이름 셀 또는 바로 앞 파트 셀이 주황색인 경우)
      const cellAddr = XLSX.utils.encode_cell({ r, c });
      const prevAddr = c > 0 ? XLSX.utils.encode_cell({ r, c: c - 1 }) : null;
      const cellHex = fillColors.get(cellAddr);
      const prevHex = prevAddr ? fillColors.get(prevAddr) : undefined;
      if (isOrangeHex(cellHex) || (nameCols.length === 1 && isOrangeHex(prevHex))) {
        excluded.push(`${name}(객원)`);
        continue;
      }

      // 같은 행의 다음 열(기수/구분)에 '유급', '객원', '대여비'가 적힌 경우 유급 객원으로 자동 제외
      const nextText = cellStr(row[c + 1]);
      if (nameCols.length === 1 && (nextText.includes('유급') || nextText.includes('객원') || nextText.includes('대여비'))) {
        excluded.push(`${name}(${nextText})`);
        continue;
      }

      if (isInvalidRosterName(name)) {
        if (name.includes('하차') || name.includes('객원')) {
          excluded.push(name);
        }
        continue;
      }
      if (!memberSet.has(name)) {
        memberSet.add(name);
        members.push(name);
      }
    }
  }

  return { members, excluded, sheets, selectedSheet };
}

export function parseRosterText(rawText: string): string[] {
  const tokens = rawText.split(/[\n,\t]+/);
  const members: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    const name = tok.trim();
    if (isInvalidRosterName(name)) {
      continue;
    }
    if (!seen.has(name)) {
      seen.add(name);
      members.push(name);
    }
  }
  return members;
}

export async function parsePersonalizedRosterExcel(
  raw: Uint8Array,
  sheetName?: string | null,
  amountColName?: string | null,
  filename = '',
): Promise<{
  memberTargets: Record<string, number>;
  colCandidates: string[];
  chosenCol: string;
  sheets: string[];
  selectedSheet: string;
}> {
  const wb = await loadWorkbookSafe(raw, filename);
  const sheets = [...wb.SheetNames];
  const selectedSheet = sheetName && sheets.includes(sheetName) ? sheetName : (sheets[0] ?? '');
  if (!selectedSheet) {
    throw new Error('엑셀 파일에 시트가 없습니다.');
  }

  const rows = sheetToRows(wb.Sheets[selectedSheet]);
  const maxScan = Math.min(10, rows.length);
  let headerRowIdx = 0;
  for (let r = 0; r < maxScan; r++) {
    const vals = (rows[r] ?? []).map((c) => cellStr(c));
    if (vals.some((v) => ['이름', '성명', '단원명'].includes(v))) {
      headerRowIdx = r;
      break;
    }
  }

  const headerRow = rows[headerRowIdx] ?? [];
  const headers = new Map<number, string>();
  let nameCol = 0;
  headerRow.forEach((cell, c) => {
    const v = cellStr(cell);
    if (v) {
      headers.set(c, v);
      if (['이름', '성명', '단원명'].includes(v)) {
        nameCol = c;
      }
    }
  });

  const colCandidates: string[] = [];
  headers.forEach((h, c) => {
    if (c !== nameCol) colCandidates.push(h);
  });

  let chosenColIdx: number | null = null;
  let chosenColLabel = '';

  if (amountColName) {
    for (const [c, h] of headers.entries()) {
      if (h === amountColName) {
        chosenColIdx = c;
        chosenColLabel = h;
        break;
      }
    }
  }

  if (chosenColIdx === null) {
    const priorityKeywords = ['내셔야', '청구', '잔금', '납부금액', '입금액', '총비용', '금액'];
    for (const kw of priorityKeywords) {
      for (const [c, h] of headers.entries()) {
        if (c !== nameCol && h.includes(kw)) {
          chosenColIdx = c;
          chosenColLabel = h;
          break;
        }
      }
      if (chosenColIdx !== null) break;
    }
  }

  if (chosenColIdx === null) {
    const sampleRow = rows[headerRowIdx + 1] ?? [];
    for (let c = sampleRow.length - 1; c > nameCol; c--) {
      const val = sampleRow[c];
      if (typeof val === 'number' && val > 0) {
        chosenColIdx = c;
        chosenColLabel = headers.get(c) ?? `열 ${c + 1}`;
        break;
      }
    }
  }

  if (chosenColIdx === null) {
    throw new Error("개인별 청구 금액 열을 찾지 못했습니다. '이름'과 금액 열이 포함된 시트를 선택해 주세요.");
  }

  const memberTargets: Record<string, number> = {};
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const nmRaw = row[nameCol];
    if (nmRaw === null || nmRaw === undefined) continue;
    const name = cellStr(nmRaw);
    if (!name || IGNORED_ROSTER_TOKENS.has(name.toLowerCase()) || name.includes('하차')) {
      continue;
    }
    const amt = parseAmount(row[chosenColIdx]);
    if (amt > 0) {
      memberTargets[name] = amt;
    }
  }

  if (Object.keys(memberTargets).length === 0) {
    throw new Error('유효한 (이름, 청구금액) 행을 찾지 못했습니다. 엑셀 수식이 저장된 파일인지 확인해 주세요.');
  }

  return {
    memberTargets,
    colCandidates,
    chosenCol: chosenColLabel,
    sheets,
    selectedSheet,
  };
}
