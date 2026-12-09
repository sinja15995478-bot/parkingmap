# 파킹맵 (ParkingMap) — 파킹통장·CMA 최적 쪼개기 시뮬레이터

내 여유자금을 국내 주요 파킹통장(1금융권·인터넷은행·저축은행) 및 증권사 CMA에 어떻게 쪼개 넣어야 **세후 실수령 이자가 최대**가 되는지 계산하는 정적 웹 + 자동 금리 스캐너 프로젝트입니다.

## 주요 기능
1. **최적 통장 쪼개기 시뮬레이터 (`js/engine.js`)**
   - 소액 초고금리 구간(예: 50만 원 이하 7%, 200만 원 이하 4%)까지 정확히 반영하는 구간별 누진 계산
   - 최대 1~5개 통장 조합 탐색을 통해 단일 통장 대비 추가 수익 자동 산출
   - **2025년 9월 1일 시행 예금자보호 1억 원 한도** 금융사별 합산 체크
   - 일반과세(15.4%) / 비과세(0%), 일복리·월복리 효과, 연 2,000만 원 금융소득종합과세 경고
   - 아메리카노·치킨·OTT 구독 개월 수 체감 수익 환산
2. **갈아타기 손익 계산기**
   - 현재 쓰는 통장(토스뱅크, 카카오뱅크, 일반 입출금 0.1%, 직접 입력) 대비 1년 동안 놓치고 있는 이자 시각화
3. **전체 파킹통장·CMA 비교표**
   - 내가 입력한 금액 기준 실효금리·세후 월 이자 실시간 랭킹, 필터(금융권·조건없음·일복리·예금자보호), 구간별 금리 상세 모달
4. **자동 금리 스캐너 파이프라인 (`scanner/`)**
   - `scanner/scan_rates.py`: Python 3 표준 라이브러리 전용(외부 패키지 불필요). 금감원 Open API(`FINLIFE_API_KEY`) + 공개 페이지 정규식/선택적 Gemini LLM 파서(`GEMINI_API_KEY`) + 스키마 검증 + `data/products-bundle.js` 자동 생성
   - `scanner/scan_rates.ps1`: Windows PowerShell 네이티브 검증·스캔·번들 빌더
   - `.github/workflows/daily-scan.yml`: 매일 오전 08:30(KST) GitHub Actions 자동 실행 및 커밋

## 로컬 실행 방법 (설치 불필요)
* `I:\parking\index.html` 파일을 브라우저로 바로 더블클릭해서 열면 동작합니다. (`data/products-bundle.js` 내장 덕분에 `file://` 환경에서도 CORS 오류 없이 실행됩니다.)

## 금리 데이터 업데이트 & 스캐너 실행
### Windows PowerShell (설치 없이 바로 실행)
```powershell
# 스키마 검증 + products-bundle.js 재생성
powershell -ExecutionPolicy Bypass -File .\scanner\scan_rates.ps1

# 실시간 공개 페이지 스캔 포함
powershell -ExecutionPolicy Bypass -File .\scanner\scan_rates.ps1 -FetchLive
```

### Python 3 (GitHub Actions / 서버 환경)
```bash
# 검증 및 번들 생성 (오프라인)
python scanner/scan_rates.py --skip-network

# 전체 스캔 실행 (선택적 API 키 설정 시 금감원/LLM 연동)
FINLIFE_API_KEY=... GEMINI_API_KEY=... python scanner/scan_rates.py
```

## 무료 배포 & 애드센스 수익화 가이드
1. **GitHub 저장소에 Push** 후 **Cloudflare Pages** 또는 **GitHub Pages**에 연결하면 호스팅 비용 0원으로 즉시 배포됩니다.
2. GitHub 저장소 `Settings → Secrets and variables → Actions`에 `FINLIFE_API_KEY`(금융감독원 금융상품한눈에 무료 발급) 및 선택적으로 `GEMINI_API_KEY`를 등록하면 매일 오전 08:30 자동 갱신됩니다.
3. `index.html` 내 `.ad-slot` 두 곳에 Google AdSense / 카카오 애드핏 코드를 삽입하고, `robots.txt`와 `sitemap.xml`의 `your-domain.com`을 실제 도메인으로 교체하세요.
