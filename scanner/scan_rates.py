#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 자동 금리 스캐너 파이프라인 (Python 3 표준 라이브러리 전용)

기능:
1. data/products.json 스키마 검증 (구간 누락, 비정상 금리, 필수 필드 검증)
2. 금융감독원 금융상품한눈에 Open API 연동 (FINLIFE_API_KEY 설정 시 12개월 정기예금 벤치마크 자동 갱신)
3. scanner/sources.json 기반 공개 상품 페이지 금리 스캔 및 변동 감지 (정규식 + 선택적 Gemini LLM 파서)
4. data/products.json 갱신 및 file:// 무설치 실행용 data/products-bundle.js 자동 생성
5. scanner/last-scan-report.json 변경 이력 리포트 출력
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
PRODUCTS_PATH = ROOT / "data" / "products.json"
BUNDLE_PATH = ROOT / "data" / "products-bundle.js"
SOURCES_PATH = ROOT / "scanner" / "sources.json"
REPORT_PATH = ROOT / "scanner" / "last-scan-report.json"

VALID_CATEGORIES = {"internet_bank", "tier1_bank", "savings_bank", "cma"}
VALID_CYCLES = {"daily", "monthly", "quarterly", "yearly"}
KST = dt.timezone(dt.timedelta(hours=9))


def now_kst_iso() -> str:
    return dt.datetime.now(KST).replace(microsecond=0).isoformat()


def http_get_text(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; ParkingMapRateScanner/1.0; +https://github.com)",
            "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.5",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def strip_html(raw_html: str) -> str:
    cleaned = re.sub(r"(?is)<(script|style|noscript).*?>.*?</\1>", " ", raw_html)
    cleaned = re.sub(r"(?s)<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def validate_tiers(tiers: List[Dict[str, Any]], label: str, product_id: str) -> List[str]:
    errors: List[str] = []
    if not isinstance(tiers, list) or not tiers:
        return [f"[{product_id}] {label}가 비어 있습니다."]
    prev_max: Optional[int] = 0
    for idx, t in enumerate(tiers):
        t_min = t.get("min")
        t_max = t.get("max")
        rate = t.get("rate")
        if not isinstance(t_min, (int, float)) or t_min < 0:
            errors.append(f"[{product_id}] {label}[{idx}].min 값 오류: {t_min}")
        if t_max is not None and (not isinstance(t_max, (int, float)) or t_max <= t_min):
            errors.append(f"[{product_id}] {label}[{idx}].max 값 오류: {t_max}")
        if not isinstance(rate, (int, float)) or not (0.0 <= rate <= 20.0):
            errors.append(f"[{product_id}] {label}[{idx}].rate 비정상 금리: {rate}")
        if prev_max is not None and t_min != prev_max:
            errors.append(f"[{product_id}] {label}[{idx}] 구간 불연속: expected min={prev_max}, got {t_min}")
        prev_max = t_max
    return errors


def validate_dataset(data: Dict[str, Any]) -> List[str]:
    errors: List[str] = []
    products = data.get("products")
    if not isinstance(products, list) or not products:
        return ["products 배열이 비어 있습니다."]

    seen_ids = set()
    for p in products:
        pid = p.get("id", "<missing-id>")
        if pid in seen_ids:
            errors.append(f"[{pid}] 중복 상품 ID")
        seen_ids.add(pid)
        for req_field in ("id", "bank", "institutionId", "name", "category", "payoutCycle", "officialUrl"):
            if not p.get(req_field):
                errors.append(f"[{pid}] 필수 필드 누락: {req_field}")
        if p.get("category") not in VALID_CATEGORIES:
            errors.append(f"[{pid}] 유효하지 않은 category: {p.get('category')}")
        if p.get("payoutCycle") not in VALID_CYCLES:
            errors.append(f"[{pid}] 유효하지 않은 payoutCycle: {p.get('payoutCycle')}")
        errors.extend(validate_tiers(p.get("baseTiers", []), "baseTiers", pid))
        errors.extend(validate_tiers(p.get("maxTiers", []), "maxTiers", pid))
    return errors


def fetch_fss_benchmark(fss_cfg: Dict[str, Any]) -> Tuple[Optional[float], str]:
    api_key = os.environ.get(fss_cfg.get("envKey", "FINLIFE_API_KEY"), "").strip()
    if not fss_cfg.get("enabled") or not api_key:
        return None, "FINLIFE_API_KEY 미설정 (벤치마크 스킵)"

    max_12m_rate: Optional[float] = None
    scanned_count = 0
    for grp in fss_cfg.get("groups", ["020000", "030300"]):
        qs = urllib.parse.urlencode({"auth": api_key, "topFinGrpNo": grp, "pageNo": 1})
        url = f"{fss_cfg['endpoint']}?{qs}"
        try:
            payload = json.loads(http_get_text(url, timeout=15))
            options = payload.get("result", {}).get("optionList", [])
            for opt in options:
                if str(opt.get("save_trm")) == "12":
                    scanned_count += 1
                    r = opt.get("intr_rate2") or opt.get("intr_rate")
                    if isinstance(r, (int, float)) and 0 < r < 15:
                        if max_12m_rate is None or r > max_12m_rate:
                            max_12m_rate = float(r)
        except Exception as exc:  # noqa: BLE001
            return None, f"FSS API 호출 실패({grp}): {exc}"

    if max_12m_rate is None:
        return None, "FSS API 12개월 금리 파싱 결과 없음"
    return round(max_12m_rate, 2), f"FSS API 12개월 정기예금 {scanned_count}건 중 최고 {max_12m_rate:.2f}%"


def extract_tiers_with_gemini(page_text: str, product: Dict[str, Any], llm_cfg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    api_key = os.environ.get(llm_cfg.get("envKey", "GEMINI_API_KEY"), "").strip()
    if not llm_cfg.get("enabled") or not api_key:
        return None

    model = llm_cfg.get("model", "gemini-2.5-flash")
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    prompt = (
        f"다음은 '{product['bank']} {product['name']}' 공식 페이지 텍스트입니다. "
        "파킹통장 세전 연 금리 구간표(baseTiers, maxTiers)가 명확히 확인될 때만 JSON으로 반환하세요. "
        '형식: {"confirmed": true/false, "baseTiers": [{"min":0,"max":null,"rate":2.5}], "maxTiers": [...]} '
        "확실하지 않으면 confirmed: false를 반환하세요.\n\n"
        + page_text[:6000]
    )
    body = json.dumps({
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json"},
    }).encode("utf-8")

    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        result = json.loads(resp.read().decode("utf-8"))
        text = result["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        if parsed.get("confirmed"):
            return parsed
    return None


def scan_web_targets(
    data: Dict[str, Any],
    sources: Dict[str, Any],
    apply_changes: bool,
) -> List[Dict[str, Any]]:
    by_id = {p["id"]: p for p in data["products"]}
    llm_cfg = sources.get("llmExtractor", {})
    findings: List[Dict[str, Any]] = []

    for target in sources.get("targets", []):
        if not target.get("enabled"):
            continue
        pid = target["productId"]
        product = by_id.get(pid)
        if not product:
            continue

        entry: Dict[str, Any] = {
            "productId": pid,
            "name": target["name"],
            "url": target["url"],
            "status": "checked",
            "detectedRate": None,
            "changed": False,
        }

        try:
            raw_html = http_get_text(target["url"], timeout=12)
            text = strip_html(raw_html)

            if target.get("mode") == "llm":
                extracted = extract_tiers_with_gemini(text, product, llm_cfg)
                if extracted:
                    entry["status"] = "llm_extracted"
                    if apply_changes and extracted.get("baseTiers") and extracted.get("maxTiers"):
                        product["baseTiers"] = extracted["baseTiers"]
                        product["maxTiers"] = extracted["maxTiers"]
                        entry["changed"] = True
            else:
                pattern = target.get("ratePattern")
                if pattern:
                    matches = [float(m) for m in re.findall(pattern, text) if 0.5 <= float(m) <= 10.0]
                    if matches:
                        detected = matches[0]
                        entry["detectedRate"] = detected
                        current_rate = product["baseTiers"][0]["rate"]
                        if target.get("targetField") == "flat" and abs(detected - current_rate) >= 0.05:
                            entry["previousRate"] = current_rate
                            entry["changed"] = True
                            if apply_changes:
                                product["baseTiers"][0]["rate"] = detected
                                product["maxTiers"][0]["rate"] = detected
                    else:
                        entry["status"] = "no_match_spa_or_changed_markup"
        except (urllib.error.URLError, TimeoutError, ValueError) as exc:
            entry["status"] = f"fetch_error: {exc}"

        findings.append(entry)

    return findings


def write_bundle_js(data: Dict[str, Any]) -> None:
    banner = (
        "// Auto-generated by scanner/scan_rates.py — do not edit manually.\n"
        "// Enables zero-CORS file:// execution alongside fetch('data/products.json').\n"
    )
    js_content = banner + "window.__PARKING_DATA__ = " + json.dumps(data, ensure_ascii=False, indent=2) + ";\n"
    BUNDLE_PATH.write_text(js_content, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="파킹맵 자동 금리 스캐너")
    parser.add_argument("--dry-run", action="store_true", help="웹 스캔 결과를 data/products.json에 반영하지 않고 리포트만 생성")
    parser.add_argument("--skip-network", action="store_true", help="네트워크 요청 없이 스키마 검증 및 번들 재생성만 수행")
    args = parser.parse_args()

    data = json.loads(PRODUCTS_PATH.read_text(encoding="utf-8"))
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))

    errors = validate_dataset(data)
    if errors:
        print("스키마 검증 실패:", file=sys.stderr)
        for err in errors:
            print("  -", err, file=sys.stderr)
        return 1

    report: Dict[str, Any] = {
        "scannedAt": now_kst_iso(),
        "productCount": len(data["products"]),
        "fssBenchmark": None,
        "webTargets": [],
        "applied": not args.dry_run,
    }

    if not args.skip_network:
        bench_rate, bench_msg = fetch_fss_benchmark(sources.get("fssBenchmark", {}))
        report["fssBenchmark"] = {"rate": bench_rate, "message": bench_msg}
        if bench_rate is not None and not args.dry_run:
            data["meta"]["benchmarkDeposit12mRate"] = bench_rate
            data["meta"]["fssSyncedAt"] = report["scannedAt"]

        findings = scan_web_targets(data, sources, apply_changes=not args.dry_run)
        report["webTargets"] = findings

    # Re-validate after any live updates
    post_errors = validate_dataset(data)
    if post_errors:
        print("업데이트 후 스키마 검증 실패 — 저장 중단:", file=sys.stderr)
        for err in post_errors:
            print("  -", err, file=sys.stderr)
        return 1

    if not args.dry_run:
        data["meta"]["updatedAt"] = report["scannedAt"]
        PRODUCTS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        write_bundle_js(data)

    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[OK] {len(data['products'])}개 상품 검증 완료 | 번들 생성: {BUNDLE_PATH.name} | 리포트: {REPORT_PATH.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
