/**
 * 파킹맵(ParkingMap) 월배당 ETF 시뮬레이터 & 목표 월배당 역산 계산기
 * - 기존 파킹형 ETF 실시간 스캔(네이버 금융 API)과 연동된 12종 시세 활용
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    data: null,
    mode: 'invest', // 'invest' | 'target'
    selectedTicker: '458730',
    customYieldPct: 3.6,
    customGrowthPct: 5.0,
    principal: 100000000,
    monthlyAdd: 500000,
    years: 10,
    accountType: 'isa_normal', // general | isa_normal | isa_low | pension
    reinvest: true,
    // 목표 월배당 역산 모드
    targetMonthlyNet: 1000000
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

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

  function setTxt(id, txt) {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  }

  /**
   * 계좌 유형별 연간 배당소득세 계산
   * - general: 15.4%
   * - isa_normal: 연 200만 원 비과세, 초과 9.9% (단순 연환산 기준 참고)
   * - isa_low: 연 400만 원 비과세, 초과 9.9%
   * - pension: 과세이연 0% (연금 수령 시 3.3~5.5% 연금소득세 별도)
   */
  function calcAnnualTax(annualGross, accountType) {
    if (annualGross <= 0) return 0;
    if (accountType === 'pension') return 0;
    if (accountType === 'isa_normal') {
      return Math.floor(Math.max(0, annualGross - 2000000) * 0.099);
    }
    if (accountType === 'isa_low') {
      return Math.floor(Math.max(0, annualGross - 4000000) * 0.099);
    }
    return Math.floor(annualGross * 0.154);
  }

  function getSelectedEtf() {
    if (!state.data || !state.data.etfs) return null;
    return state.data.etfs.find((e) => e.ticker === state.selectedTicker) || state.data.etfs[0];
  }

  function renderInvestMode() {
    const etf = getSelectedEtf();
    const yPct = Math.max(0.1, state.customYieldPct);
    const gPct = Math.max(0, state.customGrowthPct);
    const yDec = yPct / 100;
    const gDec = gPct / 100;

    // 1년차 (초기 원금 기준)
    const year1Gross = Math.round(state.principal * yDec);
    const year1Tax = calcAnnualTax(year1Gross, state.accountType);
    const year1Net = Math.max(0, year1Gross - year1Tax);
    const year1MonthlyNet = Math.round(year1Net / 12);

    const genTax1 = calcAnnualTax(year1Gross, 'general');
    const taxSaved1 = Math.max(0, genTax1 - year1Tax);

    const sharesNow = etf && etf.nowVal > 0 ? Math.floor(state.principal / etf.nowVal) : 0;

    // 다년간 DRIP 시뮬레이션 (보수적으로 주가 등락 0% 가정, 배당 재투자 + 월 적립 + 배당성장 반영)
    let balance = state.principal;
    let totalContributed = state.principal;
    const milestones = [];
    for (let yr = 1; yr <= Math.max(20, state.years); yr++) {
      const curYield = Math.min(0.25, yDec * Math.pow(1 + gDec, yr - 1));
      let yrGross = 0;
      for (let m = 1; m <= 12; m++) {
        const mGross = balance * (curYield / 12);
        yrGross += mGross;
        const mTaxRate = yrGross > 0 ? (calcAnnualTax(yrGross, state.accountType) / yrGross) : 0;
        const mNet = mGross * (1 - mTaxRate);
        balance += state.monthlyAdd;
        totalContributed += state.monthlyAdd;
        if (state.reinvest) balance += mNet;
      }
      const yrTax = calcAnnualTax(yrGross, state.accountType);
      const yrNet = Math.max(0, yrGross - yrTax);
      milestones.push({
        year: yr,
        contributed: Math.round(totalContributed),
        balance: Math.round(balance),
        annualNet: Math.round(yrNet),
        monthlyNet: Math.round(yrNet / 12)
      });
    }

    const targetRow = milestones[Math.min(milestones.length - 1, Math.max(0, state.years - 1))];

    setTxt('divHeroMonthly', fmtWon(year1MonthlyNet));
    setTxt('divHeroSub', `${etf ? etf.name : '직접 입력'} (추정 연 ${yPct.toFixed(1)}%) · 초기 투자 ${fmtMan(state.principal)} 기준`);
    setTxt('divKpiAnnualNet', fmtWon(year1Net));
    setTxt('divKpiTaxSaved', taxSaved1 > 0 ? `연 +${fmtWon(taxSaved1)} 절세` : '일반과세 15.4%');
    setTxt('divKpiShares', sharesNow > 0 ? `약 ${sharesNow.toLocaleString('ko-KR')}주 (현재가 ${etf.nowVal.toLocaleString('ko-KR')}원)` : '-');
    setTxt('divFutureBadge', `${state.years}년 후 예상 월배당: ${fmtWon(targetRow.monthlyNet)}`);

    // 연차별 마일스톤 표
    const msBody = document.getElementById('divMilestoneBody');
    if (msBody) {
      const pickYears = [1, 3, 5, 10, 15, 20].filter((y) => y <= Math.max(10, state.years) || y === state.years);
      if (!pickYears.includes(state.years)) pickYears.push(state.years);
      pickYears.sort((a, b) => a - b);
      msBody.innerHTML = pickYears.map((yr) => {
        const row = milestones[yr - 1];
        return `
          <tr ${yr === state.years ? 'style="background:#EFF6FF;"' : ''}>
            <td><strong>${yr}년차</strong></td>
            <td class="td-right num">${fmtMan(row.contributed)}</td>
            <td class="td-right num"><strong>${fmtMan(row.balance)}</strong></td>
            <td class="td-right num" style="color:var(--brand);font-weight:800;">${fmtWon(row.monthlyNet)}</td>
            <td class="td-right num" style="color:var(--accent-green);font-weight:700;">${fmtWon(row.annualNet)}</td>
          </tr>
        `;
      }).join('');
    }
  }

  function solveRequiredPrincipal(targetAnnualNet, yieldPct, accountType) {
    const yDec = Math.max(0.001, yieldPct / 100);
    // 이분 탐색으로 정확히 목표 세후 연배당을 만드는 원금 산출
    let lo = 0;
    let hi = 50000000000;
    for (let i = 0; i < 45; i++) {
      const mid = (lo + hi) / 2;
      const gross = mid * yDec;
      const net = gross - calcAnnualTax(gross, accountType);
      if (net < targetAnnualNet) lo = mid;
      else hi = mid;
    }
    return Math.ceil(hi / 10000) * 10000;
  }

  function renderTargetMode() {
    if (!state.data || !state.data.etfs) return;
    const targetAnnualNet = state.targetMonthlyNet * 12;
    setTxt('divTargetTitle', `세후 월배당 ${fmtWon(state.targetMonthlyNet)} (연 ${fmtMan(targetAnnualNet)}) 만들기`);

    const tbody = document.getElementById('divTargetBody');
    if (tbody) {
      tbody.innerHTML = state.data.etfs.map((e) => {
        const reqPrincipal = solveRequiredPrincipal(targetAnnualNet, e.estDividendYieldPct, state.accountType);
        const reqShares = e.nowVal > 0 ? Math.ceil(reqPrincipal / e.nowVal) : 0;
        return `
          <tr>
            <td>
              <strong>${esc(e.name)}</strong>
              <div style="font-size:0.75rem;color:var(--text-muted);">${esc(e.category)} · 순자산 ${Number(e.aumEok || 0).toLocaleString('ko-KR')}억</div>
            </td>
            <td class="td-right num">${e.nowVal.toLocaleString('ko-KR')}원</td>
            <td class="td-right num" style="font-weight:700;color:var(--brand);">연 ${e.estDividendYieldPct.toFixed(1)}%</td>
            <td class="td-right num" style="font-weight:800;">${fmtMan(reqPrincipal)}</td>
            <td class="td-right num">${reqShares.toLocaleString('ko-KR')}주</td>
          </tr>
        `;
      }).join('');
    }
  }

  function renderEtfCatalog() {
    if (!state.data || !state.data.etfs) return;
    const sel = document.getElementById('divEtfSelect');
    if (sel && sel.options.length === 0) {
      sel.innerHTML = state.data.etfs.map((e) =>
        `<option value="${esc(e.ticker)}">${esc(e.name)} (연 ${e.estDividendYieldPct.toFixed(1)}% · ${e.nowVal.toLocaleString('ko-KR')}원)</option>`
      ).join('');
      sel.value = state.selectedTicker;
    }

    const tbody = document.getElementById('divCatalogBody');
    if (tbody) {
      tbody.innerHTML = state.data.etfs.map((e) => {
        const r3 = Number(e.threeMonthReturnPct || 0);
        const rColor = r3 >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
        const isSel = e.ticker === state.selectedTicker;
        return `
          <tr ${isSel ? 'style="background:#EFF6FF;"' : ''} data-pick-etf="${esc(e.ticker)}" style="cursor:pointer;">
            <td>
              <strong>${esc(e.name)}</strong> <span class="pill pill-gray" style="font-size:0.7rem;">${esc(e.ticker)}</span>
              <div style="font-size:0.75rem;color:var(--text-muted);">${esc(e.category)} · ${esc(e.note)}</div>
            </td>
            <td class="td-right num">${e.nowVal.toLocaleString('ko-KR')}원</td>
            <td class="td-right num" style="color:var(--brand);font-weight:800;">연 ${e.estDividendYieldPct.toFixed(1)}%</td>
            <td class="td-right num" style="color:${rColor};font-weight:700;">${r3 >= 0 ? '+' : ''}${r3.toFixed(2)}%</td>
            <td class="td-right num">${Number(e.aumEok || 0).toLocaleString('ko-KR')}억</td>
            <td class="td-right"><a href="${esc(e.naverUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--brand);font-weight:700;">시세 ↗</a></td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('[data-pick-etf]').forEach((tr) => {
        tr.addEventListener('click', (ev) => {
          if (ev.target && ev.target.tagName === 'A') return;
          selectEtf(tr.getAttribute('data-pick-etf'));
        });
      });
    }
  }

  function selectEtf(ticker) {
    state.selectedTicker = ticker;
    const etf = getSelectedEtf();
    if (etf) {
      state.customYieldPct = etf.estDividendYieldPct;
      state.customGrowthPct = etf.estDividendGrowthPct;
      const sel = document.getElementById('divEtfSelect');
      if (sel) sel.value = ticker;
      const yi = document.getElementById('divYieldInput');
      if (yi) yi.value = state.customYieldPct.toFixed(1);
      const gi = document.getElementById('divGrowthInput');
      if (gi) gi.value = state.customGrowthPct.toFixed(1);
    }
    renderEtfCatalog();
    renderAll();
  }

  function renderAll() {
    if (state.mode === 'invest') renderInvestMode();
    else renderTargetMode();
  }

  function switchMode(mode) {
    state.mode = mode;
    document.querySelectorAll('[data-div-mode]').forEach((btn) => {
      const active = btn.getAttribute('data-div-mode') === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const p1 = document.getElementById('divPane_invest');
    const p2 = document.getElementById('divPane_target');
    if (p1) p1.style.display = mode === 'invest' ? '' : 'none';
    if (p2) p2.style.display = mode === 'target' ? '' : 'none';
    renderAll();
  }

  function bindEvents() {
    document.querySelectorAll('[data-div-mode]').forEach((btn) => {
      btn.addEventListener('click', () => switchMode(btn.getAttribute('data-div-mode')));
    });

    const etfSel = document.getElementById('divEtfSelect');
    if (etfSel) etfSel.addEventListener('change', () => selectEtf(etfSel.value));

    const bindWon = (id, key, maxV, rdId) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Math.min(maxV, parseWon(el.value));
        state[key] = v;
        if (rdId) setTxt(rdId, fmtMan(v));
        renderAll();
      });
      el.addEventListener('blur', () => {
        el.value = state[key].toLocaleString('ko-KR');
        renderAll();
      });
    };

    bindWon('divPrincipalInput', 'principal', 10000000000, 'divPrincipalReadout');
    bindWon('divMonthlyAddInput', 'monthlyAdd', 50000000);
    bindWon('divTargetInput', 'targetMonthlyNet', 50000000, 'divTargetReadout');

    document.querySelectorAll('[data-div-principal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.principal = Number(btn.getAttribute('data-div-principal'));
        const inp = document.getElementById('divPrincipalInput');
        if (inp) inp.value = state.principal.toLocaleString('ko-KR');
        setTxt('divPrincipalReadout', fmtMan(state.principal));
        renderAll();
      });
    });

    document.querySelectorAll('[data-div-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.targetMonthlyNet = Number(btn.getAttribute('data-div-target'));
        const inp = document.getElementById('divTargetInput');
        if (inp) inp.value = state.targetMonthlyNet.toLocaleString('ko-KR');
        setTxt('divTargetReadout', fmtMan(state.targetMonthlyNet));
        renderAll();
      });
    });

    const yi = document.getElementById('divYieldInput');
    if (yi) yi.addEventListener('input', () => { state.customYieldPct = Math.max(0.1, Math.min(25, parseFloat(yi.value) || 0.1)); renderAll(); });
    const gi = document.getElementById('divGrowthInput');
    if (gi) gi.addEventListener('input', () => { state.customGrowthPct = Math.max(0, Math.min(20, parseFloat(gi.value) || 0)); renderAll(); });

    const yrSlider = document.getElementById('divYearsSlider');
    if (yrSlider) {
      yrSlider.addEventListener('input', () => {
        state.years = Number(yrSlider.value);
        setTxt('divYearsValue', `${state.years}년`);
        renderAll();
      });
    }

    const accSel1 = document.getElementById('divAccountSelect');
    const accSel2 = document.getElementById('divTargetAccountSelect');
    [accSel1, accSel2].forEach((sel) => {
      if (!sel) return;
      sel.addEventListener('change', () => {
        state.accountType = sel.value;
        if (accSel1) accSel1.value = state.accountType;
        if (accSel2) accSel2.value = state.accountType;
        renderAll();
      });
    });

    const drip = document.getElementById('divReinvestToggle');
    if (drip) drip.addEventListener('change', () => { state.reinvest = drip.checked; renderAll(); });
  }

  async function init() {
    try {
      if (window.__PARKING_DIVIDENDS__) {
        state.data = window.__PARKING_DIVIDENDS__;
      } else {
        const res = await fetch('data/dividends.json');
        state.data = await res.json();
      }
    } catch (err) {
      console.error('월배당 ETF 데이터 로드 오류:', err);
      return;
    }

    if (state.data && state.data.meta && state.data.meta.updatedAt) {
      setTxt('divFreshnessText', `${state.data.meta.updatedAt.slice(0, 10)} 시세 연동`);
    }

    bindEvents();
    renderEtfCatalog();
    selectEtf(state.selectedTicker);
    const modeParam = new URLSearchParams(window.location.search).get('mode');
    switchMode(modeParam === 'target' ? 'target' : 'invest');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
