/**
 * 파킹맵(ParkingMap) 전세 vs 월세 손익분기점 · 부동산 복비(중개보수) · 주택 취득세 계산기
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    tab: 'rent', // 'rent' | 'broker' | 'acqtax'
    // Tab 1: 전세 vs 월세
    jeonseDeposit: 300000000,
    jeonseLoan: 200000000,
    loanRate: 4.0,
    oppRateGross: 3.0, // 파킹통장/예금 세전 기대수익률
    wolseDeposit: 50000000,
    wolseMonthly: 900000,
    // Tab 2: 중개보수(복비)
    brokerType: 'house_rent', // house_buy | house_rent | officetel_buy | officetel_rent | commercial
    brokerPrice: 300000000,
    brokerMonthly: 0,
    brokerVat: true,
    // Tab 3: 주택 취득세
    acqPrice: 700000000,
    acqHouseCount: '1', // '1' | '2_non' | '2_reg' | '3_non' | '3_reg'
    acqOver85: false,
    acqFirstHome: false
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

  function setTxt(id, txt) {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  }

  function renderRentTab() {
    const jDep = Math.max(0, state.jeonseDeposit);
    const jLoan = Math.min(jDep, Math.max(0, state.jeonseLoan));
    const myEquity = Math.max(0, jDep - jLoan);
    const oppNetRate = (Math.max(0, state.oppRateGross) / 100) * (1 - 0.154);
    const loanRateDec = Math.max(0, state.loanRate) / 100;

    // 전세 월 실질 주거비 = 전세대출 월이자 + 자기자본 기회비용(세후)
    const jLoanMonthlyInt = Math.round((jLoan * loanRateDec) / 12);
    const jOppMonthly = Math.round((myEquity * oppNetRate) / 12);
    const jTotalMonthly = jLoanMonthlyInt + jOppMonthly;

    // 월세 월 실질 주거비 = 월세 + 보증금 기회비용(자기자본 내) + 초과보증금 대출이자(자기자본 초과 시)
    const wDep = Math.max(0, state.wolseDeposit);
    const wEquityUsed = Math.min(myEquity, wDep);
    const wExtraLoan = Math.max(0, wDep - myEquity);
    const wDepMonthlyCost = Math.round((wEquityUsed * oppNetRate) / 12 + (wExtraLoan * loanRateDec) / 12);
    const wTotalMonthly = state.wolseMonthly + wDepMonthlyCost;

    const diffMonthly = jTotalMonthly - wTotalMonthly; // >0 월세 유리, <0 전세 유리
    const diff2Yr = Math.abs(diffMonthly) * 24;

    // 손익분기 월세 = 전세 월 실질비용 - 월세 보증금 기회비용
    const breakEvenWolse = Math.max(0, jTotalMonthly - wDepMonthlyCost);

    // 전월세 전환율(%)
    const depGap = jDep - wDep;
    const convRate = depGap > 0 ? ((state.wolseMonthly * 12) / depGap) * 100 : 0;

    const badge = document.getElementById('reRentBadge');
    const card = document.getElementById('reRentVerdictCard');
    if (diffMonthly < -10000) {
      setTxt('reRentTitle', `전세가 월 약 ${fmtWon(Math.abs(diffMonthly))} 더 유리합니다`);
      if (badge) { badge.textContent = '전세 유리'; badge.className = 'pill pill-blue'; }
      if (card) card.style.borderColor = '#2563EB';
    } else if (diffMonthly > 10000) {
      setTxt('reRentTitle', `월세가 월 약 ${fmtWon(Math.abs(diffMonthly))} 더 유리합니다`);
      if (badge) { badge.textContent = '월세 유리'; badge.className = 'pill pill-green'; }
      if (card) card.style.borderColor = '#10B981';
    } else {
      setTxt('reRentTitle', '전세와 월세의 실질 주거비가 거의 비슷합니다');
      if (badge) { badge.textContent = '손익 비슷'; badge.className = 'pill pill-amber'; }
      if (card) card.style.borderColor = '#F59E0B';
    }

    setTxt('reRentDesc', `2년 계약 기준 약 ${fmtWon(diff2Yr)} 차이가 발생합니다. 월세가 ${fmtWon(breakEvenWolse)} 이하라면 월세가, 초과라면 전세가 유리합니다.`);
    setTxt('reJeonseMonthly', fmtWon(jTotalMonthly));
    setTxt('reJeonseSub', `대출이자 ${fmtWon(jLoanMonthlyInt)} + 자기자본 기회비용 ${fmtWon(jOppMonthly)}`);
    setTxt('reWolseMonthly', fmtWon(wTotalMonthly));
    setTxt('reWolseSub', `월세 ${fmtWon(state.wolseMonthly)} + 보증금 기회비용 ${fmtWon(wDepMonthlyCost)}`);
    setTxt('reBreakEvenWolse', fmtWon(breakEvenWolse));
    setTxt('reConvRate', depGap > 0 ? `연 ${convRate.toFixed(2)}%` : '-');
    setTxt('re2YrDiff', fmtWon(diff2Yr));
  }

  /**
   * 2021.10 개정 현행 법정 부동산 중개보수 상한요율 계산
   */
  function calcBrokerage(type, price, monthlyRent) {
    let base = Math.max(0, price);
    let note = '거래금액 기준';
    if (type === 'house_rent' || type === 'officetel_rent' || (type === 'commercial' && monthlyRent > 0)) {
      if (monthlyRent > 0) {
        const calc100 = base + monthlyRent * 100;
        if (calc100 < 50000000) {
          base = base + monthlyRent * 70;
          note = '환산보증금(5천만 미만 ×70 적용)';
        } else {
          base = calc100;
          note = '환산보증금(보증금 + 월세×100)';
        }
      } else {
        note = '전세 보증금 기준';
      }
    }

    let ratePct = 0.4;
    let cap = null;
    if (type === 'house_buy') {
      if (base < 50000000) { ratePct = 0.6; cap = 250000; }
      else if (base < 200000000) { ratePct = 0.5; cap = 800000; }
      else if (base < 900000000) { ratePct = 0.4; }
      else if (base < 1200000000) { ratePct = 0.5; }
      else if (base < 1500000000) { ratePct = 0.6; }
      else { ratePct = 0.7; }
    } else if (type === 'house_rent') {
      if (base < 50000000) { ratePct = 0.5; cap = 200000; }
      else if (base < 100000000) { ratePct = 0.4; cap = 300000; }
      else if (base < 600000000) { ratePct = 0.3; }
      else if (base < 1200000000) { ratePct = 0.4; }
      else if (base < 1500000000) { ratePct = 0.5; }
      else { ratePct = 0.6; }
    } else if (type === 'officetel_buy') {
      ratePct = 0.5;
    } else if (type === 'officetel_rent') {
      ratePct = 0.4;
    } else {
      ratePct = 0.9;
    }

    let fee = Math.round(base * (ratePct / 100));
    if (cap !== null) fee = Math.min(cap, fee);
    return { base, ratePct, cap, fee, note };
  }

  function renderBrokerTab() {
    const r = calcBrokerage(state.brokerType, state.brokerPrice, state.brokerMonthly);
    const vat = state.brokerVat ? Math.round(r.fee * 0.1) : 0;
    const total = r.fee + vat;

    setTxt('brkTotalFee', fmtWon(total));
    setTxt('brkFeeOnly', fmtWon(r.fee));
    setTxt('brkVatOnly', fmtWon(vat));
    setTxt('brkRateLabel', `상한 ${r.ratePct.toFixed(1)}%${r.cap ? ` (한도 ${fmtMan(r.cap)})` : ''}`);
    setTxt('brkBaseAmount', `${fmtWon(r.base)} (${r.note})`);
  }

  /**
   * 현행 지방세법 주택 유상거래 취득세 계산
   */
  function renderAcqTaxTab() {
    const price = Math.max(0, state.acqPrice);
    const isOver85 = state.acqOver85;
    let acqRatePct = 1.0;
    let eduRatePct = 0.1;
    let agriRatePct = isOver85 ? 0.2 : 0.0;

    if (state.acqHouseCount === '1' || state.acqHouseCount === '2_non') {
      if (price <= 600000000) {
        acqRatePct = 1.0;
      } else if (price <= 900000000) {
        acqRatePct = Number((((price / 100000000) * (2 / 3) - 3)).toFixed(2));
      } else {
        acqRatePct = 3.0;
      }
      eduRatePct = Number((acqRatePct * 0.1).toFixed(3));
    } else if (state.acqHouseCount === '2_reg' || state.acqHouseCount === '3_non') {
      acqRatePct = 8.0;
      eduRatePct = 0.4;
      agriRatePct = isOver85 ? 1.0 : 0.6;
    } else {
      // 조정대상지역 3주택 이상
      acqRatePct = 12.0;
      eduRatePct = 0.4;
      agriRatePct = isOver85 ? 1.0 : 0.6;
    }

    let acqTax = Math.round(price * (acqRatePct / 100));
    let firstHomeDiscount = 0;
    if (state.acqFirstHome && state.acqHouseCount === '1' && price <= 1200000000) {
      firstHomeDiscount = Math.min(2000000, acqTax);
      acqTax = Math.max(0, acqTax - firstHomeDiscount);
    }

    const eduTax = Math.round(price * (eduRatePct / 100));
    const agriTax = Math.round(price * (agriRatePct / 100));
    const totalTax = acqTax + eduTax + agriTax;
    const totalRatePct = price > 0 ? (totalTax / price) * 100 : 0;

    setTxt('acqTotalTax', fmtWon(totalTax));
    setTxt('acqTotalRateBadge', `실효 세율 ${totalRatePct.toFixed(2)}%`);
    setTxt('acqBaseTax', `${fmtWon(acqTax)} (${acqRatePct.toFixed(2)}%)`);
    setTxt('acqEduTax', `${fmtWon(eduTax)} (${eduRatePct.toFixed(2)}%)`);
    setTxt('acqAgriTax', `${fmtWon(agriTax)} (${agriRatePct.toFixed(2)}%)`);
    setTxt('acqDiscountNote', firstHomeDiscount > 0 ? `생애최초 주택구입 감면 -${fmtWon(firstHomeDiscount)} 적용됨` : '일반 유상거래 기준 (생애최초 감면 미적용)');
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('[data-re-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-re-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    ['rent', 'broker', 'acqtax'].forEach((t) => {
      const p = document.getElementById(`rePane_${t}`);
      if (p) p.style.display = t === tab ? '' : 'none';
    });
    if (tab === 'rent') renderRentTab();
    else if (tab === 'broker') renderBrokerTab();
    else renderAcqTaxTab();
  }

  function syncInputs() {
    const pairs = [
      ['reJeonseInput', 'reJeonseReadout', state.jeonseDeposit],
      ['reLoanInput', 'reLoanReadout', state.jeonseLoan],
      ['reWolseDepInput', null, state.wolseDeposit],
      ['reWolseMonInput', null, state.wolseMonthly],
      ['brkPriceInput', 'brkPriceReadout', state.brokerPrice],
      ['brkMonthlyInput', null, state.brokerMonthly],
      ['acqPriceInput', 'acqPriceReadout', state.acqPrice]
    ];
    pairs.forEach(([inId, rdId, val]) => {
      const inp = document.getElementById(inId);
      if (inp) inp.value = val.toLocaleString('ko-KR');
      if (rdId) {
        const rd = document.getElementById(rdId);
        if (rd) rd.textContent = fmtMan(val);
      }
    });
  }

  function bindEvents() {
    document.querySelectorAll('[data-re-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-re-tab')));
    });

    const bindWon = (id, key, maxV, cb, rdId) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = Math.min(maxV, parseWon(el.value));
        state[key] = v;
        if (rdId) setTxt(rdId, fmtMan(v));
        cb();
      });
      el.addEventListener('blur', () => { syncInputs(); cb(); });
    };

    bindWon('reJeonseInput', 'jeonseDeposit', 5000000000, renderRentTab, 'reJeonseReadout');
    bindWon('reLoanInput', 'jeonseLoan', 3000000000, renderRentTab, 'reLoanReadout');
    bindWon('reWolseDepInput', 'wolseDeposit', 3000000000, renderRentTab);
    bindWon('reWolseMonInput', 'wolseMonthly', 30000000, renderRentTab);

    const lr = document.getElementById('reLoanRateInput');
    if (lr) lr.addEventListener('input', () => { state.loanRate = Math.max(0, Math.min(20, parseFloat(lr.value) || 0)); renderRentTab(); });
    const or = document.getElementById('reOppRateInput');
    if (or) or.addEventListener('input', () => { state.oppRateGross = Math.max(0, Math.min(15, parseFloat(or.value) || 0)); renderRentTab(); });

    // Tab 2
    bindWon('brkPriceInput', 'brokerPrice', 10000000000, renderBrokerTab, 'brkPriceReadout');
    bindWon('brkMonthlyInput', 'brokerMonthly', 50000000, renderBrokerTab);
    const bt = document.getElementById('brkTypeSelect');
    if (bt) bt.addEventListener('change', () => { state.brokerType = bt.value; renderBrokerTab(); });
    const bv = document.getElementById('brkVatToggle');
    if (bv) bv.addEventListener('change', () => { state.brokerVat = bv.checked; renderBrokerTab(); });

    // Tab 3
    bindWon('acqPriceInput', 'acqPrice', 10000000000, renderAcqTaxTab, 'acqPriceReadout');
    document.querySelectorAll('[data-acq-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.acqPrice = Number(btn.getAttribute('data-acq-set'));
        syncInputs();
        renderAcqTaxTab();
      });
    });
    const ah = document.getElementById('acqHouseSelect');
    if (ah) ah.addEventListener('change', () => { state.acqHouseCount = ah.value; renderAcqTaxTab(); });
    const ao = document.getElementById('acqOver85Toggle');
    if (ao) ao.addEventListener('change', () => { state.acqOver85 = ao.checked; renderAcqTaxTab(); });
    const af = document.getElementById('acqFirstHomeToggle');
    if (af) af.addEventListener('change', () => { state.acqFirstHome = af.checked; renderAcqTaxTab(); });
  }

  function init() {
    // 파킹맵 최신 벤치마크 예금금리가 번들에 있으면 기회비용 기본값으로 자동 반영
    if (window.__PARKING_DATA__ && window.__PARKING_DATA__.meta && window.__PARKING_DATA__.meta.benchmarkDeposit12mRate) {
      state.oppRateGross = Number(window.__PARKING_DATA__.meta.benchmarkDeposit12mRate) || 3.0;
      const or = document.getElementById('reOppRateInput');
      if (or) or.value = state.oppRateGross.toFixed(2);
    }
    bindEvents();
    syncInputs();
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    if (tabParam === 'broker' || tabParam === 'acqtax') switchTab(tabParam);
    else switchTab('rent');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
