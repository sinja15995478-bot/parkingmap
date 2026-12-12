#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 금액대별 SEO 랜딩 페이지(/calc/*.html) + sitemap.xml + robots.txt 자동 생성기
GitHub Actions 일일 금리 스캔 직후 자동 실행되어 모든 금액대별 페이지의 숫자와 기준일을 최신화합니다.
"""

from __future__ import annotations

import html
import itertools
import json
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "site.config.json"
PROD_PATH = ROOT / "data" / "products.json"
ETF_PATH = ROOT / "data" / "etfs.json"
CALC_DIR = ROOT / "calc"


def esc(val: Any) -> str:
    return html.escape("" if val is None else str(val), quote=True)


def fmt_won(n: float) -> str:
    return f"{round(n):,}원"


def fmt_kr_amt(n: float) -> str:
    v = int(round(n))
    if v == 0:
        return "0원"
    eok = v // 100_000_000
    man = (v % 100_000_000) // 10_000
    rest = v % 10_000
    parts: List[str] = []
    if eok > 0:
        parts.append(f"{eok:,}억")
    if man > 0:
        parts.append(f"{man:,}만")
    if rest > 0 and eok == 0:
        parts.append(f"{rest:,}")
    return " ".join(parts) + "원"


def compound_factor(rate_pct: float, cycle: str) -> float:
    r = rate_pct / 100.0
    if r <= 0:
        return 0.0
    if cycle == "daily":
        return (1.0 + r / 365.0) ** 365 - 1.0
    if cycle == "monthly":
        return (1.0 + r / 12.0) ** 12 - 1.0
    if cycle == "quarterly":
        return (1.0 + r / 4.0) ** 4 - 1.0
    return r


def calc_account_yield(p: Dict[str, Any], deposit: float, tax_rate: float) -> Dict[str, Any]:
    cap = float(p["maxDepositLimit"]) if p.get("maxDepositLimit") is not None else math.inf
    eff_dep = min(max(0.0, deposit), cap)
    gross_simple = 0.0
    gross_comp = 0.0
    for t in p["maxTiers"]:
        t_min = float(t["min"])
        t_max = float(t["max"]) if t.get("max") is not None else math.inf
        if eff_dep <= t_min:
            break
        sl = max(0.0, min(eff_dep, t_max) - t_min)
        if sl <= 0:
            continue
        r = float(t["rate"])
        gross_simple += sl * (r / 100.0)
        gross_comp += sl * compound_factor(r, p["payoutCycle"])
    tax = math.floor(gross_comp * tax_rate)
    net = max(0, round(gross_comp - tax))
    return {
        "annualGross": round(gross_comp),
        "annualTax": tax,
        "annualNet": net,
        "monthlyNet": round(net / 12.0),
        "dailyNet": round(net / 365.0),
        "effRate": (gross_simple / deposit) * 100.0 if deposit > 0 else 0.0,
    }


def allocate_subset(subset: Tuple[Dict[str, Any], ...], total_amt: float, tax_rate: float, prot_limit: float) -> Dict[str, Any]:
    alloc = {p["id"]: 0.0 for p in subset}
    inst_used = {p["institutionId"]: 0.0 for p in subset}
    next_idx = {p["id"]: 0 for p in subset}
    rem = total_amt

    while rem > 0.5:
        best_p = None
        best_amt = 0.0
        best_score = -1.0
        for p in subset:
            cur = alloc[p["id"]]
            acct_cap = max(0.0, float(p["maxDepositLimit"]) - cur) if p.get("maxDepositLimit") is not None else math.inf
            inst_cap = max(0.0, prot_limit - inst_used[p["institutionId"]]) if p.get("depositProtected") else math.inf
            cap_left = min(acct_cap, inst_cap)
            if cap_left <= 0.5:
                continue
            tiers = p["maxTiers"]
            idx = next_idx[p["id"]]
            while idx < len(tiers) and tiers[idx].get("max") is not None and cur >= float(tiers[idx]["max"]):
                idx += 1
            next_idx[p["id"]] = idx
            if idx >= len(tiers):
                continue
            t = tiers[idx]
            t_max = float(t["max"]) if t.get("max") is not None else math.inf
            can_add = min(rem, cap_left, max(0.0, t_max - cur))
            if can_add <= 0.5:
                continue
            score = (
                compound_factor(float(t["rate"]), p["payoutCycle"])
                + (1e-6 if p.get("depositProtected") else 0.0)
                + (5e-7 if p.get("noConditionBase") else 0.0)
            )
            if score > best_score:
                best_score, best_p, best_amt = score, p, can_add
        if best_p is None:
            break
        alloc[best_p["id"]] += best_amt
        inst_used[best_p["institutionId"]] += best_amt
        rem -= best_amt

    items = []
    tot_gross = tot_simple = tot_tax = tot_net = tot_alloc = 0.0
    for p in subset:
        amt = alloc[p["id"]]
        if amt <= 0.5:
            continue
        res = calc_account_yield(p, amt, tax_rate)
        items.append({"product": p, "amount": amt, "res": res})
        tot_gross += res["annualGross"]
        tot_simple += amt * (res["effRate"] / 100.0)
        tot_tax += res["annualTax"]
        tot_net += res["annualNet"]
        tot_alloc += amt
    items.sort(key=lambda x: x["amount"], reverse=True)
    return {
        "items": items,
        "totalAllocated": tot_alloc,
        "totalGross": round(tot_gross),
        "totalTax": round(tot_tax),
        "totalNet": round(tot_net),
        "monthlyNet": round(tot_net / 12.0),
        "dailyNet": round(tot_net / 365.0),
        "effRate": (tot_simple / total_amt) * 100.0 if total_amt > 0 else 0.0,
    }


def optimize_split(products: List[Dict[str, Any]], total_amt: float, max_k: int, tax_rate: float, prot_limit: float) -> Dict[str, Any]:
    best_flat_cma = None
    best_flat_y = -1.0
    pool: List[Dict[str, Any]] = []
    for p in products:
        is_flat_cma = (
            not p.get("depositProtected")
            and p.get("maxDepositLimit") is None
            and len(p["maxTiers"]) == 1
            and p["maxTiers"][0].get("max") is None
        )
        if is_flat_cma:
            y = compound_factor(float(p["maxTiers"][0]["rate"]), p["payoutCycle"])
            if y > best_flat_y:
                best_flat_y, best_flat_cma = y, p
        else:
            pool.append(p)
    if best_flat_cma:
        pool.append(best_flat_cma)

    single_best = None
    for p in pool:
        r = allocate_subset((p,), total_amt, tax_rate, prot_limit)
        if single_best is None or (r["totalAllocated"], r["totalNet"]) > (single_best["totalAllocated"], single_best["totalNet"]):
            single_best = r

    overall = single_best
    top_k3: List[Tuple[Dict[str, Any], ...]] = []
    top_k4: List[Tuple[Dict[str, Any], ...]] = []
    use_beam_for_4 = len(pool) > 18
    direct_max_k = min(max_k, 3) if use_beam_for_4 else min(max_k, 4)

    for k in range(2, direct_max_k + 1):
        scored = []
        best_k = None
        collect_3 = k == 3 and use_beam_for_4 and max_k >= 4
        collect_4 = k == 4 and not use_beam_for_4 and max_k >= 5
        for combo in itertools.combinations(pool, k):
            r = allocate_subset(combo, total_amt, tax_rate, prot_limit)
            if best_k is None or (r["totalAllocated"], r["totalNet"]) > (best_k["totalAllocated"], best_k["totalNet"]):
                best_k = r
            if collect_3 or collect_4:
                scored.append((r["totalAllocated"], r["totalNet"], combo))
        if scored:
            scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
            if collect_3:
                top_k3 = [x[2] for x in scored[:80]]
            elif collect_4:
                top_k4 = [x[2] for x in scored[:50]]
        if best_k and (
            best_k["totalAllocated"] > overall["totalAllocated"]
            or (best_k["totalAllocated"] == overall["totalAllocated"] and best_k["totalNet"] - overall["totalNet"] >= 1000)
        ):
            overall = best_k

    if use_beam_for_4 and max_k >= 4 and top_k3:
        seen4 = set()
        scored4 = []
        best_4 = None
        for base in top_k3:
            base_ids = {p["id"] for p in base}
            for cand in pool:
                if cand["id"] in base_ids:
                    continue
                combo4 = base + (cand,)
                key = tuple(sorted(p["id"] for p in combo4))
                if key in seen4:
                    continue
                seen4.add(key)
                r = allocate_subset(combo4, total_amt, tax_rate, prot_limit)
                if best_4 is None or (r["totalAllocated"], r["totalNet"]) > (best_4["totalAllocated"], best_4["totalNet"]):
                    best_4 = r
                if max_k >= 5:
                    scored4.append((r["totalAllocated"], r["totalNet"], combo4))
        if scored4:
            scored4.sort(key=lambda x: (x[0], x[1]), reverse=True)
            top_k4 = [x[2] for x in scored4[:50]]
        if best_4 and (
            best_4["totalAllocated"] > overall["totalAllocated"]
            or (best_4["totalAllocated"] == overall["totalAllocated"] and best_4["totalNet"] - overall["totalNet"] >= 1000)
        ):
            overall = best_4

    if max_k >= 5 and top_k4:
        seen = set()
        best_5 = None
        for base in top_k4:
            base_ids = {p["id"] for p in base}
            for cand in pool:
                if cand["id"] in base_ids:
                    continue
                combo5 = base + (cand,)
                key = tuple(sorted(p["id"] for p in combo5))
                if key in seen:
                    continue
                seen.add(key)
                r = allocate_subset(combo5, total_amt, tax_rate, prot_limit)
                if best_5 is None or (r["totalAllocated"], r["totalNet"]) > (best_5["totalAllocated"], best_5["totalNet"]):
                    best_5 = r
        if best_5 and (
            best_5["totalAllocated"] > overall["totalAllocated"]
            or (best_5["totalAllocated"] == overall["totalAllocated"] and best_5["totalNet"] - overall["totalNet"] >= 1000)
        ):
            overall = best_5

    return {
        "best": overall,
        "singleBest": single_best,
        "gainAnnual": max(0, overall["totalNet"] - single_best["totalNet"]),
    }


def bracket_guide(amt: int) -> str:
    if amt <= 5_000_000:
        return "500만 원 이하 소액 구간은 파킹통장 '쪼개기' 효율이 가장 극적으로 나타나는 구간입니다. OK짠테크통장Ⅱ(50만 원 이하 최고 7.0%), 우리은행 Npay·모니모 통장(200만 원 이하 최고 3.8~4.0%)처럼 소액 초고금리 한도만 꽉 채워도 일반 예금보다 훨씬 높은 실효금리를 얻을 수 있습니다."
    if amt <= 10_000_000:
        return "1,000만 원은 소액 초고금리 파킹통장(50만~200만 원)과 1,000만 원 한도 우대 상품(다올저축은행 Fi 커넥트Ⅱ, 광주은행 365파킹통장, 미래에셋 네이버통장)을 조합하기 가장 좋은 금액입니다. 우대조건 달성이 번거롭다면 조건 없는 네이버통장이나 파킹형 ETF(ISA 계좌) 1곳에 단순 거치하는 전략도 깔끔합니다."
    if amt <= 20_000_000:
        return "2,000만 원 구간부터는 50만~200만 원 소액 특판만으로 전체 자금을 소화할 수 없으므로, 애큐온저축은행 플러스자유예금(2,000만 원 한도)이나 다올·OK파킹플렉스 같은 중액 한도 통장을 중심축으로 삼아야 합니다. 중개형 ISA 계좌가 있다면 파킹형 ETF로 이자 비과세(200만 원 한도) 혜택을 100% 챙길 수 있습니다."
    if amt <= 30_000_000:
        return "3,000만 원은 직장인 비상금·전세자금 대기로 가장 많이 검색되는 구간입니다. 한 곳에 몰아넣기보다 애큐온(2,000만 한도) + 다올(1,000만 한도) + 소액 초고금리 통장으로 3분할하면 단일 통장 대비 연 수만 원의 추가 세후 이자를 확보할 수 있습니다. 3,000만 원의 연간 ETF 수익은 약 100만~117만 원 수준이라 ISA 일반형 비과세 한도(200만 원) 안에 완벽하게 들어와 세금 0원 효과가 매우 큽니다."
    if amt <= 50_000_000:
        return "5,000만 원은 2025년 9월 예금자보호 한도 상향(1억 원) 덕분에 단일 은행·저축은행에 전액 넣어도 안전하게 보호되는 구간입니다. 웰컴 직장인사랑(5,000만 원 한도)이나 애큐온·다올·OK파킹플렉스 분산 조합, 그리고 연 세후 수익을 극대화할 수 있는 ISA 파킹형 ETF를 함께 비교해 선택하세요."
    if amt <= 100_000_000:
        return "1억 원은 2025년 9월 1일부터 상향된 예금자보호 한도(금융사별 원리금 1억 원)의 딱 경계선입니다. 한 금융사에 정확히 1억 원을 넣으면 발생하는 이자만큼 보호 한도를 소폭 초과할 수 있으므로, 안전을 최우선으로 둔다면 2~4개 금융사로 분산하거나 원금을 9,700만 원 이하로 조절하는 것이 정석입니다. 또한 ISA 일반형(200만 비과세 + 초과 9.9%) 또는 서민형(400만 비과세) 활용 시 세금 절감액이 연 40만~60만 원에 달합니다."
    if amt <= 200_000_000:
        return "2억 원 이상 목돈은 반드시 2개 이상의 은행·저축은행으로 1억 원씩 분산해 예금자보호를 지키는 것이 핵심입니다. 한도 제한이 없는 초대형 IB 발행어음형 CMA나 케이뱅크 플러스박스(5천만 원 초과 연 2.50%·한도 무제한), 그리고 파킹형 ETF(머니마켓액티브·CD금리)를 병행해 유동성과 세후 수익률을 동시에 관리하세요."
    return "3억 원 이상 고액 자금은 금융사별 예금자보호 1억 원 분산은 물론, 연간 세전 금융소득(이자+배당)이 2,000만 원에 근접하는지(금융소득종합과세 기준)도 함께 점검해야 합니다. 1금융권 고액 한도 상품(SC제일 Hi통장·케이뱅크 플러스박스), 발행어음형 CMA, 중개형 ISA 파킹형 ETF를 목적별로 분산 배치하는 전략을 권장합니다."


def main() -> int:
    CALC_DIR.mkdir(parents=True, exist_ok=True)
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    prod_data = json.loads(PROD_PATH.read_text(encoding="utf-8"))
    etf_data = json.loads(ETF_PATH.read_text(encoding="utf-8"))

    site_url = cfg["siteUrl"].rstrip("/")
    tax_rate = float(prod_data["meta"]["taxRateStandard"])
    prot_limit = float(prod_data["meta"]["depositProtectionLimit"])
    date_ymd = (prod_data["meta"].get("updatedAt") or "2026-12-09")[:10]
    date_dot = date_ymd.replace("-", ".")
    year_str = date_ymd[:4]

    top_etf = max(etf_data["etfs"], key=lambda e: float(e["annualizedYieldPct"]))
    sitemap_entries = [
        f"  <url><loc>{site_url}/</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>"
    ]
    if (ROOT / "deposit.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/deposit.html</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "loan.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/loan.html</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "exchange.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/exchange.html</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "car-insurance.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/car-insurance.html</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "salary.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/salary.html</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "yearend-tax.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/yearend-tax.html</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "realestate.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/realestate.html</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.95</priority></url>"
        )
    if (ROOT / "dividend.html").exists():
        sitemap_entries.append(
            f"  <url><loc>{site_url}/dividend.html</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>0.95</priority></url>"
        )

    for item in cfg["amounts"]:
        amt = int(item["amount"])
        slug = item["slug"]
        label = item["label"]
        short_label = item["shortLabel"]
        k = int(item["k"])

        opt = optimize_split(prod_data["products"], amt, k, tax_rate, prot_limit)
        best = opt["best"]
        single = opt["singleBest"]

        etf_gross = round(amt * (float(top_etf["annualizedYieldPct"]) / 100.0))
        etf_gen_tax = math.floor(etf_gross * tax_rate)
        etf_gen_net = etf_gross - etf_gen_tax
        etf_isan_tax = math.floor(max(0, etf_gross - 2_000_000) * 0.099)
        etf_isan_net = etf_gross - etf_isan_tax
        etf_isal_tax = math.floor(max(0, etf_gross - 4_000_000) * 0.099)
        etf_isal_net = etf_gross - etf_isal_tax

        single_rank = sorted(
            [
                {
                    "product": p,
                    "yr": calc_account_yield(p, amt, tax_rate),
                    "maxRate": max(float(t["rate"]) for t in p["maxTiers"]),
                }
                for p in prod_data["products"]
            ],
            key=lambda x: x["yr"]["annualNet"],
            reverse=True,
        )[:10]

        split_rows = []
        for idx, al in enumerate(best["items"], 1):
            p = al["product"]
            pct = round((al["amount"] / best["totalAllocated"]) * 100, 1) if best["totalAllocated"] > 0 else 0
            prot_badge = '<span class="badge badge-protected">예금자보호</span>' if p.get("depositProtected") else '<span class="badge badge-cma">CMA</span>'
            live_badge = ' <span class="badge badge-live">실시간</span>' if p.get("scanMode") == "live" else ""
            split_rows.append(
                f'            <tr><td><span class="rank-num top3 num">{idx}</span></td>'
                f'<td><strong>{esc(p["bank"])} {esc(p["name"])}</strong> {prot_badge}{live_badge}<div class="rate-base">{esc(p["payoutLabel"])}</div></td>'
                f'<td class="td-right num" style="font-weight:800;color:var(--brand);">{fmt_kr_amt(al["amount"])}<div class="rate-base">비중 {pct}%</div></td>'
                f'<td class="td-right num">연 {al["res"]["effRate"]:.2f}%</td>'
                f'<td class="td-right num" style="font-weight:800;color:var(--profit);">{fmt_won(al["res"]["monthlyNet"])}</td>'
                f'<td class="td-right num" style="font-weight:700;">{fmt_won(al["res"]["annualNet"])}</td></tr>'
            )

        top10_rows = []
        for idx, sr in enumerate(single_rank, 1):
            p, yr = sr["product"], sr["yr"]
            top3 = "top3" if idx <= 3 else ""
            top10_rows.append(
                f'            <tr><td><span class="rank-num {top3} num">{idx}</span></td>'
                f'<td><strong>{esc(p["bank"])} {esc(p["name"])}</strong><div class="rate-base">{esc(p["categoryLabel"])} · {esc(p["payoutLabel"])}</div></td>'
                f'<td class="td-right num">최고 {sr["maxRate"]:.2f}%</td>'
                f'<td class="td-right num" style="font-weight:700;">연 {yr["effRate"]:.2f}%</td>'
                f'<td class="td-right num" style="font-weight:800;color:var(--profit);">{fmt_won(yr["monthlyNet"])}</td>'
                f'<td class="td-right num">{fmt_won(yr["annualNet"])}</td></tr>'
            )

        other_links = "\n".join(
            f'<a class="amount-link-pill{" active" if o["slug"] == slug else ""}" href="{o["slug"]}.html">{esc(o["shortLabel"])} 이자</a>'
            for o in cfg["amounts"]
        )

        page_url = f"{site_url}/calc/{slug}.html"
        single_name = f'{single["items"][0]["product"]["bank"]} {single["items"][0]["product"]["name"]}'
        monthly_str = fmt_won(best["monthlyNet"])
        annual_str = fmt_won(best["totalNet"])
        daily_str = fmt_won(best["dailyNet"])
        eff_str = f'{best["effRate"]:.2f}'
        isa_diff_str = fmt_won(max(0, etf_isan_net - best["totalNet"]))

        page_html = f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{label} 파킹통장 계산기 — 한달 이자 얼마? ({year_str} 세후 실수령·쪼개기·ETF 비교) | 파킹맵</title>
  <meta name="description" content="{label} 을 파킹통장에 넣으면 세후 한달 이자는 약 {monthly_str} (연 {annual_str}, 실효 연 {eff_str}%)입니다. {date_dot} 최신 기준 최적 {len(best['items'])}개 통장 쪼개기 조합, 단일 통장 TOP 10, ISA 파킹형 ETF 비교를 확인하세요." />
  <link rel="canonical" href="{page_url}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="{label} 파킹통장 한달 이자 {monthly_str} — 최적 쪼개기 &amp; ISA ETF 비교" />
  <meta property="og:description" content="세후 15.4% 반영 기준 {label} 최적 배분표와 단일 통장 TOP 10, 파킹형 ETF(ISA 절세) 수익률을 한눈에 비교합니다." />
  <meta property="og:url" content="{page_url}" />
  <link rel="icon" type="image/svg+xml" href="../favicon.svg" />
  <link rel="icon" href="../favicon.ico" sizes="48x48" />
  <link rel="apple-touch-icon" href="../apple-touch-icon.png" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css" />
  <link rel="stylesheet" href="../styles.css" />
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client={cfg.get('adsenseClient', '')}" crossorigin="anonymous"></script>
  <script type="application/ld+json">
  {{
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {{
        "@type": "Question",
        "name": "{label} 을 파킹통장에 넣으면 한 달에 세후 이자를 얼마나 받나요?",
        "acceptedAnswer": {{
          "@type": "Answer",
          "text": "{date_dot} 기준 {label} 을 최적 {len(best['items'])}개 파킹통장에 분산 예치하면 이자소득세 15.4% 공제 후 매월 약 {monthly_str} (연 {annual_str}, 실효 세전 연 {eff_str}%)을 받을 수 있습니다."
        }}
      }},
      {{
        "@type": "Question",
        "name": "{label} 은 파킹통장과 ISA 파킹형 ETF 중 어디가 유리한가요?",
        "acceptedAnswer": {{
          "@type": "Answer",
          "text": "파킹통장 최적 조합은 연 세후 {annual_str}(예금자보호 적용)이며, 중개형 ISA 일반형(200만 원 비과세)으로 파킹형 ETF 1위({top_etf['name']})에 투자하면 연 세후 {fmt_won(etf_isan_net)}으로 절세 효과가 발생합니다. 단, ETF는 예금자보호가 되지 않고 매도 후 T+2 영업일 출금이 필요합니다."
        }}
      }}
    ]
  }}
  </script>
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="../" class="brand"><span class="brand-mark">P</span><span>파킹맵</span></a>
      <nav class="header-nav">
        <a href="../?amount={amt}&amp;k={k}" class="nav-active">파킹통장</a>
        <div class="nav-dropdown">
          <a href="../?amount={amt}&amp;tab=etf" class="nav-dropdown-trigger">파킹형 ETF <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../?amount={amt}&amp;tab=etf">파킹형 ETF (CD·KOFR)</a>
            <a href="../dividend.html">월배당 ETF 계산기</a>
          </div>
        </div>
        <a href="../deposit.html">예금·적금</a>
        <a href="../loan.html">대출계산기</a>
        <a href="../exchange.html">환율</a>
        <div class="nav-dropdown">
          <a href="../salary.html" class="nav-dropdown-trigger">연봉·퇴직금 <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../salary.html">연봉·퇴직금</a>
            <a href="../yearend-tax.html">연말정산 절세</a>
          </div>
        </div>
        <a href="../realestate.html">전세·월세</a>
        <a href="../car-insurance.html">자동차보험</a>
        <a href="../guide/">가이드</a>
      </nav>
      <div class="header-actions">
        <a href="../?amount={amt}&amp;k={k}" class="btn-primary" style="padding:8px 14px;font-size:0.84rem;">내 금액 직접 계산하기</a>
      </div>
    </div>
  </header>

  <main class="container seo-page">
    <nav class="breadcrumb" aria-label="경로">
      <a href="../">홈</a> <span>›</span> <span>금액별 이자 계산</span> <span>›</span> <strong>{label}</strong>
    </nav>

    <section class="card seo-hero-card">
      <div class="hero-eyebrow">{date_dot} 스캔 · 세후 15.4% · 예금자보호 1억</div>
      <h1 class="seo-h1">{label} 파킹통장 계산기 — 한달 이자 얼마일까?</h1>
      <p class="seo-summary">
        {label} 을 구간별 최고 효율의 <strong>{len(best['items'])}개 통장으로 쪼개 넣으면</strong> 세후 월 <strong class="num" style="color:var(--brand);">{monthly_str}</strong> (연 <strong class="num">{annual_str}</strong>, 하루 약 <strong class="num">{daily_str}</strong>)을 받을 수 있습니다.
      </p>

      <div class="seo-kpi-grid">
        <div class="kpi-mini"><div class="kpi-mini-label">최적 조합 월 세후 이자</div><div class="kpi-mini-val num" style="color:var(--brand);font-size:1.3rem;">{monthly_str}</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">최적 조합 연 세후 이자</div><div class="kpi-mini-val num" style="font-size:1.3rem;">{annual_str}</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">실효 세전 연 금리</div><div class="kpi-mini-val num" style="font-size:1.3rem;">연 {eff_str}%</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">ISA 파킹형 ETF 1위 (연 세후)</div><div class="kpi-mini-val num" style="color:var(--profit);font-size:1.3rem;">{fmt_won(etf_isan_net)}</div></div>
      </div>

      <div class="seo-cta-row">
        <a href="../?amount={amt}&amp;k={k}" class="btn-primary">{label} 시뮬레이터에서 조건 바꿔보기 →</a>
        <a href="../?amount={amt}&amp;tab=etf" class="btn-outline">{label} 파킹형 ETF·ISA 비교 열기</a>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">1. {label} 최적 통장 쪼개기 추천 조합 (최대 {k}개)</h2>
      <p class="seo-body-text">{esc(bracket_guide(amt))}</p>
      <div class="table-wrap">
        <table class="rate-table">
          <thead><tr><th style="width:44px;">순서</th><th>금융사 / 상품명</th><th class="td-right">추천 배정 금액</th><th class="td-right">실효 세전 금리</th><th class="td-right">세후 월 이자</th><th class="td-right">세후 연 이자</th></tr></thead>
          <tbody>
{chr(10).join(split_rows)}
          </tbody>
        </table>
      </div>
      <p class="seo-footnote num">* 단일 통장 1위({esc(single_name)}, 연 {fmt_won(single['totalNet'])}) 대비 쪼개기 추가 수익: <strong>연 +{fmt_won(opt['gainAnnual'])}</strong> (세후 기준)</p>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">2. {label} 파킹통장 vs 파킹형 ETF (ISA 절세) 수익 비교</h2>
      <p class="seo-body-text">동일한 {label} 을 은행 파킹통장과 국내 파킹형 ETF 1위(<strong>{esc(top_etf['name'])}</strong>, 최근 3개월 기준가 연환산 {float(top_etf['annualizedYieldPct']):.2f}%)에 넣었을 때의 세금과 실수령액 비교입니다.</p>
      <div class="table-wrap">
        <table class="rate-table">
          <thead><tr><th>운용 방식</th><th>과세 기준</th><th class="td-right">연 예상 세금</th><th class="td-right">세후 월 실수령</th><th class="td-right">세후 연 실수령</th></tr></thead>
          <tbody>
            <tr><td><strong>파킹통장 최적 {len(best['items'])}개 조합</strong></td><td>일반과세 15.4% · 예금자보호</td><td class="td-right num">{fmt_won(best['totalTax'])}</td><td class="td-right num"><strong>{monthly_str}</strong></td><td class="td-right num"><strong>{annual_str}</strong></td></tr>
            <tr><td><strong>파킹형 ETF 1위 (일반계좌)</strong></td><td>배당소득세 15.4% · 비보호</td><td class="td-right num">{fmt_won(etf_gen_tax)}</td><td class="td-right num">{fmt_won(etf_gen_net / 12)}</td><td class="td-right num">{fmt_won(etf_gen_net)}</td></tr>
            <tr style="background:#f2fdf9;"><td><strong>파킹형 ETF 1위 (ISA 일반형)</strong> <span class="badge badge-daily">절세 추천</span></td><td>200만 원 비과세 + 초과 9.9%</td><td class="td-right num">{fmt_won(etf_isan_tax)}</td><td class="td-right num" style="color:#087f5b;font-weight:800;">{fmt_won(etf_isan_net / 12)}</td><td class="td-right num" style="color:#087f5b;font-weight:800;">{fmt_won(etf_isan_net)}</td></tr>
            <tr><td><strong>파킹형 ETF 1위 (ISA 서민형)</strong></td><td>400만 원 비과세 + 초과 9.9%</td><td class="td-right num">{fmt_won(etf_isal_tax)}</td><td class="td-right num" style="font-weight:700;">{fmt_won(etf_isal_net / 12)}</td><td class="td-right num" style="font-weight:700;">{fmt_won(etf_isal_net)}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="seo-footnote">* ISA 일반형 활용 시 파킹통장 최적 조합 대비 <strong>연 +{isa_diff_str}</strong> 차이를 보입니다. 다만 ETF는 실적배당형 상품으로 예금자보호 대상이 아니며 매도 후 영업일 T+2일에 출금 가능합니다.</p>
    </section>

    <details class="m-fold" open style="margin-bottom:14px;">
      <summary class="m-fold-summary">
        <span>🏆 {label} 단일 통장 실수령 TOP 10</span>
        <span class="m-fold-arrow"></span>
      </summary>
      <div class="m-fold-body">
        <section class="card seo-section-card">
          <h2 class="card-title">3. {label} 을 1개 통장에 몰아넣을 때 실수령 TOP 10</h2>
          <p class="seo-body-text">광고 속 최고금리가 높아도 소액 한도 제한이 걸려 있으면 {label} 전체에 적용되는 실효금리는 크게 낮아집니다. 실제 {label} 전액 예치 기준 세후 실수령 순위입니다.</p>
          <div class="table-wrap">
            <table class="rate-table">
              <thead><tr><th style="width:44px;">순위</th><th>금융사 / 상품명</th><th class="td-right">광고 최고금리</th><th class="td-right">{short_label} 실효금리</th><th class="td-right">세후 월 이자</th><th class="td-right">세후 연 이자</th></tr></thead>
              <tbody>
{chr(10).join(top10_rows)}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </details>

    <details class="m-fold" open>
      <summary class="m-fold-summary">
        <span>📌 다른 금액대 파킹통장 이자 바로보기</span>
        <span class="m-fold-arrow"></span>
      </summary>
      <div class="m-fold-body">
        <section class="card seo-section-card">
          <h2 class="card-title">다른 금액대 파킹통장 이자 바로보기</h2>
          <div class="amount-links-grid">
{other_links}
          </div>
        </section>
      </div>
    </details>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-disclaimer"><strong>안내:</strong> 본 페이지의 숫자는 {date_dot} 기준 공개된 금리·ETF 공시 데이터를 바탕으로 계산된 모의 추정치이며, 금융상품 가입 권유가 아닙니다. 실제 금리와 우대조건은 각 금융사 공식 앱에서 최종 확인하세요.</div>
      <div class="footer-bottom">
        <span>© {year_str} ParkingMap · 파킹통장·CMA·ETF 시뮬레이터</span>
        <div class="footer-links">
          <a href="../">홈</a>
          <a href="../about.html">소개·계산기준</a>
          <a href="../privacy.html">개인정보처리방침</a>
          <a href="../terms.html">이용약관</a>
        </div>
      </div>
    </div>
  </footer>
  <script src="../js/engine.js"></script>
</body>
</html>
"""
        (CALC_DIR / f"{slug}.html").write_text(page_html, encoding="utf-8")
        sitemap_entries.append(
            f"  <url><loc>{page_url}</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>"
        )

    fx_path = ROOT / "data" / "fx.json"
    fx_dir = ROOT / "fx"
    if fx_path.exists():
        fx_dir.mkdir(parents=True, exist_ok=True)
        fx_data = json.loads(fx_path.read_text(encoding="utf-8"))
        by_code = {c["code"]: c for c in fx_data.get("currencies", [])}
        seo_fx = [
            ("USD", "usd", "달러", "달러 환율 계산기", "1달러·8달러·100달러·100만원", [1, 5, 8, 10, 20, 50, 100, 500, 1000, 5000, 10000]),
            ("JPY", "jpy", "엔화", "엔화 환율 계산기", "100엔·1,000엔·1만엔·100만원", [100, 500, 1000, 3000, 5000, 10000, 30000, 50000, 100000, 300000]),
            ("EUR", "eur", "유로", "유로 환율 계산기", "1유로·10유로·100유로·100만원", [1, 5, 10, 20, 50, 100, 500, 1000, 5000]),
            ("CNY", "cny", "위안화", "위안화 환율 계산기", "1위안·100위안·1,000위안·100만원", [1, 10, 50, 100, 500, 1000, 5000, 10000]),
        ]
        k_samples = [10000, 50000, 100000, 300000, 500000, 1000000, 3000000, 5000000, 10000000]
        for code, slug, short_name, title_kw, sample_txt, f_list in seo_fx:
            cur = by_code.get(code)
            if not cur:
                continue
            per_one = float(cur["krwPerUnit"]) / float(cur["unit"])
            spread = float(cur["cashSpreadPct"]) / 100.0
            buy_cash = float(cur["krwPerUnit"]) * (1.0 + spread)
            buy_90 = float(cur["krwPerUnit"]) * (1.0 + spread * 0.1)
            one_mil = 1_000_000.0 / per_one
            one_mil_str = f"{round(one_mil):,}" if cur["unit"] >= 100 else f"{one_mil:,.2f}"
            unit_str = f'{cur["unit"]} {cur["code"]}'
            rate_fmt = f'{float(cur["krwPerUnit"]):,.2f}'
            fx_url = f"{site_url}/fx/{slug}.html"

            f_rows = "\n".join(
                f'            <tr><td class="num" style="font-weight:700;">{cur["symbol"]}{fv:,} {cur["code"]}</td>'
                f'<td class="td-right num" style="font-weight:800;color:var(--brand);">{fmt_won(fv * per_one)}</td>'
                f'<td class="td-right num">{fmt_won(fv * per_one * (1.0 + spread * 0.1))}</td></tr>'
                for fv in f_list
            )
            k_rows = "\n".join(
                f'            <tr><td class="num" style="font-weight:700;">{fmt_kr_amt(kv)}</td>'
                f'<td class="td-right num" style="font-weight:800;color:var(--profit);">{cur["symbol"]}{(f"{round(kv/per_one):,}" if cur["unit"] >= 100 else f"{kv/per_one:,.2f}")} {cur["code"]}</td></tr>'
                for kv in k_samples
            )
            other_fx = "\n".join(
                f'<a class="amount-link-pill{" active" if s == slug else ""}" href="{s}.html">{sn} 환율 환산표</a>'
                for _, s, sn, _, _, _ in seo_fx
            )
            fx_html = f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title_kw} — 오늘 {sample_txt} 한국돈 얼마? ({date_dot}) | 파킹맵</title>
  <meta name="description" content="{date_dot} 기준 {unit_str} = {rate_fmt}원! {short_name}({cur['code']}) ↔ 한국돈(KRW) 금액별 빠른 환산표(100만원 = {cur['symbol']}{one_mil_str} {cur['code']})와 트래블카드 100%·은행 90% 우대 환전가를 확인하세요." />
  <link rel="canonical" href="{fx_url}" />
  <meta property="og:type" content="article" />
  <meta property="og:title" content="{title_kw} ({unit_str} = {rate_fmt}원) — 빠른 환산표" />
  <meta property="og:description" content="{sample_txt} 실시간 원화 환산표와 환전 우대율별 실제 결제 금액 비교" />
  <meta property="og:url" content="{fx_url}" />
  <link rel="icon" type="image/svg+xml" href="../favicon.svg" />
  <link rel="icon" href="../favicon.ico" sizes="48x48" />
  <link rel="apple-touch-icon" href="../apple-touch-icon.png" />
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css" />
  <link rel="stylesheet" href="../styles.css" />
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client={cfg.get('adsenseClient', '')}" crossorigin="anonymous"></script>
  <script type="application/ld+json">
  {{
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "mainEntity": [
      {{
        "@type": "Question",
        "name": "오늘 {unit_str} 은 한국돈으로 얼마인가요?",
        "acceptedAnswer": {{
          "@type": "Answer",
          "text": "{date_dot} 기준 {unit_str} 매매기준율은 약 {rate_fmt}원이며, 은행 90% 우대 환전 시 약 {buy_90:,.2f}원, 일반 현찰 살 때 약 {buy_cash:,.2f}원입니다."
        }}
      }},
      {{
        "@type": "Question",
        "name": "한국돈 100만 원은 {short_name}({cur['code']})로 얼마인가요?",
        "acceptedAnswer": {{
          "@type": "Answer",
          "text": "{date_dot} 매매기준율({rate_fmt}원) 기준 한국돈 100만 원은 약 {cur['symbol']}{one_mil_str} {cur['code']} 입니다."
        }}
      }}
    ]
  }}
  </script>
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="../" class="brand"><span class="brand-mark">P</span><span>파킹맵</span></a>
      <nav class="header-nav">
        <a href="../">파킹통장</a>
        <div class="nav-dropdown">
          <a href="../?tab=etf" class="nav-dropdown-trigger">파킹형 ETF <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../?tab=etf">파킹형 ETF (CD·KOFR)</a>
            <a href="../dividend.html">월배당 ETF 계산기</a>
          </div>
        </div>
        <a href="../deposit.html">예금·적금</a>
        <a href="../loan.html">대출계산기</a>
        <a href="../exchange.html" style="color:var(--brand);">환율</a>
        <div class="nav-dropdown">
          <a href="../salary.html" class="nav-dropdown-trigger">연봉·퇴직금 <span class="nav-caret">▾</span></a>
          <div class="nav-dropdown-menu">
            <a href="../salary.html">연봉·퇴직금</a>
            <a href="../yearend-tax.html">연말정산 절세</a>
          </div>
        </div>
        <a href="../realestate.html">전세·월세</a>
        <a href="../car-insurance.html">자동차보험</a>
        <a href="../guide/">가이드</a>
      </nav>
      <div class="header-actions">
        <a href="../exchange.html?cur={cur['code']}" class="btn-primary" style="padding:8px 14px;font-size:0.84rem;">직접 금액 계산하기</a>
      </div>
    </div>
  </header>

  <main class="container seo-page">
    <nav class="breadcrumb" aria-label="경로">
      <a href="../">홈</a> <span>›</span> <a href="../exchange.html">환율 계산기</a> <span>›</span> <strong>{short_name} ({cur['code']})</strong>
    </nav>

    <section class="card seo-hero-card">
      <div class="hero-eyebrow">{date_dot} 자동 스캔 · 실시간 매매기준율 &amp; 환전 우대율</div>
      <h1 class="seo-h1">{cur['flag']} {title_kw} — {unit_str} = {rate_fmt}원</h1>
      <p class="seo-summary">오늘 매매기준율 기준 <strong>{unit_str} = {rate_fmt}원</strong>이며, 한국돈 <strong>100만 원은 약 {cur['symbol']}{one_mil_str} {cur['code']}</strong>입니다.</p>
      <div class="seo-kpi-grid">
        <div class="kpi-mini"><div class="kpi-mini-label">매매기준율 ({unit_str})</div><div class="kpi-mini-val num" style="color:var(--brand);font-size:1.3rem;">{rate_fmt}원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">90% 우대 살 때</div><div class="kpi-mini-val num" style="color:var(--profit);font-size:1.3rem;">{buy_90:,.2f}원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">현찰 살 때 (추정)</div><div class="kpi-mini-val num" style="font-size:1.3rem;">{buy_cash:,.2f}원</div></div>
        <div class="kpi-mini"><div class="kpi-mini-label">100만 원 → {cur['code']}</div><div class="kpi-mini-val num" style="font-size:1.3rem;">{cur['symbol']}{one_mil_str}</div></div>
      </div>
      <div class="seo-cta-row">
        <a href="../exchange.html?cur={cur['code']}" class="btn-primary">원하는 {short_name} 금액 직접 계산하기 →</a>
        <a href="../exchange.html?cur={cur['code']}&amp;krw=1000000" class="btn-outline">100만 원 환전 수수료 비교</a>
      </div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">1. {short_name}({cur['code']}) → 한국돈(KRW) 금액별 환산표</h2>
      <div class="table-wrap"><table class="rate-table"><thead><tr><th>{short_name} 금액</th><th class="td-right">매매기준율 (100% 우대)</th><th class="td-right">90% 환율 우대 살 때</th></tr></thead><tbody>
{f_rows}
      </tbody></table></div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">2. 한국돈(KRW) → {short_name}({cur['code']}) 금액별 환산표</h2>
      <div class="table-wrap"><table class="rate-table"><thead><tr><th>한국돈 금액</th><th class="td-right">환산 {short_name} (매매기준율)</th></tr></thead><tbody>
{k_rows}
      </tbody></table></div>
    </section>

    <section class="card seo-section-card">
      <h2 class="card-title">다른 주요 통화 환산표 보기</h2>
      <div class="amount-links-grid">{other_fx}</div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-disclaimer"><strong>안내:</strong> 본 환산표는 {date_dot} 기준 국제 시장 환율을 바탕으로 계산된 참고용 정보입니다. 실제 은행·카드사 결제 금액은 고시 회차 및 우대율에 따라 달라질 수 있습니다.</div>
      <div class="footer-bottom">
        <span>© {year_str} ParkingMap · 파킹통장·예적금·대출·환율 계산기</span>
        <div class="footer-links"><a href="../">홈</a><a href="../exchange.html">환율 계산기</a><a href="../about.html">소개·계산기준</a><a href="../privacy.html">개인정보처리방침</a><a href="../terms.html">이용약관</a></div>
      </div>
    </div>
  </footer>
</body>
</html>
"""
            (fx_dir / f"{slug}.html").write_text(fx_html, encoding="utf-8")
            sitemap_entries.append(
                f"  <url><loc>{fx_url}</loc><lastmod>{date_ymd}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>"
            )

    guide_dir = ROOT / "guide"
    if guide_dir.exists():
        g_idx = guide_dir / "index.html"
        if g_idx.exists():
            txt = g_idx.read_text(encoding="utf-8")
            txt = re.sub(r'<link rel="canonical" href="[^"]+" />', f'<link rel="canonical" href="{site_url}/guide/" />', txt)
            g_idx.write_text(txt, encoding="utf-8")
            sitemap_entries.append(
                f"  <url><loc>{site_url}/guide/</loc><lastmod>{date_ymd}</lastmod><changefreq>weekly</changefreq><priority>0.85</priority></url>"
            )
        for gf in sorted(guide_dir.glob("*.html")):
            if gf.name == "index.html":
                continue
            g_url = f"{site_url}/guide/{gf.name}"
            txt = gf.read_text(encoding="utf-8")
            txt = re.sub(r'<link rel="canonical" href="[^"]+" />', f'<link rel="canonical" href="{g_url}" />', txt)
            gf.write_text(txt, encoding="utf-8")
            sitemap_entries.append(
                f"  <url><loc>{g_url}</loc><lastmod>{date_ymd}</lastmod><changefreq>monthly</changefreq><priority>0.8</priority></url>"
            )

    for doc in ("about.html", "privacy.html", "terms.html"):
        doc_path = ROOT / doc
        if doc_path.exists():
            txt = doc_path.read_text(encoding="utf-8")
            txt = re.sub(r'<link rel="canonical" href="[^"]+" />', f'<link rel="canonical" href="{site_url}/{doc}" />', txt)
            doc_path.write_text(txt, encoding="utf-8")
            sitemap_entries.append(
                f"  <url><loc>{site_url}/{doc}</loc><lastmod>{date_ymd}</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>"
            )

    # 매년 1월 1일 자동 연도 갱신 (검색엔진용 정적 HTML: 저작권 연도 + 에버그린 계산기 제목/배지)
    evergreen_files = {"index.html", "deposit.html", "loan.html"}
    html_targets = list(ROOT.glob("*.html")) + (list(guide_dir.glob("*.html")) if guide_dir.exists() else [])
    for hf in html_targets:
        orig = hf.read_text(encoding="utf-8")
        upd = re.sub(r"©\s*20\d{2}\s+ParkingMap", f"© {year_str} ParkingMap", orig)
        if hf.name in evergreen_files:
            upd = re.sub(r"20\d{2}(\s+(?:파킹통장|정기예금|대출 이자|최신 1금융권))", rf"{year_str}\1", upd)
        if upd != orig:
            hf.write_text(upd, encoding="utf-8")

    sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + "\n".join(sitemap_entries) + "\n</urlset>\n"
    (ROOT / "sitemap.xml").write_text(sitemap, encoding="utf-8")
    (ROOT / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {site_url}/sitemap.xml\n", encoding="utf-8")
    print(f"[OK] 금액대별 SEO 페이지 {len(cfg['amounts'])}종 생성 + sitemap.xml ({len(sitemap_entries)} URLs) 갱신 완료")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
