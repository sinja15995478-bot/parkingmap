#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 월간 자동차보험 특약 변동 감지 스캐너 (완전 격리 · 무중단 설계)

설계 원칙:
1. 매월 1일 10:00 KST 단독 실행 (.github/workflows/monthly-car-insurance-scan.yml).
2. 손보사 다이렉트 페이지의 이미지/팝업/광고 문구로 인한 오탐을 막기 위해
   data/car-insurance.json 을 무작정 덮어쓰지 않고,
   기존 공시 데이터 대비 '최대 할인율 변동 감지(관측 리포트)'만 안전하게 수행합니다.
3. 어떤 네트워크/Playwright 오류가 발생해도 항상 exit code 0 으로 종료합니다.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parent.parent
CAR_INS_PATH = ROOT / "data" / "car-insurance.json"
REPORT_PATH = ROOT / "scanner" / "car-insurance-scan-report.json"
KST = dt.timezone(dt.timedelta(hours=9))


def now_kst_iso() -> str:
    return dt.datetime.now(KST).replace(microsecond=0).isoformat()


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def extract_first_pct(text: str, patterns: List[str], lo: float = 1.0, hi: float = 55.0) -> Optional[float]:
    for pat in patterns:
        m = re.search(pat, text, re.IGNORECASE)
        if m:
            try:
                val = round(float(m.group(1)), 1)
                if lo <= val <= hi:
                    return val
            except ValueError:
                continue
    return None


def inspect_signals(text: str) -> Dict[str, Optional[float]]:
    """렌더링된 페이지 본문에서 대표 특약 최대 할인율 신호를 보수적으로 추출."""
    return {
        "mileageMaxPct": extract_first_pct(
            text,
            [
                r"(?:마일리지|주행거리)[^%]{0,80}?(?:최대|최고)\s*([0-9]+(?:\.[0-9]+)?)\s*%",
                r"(?:최대|최고)\s*([0-9]+(?:\.[0-9]+)?)\s*%[^.]{0,40}?(?:마일리지|주행거리)",
            ],
            lo=15.0,
            hi=55.0,
        ),
        "childMaxPct": extract_first_pct(
            text,
            [
                r"자녀[^%]{0,60}?(?:최대|최고)\s*([0-9]+(?:\.[0-9]+)?)\s*%",
                r"(?:태아|자녀할인)[^%]{0,50}?([0-9]+(?:\.[0-9]+)?)\s*%",
            ],
            lo=1.0,
            hi=40.0,
        ),
        "ubiMaxPct": extract_first_pct(
            text,
            [
                r"(?:티맵|TMAP|안전운전)[^%]{0,60}?(?:최대|최고)\s*([0-9]+(?:\.[0-9]+)?)\s*%",
                r"(?:티맵|TMAP|안전운전)[^%]{0,40}?([0-9]+(?:\.[0-9]+)?)\s*%",
            ],
            lo=3.0,
            hi=35.0,
        ),
        "blackboxMaxPct": extract_first_pct(
            text,
            [
                r"블랙박스[^%]{0,50}?(?:최대|최고)?\s*([0-9]+(?:\.[0-9]+)?)\s*%",
            ],
            lo=0.5,
            hi=12.0,
        ),
    }


def fetch_text_urllib(url: str, timeout: int = 12) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0.0.0",
            "Accept-Language": "ko-KR,ko;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = (resp.headers.get_content_charset() or "utf-8").lower()
        if charset in ("euc-kr", "ks_c_5601-1987", "cp949"):
            html_str = raw.decode("cp949", errors="replace")
        else:
            html_str = raw.decode(charset, errors="replace")
    cleaned = re.sub(r"(?is)<(script|style|noscript).*?>.*?</\1>", " ", html_str)
    cleaned = re.sub(r"(?s)<[^>]+>", " ", cleaned)
    return normalize_text(cleaned)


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
            "### 🚗 Monthly Car Insurance Discount Check (Isolated)",
            f"- 점검 시각: `{report.get('scannedAt')}`",
            f"- 실행 모드: `{report.get('engine')}` | 변동 감지: **{report.get('driftCount', 0)}건**",
            "",
            "| 보험사 | 상태 | 마일리지 감지 | 자녀 감지 | 안전운전 감지 | 비고 |",
            "|---|---|---|---|---|---|",
        ]
        for r in report.get("results", []):
            sig = r.get("signals") or {}
            m = f"{sig['mileageMaxPct']}%" if sig.get("mileageMaxPct") is not None else "-"
            c = f"{sig['childMaxPct']}%" if sig.get("childMaxPct") is not None else "-"
            u = f"{sig['ubiMaxPct']}%" if sig.get("ubiMaxPct") is not None else "-"
            note = str(r.get("note", "")).replace("|", "/")
            lines.append(f"| {r['shortName']} | `{r['status']}` | {m} | {c} | {u} | {note} |")
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    except Exception:  # noqa: BLE001
        pass


def compare_with_current(insurer: Dict[str, Any], signals: Dict[str, Optional[float]]) -> List[str]:
    """현재 data/car-insurance.json의 대표 수치와 큰 차이(>=3%p)가 감지되면 알림 메모 생성."""
    drifts: List[str] = []
    cur_mileage_top = max(
        (float(t["rate"]) for t in insurer.get("mileageTiers", [])),
        default=0.0,
    ) + float(insurer.get("evMileageBonus") or 0.0)
    cur_child_top = max(
        (float(v) for v in (insurer.get("childDiscount") or {}).values()),
        default=0.0,
    )
    cur_ubi_top = max(
        (float(v) for v in (insurer.get("ubiDiscount") or {}).values()),
        default=0.0,
    )

    if signals.get("mileageMaxPct") is not None and abs(signals["mileageMaxPct"] - cur_mileage_top) >= 5.0:
        drifts.append(f"마일리지 최대 {cur_mileage_top:.1f}% vs 감지 {signals['mileageMaxPct']:.1f}%")
    if signals.get("childMaxPct") is not None and abs(signals["childMaxPct"] - cur_child_top) >= 4.0:
        drifts.append(f"자녀 최대 {cur_child_top:.1f}% vs 감지 {signals['childMaxPct']:.1f}%")
    if signals.get("ubiMaxPct") is not None and abs(signals["ubiMaxPct"] - cur_ubi_top) >= 4.0:
        drifts.append(f"안전운전 최대 {cur_ubi_top:.1f}% vs 감지 {signals['ubiMaxPct']:.1f}%")
    return drifts


def run_check(args: argparse.Namespace) -> int:
    now_iso = now_kst_iso()
    data = json.loads(CAR_INS_PATH.read_text(encoding="utf-8"))
    insurers = data.get("insurers", [])

    report: Dict[str, Any] = {
        "scannedAt": now_iso,
        "engine": "urllib_fallback",
        "insurerCount": len(insurers),
        "driftCount": 0,
        "results": [],
    }

    use_playwright = False
    try:
        from playwright.sync_api import sync_playwright  # type: ignore

        use_playwright = True
        report["engine"] = "playwright_chromium"
    except Exception:  # noqa: BLE001
        use_playwright = False

    results: List[Dict[str, Any]] = []
    drift_count = 0

    if use_playwright:
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(
                    headless=True,
                    args=["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
                )
                context = browser.new_context(
                    locale="ko-KR",
                    timezone_id="Asia/Seoul",
                    viewport={"width": 1366, "height": 900},
                    user_agent=(
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
                    ),
                )
                context.route(
                    "**/*",
                    lambda route: route.abort()
                    if route.request.resource_type in ("image", "media", "font")
                    else route.continue_(),
                )
                page = context.new_page()

                for ins in insurers:
                    started = time.monotonic()
                    item: Dict[str, Any] = {
                        "id": ins["id"],
                        "shortName": ins["shortName"],
                        "url": ins["officialUrl"],
                        "status": "checked",
                        "signals": {},
                        "drifts": [],
                        "note": "",
                        "elapsedMs": 0,
                    }
                    try:
                        resp = page.goto(ins["officialUrl"], wait_until="domcontentloaded", timeout=args.timeout_ms)
                        try:
                            page.wait_for_load_state("networkidle", timeout=5000)
                        except Exception:  # noqa: BLE001
                            pass
                        page.wait_for_timeout(1000)

                        if resp and resp.status >= 400:
                            item["status"] = "http_blocked"
                            item["note"] = f"HTTP {resp.status} — 기존 공시 유지"
                        else:
                            text = normalize_text(page.inner_text("body"))
                            sig = inspect_signals(text)
                            item["signals"] = sig
                            drifts = compare_with_current(ins, sig)
                            item["drifts"] = drifts
                            if drifts:
                                item["status"] = "drift_detected"
                                item["note"] = " / ".join(drifts)
                                drift_count += 1
                            elif any(v is not None for v in sig.values()):
                                item["status"] = "ok_in_range"
                                item["note"] = "정상 범위 일치"
                            else:
                                item["status"] = "image_or_spa_only"
                                item["note"] = "텍스트 특약표 미검출(이미지/팝업 구조)"
                    except Exception as exc:  # noqa: BLE001
                        item["status"] = "error_ignored"
                        item["note"] = f"오류 무시: {str(exc)[:140]}"
                    finally:
                        item["elapsedMs"] = int((time.monotonic() - started) * 1000)
                    results.append(item)
                    print(f"[{item['status']:18s}] {item['shortName']} ({item['elapsedMs']}ms) -> {item['note']}")

                context.close()
                browser.close()
        except Exception as exc:  # noqa: BLE001
            report["runtimeWarning"] = f"Playwright 실행 오류 무시: {exc}"
    else:
        for ins in insurers:
            started = time.monotonic()
            item = {
                "id": ins["id"],
                "shortName": ins["shortName"],
                "url": ins["officialUrl"],
                "status": "checked",
                "signals": {},
                "drifts": [],
                "note": "",
                "elapsedMs": 0,
            }
            try:
                text = fetch_text_urllib(ins["officialUrl"], timeout=12)
                sig = inspect_signals(text)
                item["signals"] = sig
                drifts = compare_with_current(ins, sig)
                item["drifts"] = drifts
                if drifts:
                    item["status"] = "drift_detected"
                    item["note"] = " / ".join(drifts)
                    drift_count += 1
                elif any(v is not None for v in sig.values()):
                    item["status"] = "ok_in_range"
                    item["note"] = "정상 범위 일치"
                else:
                    item["status"] = "image_or_spa_only"
                    item["note"] = "정적 HTML 특약표 미검출"
            except Exception as exc:  # noqa: BLE001
                item["status"] = "error_ignored"
                item["note"] = f"오류 무시: {str(exc)[:140]}"
            finally:
                item["elapsedMs"] = int((time.monotonic() - started) * 1000)
            results.append(item)
            print(f"[{item['status']:18s}] {item['shortName']} ({item['elapsedMs']}ms) -> {item['note']}")

    report["results"] = results
    report["driftCount"] = drift_count
    write_report(report)
    write_github_summary(report)
    print(f"[OK] 월간 자동차보험 특약 점검 완료 (변동 감지 {drift_count}건)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="파킹맵 월간 자동차보험 특약 변동 감지 스캐너")
    parser.add_argument("--timeout-ms", type=int, default=18000)
    args = parser.parse_args()
    try:
        return run_check(args)
    except Exception as exc:  # noqa: BLE001
        write_report({"scannedAt": now_kst_iso(), "status": "error_swallowed", "error": str(exc), "driftCount": 0, "results": []})
        print(f"[WARN] 예외 무시 후 정상 종료(0): {exc}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
