/**
 * 파킹맵(ParkingMap) 국내 상장 월배당 ETF 12종 + 미국 직투 배당주·ETF 10종 시뮬레이터
 * - 국내 12종: 네이버 금융 API 연동
 * - 미국 10종: Yahoo Finance v8 자동 수집 달러 현재가 + 최근 12개월 실제 배당률(TTM) + 자동 수집 원/달러 환율 연동
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    data: null,
    usdKrw: 1450,
    market: 'kr', // 'kr' | 'us'
    mode: 'invest', // 'invest' | 'target'
    selectedTicker: '458730',
    customYieldPct: 3.6,
    customGrowthPct: 7.0,
    principal: 100000000,
    monthlyAdd: 500000,
    years: 10,
    accountType: 'isa_normal', // general | isa_normal | isa_low | pension
    reinvest: true,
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

  function getActiveList() {
    if (!state.data) return [];
    return state.market === 'us' ? (state.data.usEtfs || []) : (state.data.etfs || []);
  }

  function getItemYieldPct(item) {
    if (!item) return 3.6;
    return state.market === 'us' ? Number(item.ttmYieldPct || 3.5) : Number(item.estDividendYieldPct || 3.6);
  }

  function getItemPriceKrw(item) {
    if (!item) return 0;
    return state.market === 'us' ? Math.round(Number(item.priceUsd || 0) * state.usdKrw) : Number(item.nowVal || 0);
  }

  function calcAnnualTax(annualGross, accountType, isUsMarket) {
    if (annualGross <= 0) return 0;
    if (isUsMarket) {
      // 미국 직투 배당: 미국 원천징수 15%
      return Math.floor(annualGross * 0.15);
    }
    if (accountType === 'pension') return 0;
    if (accountType === 'isa_normal') {
      return Math.floor(Math.max(0, annualGross - 2000000) * 0.099);
    }
    if (accountType === 'isa_low') {
      return Math.floor(Math.max(0, annualGross - 4000000) * 0.099);
    }
    return Math.floor(annualGross * 0.154);
  }

  function getSelectedItem() {
    const list = getActiveList();
    return list.find((e) => e.ticker === state.selectedTicker) || list[0] || null;
  }

  function renderInvestMode() {
    const isUs = state.market === 'us';
    const etf = getSelectedItem();
    const yPct = Math.max(0.1, state.customYieldPct);
    const gPct = Math.max(0, state.customGrowthPct);
    const yDec = yPct / 100;
    const gDec = gPct / 100;

    const year1Gross = Math.round(state.principal * yDec);
    const year1Tax = calcAnnualTax(year1Gross, state.accountType, isUs);
    const year1Net = Math.max(0, year1Gross - year1Tax);
    const year1MonthlyNet = Math.round(year1Net / 12);

    const genTax1 = calcAnnualTax(year1Gross, 'general', false);
    const taxSaved1 = Math.max(0, genTax1 - year1Tax);

    const unitPriceKrw = getItemPriceKrw(etf);
    const sharesNow = unitPriceKrw > 0 ? Math.floor(state.principal / unitPriceKrw) : 0;

    let balance = state.principal;
    let totalContributed = state.principal;
    const milestones = [];
    for (let yr = 1; yr <= Math.max(20, state.years); yr++) {
      const curYield = Math.min(0.25, yDec * Math.pow(1 + gDec, yr - 1));
      let yrGross = 0;
      for (let m = 1; m <= 12; m++) {
        const mGross = balance * (curYield / 12);
        yrGross += mGross;
        const mTaxRate = yrGross > 0 ? (calcAnnualTax(yrGross, state.accountType, isUs) / yrGross) : 0;
        const mNet = mGross * (1 - mTaxRate);
        balance += state.monthlyAdd;
        totalContributed += state.monthlyAdd;
        if (state.reinvest) balance += mNet;
      }
      const yrTax = calcAnnualTax(yrGross, state.accountType, isUs);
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
    const monthlyUsdStr = isUs ? ` (약 $${(year1MonthlyNet / state.usdKrw).toFixed(1)}/월)` : '';

    setTxt('divHeroMonthly', fmtWon(year1MonthlyNet) + monthlyUsdStr);
    setTxt('divHeroSub', `${etf ? etf.name : '직접 입력'} (연 ${yPct.toFixed(2)}%) · 초기 투자 ${fmtMan(state.principal)}${isUs ? ` (약 $${Math.round(state.principal / state.usdKrw).toLocaleString('ko-KR')})` : ''} 기준`);
    setTxt('divKpiAnnualNet', fmtWon(year1Net) + (isUs ? ` ($${Math.round(year1Net / state.usdKrw).toLocaleString('ko-KR')})` : ''));
    setTxt('divKpiTaxSaved', isUs
      ? '미국 원천징수 15%'
      : (taxSaved1 > 0 ? `연 +${fmtWon(taxSaved1)} 절세` : '일반과세 15.4%'));
    setTxt('divKpiShares', sharesNow > 0
      ? (isUs
        ? `약 ${sharesNow.toLocaleString('ko-KR')}주 ($${Number(etf.priceUsd).toFixed(2)})`
        : `약 ${sharesNow.toLocaleString('ko-KR')}주 (${etf.nowVal.toLocaleString('ko-KR')}원)`)
      : '-');
    setTxt('divFutureBadge', `${state.years}년 후 예상 월배당: ${fmtWon(targetRow.monthlyNet)}`);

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

  function solveRequiredPrincipal(targetAnnualNet, yieldPct, accountType, isUs) {
    const yDec = Math.max(0.001, yieldPct / 100);
    let lo = 0;
    let hi = 50000000000;
    for (let i = 0; i < 45; i++) {
      const mid = (lo + hi) / 2;
      const gross = mid * yDec;
      const net = gross - calcAnnualTax(gross, accountType, isUs);
      if (net < targetAnnualNet) lo = mid;
      else hi = mid;
    }
    return Math.ceil(hi / 10000) * 10000;
  }

  function renderTargetMode() {
    const isUs = state.market === 'us';
    const list = getActiveList();
    if (!list.length) return;
    const targetAnnualNet = state.targetMonthlyNet * 12;
    setTxt('divTargetTitle', `${isUs ? '🇺🇸 미국 직투(원천징수 15%)' : '🇰🇷 국내 상장 ETF'} — 세후 월배당 ${fmtWon(state.targetMonthlyNet)} 만들기`);

    const tbody = document.getElementById('divTargetBody');
    if (tbody) {
      tbody.innerHTML = list.map((e) => {
        const yPct = getItemYieldPct(e);
        const reqPrincipal = solveRequiredPrincipal(targetAnnualNet, yPct, state.accountType, isUs);
        const unitPriceKrw = getItemPriceKrw(e);
        const reqShares = unitPriceKrw > 0 ? Math.ceil(reqPrincipal / unitPriceKrw) : 0;
        const priceLabel = isUs ? `$${Number(e.priceUsd).toFixed(2)}` : `${e.nowVal.toLocaleString('ko-KR')}원`;
        const subMeta = isUs
          ? `${esc(e.category)} · 연 $${Number(e.ttmDivUsd || 0).toFixed(2)}/주`
          : `${esc(e.category)} · 순자산 ${Number(e.aumEok || 0).toLocaleString('ko-KR')}억`;
        const reqSub = isUs ? `<div style="font-size:0.74rem;color:var(--text-muted);">약 $${Math.round(reqPrincipal / state.usdKrw).toLocaleString('ko-KR')}</div>` : '';
        return `
          <tr>
            <td>
              <strong>${esc(e.name)}</strong>
              <div style="font-size:0.75rem;color:var(--text-muted);">${subMeta}</div>
            </td>
            <td class="td-right num">${priceLabel}</td>
            <td class="td-right num" style="font-weight:700;color:var(--brand);">연 ${yPct.toFixed(2)}%</td>
            <td class="td-right num" style="font-weight:800;">${fmtMan(reqPrincipal)}${reqSub}</td>
            <td class="td-right num">${reqShares.toLocaleString('ko-KR')}주</td>
          </tr>
        `;
      }).join('');
    }
  }

  function renderEtfCatalog() {
    const isUs = state.market === 'us';
    const list = getActiveList();
    if (!list.length) return;

    const sel = document.getElementById('divEtfSelect');
    if (sel) {
      sel.innerHTML = list.map((e) => {
        const yPct = getItemYieldPct(e);
        const pStr = isUs ? `$${Number(e.priceUsd).toFixed(2)}` : `${e.nowVal.toLocaleString('ko-KR')}원`;
        return `<option value="${esc(e.ticker)}">${esc(e.name)} (연 ${yPct.toFixed(2)}% · ${pStr})</option>`;
      }).join('');
      sel.value = state.selectedTicker;
    }

    setTxt('divCatalogHeading', isUs
      ? `미국 직투 인기 배당주 · ETF ${list.length}종 자동 수집 시세`
      : `국내 상장 인기 월배당 ETF ${list.length}종 자동 수집 시세`);
    setTxt('divCatalogDesc', isUs
      ? `행(종목)을 클릭하면 위 계산기에 즉시 반영됩니다. 달러 현재가와 최근 12개월 실제 배당률(TTM)이 Yahoo Finance API로 매일 2회 자동 갱신됩니다.`
      : `행(종목)을 클릭하면 위 계산기에 즉시 반영됩니다. 현재가·순자산·3개월 수익률은 파킹형 ETF 스캔 시 매일 2회 함께 갱신됩니다.`);

    const tbody = document.getElementById('divCatalogBody');
    if (tbody) {
      tbody.innerHTML = list.map((e) => {
        const isSel = e.ticker === state.selectedTicker;
        if (isUs) {
          return `
            <tr ${isSel ? 'style="background:#EFF6FF;"' : ''} data-pick-etf="${esc(e.ticker)}" style="cursor:pointer;">
              <td>
                <strong>${esc(e.name)}</strong> <span class="pill pill-blue" style="font-size:0.7rem;">${esc(e.payoutFreq || '배당')}</span>
                <div style="font-size:0.75rem;color:var(--text-muted);">${esc(e.fullName || e.category)} · ${esc(e.note)}</div>
              </td>
              <td class="td-right num">$${Number(e.priceUsd).toFixed(2)}</td>
              <td class="td-right num" style="color:var(--brand);font-weight:800;">연 ${Number(e.ttmYieldPct).toFixed(2)}%</td>
              <td class="td-right num">$${Number(e.ttmDivUsd || 0).toFixed(2)}/년</td>
              <td class="td-right num">${esc(e.ticker)}</td>
              <td class="td-right"><a href="${esc(e.yahooUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--brand);font-weight:700;">시세 ↗</a></td>
            </tr>
          `;
        }
        const r3 = Number(e.threeMonthReturnPct || 0);
        const rColor = r3 >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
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
    const etf = getSelectedItem();
    if (etf) {
      state.customYieldPct = getItemYieldPct(etf);
      state.customGrowthPct = Number(etf.estDividendGrowthPct || 0);
      const sel = document.getElementById('divEtfSelect');
      if (sel) sel.value = ticker;
      const yi = document.getElementById('divYieldInput');
      if (yi) yi.value = state.customYieldPct.toFixed(2);
      const gi = document.getElementById('divGrowthInput');
      if (gi) gi.value = state.customGrowthPct.toFixed(1);
    }
    renderEtfCatalog();
    renderAll();
  }

  function switchMarket(market) {
    state.market = market === 'us' ? 'us' : 'kr';
    const isUs = state.market === 'us';
    document.querySelectorAll('[data-div-market]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-div-market') === state.market);
    });
    const accWrap = document.getElementById('divAccountWrap');
    const usNotice = document.getElementById('divUsTaxNotice');
    const tAccSel = document.getElementById('divTargetAccountSelect');
    if (accWrap) accWrap.style.display = isUs ? 'none' : '';
    if (usNotice) usNotice.style.display = isUs ? '' : 'none';
    if (tAccSel) tAccSel.disabled = isUs;

    setTxt('divMarketFxBadge', isUs
      ? `적용 환율 1 USD = ${state.usdKrw.toLocaleString('ko-KR')}원 · 미국 원천징수 15%`
      : '원화(KRW) 기준 · ISA / 연금저축 절세 비교');

    const list = getActiveList();
    if (list.length > 0) {
      selectEtf(list[0].ticker);
    }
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
    document.querySelectorAll('[data-div-market]').forEach((btn) => {
      btn.addEventListener('click', () => switchMarket(btn.getAttribute('data-div-market')));
    });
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
      if (window.__PARKING_FX__ && window.__PARKING_FX__.currencies) {
        const usd = window.__PARKING_FX__.currencies.find((c) => c.code === 'USD');
        if (usd && usd.krwPerUnit > 0) state.usdKrw = Number(usd.krwPerUnit);
      }
    } catch (err) {
      console.error('월배당 ETF 데이터 로드 오류:', err);
      return;
    }

    if (state.data && state.data.meta && state.data.meta.updatedAt) {
      setTxt('divFreshnessText', `${state.data.meta.updatedAt.slice(0, 10)} 국내·미국 시세`);
    }

    bindEvents();
    const qs = new URLSearchParams(window.location.search);
    switchMarket(qs.get('market') === 'us' ? 'us' : 'kr');
    switchMode(qs.get('mode') === 'target' ? 'target' : 'invest');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
