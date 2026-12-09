# 파킹통장 데이터 스키마 (`data/products.json`)

스캐너(`scanner/scan_rates.py` / `scanner/scan_rates.ps1`)가 생성·검증하고 프론트엔드(`js/engine.js`)가 소비하는 표준 JSON 규격입니다.

## 최상위 구조
- `meta`: 기준일, 예금자보호 한도(`100000000`, 2025.9.1 시행 1억 원), 이자소득세율(`0.154`), 금융소득종합과세 기준(`20000000`), 면책 안내.
- `products`: 파킹통장·CMA 상품 배열.

## 상품 필드 (`products[]`)
| 필드 | 타입 | 설명 |
|---|---|---|
| `id` | string | 고유 슬러그 ID (`ok-zzantech-2`) |
| `bank` | string | 표시 금융사명 |
| `institutionId` | string | 동일 금융사 그룹 ID (예금자보호 1억 원 합산 체크에 사용) |
| `name` | string | 상품명 |
| `category` | enum | `internet_bank` \| `tier1_bank` \| `savings_bank` \| `cma` |
| `depositProtected` | boolean | 예금자보호법 적용 여부 (CMA는 대부분 `false`) |
| `payoutCycle` | enum | `daily` \| `monthly` \| `quarterly` \| `yearly` |
| `dailyCompound` | boolean | '지금 이자 받기' 등 일복리 지원 여부 |
| `noConditionBase` | boolean | 조건 없이 기본금리만으로도 경쟁력 있는지 여부 |
| `maxDepositLimit` | number\|null | 계좌 자체 최대 예치 한도 (원, 제한 없으면 `null`) |
| `baseTiers` | Tier[] | 조건 미충족 시 구간별 세전 연 금리 (`{ min, max, rate }`) |
| `maxTiers` | Tier[] | 우대조건 충족 시 구간별 세전 연 금리 (`{ min, max, rate }`) |
| `conditions` | string[] | 우대조건 및 특징 요약 |
| `officialUrl` | string | 공식 상품 안내 URL |
