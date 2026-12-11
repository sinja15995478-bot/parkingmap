#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 독립 실험용 SPA 은행 금리 스캐너 (완전 격리 · 무중단 설계)

설계 원칙:
1. 기존 운영 스캐너(scanner/scan_rates.py, .github/workflows/daily-scan.yml)와 100% 분리.
2. Playwright 헤드리스 브라우저 또는 개별 은행 사이트가 차단/타임아웃/구조변경되어도
   절대 실패 종료하지 않고 항상 exit code 0 으로 안전 종료.
3. 페이지 내 상품명 키워드 확인 + 보수적 금리 범위(0.1~12.0%) + 기존 금리 대비 변동폭(<=2.5%p)
   + 전체 스키마 검증(validate_dataset) 4중 안전장치를 모두 통과한 경우에만 data/products.json 반영.
4. 변경이 발생한 경우에만 data/products-bundle.js 와 /calc/*.html 을 자동 재생성.
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
PRODUCTS_PATH = ROOT / "data" / "products.json"
REPORT_PATH = ROOT / "scanner" / "experimental-scan-report.json"
KST = dt.timezone(dt.timedelta(hours=9))

# 기존 운영 스캐너의 스키마 검증 함수 재사용 (읽기 전용 import)
sys.path.insert(0, str(ROOT / "scanner"))
try:
    from scan_rates import validate_dataset  # type: ignore
except Exception:  # noqa: BLE001
    validate_dataset = None


def now_kst_iso() -> str:
    return dt.datetime.now(KST).replace(microsecond=0).isoformat()


# 실험 대상 SPA/동적 은행·증권사 페이지 목록
# applyMode:
#   - "flat": 단일 구간(1-tier) 상품의 base/max 금리 동기화
#   - "first_tier_same": 1구간 기본/최고 금리가 동일한 상품(예: 조건없는 1억 한도)의 1구간 동기화
#   - "observe": 다구간·우대복합 상품은 오탐 방지를 위해 관측 로그만 기록 (GEMINI_API_KEY 설정 시 구조화 검증 지원)
EXPERIMENTAL_TARGETS: List[Dict[str, Any]] = [
    {
        "productId": "tossbank-account",
        "name": "토스뱅크 통장",
        "url": "https://www.tossbank.com/product-service/savings/account",
        "mustContain": ["토스뱅크", "통장"],
        "patterns": [
            r"(?:기본\s*금리|적용\s*금리|이자율)[^%]{0,60}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"토스뱅크\s*통장[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "flat",
    },
    {
        "productId": "sbi-cider",
        "name": "SBI저축은행 사이다입출금통장",
        "url": "https://www.ciderbank.com",
        "mustContain": ["사이다", "입출금"],
        "patterns": [
            r"사이다\s*입출금\s*통장[^%]{0,140}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"1억\s*원?\s*이하[^%]{0,40}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "first_tier_same",
    },
    {
        "productId": "db-dreambig",
        "name": "DB저축은행 DreamBig 보통예금",
        "url": "https://www.dbsb.co.kr",
        "mustContain": ["DreamBig"],
        "patterns": [
            r"DreamBig[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"드림빅[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "first_tier_same",
    },
    {
        "productId": "ok-zzantech-2",
        "name": "OK저축은행 OK짠테크통장Ⅱ",
        "url": "https://www.oksavingsbank.com",
        "mustContain": ["짠테크"],
        "patterns": [
            r"짠테크[^%]{0,120}?최고\s*연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"짠테크[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "observe",
    },
    {
        "productId": "daol-fi-connect",
        "name": "다올저축은행 Fi 커넥트Ⅱ 통장",
        "url": "https://www.daolsb.com",
        "mustContain": ["커넥트"],
        "patterns": [
            r"커넥트[^%]{0,120}?최고\s*연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"커넥트[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "observe",
    },
    {
        "productId": "acuon-plus",
        "name": "애큐온저축은행 플러스자유예금",
        "url": "https://www.acuonsb.co.kr",
        "mustContain": ["플러스자유예금"],
        "patterns": [
            r"플러스자유예금[^%]{0,120}?최고\s*연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"플러스자유예금[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "observe",
    },
    {
        "productId": "sc-hi-account",
        "name": "SC제일은행 SC제일 Hi통장",
        "url": "https://www.standardchartered.co.kr",
        "mustContain": ["Hi통장"],
        "patterns": [
            r"Hi\s*통장[^%]{0,120}?최고\s*연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"Hi\s*통장[^%]{0,120}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "observe",
    },
    {
        "productId": "mirae-note-cma",
        "name": "미래에셋증권 CMA 발행어음형",
        "url": "https://securities.miraeasset.com",
        "mustContain": ["CMA", "발행어음"],
        "patterns": [
            r"발행어음\s*형?\s*CMA[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"CMA\s*\(?발행어음[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "flat",
    },
    {
        "productId": "nh-note-cma",
        "name": "NH투자증권 QV/나무 CMA 발행어음형",
        "url": "https://www.nhqv.com",
        "mustContain": ["CMA", "발행어음"],
        "patterns": [
            r"발행어음\s*형?\s*CMA[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"CMA\s*\(?발행어음[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "flat",
    },
    {
        "productId": "koreainv-note-cma",
        "name": "한국투자증권 발행어음형 CMA",
        "url": "https://securities.koreainvestment.com",
        "mustContain": ["CMA", "발행어음"],
        "patterns": [
            r"발행어음\s*형?\s*CMA[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"CMA\s*\(?발행어음[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "flat",
    },
    {
        "productId": "samsung-rp-cma",
        "name": "삼성증권 CMA+ (RP형)",
        "url": "https://www.samsungpop.com",
        "mustContain": ["CMA"],
        "patterns": [
            r"CMA\+?\s*\(?RP[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
            r"RP\s*형\s*CMA[^%]{0,100}?연\s*([0-9]+\.[0-9]{1,2})\s*%",
        ],
        "applyMode": "flat",
    },
]


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def extract_rate_by_regex(text: str, patterns: List[str]) -> Tuple[Optional[float], str]:
    for pat in patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            try:
                val = round(float(m.group(1)), 2)
                snippet = m.group(0)[:120]
                return val, snippet
            except ValueError:
                continue
    return None, ""


def extract_rate_with_gemini(product_name: str, visible_text: str) -> Optional[float]:
    """GEMINI_API_KEY가 환경변수에 설정된 경우에만 보조 검증 수행 (미설정 시 즉시 None)."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key or not visible_text:
        return None
    try:
        excerpt = visible_text[:4500]
        prompt = (
            f"다음은 금융사 웹페이지의 가시 텍스트입니다. '{product_name}' 상품의 대표 기본금리(연 %, 숫자만)를 "
            "확실하게 확인할 수 있는 경우에만 JSON으로 {\"rate\": 2.60, \"confident\": true} 형식으로 답하고, "
            "불확실하거나 해당 상품 금리가 본문에 없으면 {\"rate\": null, \"confident\": false} 로 답하세요.\n\n"
            f"{excerpt}"
        )
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"gemini-2.0-flash:generateContent?key={api_key}"
        )
        body = json.dumps(
            {
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {
                    "temperature": 0.0,
                    "responseMimeType": "application/json",
                },
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
        raw_txt = (
            payload.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
        )
        parsed = json.loads(raw_txt)
        if parsed.get("confident") is True and isinstance(parsed.get("rate"), (int, float)):
            return round(float(parsed["rate"]), 2)
    except Exception:  # noqa: BLE001
        return None
    return None


def safe_apply_rate(
    prod: Dict[str, Any],
    apply_mode: str,
    new_rate: float,
    now_iso: str,
) -> Tuple[bool, str]:
    """4중 안전장치(범위·변동폭·구간구조·변경유무)를 통과할 때만 금리 반영."""
    if not (0.1 <= new_rate <= 12.0):
        return False, f"비정상 금리 범위 차단({new_rate}%)"

    base_tiers = prod.get("baseTiers") or []
    max_tiers = prod.get("maxTiers") or []
    if not base_tiers or not max_tiers:
        return False, "구간 데이터 없음"

    old_base = float(base_tiers[0]["rate"])
    old_max = float(max_tiers[0]["rate"])

    if apply_mode == "flat":
        if len(base_tiers) != 1 or len(max_tiers) != 1:
            return False, "단일 구간 상품이 아님 — 반영 건너뜀"
        if abs(new_rate - old_base) > 2.5:
            return False, f"급격한 변동폭 차단({old_base}% -> {new_rate}%)"
        if abs(new_rate - old_base) < 0.005 and abs(new_rate - old_max) < 0.005:
            return False, f"변동 없음(연 {old_base}%)"
        base_tiers[0]["rate"] = new_rate
        max_tiers[0]["rate"] = new_rate
        prod["scanMode"] = "experimental_spa"
        prod["lastScannedAt"] = now_iso
        return True, f"단일금리 갱신: {old_base}% -> {new_rate}%"

    if apply_mode == "first_tier_same":
        if abs(old_base - old_max) >= 0.005:
            return False, "우대 차등 구간 상품 — 안전을 위해 건너뜀"
        if abs(new_rate - old_base) > 2.5:
            return False, f"급격한 변동폭 차단({old_base}% -> {new_rate}%)"
        if abs(new_rate - old_base) < 0.005:
            return False, f"변동 없음(연 {old_base}%)"
        base_tiers[0]["rate"] = new_rate
        max_tiers[0]["rate"] = new_rate
        prod["scanMode"] = "experimental_spa"
        prod["lastScannedAt"] = now_iso
        return True, f"1구간 금리 갱신: {old_base}% -> {new_rate}%"

    return False, f"관측 모드(감지값 연 {new_rate}%, 기존 최고 {old_max}%)"


def scan_single_target(
    page: Any,
    target: Dict[str, Any],
    prod: Dict[str, Any],
    apply_changes: bool,
    timeout_ms: int,
    now_iso: str,
) -> Dict[str, Any]:
    started = time.monotonic()
    entry: Dict[str, Any] = {
        "productId": target["productId"],
        "name": target["name"],
        "url": target["url"],
        "applyMode": target["applyMode"],
        "status": "skipped",
        "detectedRate": None,
        "changed": False,
        "detail": "",
        "elapsedMs": 0,
    }
    try:
        resp = page.goto(target["url"], wait_until="domcontentloaded", timeout=timeout_ms)
        # SPA 초기 렌더링 대기 (networkidle 실패해도 무시하고 계속 진행)
        try:
            page.wait_for_load_state("networkidle", timeout=6000)
        except Exception:  # noqa: BLE001
            pass
        page.wait_for_timeout(1200)

        http_status = resp.status if resp else 0
        if http_status >= 400:
            entry["status"] = "http_blocked"
            entry["detail"] = f"HTTP {http_status} 응답 — 기존값 유지"
            return entry

        visible_text = normalize_text(page.inner_text("body"))
        if len(visible_text) < 40:
            entry["status"] = "empty_render"
            entry["detail"] = "렌더링된 본문 텍스트 부족 — 기존값 유지"
            return entry

        must_contain = target.get("mustContain", [])
        missing = [kw for kw in must_contain if kw.lower() not in visible_text.lower()]
        if missing:
            entry["status"] = "page_mismatch"
            entry["detail"] = f"필수 키워드 미검출({', '.join(missing)}) — 기존값 유지"
            return entry

        rate, snippet = extract_rate_by_regex(visible_text, target.get("patterns", []))
        source_tag = "regex"
        if rate is None:
            gemini_rate = extract_rate_with_gemini(target["name"], visible_text)
            if gemini_rate is not None:
                rate = gemini_rate
                source_tag = "gemini"

        if rate is None:
            entry["status"] = "pattern_not_found"
            entry["detail"] = "금리 패턴 미검출 — 기존값 유지"
            return entry

        entry["detectedRate"] = rate
        if target["applyMode"] == "observe" or not apply_changes:
            entry["status"] = "observed"
            entry["detail"] = f"[{source_tag}] 연 {rate}% 관측 ({snippet[:60]})"
            return entry

        changed, msg = safe_apply_rate(prod, target["applyMode"], rate, now_iso)
        entry["changed"] = changed
        entry["status"] = "updated" if changed else "verified_no_change"
        entry["detail"] = f"[{source_tag}] {msg}"
        return entry
    except Exception as exc:  # noqa: BLE001
        entry["status"] = "error_ignored"
        entry["detail"] = f"오류 무시하고 기존값 유지: {str(exc)[:180]}"
        return entry
    finally:
        entry["elapsedMs"] = int((time.monotonic() - started) * 1000)


def write_report(report: Dict[str, Any]) -> None:
    try:
        REPORT_PATH.write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    except Exception as exc:  # noqa: BLE001
        print(f"[WARN] 리포트 저장 실패(무시): {exc}")


def write_github_summary(report: Dict[str, Any]) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_path:
        return
    try:
        lines = [
            "### 🧪 Experimental SPA Bank Scan (Isolated)",
            f"- 실행 시각: `{report.get('scannedAt')}`",
            f"- 상태: `{report.get('overallStatus')}` | 반영 건수: **{report.get('changedCount', 0)}건**",
            "",
            "| 상품 | 모드 | 상태 | 감지 금리 | 상세 |",
            "|---|---|---|---|---|",
        ]
        for r in report.get("results", []):
            dr = f"{r['detectedRate']}%" if r.get("detectedRate") is not None else "-"
            detail = str(r.get("detail", "")).replace("|", "/")
            lines.append(f"| {r['name']} | `{r['applyMode']}` | `{r['status']}` | {dr} | {detail} |")
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    except Exception:  # noqa: BLE001
        pass


def run_scanner(args: argparse.Namespace) -> int:
    now_iso = now_kst_iso()
    report: Dict[str, Any] = {
        "scannedAt": now_iso,
        "overallStatus": "initialized",
        "playwrightAvailable": False,
        "dryRun": bool(args.dry_run),
        "targetCount": len(EXPERIMENTAL_TARGETS),
        "changedCount": 0,
        "results": [],
    }

    try:
        from playwright.sync_api import sync_playwright  # type: ignore

        report["playwrightAvailable"] = True
    except Exception as exc:  # noqa: BLE001
        report["overallStatus"] = "playwright_not_installed_skipped"
        report["note"] = f"Playwright 미설치로 안전 스킵: {exc}"
        write_report(report)
        write_github_summary(report)
        print("[SKIP] Playwright 미설치 — 기존 데이터 유지 후 정상 종료(0)")
        return 0

    original_data = json.loads(PRODUCTS_PATH.read_text(encoding="utf-8"))
    working_data = copy.deepcopy(original_data)
    by_id = {p["id"]: p for p in working_data.get("products", [])}

    results: List[Dict[str, Any]] = []
    changed_count = 0

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--no-sandbox",
                    "--disable-setuid-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-blink-features=AutomationControlled",
                ],
            )
            context = browser.new_context(
                locale="ko-KR",
                timezone_id="Asia/Seoul",
                viewport={"width": 1366, "height": 900},
                user_agent=(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/128.0.0.0 Safari/537.36"
                ),
            )
            # 이미지·폰트·미디어 차단으로 속도 향상 및 상대 서버 부하 최소화
            context.route(
                "**/*",
                lambda route: route.abort()
                if route.request.resource_type in ("image", "media", "font")
                else route.continue_(),
            )
            page = context.new_page()

            for target in EXPERIMENTAL_TARGETS:
                prod = by_id.get(target["productId"])
                if not prod:
                    continue
                res = scan_single_target(
                    page=page,
                    target=target,
                    prod=prod,
                    apply_changes=not args.dry_run,
                    timeout_ms=args.timeout_ms,
                    now_iso=now_iso,
                )
                results.append(res)
                if res.get("changed"):
                    changed_count += 1
                print(
                    f"[{res['status']:18s}] {res['name']} "
                    f"({res['elapsedMs']}ms) -> {res['detail']}"
                )

            context.close()
            browser.close()
    except Exception as exc:  # noqa: BLE001
        report["overallStatus"] = "browser_error_ignored"
        report["note"] = f"브라우저 런타임 오류 무시: {exc}"
        report["results"] = results
        write_report(report)
        write_github_summary(report)
        print(f"[WARN] 브라우저 런타임 오류 발생(무시 후 정상 종료): {exc}")
        return 0

    report["results"] = results
    report["changedCount"] = changed_count

    if changed_count > 0 and not args.dry_run:
        if validate_dataset is not None:
            errs = validate_dataset(working_data)
            if errs:
                report["overallStatus"] = "validation_rejected_rollback"
                report["validationErrors"] = errs
                report["changedCount"] = 0
                write_report(report)
                write_github_summary(report)
                print("[WARN] 스키마 검증 실패 — 변경 롤백 후 정상 종료(0)")
                return 0

        working_data["meta"]["updatedAt"] = now_iso
        PRODUCTS_PATH.write_text(
            json.dumps(working_data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        # 번들 JS 및 SEO 금액별 페이지 안전 재생성
        try:
            subprocess.run(
                [sys.executable, str(ROOT / "scanner" / "scan_rates.py"), "--skip-network"],
                check=False,
                timeout=60,
            )
            subprocess.run(
                [sys.executable, str(ROOT / "scanner" / "build_seo_pages.py")],
                check=False,
                timeout=120,
            )
        except Exception as exc:  # noqa: BLE001
            report["rebuildWarning"] = str(exc)

        report["overallStatus"] = "completed_with_updates"
    else:
        report["overallStatus"] = "completed_no_changes"

    write_report(report)
    write_github_summary(report)
    print(f"[OK] 실험 SPA 스캔 종료 ({report['overallStatus']}, 반영 {changed_count}건)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="파킹맵 독립 실험용 SPA 은행 금리 스캐너 (항상 0 종료)")
    parser.add_argument("--dry-run", action="store_true", help="파일 수정 없이 관측 결과만 기록")
    parser.add_argument("--timeout-ms", type=int, default=18000, help="페이지당 최대 대기시간(ms)")
    args = parser.parse_args()

    try:
        return run_scanner(args)
    except Exception as exc:  # noqa: BLE001
        write_report(
            {
                "scannedAt": now_kst_iso(),
                "overallStatus": "unexpected_error_swallowed",
                "error": str(exc),
                "changedCount": 0,
                "results": [],
            }
        )
        print(f"[WARN] 예기치 않은 오류 무시 후 정상 종료(0): {exc}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
