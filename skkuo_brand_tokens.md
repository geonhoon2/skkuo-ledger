# SKKUO 공식 브랜드 CI 가이드 토큰 (`SKKU BRAND-1.pdf`, `SKKU BRAND-2.pdf` 추출본)

> 원본 PDF 2개(총 87.6MB, 13페이지 이미지 전용)를 채팅창에 직접 첨부하면 컨텍스트 한도 초과 오류가 발생하므로, 공식 CI 컬러·타이포그래피·모티프·로고 파일만 경량 추출한 디자인 기준 문서입니다.

## 1. 공식 브랜드 컬러 (`BS 02 COLOR`)
- **SKKUO Primary Teal-Emerald**: `#00A79D` (`RGB 0, 167, 157` / `CMYK 80, 10, 45, 0`)
  - 용도: 브랜드 아이덴티티, 상단/좌측 포인트 룰, 활성 탭 언더라인, 주요 CTA 버튼(텍스트 대비 확보를 위해 버튼/진한 텍스트에는 호버·딥 톤 `#007C74` / `#00665F` 병행 권장 — WCAG AA 대비 준수!)
- **SKKUO Secondary Lime-Yellow**: `#D7DF23` (`RGB 215, 223, 35` / `CMYK 20, 0, 100, 0`)
  - 용도: 원형 엠블럼 우하단 그라데이션(`#00A79D → #D7DF23`), 미세한 하이라이트·배지 포인트 전용 (흰 배경 위 본문 글자색으로는 절대 사용 금지 — 가독성 저하)
- **SKKUO Ink Charcoal / Black (`BS 02 COLOR 2`)**: `#231F20` / `#3A3A3A`
  - 용도: `SKKUO` 워드마크, 본문 타이포그래피, 흑백 인쇄용 심볼
- **Paper Surface**: `#FFFFFF` (순백 작업면) / `#F6F9F8` (매우 옅은 에메랄드 틴트 배경)
- **Semantic Status Colors (회계 기능용)**:
  - 미납·필수 경고: `#C62828` (배경 `#FEF2F2`)
  - 검토 대기·외부 입금: `#9A6700` (배경 `#FFFBEB`)

## 2. 공식 타이포그래피 & 비주얼 모티프 (`BS 03`, `AS 01`, `AS 02`)
- **워드마크 감성**: 클래식 세리프 대문자 **`SKKUO`** + 소문자 세리프 **`Sungkyunkwan University Orchestra`** (`Cormorant Garamond` / `Playfair Display` + 한글 디스플레이 `Noto Serif KR` 조합 추천)
- **본문·숫자**: `Pretendard` + `font-variant-numeric: tabular-nums`
- **Business Form (`AS 02`) 모티프**:
  - 순백 서식 위에 좌측 또는 상단의 깔끔한 **에메랄드 바(`#00A79D`)** + 극도로 절제된 여백
  - 명함(`AS 01`)·봉투(`AS 02`)처럼 원형 `S` 심볼을 아주 연한 워터마크(opacity 5~8%)나 마스트헤드 좌측 소형 엠블럼(44~52px)으로 단정하게 배치

## 3. 추출된 공식 로고 파일 (`assets/`)
- `assets/skkuo_emblem.png` — 투명 배경 원형 `S` 공식 심볼 (마스트헤드·사이드바·파비콘용)
- `assets/skkuo_logo_full.png` — 투명 배경 심볼 + `SKKUO Sungkyunkwan University Orchestra` 풀 로고
- 참고 미리보기 이미지: `assets/brand_guide_preview/brand1_p05.jpg` (컬러), `assets/brand_guide_preview/brand1_p07.jpg` (로고), `assets/brand_guide_preview/brand2_p02.jpg` (서식)
