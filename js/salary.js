/**
 * 파킹맵(ParkingMap) 2026 연봉 실수령액 · 퇴직금(IRP 절세) · 실업급여 계산기
 * - 2026년 법정 4대보험 요율 반영:
 *   국민연금 근로자 4.75% (기준소득월액 하한 41만 / 상한 659만)
 *   건강보험 근로자 3.595% (근로자 상한 월 4,591,740원)
 *   장기요양보험 건강보험료의 13.14%
 *   고용보험 근로자 0.9%
 * - 2026년 실업급여 상한 68,100원/일, 하한 66,048원/일 (최저임금 10,320원 × 80% × 8h)
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  let RATES_ACTIVE = {
    year: 2026,
    pensionRate: 0.0475,
    pensionMinBase: 410000,
    pensionMaxBase: 6590000,
    healthRate: 0.03595,
    healthMaxFee: 4591740,
    ltcRateOfHealth: 0.1314,
    empRate: 0.009,
    unempDailyMin8h: 66048,
    unempDailyMax: 68100
  };

  function resolveActiveStatutoryRates() {
    const src = window.__PARKING_STATUTORY__;
    if (!src || !Array.isArray(src.schedules) || src.schedules.length === 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const eligible = src.schedules
      .filter((s) => !s.effectiveFrom || s.effectiveFrom <= today)
      .sort((a, b) => String(b.effectiveFrom || '').localeCompare(String(a.effectiveFrom || '')));
    const picked = eligible[0] || src.schedules[0];
    if (picked) RATES_ACTIVE = Object.assign({}, RATES_ACTIVE, picked);
  }

  const state = {
    tab: 'salary', // 'salary' | 'severance' | 'unemp'
    // Tab 1: 연봉
    annualSalary: 50000000,
    nonTaxMonthly: 200000,
    dependents: 1,
    childrenUnder20: 0,
    raiseAmount: 5000000,
    // Tab 2: 퇴직금
    sevMonthlyWage: 4200000,
    sevAnnualBonus: 4000000,
    sevLeaveAllowance: 500000,
    sevYears: 5,
    sevMonths: 0,
    // Tab 3: 실업급여
    unempMonthlyWage: 3500000,
    unempAge50Plus: false,
    unempTenure: '3to5', // lt1 | 1to3 | 3to5 | 5to10 | ge10
    unempDailyHours: 8
  };

  function parseWon(str) {
    const n = parseInt(String(str || '').replace(/[^0-9]/g, ''), 10);
    return isNaN(n) ? 0 : n;
  }

  function fmtWon(n) {
    return Math.round(n || 0).toLocaleString('ko-KR') + '원';
  }

  function fmtMan(n) {
    return E ? E.formatKoreanAmount(Math.round(n || 0)) : fmtWon(n);
  }

  function floor10(n) {
    return Math.floor(Math.max(0, n) / 10) * 10;
  }

  /**
   * 근로소득 간이세액 근사 계산 (2026 소득세율 8구간 + 근로소득공제 + 인적/자녀세액공제 + 표준세액공제 반영)
   */
  function calcMonthlyIncomeTax(annualTaxable, dependents, childrenUnder20, annualPension) {
    if (annualTaxable <= 0) return 0;

    // 1. 근로소득공제
    let earnedDed = 0;
    if (annualTaxable <= 5000000) earnedDed = annualTaxable * 0.7;
    else if (annualTaxable <= 15000000) earnedDed = 3500000 + (annualTaxable - 5000000) * 0.4;
    else if (annualTaxable <= 45000000) earnedDed = 7500000 + (annualTaxable - 15000000) * 0.15;
    else if (annualTaxable <= 100000000) earnedDed = 12000000 + (annualTaxable - 45000000) * 0.05;
    else earnedDed = 14750000 + (annualTaxable - 100000000) * 0.02;
    earnedDed = Math.min(20000000, earnedDed);

    const earnedIncome = Math.max(0, annualTaxable - earnedDed);

    // 2. 인적공제 + 특별소득공제 근사 + 국민연금공제
    const personalDed = Math.max(1, dependents) * 1500000;
    let specialDed = 3100000;
    if (annualTaxable <= 30000000) specialDed = 3100000 + annualTaxable * 0.04;
    else if (annualTaxable <= 45000000) specialDed = 3100000 + annualTaxable * 0.04 - (annualTaxable - 30000000) * 0.05;
    else if (annualTaxable <= 70000000) specialDed = 3100000 + annualTaxable * 0.015;
    else if (annualTaxable <= 120000000) specialDed = 3100000 + annualTaxable * 0.005;
    else specialDed = 3100000;
    if (dependents >= 2) specialDed += 500000;
    if (dependents >= 3) specialDed += Math.max(0, (annualTaxable - 40000000) * 0.04);

    const taxBase = Math.max(0, earnedIncome - personalDed - annualPension - specialDed);

    // 3. 종합소득세율 (2023~2026 현행 8구간)
    let calcTax = 0;
    if (taxBase <= 14000000) calcTax = taxBase * 0.06;
    else if (taxBase <= 50000000) calcTax = 840000 + (taxBase - 14000000) * 0.15;
    else if (taxBase <= 88000000) calcTax = 6240000 + (taxBase - 50000000) * 0.24;
    else if (taxBase <= 150000000) calcTax = 15360000 + (taxBase - 88000000) * 0.35;
    else if (taxBase <= 300000000) calcTax = 37060000 + (taxBase - 150000000) * 0.38;
    else if (taxBase <= 500000000) calcTax = 94060000 + (taxBase - 300000000) * 0.40;
    else if (taxBase <= 1000000000) calcTax = 174060000 + (taxBase - 500000000) * 0.42;
    else calcTax = 384060000 + (taxBase - 1000000000) * 0.45;

    // 4. 근로소득세액공제
    let taxCredit = calcTax <= 1300000 ? calcTax * 0.55 : 715000 + (calcTax - 1300000) * 0.3;
    let creditCap = 740000;
    if (annualTaxable > 33000000 && annualTaxable <= 70000000) {
      creditCap = Math.max(660000, 740000 - (annualTaxable - 33000000) * 0.008);
    } else if (annualTaxable > 70000000 && annualTaxable <= 120000000) {
      creditCap = Math.max(500000, 660000 - (annualTaxable - 70000000) * 0.5);
    } else if (annualTaxable > 120000000) {
      creditCap = Math.max(200000, 500000 - (annualTaxable - 120000000) * 0.5);
    }
    taxCredit = Math.min(taxCredit, creditCap);

    // 5. 자녀세액공제 (2025~2026 확대: 1명 25만, 2명 55만, 3명+ 55만 + (n-2)*40만)
    let childCredit = 0;
    if (childrenUnder20 === 1) childCredit = 250000;
    else if (childrenUnder20 === 2) childCredit = 550000;
    else if (childrenUnder20 >= 3) childCredit = 550000 + (childrenUnder20 - 2) * 400000;

    const annualIncomeTax = Math.max(0, calcTax - taxCredit - childCredit);
    return floor10(annualIncomeTax / 12);
  }

  function calcSalaryBreakdown(annualSalary, nonTaxMonthly, dependents, childrenUnder20) {
    const monthlyGross = Math.round(annualSalary / 12);
    const monthlyTaxable = Math.max(0, monthlyGross - nonTaxMonthly);

    const pensionBase = monthlyTaxable === 0
      ? 0
      : Math.min(RATES_ACTIVE.pensionMaxBase, Math.max(RATES_ACTIVE.pensionMinBase, monthlyTaxable));
    const pension = floor10(pensionBase * RATES_ACTIVE.pensionRate);

    const health = Math.min(RATES_ACTIVE.healthMaxFee, floor10(monthlyTaxable * RATES_ACTIVE.healthRate));
    const ltc = floor10(health * RATES_ACTIVE.ltcRateOfHealth);
    const emp = floor10(monthlyTaxable * RATES_ACTIVE.empRate);

    const incomeTax = calcMonthlyIncomeTax(monthlyTaxable * 12, dependents, childrenUnder20, pension * 12);
    const localTax = floor10(incomeTax * 0.1);

    const totalDeduct = pension + health + ltc + emp + incomeTax + localTax;
    const monthlyNet = Math.max(0, monthlyGross - totalDeduct);
    const annualNet = monthlyNet * 12;
    const effectiveDeductPct = monthlyGross > 0 ? (totalDeduct / monthlyGross) * 100 : 0;

    return {
      annualSalary,
      monthlyGross,
      monthlyTaxable,
      pension,
      health,
      ltc,
      emp,
      incomeTax,
      localTax,
      totalDeduct,
      monthlyNet,
      annualNet,
      effectiveDeductPct
    };
  }

  function renderSalaryTab() {
    const res = calcSalaryBreakdown(
      state.annualSalary,
      state.nonTaxMonthly,
      state.dependents,
      state.childrenUnder20
    );

    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setTxt('salMonthlyNet', fmtWon(res.monthlyNet));
    setTxt('salAnnualNet', fmtWon(res.annualNet));
    setTxt('salMonthlyGross', fmtWon(res.monthlyGross));
    setTxt('salTotalDeduct', `-${fmtWon(res.totalDeduct)} (${res.effectiveDeductPct.toFixed(1)}%)`);

    const breakdownBody = document.getElementById('salBreakdownBody');
    if (breakdownBody) {
      const rows = [
        [`국민연금 (${(RATES_ACTIVE.pensionRate * 100).toFixed(2)}% · 상한 ${Math.round(RATES_ACTIVE.pensionMaxBase / 10000)}만)`, res.pension],
        [`건강보험 (${(RATES_ACTIVE.healthRate * 100).toFixed(3)}%)`, res.health],
        [`장기요양보험 (건강보험의 ${(RATES_ACTIVE.ltcRateOfHealth * 100).toFixed(2)}%)`, res.ltc],
        [`고용보험 (${(RATES_ACTIVE.empRate * 100).toFixed(1)}%)`, res.emp],
        ['근로소득세 (간이세액 추정)', res.incomeTax],
        ['지방소득세 (소득세의 10%)', res.localTax]
      ];
      breakdownBody.innerHTML = rows.map(([label, val]) => `
        <tr>
          <td>${label}</td>
          <td class="td-right num">${fmtWon(val)}</td>
          <td class="td-right num" style="color:var(--text-muted);">${fmtWon(val * 12)}</td>
        </tr>
      `).join('') + `
        <tr style="background:var(--bg-subtle);font-weight:800;">
          <td>공제액 합계</td>
          <td class="td-right num" style="color:var(--accent-red);">-${fmtWon(res.totalDeduct)}</td>
          <td class="td-right num" style="color:var(--accent-red);">-${fmtWon(res.totalDeduct * 12)}</td>
        </tr>
      `;
    }

    // 이직/연봉협상 인상 체감액 계산
    const afterRaise = calcSalaryBreakdown(
      state.annualSalary + state.raiseAmount,
      state.nonTaxMonthly,
      state.dependents,
      state.childrenUnder20
    );
    const raiseMonthlyNetDiff = afterRaise.monthlyNet - res.monthlyNet;
    const raiseAnnualNetDiff = afterRaise.annualNet - res.annualNet;
    const keepRatio = state.raiseAmount > 0 ? (raiseAnnualNetDiff / state.raiseAmount) * 100 : 0;

    setTxt('salRaiseTitle', `연봉 +${fmtMan(state.raiseAmount)} 오르면 실제 월급 +${fmtWon(raiseMonthlyNetDiff)}`);
    setTxt('salRaiseDetail', `연봉 ${fmtMan(state.annualSalary)} → ${fmtMan(state.annualSalary + state.raiseAmount)} 인상 시, 세금·4대보험 제외 실질 연 실수령 증가는 ${fmtWon(raiseAnnualNetDiff)} (인상분의 ${keepRatio.toFixed(1)}% 수령)입니다.`);

    // 연봉 구간표 (3천만 ~ 1.5억)
    const tableBody = document.getElementById('salBracketBody');
    if (tableBody) {
      const brackets = [30000000, 40000000, 50000000, 60000000, 70000000, 80000000, 90000000, 100000000, 120000000, 150000000];
      tableBody.innerHTML = brackets.map((b) => {
        const r = calcSalaryBreakdown(b, state.nonTaxMonthly, state.dependents, state.childrenUnder20);
        const isNear = Math.abs(b - state.annualSalary) < 5000000;
        return `
          <tr ${isNear ? 'style="background:#EFF6FF;"' : ''}>
            <td><strong>${fmtMan(b)}</strong></td>
            <td class="td-right num">${fmtWon(r.monthlyGross)}</td>
            <td class="td-right num" style="color:var(--accent-red);">-${fmtWon(r.totalDeduct)}</td>
            <td class="td-right num" style="color:var(--brand);font-weight:800;">${fmtWon(r.monthlyNet)}</td>
            <td class="td-right num">${r.effectiveDeductPct.toFixed(1)}%</td>
          </tr>
        `;
      }).join('');
    }
  }

  /**
   * 퇴직금 & 퇴직소득세(근속연수공제 + 환산급여공제) + IRP 30% 감면 계산
   */
  function calcRetirementTax(grossSeverance, yearsFloat) {
    const years = Math.max(1, Math.ceil(yearsFloat));
    // 1. 근속연수공제 (2023 개정 상향 기준)
    let tenureDed = 0;
    if (years <= 5) tenureDed = years * 1000000;
    else if (years <= 10) tenureDed = 5000000 + (years - 5) * 2000000;
    else if (years <= 20) tenureDed = 15000000 + (years - 10) * 2500000;
    else tenureDed = 40000000 + (years - 20) * 3000000;

    const afterTenure = Math.max(0, grossSeverance - tenureDed);
    // 2. 환산급여 = (퇴직소득 - 근속연수공제) * 12 / 근속연수
    const convSalary = (afterTenure * 12) / years;

    // 3. 환산급여공제
    let convDed = 0;
    if (convSalary <= 8000000) convDed = convSalary;
    else if (convSalary <= 70000000) convDed = 8000000 + (convSalary - 8000000) * 0.6;
    else if (convSalary <= 100000000) convDed = 45200000 + (convSalary - 70000000) * 0.55;
    else if (convSalary <= 300000000) convDed = 61700000 + (convSalary - 100000000) * 0.45;
    else convDed = 151700000 + (convSalary - 300000000) * 0.35;

    const convTaxBase = Math.max(0, convSalary - convDed);

    // 4. 환산산출세액 (종합소득세율)
    let convTax = 0;
    if (convTaxBase <= 14000000) convTax = convTaxBase * 0.06;
    else if (convTaxBase <= 50000000) convTax = 840000 + (convTaxBase - 14000000) * 0.15;
    else if (convTaxBase <= 88000000) convTax = 6240000 + (convTaxBase - 50000000) * 0.24;
    else if (convTaxBase <= 150000000) convTax = 15360000 + (convTaxBase - 88000000) * 0.35;
    else if (convTaxBase <= 300000000) convTax = 37060000 + (convTaxBase - 150000000) * 0.38;
    else if (convTaxBase <= 500000000) convTax = 94060000 + (convTaxBase - 300000000) * 0.40;
    else if (convTaxBase <= 1000000000) convTax = 174060000 + (convTaxBase - 500000000) * 0.42;
    else convTax = 384060000 + (convTaxBase - 1000000000) * 0.45;

    const retIncomeTax = floor10((convTax / 12) * years);
    const retLocalTax = floor10(retIncomeTax * 0.1);
    return { retIncomeTax, retLocalTax, totalTax: retIncomeTax + retLocalTax };
  }

  function renderSeveranceTab() {
    const totalDays = Math.max(365, Math.round(state.sevYears * 365 + state.sevMonths * 30.4));
    const yearsFloat = totalDays / 365;
    // 3개월 평균임금 산정 (월급여*3 + 연간 상여금*3/12 + 연차수당*3/12) / 91일
    const threeMonthTotal = state.sevMonthlyWage * 3 + (state.sevAnnualBonus + state.sevLeaveAllowance) * 0.25;
    const dailyAvgWage = threeMonthTotal / 91;
    const grossSeverance = Math.round(dailyAvgWage * 30 * yearsFloat);

    const tax = calcRetirementTax(grossSeverance, yearsFloat);
    const lumpNet = Math.max(0, grossSeverance - tax.totalTax);
    const irpSaved30 = Math.round(tax.totalTax * 0.3);
    const irpNet = grossSeverance - (tax.totalTax - irpSaved30);
    // 세후 퇴직금을 연 3.0% 파킹통장/예금 거치 시 세후(15.4%) 월 이자
    const parkingMonthlyNet = Math.round((lumpNet * 0.03 * (1 - 0.154)) / 12);

    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setTxt('sevGross', fmtWon(grossSeverance));
    setTxt('sevLumpNet', fmtWon(lumpNet));
    setTxt('sevTaxTotal', `-${fmtWon(tax.totalTax)} (실효 ${grossSeverance > 0 ? ((tax.totalTax / grossSeverance) * 100).toFixed(2) : '0.00'}%)`);
    setTxt('sevIrpSaved', `+${fmtWon(irpSaved30)}`);
    setTxt('sevIrpNet', fmtWon(irpNet));
    setTxt('sevDailyAvg', fmtWon(dailyAvgWage));
    setTxt('sevParkingHint', `세후 일시금 ${fmtMan(lumpNet)}을 파킹통장(연 3.0% 가정)에 두면 매월 세후 약 ${fmtWon(parkingMonthlyNet)}의 이자가 나옵니다.`);
  }

  /**
   * 2026 실업급여(구직급여) 계산
   */
  function renderUnempTab() {
    const daysTable = {
      lt1: state.unempAge50Plus ? 120 : 120,
      '1to3': state.unempAge50Plus ? 180 : 150,
      '3to5': state.unempAge50Plus ? 210 : 180,
      '5to10': state.unempAge50Plus ? 240 : 210,
      ge10: state.unempAge50Plus ? 270 : 240
    };
    const benefitDays = daysTable[state.unempTenure] || 180;
    const rawDaily = Math.round(((state.unempMonthlyWage * 3) / 91) * 0.6);
    const minDaily = Math.round(RATES_ACTIVE.unempDailyMin8h * (state.unempDailyHours / 8));
    const appliedDaily = Math.min(RATES_ACTIVE.unempDailyMax, Math.max(minDaily, rawDaily));
    const monthly30 = appliedDaily * 30;
    const totalBenefit = appliedDaily * benefitDays;

    const capLabel = rawDaily >= RATES_ACTIVE.unempDailyMax
      ? `${RATES_ACTIVE.year} 상한액(${RATES_ACTIVE.unempDailyMax.toLocaleString('ko-KR')}원/일) 적용`
      : rawDaily <= minDaily
        ? `${RATES_ACTIVE.year} 하한액(${minDaily.toLocaleString('ko-KR')}원/일) 적용`
        : '평균임금 60% 적용';

    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    setTxt('unempTotal', fmtWon(totalBenefit));
    setTxt('unempMonthly', fmtWon(monthly30));
    setTxt('unempDaily', fmtWon(appliedDaily));
    setTxt('unempDays', `${benefitDays}일 (약 ${(benefitDays / 30).toFixed(1)}개월)`);
    setTxt('unempCapNote', capLabel);
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('[data-sal-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-sal-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    ['salary', 'severance', 'unemp'].forEach((t) => {
      const pane = document.getElementById(`salPane_${t}`);
      if (pane) pane.style.display = t === tab ? '' : 'none';
    });
    if (tab === 'salary') renderSalaryTab();
    else if (tab === 'severance') renderSeveranceTab();
    else renderUnempTab();
  }

  function syncInputs() {
    const map = [
      ['salAnnualInput', 'salAnnualReadout', state.annualSalary],
      ['salNonTaxInput', null, state.nonTaxMonthly],
      ['salRaiseInput', null, state.raiseAmount],
      ['sevWageInput', 'sevWageReadout', state.sevMonthlyWage],
      ['sevBonusInput', null, state.sevAnnualBonus],
      ['sevLeaveInput', null, state.sevLeaveAllowance],
      ['unempWageInput', 'unempWageReadout', state.unempMonthlyWage]
    ];
    map.forEach(([inId, rdId, val]) => {
      const inp = document.getElementById(inId);
      if (inp) inp.value = val.toLocaleString('ko-KR');
      if (rdId) {
        const rd = document.getElementById(rdId);
        if (rd) rd.textContent = fmtMan(val);
      }
    });
  }

  function bindEvents() {
    document.querySelectorAll('[data-sal-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-sal-tab')));
    });

    const bindWon = (id, key, minV, maxV, cb, rdId) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Math.min(maxV, parseWon(el.value));
        state[key] = v;
        if (rdId) {
          const rd = document.getElementById(rdId);
          if (rd) rd.textContent = fmtMan(v);
        }
        cb();
      });
      el.addEventListener('blur', () => {
        state[key] = Math.max(minV, Math.min(maxV, state[key]));
        syncInputs();
        cb();
      });
    };

    bindWon('salAnnualInput', 'annualSalary', 12000000, 1000000000, renderSalaryTab, 'salAnnualReadout');
    bindWon('salNonTaxInput', 'nonTaxMonthly', 0, 2000000, renderSalaryTab);
    bindWon('salRaiseInput', 'raiseAmount', 0, 200000000, renderSalaryTab);

    document.querySelectorAll('[data-sal-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.annualSalary = Number(btn.getAttribute('data-sal-set'));
        syncInputs();
        renderSalaryTab();
      });
    });

    const depSel = document.getElementById('salDependentsSelect');
    if (depSel) depSel.addEventListener('change', () => { state.dependents = Number(depSel.value); renderSalaryTab(); });
    const childSel = document.getElementById('salChildrenSelect');
    if (childSel) childSel.addEventListener('change', () => { state.childrenUnder20 = Number(childSel.value); renderSalaryTab(); });

    // Tab 2
    bindWon('sevWageInput', 'sevMonthlyWage', 1000000, 100000000, renderSeveranceTab, 'sevWageReadout');
    bindWon('sevBonusInput', 'sevAnnualBonus', 0, 500000000, renderSeveranceTab);
    bindWon('sevLeaveInput', 'sevLeaveAllowance', 0, 50000000, renderSeveranceTab);

    const sevY = document.getElementById('sevYearsInput');
    if (sevY) sevY.addEventListener('input', () => { state.sevYears = Math.max(1, Math.min(45, Number(sevY.value) || 1)); renderSeveranceTab(); });
    const sevM = document.getElementById('sevMonthsInput');
    if (sevM) sevM.addEventListener('input', () => { state.sevMonths = Math.max(0, Math.min(11, Number(sevM.value) || 0)); renderSeveranceTab(); });

    // Tab 3
    bindWon('unempWageInput', 'unempMonthlyWage', 1000000, 50000000, renderUnempTab, 'unempWageReadout');
    const ageEl = document.getElementById('unempAgeToggle');
    if (ageEl) ageEl.addEventListener('change', () => { state.unempAge50Plus = ageEl.checked; renderUnempTab(); });
    const tenSel = document.getElementById('unempTenureSelect');
    if (tenSel) tenSel.addEventListener('change', () => { state.unempTenure = tenSel.value; renderUnempTab(); });
    const hrSel = document.getElementById('unempHoursSelect');
    if (hrSel) hrSel.addEventListener('change', () => { state.unempDailyHours = Number(hrSel.value); renderUnempTab(); });
  }

  function init() {
    resolveActiveStatutoryRates();
    bindEvents();
    syncInputs();
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    if (tabParam === 'severance' || tabParam === 'unemp') switchTab(tabParam);
    else switchTab('salary');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
