#!/usr/bin/env python3
"""
파킹맵(ParkingMap) 월간 법정 요율 · 세법 변동 감시 스캐너 (완전 격리 · 무중단 · 표준 라이브러리 전용)

기능:
1. 매월 1일 10:30 KST 단독 실행 (.github/workflows/monthly-statutory-check.yml).
2. 최저임금위원회·국민건강보험공단·국민연금공단·예금보험공사 공식 웹페이지를 점검해
   data/statutory-rates.json 에 등록된 현재/차기 연도 요율과 다른 확정 공시가 감지되면
   scanner/statutory-check-report.json 및 GitHub Actions 요약표에 기록합니다.
3. 오작동 방지를 위해 data/statutory-rates.json 을 자동 덮어쓰지 않고,
   변동이 감지된 경우에만 워크플로에서 GitHub Issue 알림을 생성하도록 alerts 를 출력합니다.
4. 어떤 네트워크/차단 오류가 발생해도 항상 exit code 0 으로 안전 종료합니다.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import os
import re
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parent.parent
STAT_PATH = ROOT / "data" / "statutory-rates.json"
REPORT_PATH = ROOT / "scanner" / "statutory-check-report.json"
KST = dt.timezone(dt.timedelta(hours=9))


def now_kst() -> dt.datetime:
    return dt.datetime.now(KST).replace(microsecond=0)


def fetch_plain(url: str, timeout: int = 12) -> str:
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
            text = raw.decode("cp949", errors="replace")
        else:
            text = raw.decode(charset, errors="replace")
    cleaned = re.sub(r"(?is)<(script|style|noscript).*?>.*?</\1>", " ", text)
    cleaned = re.sub(r"(?s)<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def check_minimum_wage(latest_sched: Dict[str, Any], cur_year: int, next_year: int) -> Dict[str, Any]:
    url = "https://www.minimumwage.go.kr/minWage/policy/decisionMain.do"
    cur_wage = int(latest_sched.get("minimumWageHourly", 10320))
    res: Dict[str, Any] = {
        "name": "최저임금 (실업급여 하한 연동)",
        "url": url,
        "currentValue": f"{cur_wage:,}원 ({latest_sched.get('year')}년)",
        "status": "checked",
        "alert": None,
        "detail": "",
    }
    try:
        plain = fetch_plain(url)
        # 차기 연도(예: 2027) 또는 현재 연도 확정 최저임금 탐지
        for target_y in (next_year, cur_year):
            m = re.search(rf"{target_y}\s*년[^0-9]{{0,40}}([0-9]{{1,2}},[0-9]{{3}})\s*원", plain)
            if m:
                found_wage = int(m.group(1).replace(",", ""))
                if 8000 <= found_wage <= 25000:
                    res["detail"] = f"{target_y}년 최저임금 {found_wage:,}원 감지"
                    if found_wage != cur_wage or target_y > int(latest_sched.get("year", 2026)):
                        res["status"] = "change_detected"
                        res["alert"] = f"{target_y}년 최저임금 {found_wage:,}원 공시 감지 (현재 등록값: {latest_sched.get('year')}년 {cur_wage:,}원)"
                    else:
                        res["status"] = "ok_in_sync"
                    return res
        res["status"] = "pattern_not_found"
        res["detail"] = "최신 연도 최저임금 패턴 미검출 — 기존값 유지"
    except Exception as exc:  # noqa: BLE001
        res["status"] = "error_ignored"
        res["detail"] = f"접속 오류 무시: {str(exc)[:120]}"
    return res


def check_health_insurance(latest_sched: Dict[str, Any], cur_year: int, next_year: int) -> Dict[str, Any]:
    url = "https://www.nhis.or.kr/nhis/policy/wbhada01700m01.do"
    cur_rate = round(float(latest_sched.get("healthTotalRate", 0.0719)) * 100.0, 2)
    res: Dict[str, Any] = {
        "name": "건강보험료율",
        "url": url,
        "currentValue": f"{cur_rate:.2f}% ({latest_sched.get('year')}년)",
        "status": "checked",
        "alert": None,
        "detail": "",
    }
    try:
        plain = fetch_plain(url)
        for target_y in (next_year, cur_year):
            m = re.search(rf"{target_y}\s*년[^%]{{0,60}}([6-9]\.[0-9]{{1,3}})\s*%", plain)
            if m:
                found = round(float(m.group(1)), 2)
                res["detail"] = f"{target_y}년 건강보험료율 {found:.2f}% 감지"
                if abs(found - cur_rate) >= 0.01 or target_y > int(latest_sched.get("year", 2026)):
                    res["status"] = "change_detected"
                    res["alert"] = f"{target_y}년 건강보험료율 {found:.2f}% 공시 감지 (현재 등록값: {cur_rate:.2f}%)"
                else:
                    res["status"] = "ok_in_sync"
                return res
        res["status"] = "pattern_not_found"
        res["detail"] = "건강보험료율 신규 연도 미검출 — 기존값 유지"
    except Exception as exc:  # noqa: BLE001
        res["status"] = "error_ignored"
        res["detail"] = f"접속 오류 무시: {str(exc)[:120]}"
    return res


def check_pension(latest_sched: Dict[str, Any], cur_year: int, next_year: int) -> Dict[str, Any]:
    url = "https://www.nps.or.kr/jsppage/info/easy/easy_03_01.jsp"
    cur_rate = round(float(latest_sched.get("pensionTotalRate", 0.095)) * 100.0, 2)
    res: Dict[str, Any] = {
        "name": "국민연금 보험료율",
        "url": url,
        "currentValue": f"{cur_rate:.2f}% ({latest_sched.get('year')}년)",
        "status": "checked",
        "alert": None,
        "detail": "",
    }
    try:
        plain = fetch_plain(url)
        for target_y in (next_year, cur_year):
            m = re.search(rf"{target_y}\s*년[^%]{{0,60}}([0-9]{{1,2}}(?:\.[0-9]{{1,2}})?)\s*%", plain)
            if m:
                found = round(float(m.group(1)), 2)
                if 8.0 <= found <= 16.0:
                    res["detail"] = f"{target_y}년 국민연금 {found:.2f}% 감지"
                    if abs(found - cur_rate) >= 0.05 or target_y > int(latest_sched.get("year", 2026)):
                        res["status"] = "change_detected"
                        res["alert"] = f"{target_y}년 국민연금 요율 {found:.2f}% 공시 감지 (현재 등록값: {cur_rate:.2f}%)"
                    else:
                        res["status"] = "ok_in_sync"
                    return res
        res["status"] = "pattern_not_found"
        res["detail"] = "국민연금 신규 연도 미검출 — 기존값 유지"
    except Exception as exc:  # noqa: BLE001
        res["status"] = "error_ignored"
        res["detail"] = f"접속 오류 무시: {str(exc)[:120]}"
    return res


def check_yearend_tax_rules(latest_sched: Dict[str, Any], cur_year: int, next_year: int) -> Dict[str, Any]:
    url = "https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?mi=2304&cntntsId=238938"
    ye = latest_sched.get("yearEndTax") or {}
    cur_irp_cap = int(ye.get("pensionIrpTotalCap", 9000000)) // 10000
    cur_rent_cap = int(ye.get("rentAnnualCap", 10000000)) // 10000
    res: Dict[str, Any] = {
        "name": "연말정산 공제한도 (국세청)",
        "url": url,
        "currentValue": f"연금·IRP {cur_irp_cap}만 / 월세 {cur_rent_cap}만 ({latest_sched.get('year')}년)",
        "status": "checked",
        "alert": None,
        "detail": "",
    }
    try:
        plain = fetch_plain(url)
        # 차기 연도 연말정산 개정 안내 또는 주요 세액공제 한도 변동 키워드 점검
        hit_next = bool(re.search(rf"{next_year}\s*년\s*(?:귀속|개정|연말정산)", plain))
        m_irp = re.search(r"연금계좌[^0-9]{0,40}([0-9]{1,2},?[0-9]{2,3})\s*만\s*원", plain)
        m_rent = re.search(r"월세[^0-9]{0,50}([0-9]{1,2},?[0-9]{2,3})\s*만\s*원", plain)
        notes: List[str] = []
        if m_irp:
            val = int(m_irp.group(1).replace(",", ""))
            if 600 <= val <= 1500 and val != cur_irp_cap:
                notes.append(f"연금계좌 한도 {val}만원 언급 (등록값 {cur_irp_cap}만원)")
        if m_rent:
            val = int(m_rent.group(1).replace(",", ""))
            if 750 <= val <= 2000 and val != cur_rent_cap:
                notes.append(f"월세 공제한도 {val}만원 언급 (등록값 {cur_rent_cap}만원)")
        if hit_next:
            notes.append(f"국세청 페이지에 {next_year}년 귀속/개정 연말정산 안내 감지")

        if notes:
            res["status"] = "change_detected"
            res["detail"] = " / ".join(notes)
            res["alert"] = f"연말정산 세법 변동 확인 필요: {' / '.join(notes)}"
        else:
            res["status"] = "ok_in_sync"
            res["detail"] = "국세청 연말정산 주요 공제한도 특이 변동 없음 — 기존값 유지"
    except Exception as exc:  # noqa: BLE001
        res["status"] = "error_ignored"
        res["detail"] = f"접속 오류 무시: {str(exc)[:120]}"
    return res


def write_summary(report: Dict[str, Any]) -> None:
    sp = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not sp:
        return
    try:
        lines = [
            "### ⚖️ Monthly Statutory Rate & Law Check (Isolated)",
            f"- 점검 시각: `{report['checkedAt']}` | 등록 최신 연도: **{report['latestScheduledYear']}년** | 알림: **{report['alertCount']}건**",
            "",
            "| 항목 | 현재 등록값 | 상태 | 상세 |",
            "|---|---|---|---|",
        ]
        for r in report.get("checks", []):
            lines.append(f"| {r['name']} | {r['currentValue']} | `{r['status']}` | {str(r['detail']).replace('|', '/')} |")
        if report.get("alerts"):
            lines.append("\n#### 🔔 확인 필요 항목")
            for a in report["alerts"]:
                lines.append(f"- {a}")
        with open(sp, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    except Exception:  # noqa: BLE001
        pass


def main() -> int:
    try:
        now = now_kst()
        cur_year = now.year
        next_year = cur_year + 1

        stat_data = json.loads(STAT_PATH.read_text(encoding="utf-8"))
        schedules = sorted(stat_data.get("schedules", []), key=lambda s: int(s.get("year", 0)))
        latest_sched = schedules[-1] if schedules else {"year": 2026}
        latest_year = int(latest_sched.get("year", 2026))

        checks = [
            check_minimum_wage(latest_sched, cur_year, next_year),
            check_health_insurance(latest_sched, cur_year, next_year),
            check_pension(latest_sched, cur_year, next_year),
            check_yearend_tax_rules(latest_sched, cur_year, next_year),
        ]

        alerts: List[str] = [c["alert"] for c in checks if c.get("alert")]

        # 새 연도가 시작되었는데 statutory-rates.json에 해당 연도 블록이 아직 없으면 자동 리마인더
        if cur_year > latest_year:
            alerts.append(
                f"{cur_year}년이 시작되었으나 data/statutory-rates.json 의 최신 요율이 {latest_year}년입니다. "
                f"{cur_year}년 확정 4대보험 요율·실업급여·연말정산 공제한도를 추가해 주세요."
            )

        report = {
            "checkedAt": now.isoformat(),
            "currentYear": cur_year,
            "latestScheduledYear": latest_year,
            "alertCount": len(alerts),
            "alerts": alerts,
            "checks": checks,
        }
        REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        write_summary(report)
        print(f"[OK] 월간 법령·요율 감시 완료 (알림 {len(alerts)}건)")
        return 0
    except Exception as exc:  # noqa: BLE001
        print(f"[WARN] 월간 법령 감시 오류 무시 후 정상 종료(0): {exc}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
