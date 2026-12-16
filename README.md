# skkuo-ledger — 성균관대 오케스트라(SKKUO) 회계 정산 자동화 웹앱

우리은행 기업뱅킹(`우리WON기업`) 거래내역 엑셀을 올리면 연주회비 차수별 대조, 뮤직캠프 개인별 차등정산, 예외 거래 격리, 미납자 카톡 안내문 생성, 수입·지출 자동 결산 엑셀 출력을 한 번에 처리하는 브라우저 실행 정적 웹앱입니다.

> **개인정보 보호 원칙**: 별도 백엔드 서버 없이 파싱, 매칭, 결산, 엑셀 생성이 모두 사용자 브라우저 메모리(TypeScript)와 로컬 IndexedDB에서만 돌아갑니다. 단원 실명과 거래내역은 외부 서버로 전송되지 않습니다. 저장소에는 익명 가명 샘플(`sample_data/`)만 들어 있습니다.

---

## 왜 만들었는가 (현장 문제 정의)
제40회 가을연주회 회계 업무(단원 73명, 3개월 거래내역 786건, 총 지출 약 3,079만 원)를 직접 맡으면서 겪은 번거로움과 오류를 줄이려고 만들었습니다.
1. 수기 대조의 번거로움: 은행 앱 화면과 엑셀 `o/x` 드롭다운을 눈으로 번갈아 보며 하나씩 확인했습니다.
2. 은행 원본 파일 파싱 오류: 우리은행 기업뱅킹 `.xlsx` 원본의 `xl/styles.xml` 비표준 RGB 색상 코드 때문에 일반 엑셀 파서가 깨져 브라우저 메모리에서 `JSZip`으로 aRGB를 보정한 뒤 `SheetJS`로 읽도록 처리했습니다.
3. 동일 계좌 혼재와 예외 거래: 연주회비, 뮤캠, 뒤풀이, 후원금이 한 계좌로 섞여 들어오고 비정형 입금자명(`비올라OOO`), 분할 입금(`54,000 + 800`), 분할 할증(`70,000 + 7,000`), 합산 일괄 입금이 자주 생겼습니다.
4. 수기 지출 집계와 수식 누락: 영수증과 카드 지출을 손으로 더하다가 총액 수식이 어긋나는 실수가 생겨 `SUM`/`COUNTIF` 수식이 들어간 `.xlsx` 리포트를 자동으로 뽑도록 바꿨습니다.

---

## 무료 정적 웹 배포 가이드 (다음 기수 링크 클릭만으로 사용)

백엔드 서버가 필요 없으므로 Vercel이나 GitHub Pages에 올려 무료로 운영할 수 있습니다.

### 방법 A. Vercel 원클릭 배포 (가장 빠름 · 3분)
1. 이 폴더를 GitHub 저장소(Public 또는 Private)에 Push합니다. (`real_data/`, `.local_cache/`는 `.gitignore`로 자동 차단됩니다.)
2. [vercel.com](https://vercel.com)에 로그인한 뒤 **Add New Project**에서 해당 GitHub 저장소를 고릅니다.
3. 루트의 `vercel.json`이 `cd web && npm run build`와 `web/dist` 출력을 자동으로 인식하므로 그대로 **Deploy**를 누릅니다.
4. 배포된 `https://skkuo-ledger.vercel.app` 링크를 다음 기수 회계부에 공유하면 별도 설치 없이 바로 쓸 수 있습니다.

### 방법 B. GitHub Pages 영구 무료 배포
1. 이 폴더를 GitHub 저장소 `main` 브랜치에 Push합니다.
2. GitHub 저장소의 **Settings → Pages → Build and deployment → Source**를 **`GitHub Actions`**로 바꿉니다.
3. `.github/workflows/deploy-pages.yml`이 자동 실행되어 `https://<아이디>.github.io/<저장소명>/` 주소로 배포됩니다.

---

## 로컬 개발 & 빌드

```bash
cd web
npm install
npm run dev      # 로컬 개발 서버 (http://localhost:5173)
npm run build    # 정적 프로덕션 빌드 (web/dist/)
npm run preview  # 빌드 결과물 정적 미리보기
```

---

## 파일 구조
```text
skkuo-ledger/
├── vercel.json                      # Vercel 정적 배포 설정
├── .github/workflows/
│   └── deploy-pages.yml             # GitHub Pages 자동 배포 워크플로우
├── web/                             # 100% 클라이언트 사이드 React 19 + Meta Astryx 웹앱
│   ├── public/
│   │   ├── favicon.png              # SKKUO 공식 심볼 파비콘
│   │   └── sample_data/             # 익명 샘플 엑셀 2종 (샘플 체험용)
│   └── src/
│       ├── engine/                  # 브라우저 전용 TypeScript 정산 엔진
│       │   ├── parsers.ts           # 우리은행 XML aRGB 보정 파서 & 2단 명단/뮤캠 파서
│       │   ├── matcher.ts           # 3단계 균등 매칭·분할/할증·합산격리·뮤캠 차등정산
│       │   ├── ledger.ts            # 차수별 연주회비/뒤풀이 자동 분류 & 수식 포함 .xlsx 생성
│       │   └── storage.ts           # 브라우저 IndexedDB 파일 캐시 & localStorage 작업 저장
│       ├── api.ts                   # 100% 브라우저 엔진 어댑터 (외부 전송 0바이트)
│       ├── themes/skkuoBrandTheme.ts# SKKUO 공식 CI 테마 (#00A79D · #D7DF23 · 세리프)
│       └── pages/                   # 연주회비 대조 · 뮤직캠프 · 수입/지출 결산 · 원본 검색
├── parsers.py / matcher.py / ledger.py / api.py  # (참고용 레거시 Python 참조 구현)
└── real_data/                       # 실제 계좌/명단 보관용 (.gitignore로 Git·번들 완전 차단)
```
