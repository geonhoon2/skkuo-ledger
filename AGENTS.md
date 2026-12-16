# AGENTS.md — SKKUO 회계 정산 자동화 웹앱 유지보수 가이드 (AI 에이전트용)

이 문서는 차기 성균관대 오케스트라(SKKUO) 회계부나 유지보수자가 AI 코딩 에이전트에게 기능 수정·오류 해결·재배포를 요청할 때, 에이전트가 잘못된 파일을 고치거나 핵심 규칙을 깨지 않도록 안내하는 기준 문서입니다.

---

## 1. 실제 운영 코드 vs 수정 금지(레거시) 영역

- **실제 운영 웹앱 (수정 대상)**:
  - `web/` — 100% 브라우저 실행 React 19 + TypeScript + Vite 정적 웹앱
  - `google_apps_script/Code.gs` — 공유 구글 스프레드시트 양방향 연동용 Apps Script 브리지 (설치 절차는 `google_apps_script/SETUP_GUIDE.md` 참고)
- **레거시 Python 코드 (수정 금지)**:
  - 루트의 `app.py`, `api.py`, `parsers.py`, `matcher.py`, `ledger.py`, `storage.py`, `styles.py`, `run.py`는 초기 Streamlit v1 참조 구현입니다.
  - 운영 중인 웹앱을 수정할 때 루트 `.py` 파일은 건드리지 마세요.
- **UI 컴포넌트 규칙**:
  - `web/` 내부 UI를 수정할 때는 `web/AGENTS.md`의 Astryx 컴포넌트 규칙을 함께 따르세요.

---

## 2. 자주 바뀌는 항목과 파일 위치

| 변경 요청 | 수정할 파일 |
| :--- | :--- |
| 동아리 고정 계좌번호·예금주 문구 변경 | `web/src/pages/DuesPage.tsx` (`CLUB_ACCOUNT`), `web/src/engine/matcher.ts` (`accountNote` 기본값) |
| 1·2·3차 연주회비 프리셋 금액·10% 할증 로직 | `web/src/pages/DuesPage.tsx`, `web/src/engine/matcher.ts`, `web/src/engine/ledger.ts` |
| 우리은행 거래내역 엑셀 양식 변경 / 명단 파싱 오류 | `web/src/engine/parsers.ts` |
| 입금 매칭(분할·할증·합산 격리·뮤캠 차등정산) 규칙 | `web/src/engine/matcher.ts` |
| 수입·지출 카테고리 자동 분류 및 `.xlsx` 결산 출력 | `web/src/engine/ledger.ts` |
| 구글 시트 연동(불러오기·반영·`#connect=` 원클릭 링크) | `web/src/engine/sheetsSync.ts`, `web/src/components/SheetsSyncPanel.tsx`, `web/src/App.tsx`, `google_apps_script/Code.gs` |
| 익명 샘플 체험 데이터 (`샘플 체험` 버튼) | `web/public/sample_data/` (`sample_roster.xlsx`, `sample_woori_bank.xlsx`) |

---

## 3. 절대 깨뜨리면 안 되는 핵심 규칙

1. **Zero-Server 개인정보 보호**:
   - 단원 실명, 은행 거래내역 파일(`real_data/`, `.local_cache/`)은 절대 Git에 커밋하지 마세요.
   - 모든 파싱·대조·엑셀 생성은 브라우저 메모리와 IndexedDB/localStorage에서만 처리되어야 합니다.
2. **구글 시트 연동 링크 하드코딩 금지**:
   - `https://script.google.com/macros/s/.../exec` 같은 실제 동아리 Apps Script 웹 앱 URL을 `web/src/` 코드나 공개 저장소에 기본값으로 넣지 마세요. (공개 저장소/포트폴리오 접속 시 실제 단원 명단 유출 위험)
   - 자동 연결이 필요하면 `App.tsx`와 `sheetsSync.ts`의 `#connect=<encoded_url>` 원클릭 접속 링크 방식을 유지하세요.
3. **우리은행 기업뱅킹 `.xlsx` XML 보정 유지**:
   - 우리WON기업 원본 엑셀은 `xl/styles.xml`의 비표준 RGB 색상 코드 때문에 일반 `SheetJS` 파서가 실패합니다. `web/src/engine/parsers.ts`의 `JSZip` 기반 aRGB 보정 단계를 제거하지 마세요.
4. **Google Apps Script CORS 우회 유지**:
   - `web/src/engine/sheetsSync.ts`는 브라우저 CORS preflight(OPTIONS) 차단을 피하기 위해 `Content-Type: text/plain;charset=utf-8`로 JSON 문자열을 `POST` 전송합니다. 이를 `application/json`으로 바꾸면 구글 시트 연동이 끊깁니다.
5. **Apps Script 수정 시 새 버전 배포 필수**:
   - `google_apps_script/Code.gs`를 수정했다면 구글 시트의 Apps Script 편집기에서 코드를 붙여넣은 뒤 **배포 → 배포 관리 → 새 버전**으로 업데이트해야 반영됩니다.

---

## 4. 수정 후 검증 및 새 계정 재배포 절차

1. **로컬 빌드 검증 (필수)**:
   ```bash
   cd web
   npm ci
   npm run build
   ```
   `tsc -b && vite build`가 오류 0건으로 끝나야 합니다.
2. **익명 샘플 데이터로 동작 확인**:
   - `npm run dev` 실행 후 좌측 **샘플 체험**을 켜고 연주회비 대조·뮤직캠프·수입/지출 결산·엑셀 저장이 정상 동작하는지 확인하세요.
3. **차기 기수 자체 계정으로 재배포**:
   - 기존 `skkuo-ledger.vercel.app`은 최초 제작자 개인 계정에 연결되어 있으므로, 포크(Fork) 또는 코드 복사 후에는 동아리 계정(`skkuomoney@gmail.com`)이나 본인 계정의 **Vercel** 또는 **GitHub Pages**에 배포하세요 (`README.md` 배포 가이드 참고).
   - 배포가 끝나면 새 웹앱 주소 뒤에 `#connect=<인코딩된_Apps_Script_URL>`을 붙인 링크(또는 연결 후 사이드바 **회계 전용 원클릭 링크 복사** 버튼)를 비공개 노션 인수인계서에 갱신하면 끝납니다.
