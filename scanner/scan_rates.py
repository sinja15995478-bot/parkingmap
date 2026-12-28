#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 자동 금리 & 파킹형 ETF 실시간 스캐너 (Python 3 표준 라이브러리 전용)

기능:
1. 실시간 은행 크롤러 (케이뱅크 플러스박스 2구간 금리, 카카오뱅크 세이프박스, 네이버페이 특판 배너)
2. 네이버 금융 파킹형 ETF 실시간 API (CD금리·KOFR·머니마켓 9종 현재가/NAV/순자산/3개월 수익률 연환산)
3. 금융감독원 금융상품한눈에 Open API 연동 (FINLIFE_API_KEY 설정 시 12개월 정기예금 벤치마크 갱신)
4. 스키마 검증 및 data/products.json, data/etfs.json, data/products-bundle.js 자동 생성
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
PRODUCTS_PATH = ROOT / "data" / "products.json"
ETFS_PATH = ROOT / "data" / "etfs.json"
DEPOSITS_PATH = ROOT / "data" / "deposits.json"
FX_PATH = ROOT / "data" / "fx.json"
DIVIDENDS_PATH = ROOT / "data" / "dividends.json"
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
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0",
            "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.5",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        charset = (resp.headers.get_content_charset() or "utf-8").lower()
        if charset in ("euc-kr", "ks_c_5601-1987", "cp949"):
            return raw.decode("cp949", errors="replace")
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
        t_min, t_max, rate = t.get("min"), t.get("max"), t.get("rate")
        if not isinstance(t_min, (int, float)) or t_min < 0:
            errors.append(f"[{product_id}] {label}[{idx}].min 오류: {t_min}")
        if t_max is not None and (not isinstance(t_max, (int, float)) or t_max <= t_min):
            errors.append(f"[{product_id}] {label}[{idx}].max 오류: {t_max}")
        if not isinstance(rate, (int, float)) or not (0.0 <= rate <= 20.0):
            errors.append(f"[{product_id}] {label}[{idx}].rate 비정상 금리: {rate}")
        if prev_max is not None and t_min != prev_max:
            errors.append(f"[{product_id}] {label}[{idx}] 구간 불연속: expected {prev_max}, got {t_min}")
        prev_max = t_max
    return errors


def validate_dataset(data: Dict[str, Any]) -> List[str]:
    errors: List[str] = []
    products = data.get("products")
    if not isinstance(products, list) or not products:
        return ["products 배열이 비어 있습니다."]
    seen = set()
    for p in products:
        pid = p.get("id", "<missing>")
        if pid in seen:
            errors.append(f"[{pid}] 중복 상품 ID")
        seen.add(pid)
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
    max_12m: Optional[float] = None
    count = 0
    for grp in fss_cfg.get("groups", ["020000", "030300"]):
        qs = urllib.parse.urlencode({"auth": api_key, "topFinGrpNo": grp, "pageNo": 1})
        try:
            payload = json.loads(http_get_text(f"{fss_cfg['endpoint']}?{qs}", timeout=15))
            for opt in payload.get("result", {}).get("optionList", []):
                if str(opt.get("save_trm")) == "12":
                    count += 1
                    r = opt.get("intr_rate2") or opt.get("intr_rate")
                    if isinstance(r, (int, float)) and 0 < r < 15:
                        max_12m = r if max_12m is None else max(max_12m, float(r))
        except Exception as exc:  # noqa: BLE001
            return None, f"FSS API 오류({grp}): {exc}"
    if max_12m is None:
        return None, "FSS API 12개월 결과 없음"
    return round(max_12m, 2), f"12개월 정기예금 {count}건 중 최고 {max_12m:.2f}%"


def scan_bank_targets(data: Dict[str, Any], sources: Dict[str, Any], apply_changes: bool, now_iso: str) -> List[Dict[str, Any]]:
    by_id = {p["id"]: p for p in data["products"]}
    logs: List[Dict[str, Any]] = []
    for target in sources.get("targets", []):
        if not target.get("enabled"):
            continue
        pid = target["productId"]
        prod = by_id.get(pid)
        if not prod:
            continue
        adapter = target.get("adapter", "regex_flat")
        entry = {"productId": pid, "name": target["name"], "adapter": adapter, "status": "checked", "changed": False, "detail": ""}
        try:
            plain = strip_html(http_get_text(target["url"], timeout=12))
            if adapter == "kakaobank_safebox":
                m = re.search(r"기본금리[^%]{0,40}연\s*([0-9]+\.[0-9]+)\s*%", plain) or re.search(r"연\s*([0-9]+\.[0-9]+)\s*%", plain)
                if m:
                    new_r = round(float(m.group(1)), 2)
                    old_r = float(prod["baseTiers"][0]["rate"])
                    entry["status"] = "live_synced"
                    entry["detail"] = f"{old_r}% -> {new_r}%" if abs(new_r - old_r) >= 0.005 else f"연 {new_r}%"
                    entry["changed"] = abs(new_r - old_r) >= 0.005
                    if apply_changes and 0.1 <= new_r <= 15.0:
                        prod["baseTiers"][0]["rate"] = new_r
                        prod["maxTiers"][0]["rate"] = new_r
                        prod["scanMode"] = "live"
                        prod["lastScannedAt"] = now_iso
            elif adapter == "kbank_plusbox":
                mb = re.search(r"기본\s*연\s*([0-9]+\.[0-9]+)\s*%", plain)
                mm = re.search(r"최고\s*연\s*([0-9]+\.[0-9]+)\s*%", plain)
                unlimited = bool(re.search(r"가입한도\s*무제한", plain))
                if mb and mm:
                    br, mr = round(float(mb.group(1)), 2), round(float(mm.group(1)), 2)
                    ob, om = float(prod["baseTiers"][0]["rate"]), float(prod["baseTiers"][-1]["rate"])
                    entry["status"] = "live_synced"
                    entry["changed"] = abs(br - ob) >= 0.005 or abs(mr - om) >= 0.005
                    entry["detail"] = f"[{ob}%/{om}%] -> [{br}%/{mr}%]" if entry["changed"] else f"5천만 이하 {br}% / 초과 {mr}%"
                    if apply_changes and 0.1 <= br <= 15.0 and mr <= 15.0:
                        tiers = [{"min": 0, "max": 50000000, "rate": br}, {"min": 50000000, "max": None, "rate": mr}]
                        prod["baseTiers"] = tiers
                        prod["maxTiers"] = tiers
                        if unlimited:
                            prod["maxDepositLimit"] = None
                        prod["scanMode"] = "live"
                        prod["lastScannedAt"] = now_iso
            else:
                m = re.search(target.get("ratePattern", r"연\s*([0-9]+\.[0-9]+)\s*%"), plain)
                entry["status"] = "matched" if m else "spa_fallback_kept"
                entry["detail"] = f"연 {m.group(1)}%" if m else "동적 SPA 페이지 — 기존 공시값 유지"
        except Exception as exc:  # noqa: BLE001
            entry["status"] = "fetch_error"
            entry["detail"] = str(exc)
        logs.append(entry)
    return logs


def scan_naver_promos(sources: Dict[str, Any], now_iso: str) -> List[Dict[str, Any]]:
    cfg = sources.get("naverPayPromo", {})
    if not cfg.get("enabled"):
        return []
    promos: List[Dict[str, Any]] = []
    try:
        raw = http_get_text(cfg["url"], timeout=10)
        m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', raw, re.S)
        if not m:
            return []
        obj = json.loads(m.group(1))
        for q in obj.get("props", {}).get("pageProps", {}).get("dehydratedState", {}).get("queries", []):
            res = q.get("state", {}).get("data", {}).get("result")
            if isinstance(res, list):
                for item in res:
                    if isinstance(item, dict) and item.get("title") and item.get("subTitle"):
                        title = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", item["title"])).strip()
                        if re.search(r"파킹|통장|CMA|예금", title) and "보험" not in title and "보험" not in item["subTitle"]:
                            promos.append({
                                "title": title,
                                "rateText": item["subTitle"],
                                "description": item.get("description", ""),
                                "scannedAt": now_iso,
                            })
    except Exception:  # noqa: BLE001
        pass
    return promos


def scan_naver_etfs(etf_data: Dict[str, Any], sources: Dict[str, Any], apply_changes: bool, now_iso: str, div_data: Optional[Dict[str, Any]] = None) -> int:
    cfg = sources.get("naverEtfApi", {})
    if not cfg.get("enabled"):
        return 0
    payload = None
    for attempt in range(2):
        try:
            payload = json.loads(http_get_text(cfg["endpoint"], timeout=15))
            break
        except Exception as exc:  # noqa: BLE001
            if attempt == 0:
                time.sleep(3)
            else:
                print(f"[WARN] 네이버 ETF API 조회 실패(기존 데이터 유지): {exc}", file=sys.stderr)
                return 0
    if not isinstance(payload, dict):
        return 0
    existing_by_code = {e["ticker"]: e for e in etf_data.get("etfs", [])}
    issuer_map = {
        "KODEX": "삼성자산운용", "TIGER": "미래에셋자산운용", "RISE": "KB자산운용",
        "ACE": "한국투자신탁운용", "SOL": "신한자산운용", "PLUS": "한화자산운용",
        "1Q": "하나자산운용", "KIWOOM": "키움투자자산운용", "HANARO": "NH-Amundi자산운용",
        "WON": "우리자산운용", "MIDAS": "마이다스에셋자산운용", "IBK": "IBK자산운용",
        "HK": "흥국자산운용", "TIMEFOLIO": "타임폴리오자산운용",
    }
    inc_re = re.compile(r"CD금리|KOFR|머니마켓|CD1년|초단기|통안채")
    exc_re = re.compile(r"미국|달러|USD|엔화|유로|일본|중국|차이나|SOFR|레버리지|인버스|액티브채권|회사채|하이일드")

    discovered: List[Dict[str, Any]] = []
    updated = 0
    for row in payload.get("result", {}).get("etfItemList", []):
        try:
            code = row.get("itemcode", "")
            nm = str(row.get("itemname", ""))
            aum = int(row.get("marketSum") or 0)
            r3m = float(row.get("threeMonthEarnRate") or 0)
            now_val_raw = row.get("nowVal")
            nav_raw = row.get("nav")
            if now_val_raw is None or nav_raw is None:
                if code in existing_by_code:
                    discovered.append(existing_by_code[code])
                continue
            now_val = int(now_val_raw)
            nav_val = float(nav_raw)
            is_match = bool(inc_re.search(nm)) and not bool(exc_re.search(nm)) and aum >= 500 and 0.2 < r3m < 2.0
            if not is_match and code not in existing_by_code:
                continue
            ann = round(((1.0 + r3m / 100.0) ** 4 - 1.0) * 100.0, 2)
            if code in existing_by_code:
                etf = existing_by_code[code]
                if apply_changes:
                    etf["name"] = nm
                    etf["nowVal"] = now_val
                    etf["nav"] = nav_val
                    etf["aumEok"] = aum
                    etf["threeMonthReturnPct"] = round(r3m, 4)
                    etf["annualizedYieldPct"] = ann
                    etf["scanMode"] = "live"
                    etf["lastScannedAt"] = now_iso
                discovered.append(etf)
            else:
                prefix = nm.split()[0] if nm.split() else ""
                issuer = issuer_map.get(prefix, prefix)
                etype, elabel, dter, rnote = "mmf", "머니마켓", 0.05, "초단기 국공채·CP·전단채 분산 운용 파킹형 ETF"
                if "KOFR" in nm:
                    etype, elabel, dter, rnote = "kofr", "KOFR", 0.03, "한국 무위험지표금리(KOFR) 익일물 매일 복리 추종"
                elif "CD금리" in nm or "CD1년" in nm:
                    etype, elabel, dter, rnote = "cd", "CD금리", 0.03, "양도성예금증서(CD) 금리 매일 복리 추종"
                elif "초단기" in nm or "통안채" in nm:
                    etype, elabel, dter, rnote = "short_bond", "초단기채", 0.05, "단기 통안채·초단기 우량채권 중심 파킹형 ETF"
                discovered.append({
                    "ticker": code, "name": nm, "issuer": issuer, "type": etype, "typeLabel": elabel,
                    "ter": dter, "nowVal": now_val, "nav": nav_val, "aumEok": aum,
                    "threeMonthReturnPct": round(r3m, 4), "annualizedYieldPct": ann, "riskNote": rnote,
                    "officialUrl": f"https://finance.naver.com/item/main.naver?code={code}",
                    "scanMode": "live", "lastScannedAt": now_iso,
                })
            updated += 1
        except Exception:  # noqa: BLE001
            continue

    if apply_changes and discovered:
        discovered.sort(key=lambda x: x.get("aumEok", 0), reverse=True)
        etf_data["etfs"] = discovered
        etf_data["meta"]["updatedAt"] = now_iso

    if div_data and div_data.get("etfs"):
        row_by_code = {r.get("itemcode", ""): r for r in payload.get("result", {}).get("etfItemList", [])}
        div_updated = 0
        for detf in div_data["etfs"]:
            row = row_by_code.get(detf.get("ticker", ""))
            if row and row.get("nowVal") is not None and row.get("nav") is not None:
                if apply_changes:
                    detf["name"] = str(row.get("itemname", detf["name"]))
                    detf["nowVal"] = int(row["nowVal"])
                    detf["nav"] = float(row["nav"])
                    detf["aumEok"] = int(row.get("marketSum") or 0)
                    detf["threeMonthReturnPct"] = round(float(row.get("threeMonthEarnRate") or 0), 2)
                    detf["lastScannedAt"] = now_iso
                div_updated += 1
        if apply_changes and div_updated > 0:
            div_data["meta"]["updatedAt"] = now_iso
    return updated


def scan_us_etfs_yahoo(etf_data: Optional[Dict[str, Any]], div_data: Optional[Dict[str, Any]], apply_changes: bool, now_iso: str) -> int:
    """미국 달러 파킹 ETF(6종) + 미국 배당주·ETF(10종) 실시간 달러 시세 및 최근 1년 배당률(TTM) 무중단 스캔."""
    updated = 0
    targets: List[Dict[str, Any]] = []
    if etf_data and isinstance(etf_data.get("usEtfs"), list):
        targets.extend(etf_data["usEtfs"])
    if div_data and isinstance(div_data.get("usEtfs"), list):
        targets.extend(div_data["usEtfs"])

    for item in targets:
        sym = str(item.get("ticker", "")).strip()
        if not sym:
            continue
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=1y&interval=1mo&events=div"
        try:
            payload = json.loads(http_get_text(url, timeout=10))
            res0 = payload["chart"]["result"][0]
            price = round(float(res0["meta"]["regularMarketPrice"]), 2)
            if price > 0:
                divs = (res0.get("events") or {}).get("dividends") or {}
                sum_div = sum(float(v.get("amount") or 0.0) for v in divs.values())
                ttm_yield = round((sum_div / price) * 100.0, 2)
                if apply_changes:
                    item["priceUsd"] = price
                    if sum_div > 0 and 0.1 <= ttm_yield <= 35.0:
                        item["ttmDivUsd"] = round(sum_div, 3)
                        item["ttmYieldPct"] = ttm_yield
                    item["scanMode"] = "live"
                    item["lastScannedAt"] = now_iso
                updated += 1
        except Exception:  # noqa: BLE001
            # 일시적 429/네트워크 오류 시 기존 값 안전 유지
            pass
        time.sleep(0.3)
    return updated


def scan_live_deposits_and_savings(dep_data: Dict[str, Any], apply_changes: bool, now_iso: str) -> int:
    updated = 0
    try:
        plain = strip_html(http_get_text("https://www.kakaobank.com/products/deposit", timeout=12))
        kk = next((d for d in dep_data.get("deposits", []) if d["id"] == "kakaobank-deposit"), None)
        if kk:
            m12 = re.search(r"12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%", plain)
            if m12 and apply_changes:
                for term, pat in [
                    ("6", r"6개월\s*이상\s*12개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("12", r"12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("24", r"24개월\s*이상\s*36개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("36", r"36개월\s*연\s*([0-9]+\.[0-9]+)%"),
                ]:
                    mt = re.search(pat, plain)
                    if mt:
                        rv = round(float(mt.group(1)), 2)
                        kk["rates"][term] = {"base": rv, "max": rv}
                kk["scanMode"] = "live"
                kk["lastScannedAt"] = now_iso
                updated += 1
    except Exception:  # noqa: BLE001
        pass

    try:
        plain = strip_html(http_get_text("https://www.kakaobank.com/products/26weeks", timeout=12))
        kk26 = next((s for s in dep_data.get("savings", []) if s["id"] == "kakaobank-26weeks"), None)
        if kk26:
            mb = re.search(r"기본금리[^%]{0,20}연\s*([0-9]+\.[0-9]+)%", plain)
            mm = re.search(r"최고\s*연\s*([0-9]+\.[0-9]+)%", plain)
            if mb and mm and apply_changes:
                rb, rm = round(float(mb.group(1)), 2), round(float(mm.group(1)), 2)
                for term in ("6", "12", "24", "36"):
                    kk26["rates"][term] = {"base": rb, "max": rm}
                kk26["scanMode"] = "live"
                kk26["lastScannedAt"] = now_iso
                updated += 1
    except Exception:  # noqa: BLE001
        pass

    try:
        plain = strip_html(http_get_text("https://www.kbanknow.com/ib20/mnu/FPMDPT050000", timeout=12))
        kbs = next((s for s in dep_data.get("savings", []) if s["id"] == "kbank-free-saving"), None)
        if kbs:
            mb = re.search(r"기본\s*연\s*([0-9]+\.[0-9]+)%", plain)
            if mb and apply_changes:
                rb = round(float(mb.group(1)), 2)
                kbs["rates"]["12"] = {"base": rb, "max": rb}
                kbs["scanMode"] = "live"
                kbs["lastScannedAt"] = now_iso
                updated += 1
    except Exception:  # noqa: BLE001
        pass

    try:
        plain = strip_html(http_get_text("https://www.kakaobank.com/products/savings", timeout=12))
        kkf = next((s for s in dep_data.get("savings", []) if s["id"] == "kakaobank-free-saving"), None)
        if kkf:
            m12 = re.search(r"12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%", plain)
            if m12 and apply_changes:
                for term, pat in [
                    ("6", r"6개월\s*이상\s*12개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("12", r"12개월\s*이상\s*24개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("24", r"24개월\s*이상\s*36개월\s*미만\s*연\s*([0-9]+\.[0-9]+)%"),
                    ("36", r"36개월\s*연\s*([0-9]+\.[0-9]+)%"),
                ]:
                    mt = re.search(pat, plain)
                    if mt:
                        rv = round(float(mt.group(1)), 2)
                        kkf["rates"][term] = {"base": rv, "max": round(rv + 0.2, 2)}
                kkf["scanMode"] = "live"
                kkf["lastScannedAt"] = now_iso
                updated += 1
    except Exception:  # noqa: BLE001
        pass

    try:
        plain = strip_html(http_get_text("https://www.kakaobank.com/products/m1savings", timeout=12))
        kkm = next((s for s in dep_data.get("savings", []) if s["id"] == "kakaobank-m1savings"), None)
        if kkm:
            mm = re.search(r"최고금리\s*연\s*([0-9]+\.[0-9]+)%", plain)
            mb = re.search(r"기본\s*연\s*([0-9]+\.[0-9]+)%", plain)
            if mm and mb and apply_changes:
                rb, rm = round(float(mb.group(1)), 2), round(float(mm.group(1)), 2)
                for term in ("6", "12", "24", "36"):
                    kkm["rates"][term] = {"base": rb, "max": rm}
                kkm["scanMode"] = "live"
                kkm["lastScannedAt"] = now_iso
                updated += 1
    except Exception:  # noqa: BLE001
        pass

    if apply_changes and updated > 0:
        dep_data["meta"]["updatedAt"] = now_iso
    return updated


def scan_live_fx(fx_data: Dict[str, Any], apply_changes: bool, now_iso: str) -> int:
    updated = 0
    try:
        er = json.loads(http_get_text("https://open.er-api.com/v6/latest/USD", timeout=12))
        rates = er.get("rates", {})
        if er.get("result") == "success" and rates.get("KRW"):
            krw_per_usd = float(rates["KRW"])
            for cur in fx_data.get("currencies", []):
                code = cur["code"]
                if code in rates and float(rates[code]) > 0:
                    krw_unit = round((krw_per_usd / float(rates[code])) * float(cur["unit"]), 2)
                    if apply_changes:
                        cur["krwPerUnit"] = krw_unit
                    updated += 1
            if apply_changes and updated > 0:
                fx_data["meta"]["updatedAt"] = now_iso
                if er.get("time_last_update_utc"):
                    fx_data["meta"]["sourceUpdatedUtc"] = er["time_last_update_utc"]
    except Exception:  # noqa: BLE001
        pass
    return updated


def write_bundle_js(products_data: Dict[str, Any], etf_data: Optional[Dict[str, Any]], dep_data: Optional[Dict[str, Any]], fx_data: Optional[Dict[str, Any]], div_data: Optional[Dict[str, Any]] = None) -> None:
    car_ins_path = ROOT / "data" / "car-insurance.json"
    car_ins_data = json.loads(car_ins_path.read_text(encoding="utf-8")) if car_ins_path.exists() else None
    stat_path = ROOT / "data" / "statutory-rates.json"
    stat_data = json.loads(stat_path.read_text(encoding="utf-8")) if stat_path.exists() else None
    banner = (
        "// Auto-generated by scanner/scan_rates.py — do not edit manually.\n"
        "// Enables zero-CORS file:// execution alongside fetch('data/*.json').\n"
    )
    js_content = (
        banner
        + "window.__PARKING_DATA__ = " + json.dumps(products_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_ETFS__ = " + json.dumps(etf_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_DEPOSITS__ = " + json.dumps(dep_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_FX__ = " + json.dumps(fx_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_DIVIDENDS__ = " + json.dumps(div_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_CAR_INSURANCE__ = " + json.dumps(car_ins_data, ensure_ascii=False, indent=2) + ";\n"
        + "window.__PARKING_STATUTORY__ = " + json.dumps(stat_data, ensure_ascii=False, indent=2) + ";\n"
    )
    BUNDLE_PATH.write_text(js_content, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="파킹맵 자동 금리 & ETF 스캐너")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skip-network", action="store_true")
    args = parser.parse_args()

    now_iso = now_kst_iso()
    data = json.loads(PRODUCTS_PATH.read_text(encoding="utf-8"))
    etf_data = json.loads(ETFS_PATH.read_text(encoding="utf-8")) if ETFS_PATH.exists() else None
    dep_data = json.loads(DEPOSITS_PATH.read_text(encoding="utf-8")) if DEPOSITS_PATH.exists() else None
    fx_data = json.loads(FX_PATH.read_text(encoding="utf-8")) if FX_PATH.exists() else None
    div_data = json.loads(DIVIDENDS_PATH.read_text(encoding="utf-8")) if DIVIDENDS_PATH.exists() else None
    sources = json.loads(SOURCES_PATH.read_text(encoding="utf-8"))

    errors = validate_dataset(data)
    if errors:
        print("스키마 검증 실패:", "\n".join(errors), file=sys.stderr)
        return 1

    report: Dict[str, Any] = {
        "scannedAt": now_iso,
        "productCount": len(data["products"]),
        "etfCount": len(etf_data["etfs"]) if etf_data else 0,
        "etfLiveCount": 0,
        "fssBenchmark": None,
        "bankTargets": [],
        "livePromos": [],
        "applied": not args.dry_run,
    }

    if not args.skip_network:
        bench_rate, bench_msg = fetch_fss_benchmark(sources.get("fssBenchmark", {}))
        report["fssBenchmark"] = {"rate": bench_rate, "message": bench_msg}
        if bench_rate is not None and not args.dry_run:
            data["meta"]["benchmarkDeposit12mRate"] = bench_rate

        report["bankTargets"] = scan_bank_targets(data, sources, not args.dry_run, now_iso)
        promos = scan_naver_promos(sources, now_iso)
        report["livePromos"] = promos
        if promos and not args.dry_run:
            data["meta"]["livePromos"] = promos

        if etf_data:
            report["etfLiveCount"] = scan_naver_etfs(etf_data, sources, not args.dry_run, now_iso, div_data=div_data)
        report["usEtfLiveCount"] = scan_us_etfs_yahoo(etf_data, div_data, not args.dry_run, now_iso)
        if dep_data:
            report["depositLiveCount"] = scan_live_deposits_and_savings(dep_data, not args.dry_run, now_iso)
        if fx_data:
            report["fxLiveCount"] = scan_live_fx(fx_data, not args.dry_run, now_iso)

    post_errors = validate_dataset(data)
    if post_errors:
        print("업데이트 후 스키마 검증 실패:", "\n".join(post_errors), file=sys.stderr)
        return 1

    if not args.dry_run:
        if any(p.get("lastScannedAt") == now_iso for p in data["products"]):
            data["meta"]["updatedAt"] = now_iso
        PRODUCTS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if etf_data:
            ETFS_PATH.write_text(json.dumps(etf_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if dep_data:
            DEPOSITS_PATH.write_text(json.dumps(dep_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if fx_data:
            FX_PATH.write_text(json.dumps(fx_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if div_data:
            DIVIDENDS_PATH.write_text(json.dumps(div_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        write_bundle_js(data, etf_data, dep_data, fx_data, div_data)

    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[OK] 파킹통장 {len(data['products'])}개 | ETF 실시간 {report['etfLiveCount']}개 스캔 완료")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
