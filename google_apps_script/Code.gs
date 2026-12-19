/**
 * SKKUO 회계 정산 자동화 웹앱 <-> 구글 스프레드시트 양방향 연동 브릿지
 *
 * 설치 방법:
 * 1. 공유 구글 스프레드시트 상단 메뉴 [확장 프로그램] -> [Apps Script] 클릭
 * 2. 기존 코드를 모두 지우고 이 파일 전체를 붙여넣기 후 저장(Ctrl+S)
 * 3. 우측 상단 [배포] -> [새 배포] -> 유형: [웹 앱]
 *    - 실행 주체: 나(Me)
 *    - 액세스 권한: 모든 사용자(Anyone)
 * 4. 발급된 웹 앱 URL을 skkuo-ledger 사이드바 [구글 시트 연동]에 붙여넣으면 끝!
 */

var SYNC_SHEET_NAME = "_SKKUO_SYNC";
var IGNORED_TOKENS = {
  "이름": true, "성명": true, "단원명": true, "하차": true, "객원": true,
  "미참여": true, "합계": true, "총원": true, "비고": true,
  "번호": true, "연번": true, "순번": true, "no": true, "no.": true,
  "파트": true, "악기": true, "학번": true, "학과": true, "연락처": true, "전화번호": true,
  "none": true, "nan": true, "": true
};

function isInvalidRosterName(name) {
  var s = String(name || "").trim();
  if (!s) return true;
  if (IGNORED_TOKENS[s.toLowerCase()]) return true;
  if (s.indexOf("하차") >= 0 || s.indexOf("객원") >= 0) return true;
  if (/^#?\d+(\.\d+)?\.?$/.test(s)) return true;
  if (/^\d+(번|기|명|원|차)$/.test(s)) return true;
  return false;
}

function isOrangeHex(hexRaw) {
  if (!hexRaw) return false;
  var hex = String(hexRaw).trim().replace(/^#/, "").toUpperCase();
  if (hex.length === 8) hex = hex.slice(2);
  if (!/^[0-9A-F]{6}$/.test(hex) || hex === "000000" || hex === "FFFFFF") return false;
  var r = parseInt(hex.slice(0, 2), 16) / 255;
  var g = parseInt(hex.slice(2, 4), 16) / 255;
  var b = parseInt(hex.slice(4, 6), 16) / 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return false;
  var l = (max + min) / 2;
  var s = d / (1 - Math.abs(2 * l - 1));
  var h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = Math.round(h * 60);
  if (h < 0) h += 360;
  if (s < 0.3 || l < 0.2) return false;
  if (h >= 10 && h <= 48 && l <= 0.85) return true;
  if (h >= 10 && h <= 35 && l <= 0.93) return true;
  return false;
}

function doGet() {
  return jsonOut({ ok: true, service: "skkuo-ledger-sheets-bridge", version: "1.0" });
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut({ ok: false, error: "요청 본문이 비어 있습니다." });
    }
    var req = JSON.parse(e.postData.contents);
    var action = String(req.action || "");
    if (action === "ping") {
      return jsonOut(handlePing());
    }
    if (action === "read_roster") {
      return jsonOut(handleReadRoster(req));
    }
    if (action === "sync_pull") {
      return jsonOut(handleSyncPull());
    }
    if (action === "sync_push") {
      return jsonOut(handleSyncPush(req));
    }
    if (action === "write_reconciliation") {
      return jsonOut(handleWriteReconciliation(req));
    }
    if (action === "write_settlement") {
      return jsonOut(handleWriteSettlement(req));
    }
    if (action === "reset_sync") {
      return jsonOut(handleResetSync());
    }

    return jsonOut({ ok: false, error: "지원하지 않는 action입니다: " + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ----------------------------------------------------------------------
// Action A: ping — 연결 확인 및 시트 목록 반환
// ----------------------------------------------------------------------
function handlePing() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets()
    .map(function (s) { return s.getName(); })
    .filter(function (name) { return name !== SYNC_SHEET_NAME; });
  return {
    ok: true,
    spreadsheetTitle: ss.getName(),
    sheetNames: sheets
  };
}

// ----------------------------------------------------------------------
// Action B: read_roster — 2단 명단 또는 뮤캠 차등 명단 읽기
// ----------------------------------------------------------------------
function handleReadRoster(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetName = req.sheetName ? String(req.sheetName) : "";
  var ws = sheetName ? ss.getSheetByName(sheetName) : ss.getSheets()[0];
  if (!ws) {
    return { ok: false, error: "시트를 찾을 수 없습니다: " + sheetName };
  }

  var mode = String(req.mode || "dues"); // "dues" | "music_camp"
  var dataRange = ws.getDataRange();
  var values = dataRange.getValues();
  var backgrounds = dataRange.getBackgrounds();
  if (!values || values.length === 0) {
    return { ok: false, error: "선택한 시트에 데이터가 없습니다." };
  }

  if (mode === "music_camp") {
    return readPersonalizedTargets(values, ws.getName(), req.amountColName || "");
  }

  // 상위 5행에서 '이름'/'성명'/'단원명' 헤더 열 자동 탐색
  var headerRowIdx = -1;
  var detectedCols = [];
  for (var hr = 0; hr < Math.min(5, values.length); hr++) {
    var hRow = values[hr] || [];
    var cols = [];
    for (var hc = 0; hc < hRow.length; hc++) {
      var hv = String(hRow[hc] || "").trim();
      if (hv === "이름" || hv === "성명" || hv === "단원명") cols.push(hc);
    }
    if (cols.length > 0) {
      headerRowIdx = hr;
      detectedCols = cols;
      break;
    }
  }

  var nameCols;
  var startRow;
  if (detectedCols.length > 0) {
    var hr0 = values[headerRowIdx] || [];
    var hrNext = values[headerRowIdx + 1] || [];
    if (
      detectedCols.length === 1 && detectedCols[0] === 0 &&
      (String(hr0[3] || "").indexOf("차(") >= 0 ||
        String(hr0[3] || "").indexOf("회비") >= 0 ||
        /^[가-힣]{2,4}$/.test(String(hrNext[2] || "").trim()))
    ) {
      nameCols = [0, 2];
    } else {
      nameCols = detectedCols;
    }
    startRow = headerRowIdx + 1;
  } else {
    var r0 = values[0] || [];
    var r1 = values[1] || [];
    var c1 = String(r0[1] || "").trim();
    var c3 = String(r0[3] || "").trim();
    var r1c2 = String(r1[2] || "").trim();
    var isTwoCol = (c3.indexOf("차(") >= 0 || c3.indexOf("회비") >= 0 || /^[가-힣]{2,4}$/.test(r1c2));
    nameCols = isTwoCol ? [0, 2] : [0];
    startRow = c1.indexOf("회비") >= 0 ? 1 : 0;
  }

  var members = [];
  var seen = {};
  var excludedCount = 0;
  var emptyStreak = 0;

  for (var r = startRow; r < values.length; r++) {
    var row = values[r] || [];
    var bgRow = backgrounds[r] || [];
    var allEmpty = true;
    for (var i = 0; i < nameCols.length; i++) {
      if (String(row[nameCols[i]] || "").trim() !== "") {
        allEmpty = false;
        break;
      }
    }
    if (allEmpty) {
      emptyStreak++;
      if (emptyStreak >= 10) break;
      continue;
    }
    emptyStreak = 0;

    for (var j = 0; j < nameCols.length; j++) {
      var colIdx = nameCols[j];
      var name = String(row[colIdx] || "").trim();
      if (!name) continue;
      // 주황색 셀(객원, #FFC000 등) 및 유급/대여비 객원 자동 제외
      var prevBg = colIdx > 0 ? bgRow[colIdx - 1] : null;
      if (isOrangeHex(bgRow[colIdx]) || (nameCols.length === 1 && isOrangeHex(prevBg))) {
        excludedCount++;
        continue;
      }
      var nextCellText = String(row[colIdx + 1] || "").trim();
      if (nameCols.length === 1 && (nextCellText.indexOf("유급") >= 0 || nextCellText.indexOf("객원") >= 0 || nextCellText.indexOf("대여비") >= 0)) {
        excludedCount++;
        continue;
      }
      if (isInvalidRosterName(name)) {
        if (name.indexOf("하차") >= 0 || name.indexOf("객원") >= 0) excludedCount++;
        continue;
      }
      if (!seen[name]) {
        seen[name] = true;
        members.push(name);
      }
    }
  }

  return {
    ok: true,
    mode: "dues",
    sheetName: ws.getName(),
    members: members,
    excludedCount: excludedCount
  };
}

function readPersonalizedTargets(values, sheetName, amountColName) {
  var headerRowIdx = 0;
  var scanLimit = Math.min(10, values.length);
  for (var r = 0; r < scanLimit; r++) {
    var row = values[r] || [];
    for (var c = 0; c < row.length; c++) {
      var v = String(row[c] || "").trim();
      if (v === "이름" || v === "성명" || v === "단원명") {
        headerRowIdx = r;
        break;
      }
    }
  }

  var headerRow = values[headerRowIdx] || [];
  var nameCol = 0;
  var headers = {};
  for (var col = 0; col < headerRow.length; col++) {
    var h = String(headerRow[col] || "").trim();
    if (h) {
      headers[col] = h;
      if (h === "이름" || h === "성명" || h === "단원명") nameCol = col;
    }
  }

  var chosenCol = -1;
  var chosenLabel = "";
  if (amountColName) {
    for (var k in headers) {
      if (headers[k] === amountColName) {
        chosenCol = Number(k);
        chosenLabel = headers[k];
        break;
      }
    }
  }
  if (chosenCol < 0) {
    var kws = ["내셔야", "청구", "잔금", "납부금액", "입금액", "총비용", "금액"];
    for (var ki = 0; ki < kws.length && chosenCol < 0; ki++) {
      for (var hc in headers) {
        if (Number(hc) !== nameCol && headers[hc].indexOf(kws[ki]) >= 0) {
          chosenCol = Number(hc);
          chosenLabel = headers[hc];
          break;
        }
      }
    }
  }
  if (chosenCol < 0) {
    return { ok: false, error: "개인별 청구 금액 열을 찾지 못했습니다." };
  }

  var targets = {};
  for (var rr = headerRowIdx + 1; rr < values.length; rr++) {
    var rrRow = values[rr] || [];
    var nm = String(rrRow[nameCol] || "").trim();
    if (!nm || IGNORED_TOKENS[nm.toLowerCase()] || nm.indexOf("하차") >= 0) continue;
    var rawAmt = String(rrRow[chosenCol] || "").replace(/,/g, "").replace(/원/g, "").trim();
    var amt = Math.round(Number(rawAmt));
    if (amt > 0 && isFinite(amt)) {
      targets[nm] = amt;
    }
  }

  return {
    ok: true,
    mode: "music_camp",
    sheetName: sheetName,
    chosenCol: chosenLabel,
    memberTargets: targets
  };
}

// ----------------------------------------------------------------------
// Action C: sync_pull — 숨김 시트 _SKKUO_SYNC에서 공유 작업 상태 읽기
// ----------------------------------------------------------------------
function getOrCreateSyncSheet(ss) {
  var ws = ss.getSheetByName(SYNC_SHEET_NAME);
  if (!ws) {
    ws = ss.insertSheet(SYNC_SHEET_NAME);
    ws.getRange(1, 1, 1, 3).setValues([["work_state_json", "updated_by", "updated_at"]]);
    ws.hideSheet();
  }
  return ws;
}

function saveSyncState(ss, workState, updatedBy) {
  if (!workState) return null;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ws = getOrCreateSyncSheet(ss);
    var nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "Asia/Seoul", "yyyy-MM-dd HH:mm:ss");
    var actor = String(updatedBy || "회계부");
    var jsonStr = JSON.stringify(workState);
    var CHUNK_SIZE = 40000;
    var chunks = [];
    for (var i = 0; i < jsonStr.length; i += CHUNK_SIZE) {
      chunks.push(jsonStr.slice(i, i + CHUNK_SIZE));
    }
    if (chunks.length === 0) chunks.push("{}");
    var lastRow = Math.max(ws.getLastRow(), 2);
    if (lastRow > 1) {
      ws.getRange(2, 1, lastRow - 1, 3).clearContent();
    }
    var outRows = chunks.map(function (c, idx) {
      return [c, idx === 0 ? actor : "", idx === 0 ? nowStr : ""];
    });
    ws.getRange(2, 1, outRows.length, 3).setValues(outRows);
    return { updatedBy: actor, updatedAt: nowStr };
  } finally {
    lock.releaseLock();
  }
}

function handleSyncPull() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ws = ss.getSheetByName(SYNC_SHEET_NAME);
  if (!ws) {
    return { ok: true, hasSyncData: false, workState: null, updatedBy: "", updatedAt: "" };
  }
  var lastRow = ws.getLastRow();
  if (lastRow < 2) {
    return { ok: true, hasSyncData: false, workState: null, updatedBy: "", updatedAt: "" };
  }
  var rows = ws.getRange(2, 1, lastRow - 1, 3).getValues();
  var rawJson = rows.map(function (r) { return String(r[0] || ""); }).join("").trim();
  if (!rawJson) {
    return { ok: true, hasSyncData: false, workState: null, updatedBy: "", updatedAt: "" };
  }
  return {
    ok: true,
    hasSyncData: true,
    workState: JSON.parse(rawJson),
    updatedBy: String(rows[0][1] || ""),
    updatedAt: String(rows[0][2] || "")
  };
}

function handleSyncPush(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var syncMeta = saveSyncState(ss, req.workState || null, req.updatedBy || "회계부");
  return {
    ok: true,
    syncMeta: syncMeta
  };
}

function initDuesTemplateSheet(ws, roundLabel) {
  ws.clear();
  ws.getRange(1, 1, 1, 4).setValues([["이름", roundLabel, "이름", roundLabel]])
    .setFontWeight("bold").setBackground("#2D6A62").setFontColor("#FFFFFF")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  ws.getRange(2, 6).setValue("마지막 체크(미납)")
    .setFontWeight("bold").setBackground("#E6A23C").setFontColor("#1F2422")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  ws.getRange(2, 8, 1, 3).setValues([[roundLabel, "할증(10%)", "총 수납액"]])
    .setFontWeight("bold").setBackground("#93C47D").setFontColor("#1F2422")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  ws.getRange(3, 8, 3, 3).setValues([
    [0, 0, "명"],
    [0, 0, "원(단가)"],
    [0, 0, 0]
  ]).setBackground("#EDF7ED").setVerticalAlignment("middle");
  ws.getRange(5, 10).setFontWeight("bold").setBackground("#D9EFE8");
  ws.getRange(3, 8, 3, 2).setNumberFormat("#,##0");
  ws.getRange(5, 10).setNumberFormat("#,##0");
  ws.getRange(2, 8, 4, 3).setBorder(true, true, true, true, true, true, "#B7D7B7", SpreadsheetApp.BorderStyle.SOLID);

  var widths = [96, 155, 96, 155, 28, 130, 28, 118, 96, 118];
  for (var c = 0; c < widths.length; c++) ws.setColumnWidth(c + 1, widths[c]);
  ws.setRowHeight(1, 28);
  ws.setFrozenRows(1);
}

function initMusicCampTemplateSheet(ws) {
  ws.clear();
  var headers = ["이름", "청구금액", "납부여부", "구분", "납부금액", "차액", "입금일시", "입금자명(원본)", "매칭방식", "비고"];
  ws.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight("bold").setBackground("#2D6A62").setFontColor("#FFFFFF")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  var widths = [96, 112, 80, 120, 112, 100, 165, 140, 135, 180];
  for (var c = 0; c < widths.length; c++) ws.setColumnWidth(c + 1, widths[c]);
  ws.setRowHeight(1, 28);
  ws.setFrozenRows(1);
}

function initExpenseTemplateSheet(ws) {
  ws.clear();
  var headers = ["구분", "거래일시", "내역", "메모", "지출금액"];
  ws.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight("bold").setBackground("#2D6A62").setFontColor("#FFFFFF")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  var widths = [180, 165, 220, 220, 125];
  for (var c = 0; c < widths.length; c++) ws.setColumnWidth(c + 1, widths[c]);
  ws.setRowHeight(1, 28);
  ws.setFrozenRows(1);
}

function initDonorTemplateSheet(ws) {
  ws.clear();
  var headers = ["거래일시", "후원자(기재내용)", "메모", "금액", "분류"];
  ws.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight("bold").setBackground("#2D6A62").setFontColor("#FFFFFF")
    .setHorizontalAlignment("center").setVerticalAlignment("middle");
  var widths = [165, 180, 220, 125, 150];
  for (var c = 0; c < widths.length; c++) ws.setColumnWidth(c + 1, widths[c]);
  ws.setRowHeight(1, 28);
  ws.setFrozenRows(1);
}

function handleResetSync() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    // 1) 숨김 동기화 시트 비우기
    var syncWs = ss.getSheetByName(SYNC_SHEET_NAME);
    if (syncWs) {
      var lastRow = syncWs.getLastRow();
      if (lastRow >= 2) {
        syncWs.getRange(2, 1, lastRow - 1, 3).clearContent();
      }
    }

    // 2) 기본 뼈대 6개 탭 생성·초기화
    var templateNames = [
      "1차 연주회비",
      "2차 연주회비",
      "3차 연주회비",
      "뮤직캠프 정산",
      "지출 내역",
      "후원 목록"
    ];
    var keepSet = {};
    keepSet[SYNC_SHEET_NAME] = true;
    for (var t = 0; t < templateNames.length; t++) {
      var name = templateNames[t];
      keepSet[name] = true;
      var ws = ss.getSheetByName(name) || ss.insertSheet(name);
      if (name === "뮤직캠프 정산") {
        initMusicCampTemplateSheet(ws);
      } else if (name === "지출 내역") {
        initExpenseTemplateSheet(ws);
      } else if (name === "후원 목록") {
        initDonorTemplateSheet(ws);
      } else {
        initDuesTemplateSheet(ws, name);
      }
    }

    // 3) 그 외 지난 연주회 기타 탭 삭제
    var allSheets = ss.getSheets();
    var deleted = [];
    for (var i = 0; i < allSheets.length; i++) {
      var sh = allSheets[i];
      var nm = sh.getName();
      if (keepSet[nm]) continue;
      ss.deleteSheet(sh);
      deleted.push(nm);
    }

    return {
      ok: true,
      cleared: true,
      deletedSheets: deleted,
      sheetNames: templateNames
    };
  } finally {
    lock.releaseLock();
  }
}

function sanitizeSheetName(name, fallback) {
  var s = String(name || fallback || "연주회비")
    .replace(/[\\/?*[\]:]/g, "_")
    .replace(/^'+|'+$/g, "")
    .trim()
    .slice(0, 50);
  if (!s || s === SYNC_SHEET_NAME) {
    s = String(fallback || "연주회비_정산");
  }
  return s;
}

// ----------------------------------------------------------------------
// Action D: write_reconciliation — SKKUO 정통 2단 양식(o/x) + 요약 박스 쓰기
// ----------------------------------------------------------------------
function handleWriteReconciliation(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetName = sanitizeSheetName(req.sheetName || req.roundName, "연주회비");
  var ws = ss.getSheetByName(sheetName);
  if (!ws) {
    ws = ss.insertSheet(sheetName);
  } else {
    ws.clear();
  }

  var members = req.memberStatus || [];
  var isPersonalized = Boolean(req.isPersonalized);
  var targetAmount = Number(req.targetAmount || 0);
  var surchargeAmount = Number(req.surchargeAmount || 0);

  if (isPersonalized) {
    var headers = ["이름", "청구금액", "납부여부", "구분", "납부금액", "차액", "입금일시", "입금자명(원본)", "매칭방식", "비고"];
    var rows = [headers];
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      rows.push([
        m["이름"] || "",
        Number(m["청구금액"] || 0),
        m["납부여부"] || "x",
        m["구분"] || "",
        Number(m["납부금액"] || 0),
        Number(m["차액"] || 0),
        m["입금일시"] || "",
        m["입금자명(원본)"] || m["기재내용"] || "",
        m["매칭방식"] || "",
        m["비고"] || ""
      ]);
    }
    var lastRow = rows.length;
    rows.push([
      "합계 / 완납인원",
      "=SUM(B2:B" + lastRow + ")",
      '=COUNTIF(C2:C' + lastRow + ',"o")',
      "",
      "=SUM(E2:E" + lastRow + ")",
      "=SUM(F2:F" + lastRow + ")",
      "", "", "", ""
    ]);
    ws.getRange(1, 1, rows.length, headers.length)
      .setValues(rows)
      .setVerticalAlignment("middle")
      .setBorder(true, true, true, true, true, true, "#D1D5DB", SpreadsheetApp.BorderStyle.SOLID);
    ws.getRange(1, 1, 1, headers.length)
      .setBackground("#007C74").setFontColor("#FFFFFF").setFontWeight("bold").setHorizontalAlignment("center");
    ws.getRange(rows.length, 1, 1, headers.length).setBackground("#EEF4F3").setFontWeight("bold");
    ws.getRange(2, 1, rows.length - 1, 1).setHorizontalAlignment("center");
    ws.getRange(2, 3, rows.length - 1, 2).setHorizontalAlignment("center");
    ws.getRange(2, 2, rows.length - 1, 1).setNumberFormat("#,##0").setHorizontalAlignment("right");
    ws.getRange(2, 5, rows.length - 1, 2).setNumberFormat("#,##0").setHorizontalAlignment("right");

    var mcWidths = [95, 115, 80, 120, 115, 105, 165, 165, 130, 160];
    for (var mw = 0; mw < mcWidths.length; mw++) {
      ws.setColumnWidth(mw + 1, mcWidths[mw]);
    }
    ws.setRowHeight(1, 32);
    if (rows.length > 1) ws.setRowHeights(2, rows.length - 1, 26);
  } else {
    // SKKUO 정통 2단 명단(A:B, C:D) + F열 마지막 체크(미납) + H~J열 우측 요약 박스
    var roundLabel = String(req.roundName || sheetName);
    var colTitle = targetAmount > 0 ? roundLabel + "(" + targetAmount.toLocaleString() + ")" : roundLabel;
    var half = Math.ceil(members.length / 2);
    var left = members.slice(0, half);
    var right = members.slice(half);

    var unpaid = [];
    var lateCount = 0;
    var totalCollected = 0;
    for (var k = 0; k < members.length; k++) {
      var item = members[k];
      if (item["납부여부"] === "x") {
        unpaid.push(item["이름"]);
      } else {
        totalCollected += Number(item["납부금액"] || 0);
        if (String(item["구분"] || "").indexOf("할증") >= 0) lateCount++;
      }
    }
    var surchargeCollected = lateCount * surchargeAmount;
    var baseCollected = totalCollected - surchargeCollected;

    var totalRows = Math.max(half + 1, unpaid.length + 2, 7);
    var grid = [];
    for (var r = 0; r < totalRows; r++) {
      grid.push(["", "", "", "", "", "", "", "", "", ""]);
    }

    grid[0][0] = "이름";
    grid[0][1] = colTitle;
    grid[0][2] = "이름";
    grid[0][3] = colTitle;

    for (var idx = 0; idx < half; idx++) {
      if (left[idx]) {
        grid[idx + 1][0] = left[idx]["이름"] || "";
        grid[idx + 1][1] = left[idx]["납부여부"] || "x";
      }
      if (right[idx]) {
        grid[idx + 1][2] = right[idx]["이름"] || "";
        grid[idx + 1][3] = right[idx]["납부여부"] || "x";
      }
    }

    // F열: 마지막 체크 (미납자)
    grid[1][5] = "마지막 체크(미납)";
    if (unpaid.length === 0) {
      grid[2][5] = "전원 완납";
    } else {
      for (var u = 0; u < unpaid.length; u++) {
        grid[u + 2][5] = unpaid[u];
      }
    }

    // H~J열: 요약 박스
    var lastMemberRow = half + 1;
    grid[1][7] = roundLabel;
    grid[1][8] = "할증(10%)";
    grid[1][9] = "총 수납액";

    grid[2][7] = '=COUNTIF(B2:B' + lastMemberRow + ',"o")+COUNTIF(D2:D' + lastMemberRow + ',"o")';
    grid[2][8] = lateCount;
    grid[2][9] = "명";

    grid[3][7] = targetAmount;
    grid[3][8] = surchargeAmount;
    grid[3][9] = "원(단가)";

    grid[4][7] = baseCollected;
    grid[4][8] = surchargeCollected;
    grid[4][9] = "=SUM(H5:I5)";

    ws.getRange(1, 1, totalRows, 10).setValues(grid).setVerticalAlignment("middle").setFontSize(10);

    // A:D 명단 영역 서식 & 테두리
    ws.getRange(1, 1, lastMemberRow, 4)
      .setHorizontalAlignment("center")
      .setBorder(true, true, true, true, true, true, "#D1D5DB", SpreadsheetApp.BorderStyle.SOLID);
    ws.getRange(1, 1, 1, 4).setBackground("#007C74").setFontColor("#FFFFFF").setFontWeight("bold");

    // 미납('x') 셀 연한 빨강 강조
    for (var mr = 0; mr < half; mr++) {
      if (left[mr] && left[mr]["납부여부"] === "x") {
        ws.getRange(mr + 2, 1, 1, 2).setBackground("#FEF2F2");
        ws.getRange(mr + 2, 2).setFontColor("#C62828").setFontWeight("bold");
      }
      if (right[mr] && right[mr]["납부여부"] === "x") {
        ws.getRange(mr + 2, 3, 1, 2).setBackground("#FEF2F2");
        ws.getRange(mr + 2, 4).setFontColor("#C62828").setFontWeight("bold");
      }
    }

    // F열: 마지막 체크(미납) 서식
    var unpaidBoxRows = Math.max(unpaid.length, 1) + 1;
    ws.getRange(2, 6, unpaidBoxRows, 1)
      .setHorizontalAlignment("center")
      .setBorder(true, true, true, true, true, true, "#E5E7EB", SpreadsheetApp.BorderStyle.SOLID);
    ws.getRange(2, 6, 1, 1).setBackground("#FF9900").setFontColor("#FFFFFF").setFontWeight("bold");
    if (unpaid.length > 0) {
      ws.getRange(3, 6, unpaid.length, 1).setBackground("#FFF7ED");
    } else {
      ws.getRange(3, 6, 1, 1).setBackground("#EEF4F3").setFontColor("#007C74").setFontWeight("bold");
    }

    // H~J열: 요약 박스 서식
    ws.getRange(2, 8, 4, 3)
      .setBorder(true, true, true, true, true, true, "#C6D9C6", SpreadsheetApp.BorderStyle.SOLID);
    ws.getRange(2, 8, 1, 3).setBackground("#93C47D").setFontWeight("bold").setHorizontalAlignment("center");
    ws.getRange(3, 8, 3, 2).setBackground("#D9EAD3").setHorizontalAlignment("right");
    ws.getRange(3, 10, 2, 1).setBackground("#F6F9F8").setHorizontalAlignment("center");
    ws.getRange(5, 10, 1, 1).setBackground("#B7E1CD").setFontWeight("bold").setHorizontalAlignment("right");
    ws.getRange(3, 8, 1, 2).setNumberFormat("#,##0");
    ws.getRange(4, 8, 2, 3).setNumberFormat("#,##0");

    // 한글 기준 넉넉한 고정 열 너비 (px) & 행 높이
    var colWidths = [95, 165, 95, 165, 32, 150, 32, 130, 115, 135];
    for (var cw = 0; cw < colWidths.length; cw++) {
      ws.setColumnWidth(cw + 1, colWidths[cw]);
    }
    ws.setRowHeight(1, 32);
    if (totalRows > 1) ws.setRowHeights(2, totalRows - 1, 26);
  }

  var syncMeta = saveSyncState(ss, req.workState, req.updatedBy);

  return {
    ok: true,
    sheetName: ws.getName(),
    rowCount: members.length,
    syncMeta: syncMeta
  };
}

// ----------------------------------------------------------------------
// Action E: write_settlement — 지출 내역(소계 SUM) & 후원 목록 업데이트
// ----------------------------------------------------------------------
function handleWriteSettlement(req) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var expSheetName = String(req.expenseSheetName || "지출 내역");
  var donorSheetName = String(req.donorSheetName || "후원 목록");

  var expDetail = req.expenseDetail || [];
  var expSummary = req.expenseSummary || [];
  var incDetail = req.incomeDetail || [];

  // 1) 지출 내역 시트
  var wsExp = ss.getSheetByName(expSheetName) || ss.insertSheet(expSheetName);
  wsExp.clear();

  var aoaExp = [
    ["", "", "SKKUO 연주회 지출 내역", "", "", ""],
    ["", "", "", "", "총 지출", 0],
    ["거래일시", "항목(카테고리)", "거래처·기재내용", "메모", "상세금액(₩)", "항목별 총액(₩)"]
  ];

  var grouped = {};
  var catOrder = [];
  for (var s = 0; s < expSummary.length; s++) {
    catOrder.push(expSummary[s]["카테고리"]);
  }
  for (var i = 0; i < expDetail.length; i++) {
    var row = expDetail[i];
    var cat = String(row["카테고리"] || "기타 지출");
    if (!grouped[cat]) {
      grouped[cat] = [];
      if (catOrder.indexOf(cat) < 0) catOrder.push(cat);
    }
    grouped[cat].push(row);
  }

  for (var ci = 0; ci < catOrder.length; ci++) {
    var cName = catOrder[ci];
    var list = grouped[cName];
    if (!list || list.length === 0) continue;
    var startRow = aoaExp.length + 1;
    var endRow = startRow + list.length - 1;
    for (var j = 0; j < list.length; j++) {
      var item = list[j];
      aoaExp.push([
        item["거래일시"] || "",
        j === 0 ? cName : "",
        item["기재내용"] || "",
        item["메모"] || "",
        Number(item["지출금액"] || 0),
        j === 0 ? "=SUM(E" + startRow + ":E" + endRow + ")" : ""
      ]);
    }
  }
  if (aoaExp.length >= 4) {
    aoaExp[1][5] = "=SUM(F4:F" + aoaExp.length + ")";
  }

  wsExp.getRange(1, 1, aoaExp.length, 6).setValues(aoaExp).setVerticalAlignment("middle").setFontSize(10);
  wsExp.getRange(1, 3).setFontWeight("bold").setFontSize(12);
  wsExp.getRange(2, 5, 1, 2)
    .setBackground("#FFF2CC").setFontWeight("bold").setNumberFormat("#,##0")
    .setBorder(true, true, true, true, true, true, "#D1D5DB", SpreadsheetApp.BorderStyle.SOLID);
  wsExp.getRange(3, 1, 1, 6)
    .setBackground("#007C74").setFontColor("#FFFFFF").setFontWeight("bold").setHorizontalAlignment("center");
  if (aoaExp.length >= 4) {
    wsExp.getRange(3, 1, aoaExp.length - 2, 6)
      .setBorder(true, true, true, true, true, true, "#E5E7EB", SpreadsheetApp.BorderStyle.SOLID);
    wsExp.getRange(4, 5, aoaExp.length - 3, 2).setNumberFormat("#,##0").setHorizontalAlignment("right");
  }
  var expWidths = [165, 175, 220, 200, 130, 145];
  for (var ew = 0; ew < expWidths.length; ew++) {
    wsExp.setColumnWidth(ew + 1, expWidths[ew]);
  }
  wsExp.setRowHeight(1, 30);
  wsExp.setRowHeight(2, 28);
  wsExp.setRowHeight(3, 30);
  if (aoaExp.length >= 4) wsExp.setRowHeights(4, aoaExp.length - 3, 26);

  // 2) 후원 목록 시트
  var wsDonor = ss.getSheetByName(donorSheetName) || ss.insertSheet(donorSheetName);
  wsDonor.clear();

  var donors = incDetail.filter(function (r) {
    return String(r["카테고리"] || "").indexOf("후원") >= 0;
  });
  var donorRows = Math.max(donors.length + 1, 4);
  var aoaDonor = [];
  for (var dr = 0; dr < donorRows; dr++) {
    aoaDonor.push(["", "", "", "", "", "", "", ""]);
  }
  aoaDonor[0][0] = "이름(입금자)";
  aoaDonor[0][1] = "금액";
  aoaDonor[0][2] = "구분";
  aoaDonor[0][3] = "거래일시";
  aoaDonor[0][4] = "메모";
  for (var di = 0; di < donors.length; di++) {
    aoaDonor[di + 1][0] = donors[di]["기재내용"] || "";
    aoaDonor[di + 1][1] = Number(donors[di]["입금액"] || 0);
    aoaDonor[di + 1][2] = donors[di]["카테고리"] || "";
    aoaDonor[di + 1][3] = donors[di]["거래일시"] || "";
    aoaDonor[di + 1][4] = donors[di]["메모"] || "";
  }
  aoaDonor[1][6] = "총 후원 건수";
  aoaDonor[1][7] = donors.length > 0 ? "=COUNTA(A2:A" + (donors.length + 1) + ")" : 0;
  aoaDonor[2][6] = "총 후원금";
  aoaDonor[2][7] = donors.length > 0 ? "=SUM(B2:B" + (donors.length + 1) + ")" : 0;

  wsDonor.getRange(1, 1, donorRows, 8).setValues(aoaDonor).setVerticalAlignment("middle").setFontSize(10);
  wsDonor.getRange(1, 1, Math.max(donors.length + 1, 2), 5)
    .setBorder(true, true, true, true, true, true, "#E5E7EB", SpreadsheetApp.BorderStyle.SOLID);
  wsDonor.getRange(1, 1, 1, 5)
    .setBackground("#007C74").setFontColor("#FFFFFF").setFontWeight("bold").setHorizontalAlignment("center");
  wsDonor.getRange(2, 7, 2, 2)
    .setBackground("#FCE5CD").setFontWeight("bold")
    .setBorder(true, true, true, true, true, true, "#E5C7A3", SpreadsheetApp.BorderStyle.SOLID);
  wsDonor.getRange(2, 2, donorRows - 1, 1).setNumberFormat("#,##0").setHorizontalAlignment("right");
  wsDonor.getRange(2, 8, 2, 1).setHorizontalAlignment("right");
  wsDonor.getRange(3, 8).setNumberFormat("#,##0");
  var donorWidths = [155, 130, 160, 165, 180, 32, 120, 145];
  for (var dw = 0; dw < donorWidths.length; dw++) {
    wsDonor.setColumnWidth(dw + 1, donorWidths[dw]);
  }
  wsDonor.setRowHeight(1, 30);
  if (donorRows > 1) wsDonor.setRowHeights(2, donorRows - 1, 26);

  var syncMeta = saveSyncState(ss, req.workState, req.updatedBy);
  return {
    ok: true,
    expenseSheetName: wsExp.getName(),
    donorSheetName: wsDonor.getName(),
    expenseCount: expDetail.length,
    donorCount: donors.length,
    syncMeta: syncMeta
  };
}
