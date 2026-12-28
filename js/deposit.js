/**
 * 파킹맵(ParkingMap) 정기예금 · 적금 이자 계산기 & 상품별 실수령 랭킹 컨트롤러
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    activeTab: 'deposit', // 'deposit' | 'saving'
    deposits: [],
    savings: [],
    parkingProducts: [],
    meta: null,
    // 정기예금 설정
    depAmount: 30000000,
    depTerm: 12,
    depRateMode: 'max',
    depCompound: 'simple',
    depTaxRate: 0.154,
    depCategory: 'all',
    // 적금 설정
    savMonthly: 500000,
    savTerm: 12,
    savRateMode: 'max',
    savCompound: 'simple',
    savTaxRate: 0.154,
    savCustomRate: 5.0
  };

  const dom = {};

  function cacheDom() {
    const ids = [
      'depFreshnessText', 'depMetaCount', 'tabDepositCount', 'tabSavingCount',
      'depositPane', 'savingPane',
      'depAmountInput', 'depAmountReadout', 'depAmountSlider', 'depCatChips',
      'depTopTitle', 'depTopNet', 'depVsParkingBadge', 'depTopRate', 'depTopBankName',
      'depTotalPayout', 'depMonthlyAvg', 'depTaxVal', 'depParkingRef',
      'depTableSub', 'depTableBody',
      'savMonthlyInput', 'savTotalPrincipalReadout', 'savMonthlySlider', 'savCustomRateInput',
      'savCustomTitle', 'savCustomNet', 'savTrapBadge', 'savRealYieldPct', 'savEquivDepSub',
      'savTotalPrincipal', 'savTotalPayout', 'savGrossVal', 'savTaxVal',
      'savTableSub', 'savTableBody'
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getBankInitials(bankName) {
    const clean = bankName.replace(/저축은행|은행/g, '').trim();
    return (clean || bankName).slice(0, 2);
  }

  function calcTermDeposit(principal, months, ratePct, compoundMode, taxRate) {
    const p = Math.max(0, Math.floor(principal || 0));
    const r = (Number(ratePct) || 0) / 100;
    const gross =
      compoundMode === 'monthly'
        ? p * (Math.pow(1 + r / 12, months) - 1)
        : p * r * (months / 12);
    const tax = Math.floor(gross * taxRate);
    const net = Math.max(0, Math.round(gross - tax));
    return {
      principal: p,
      gross: Math.round(gross),
      tax,
      net,
      totalPayout: p + net,
      monthlyAvg: Math.round(net / months)
    };
  }

  function calcInstallmentSaving(monthlyAmt, months, ratePct, compoundMode, taxRate, maxMonthlyLimit) {
    const rawMonthly = Math.max(0, Math.floor(monthlyAmt || 0));
    const effMonthly = maxMonthlyLimit != null ? Math.min(rawMonthly, maxMonthlyLimit) : rawMonthly;
    const limitApplied = maxMonthlyLimit != null && rawMonthly > maxMonthlyLimit;
    const totalPrincipal = effMonthly * months;
    const r = (Number(ratePct) || 0) / 100;

    let gross = 0;
    if (compoundMode === 'monthly') {
      for (let m = 1; m <= months; m++) {
        gross += effMonthly * (Math.pow(1 + r / 12, m) - 1);
      }
    } else {
      gross = effMonthly * (r / 12) * ((months * (months + 1)) / 2);
    }

    const tax = Math.floor(gross * taxRate);
    const net = Math.max(0, Math.round(gross - tax));
    const realYieldPct = totalPrincipal > 0 ? (net / totalPrincipal) * 100 : 0;
    // 동일 세후 수익을 동일 기간 단리 정기예금으로 얻을 때의 세전 환산 금리
    const equivDepositRate =
      totalPrincipal > 0 && 1 - taxRate > 0
        ? (net / (totalPrincipal * (1 - taxRate) * (months / 12))) * 100
        : 0;

    return {
      effMonthly,
      limitApplied,
      totalPrincipal,
      gross: Math.round(gross),
      tax,
      net,
      totalPayout: totalPrincipal + net,
      realYieldPct,
      equivDepositRate
    };
  }

  function renderDepositPane() {
    const termKey = String(state.depTerm);
    const filtered = state.deposits.filter(
      (d) => state.depCategory === 'all' || d.category === state.depCategory
    );

    const rows = filtered.map((d) => {
      const rateObj = d.rates[termKey] || d.rates['12'];
      const appliedRate = state.depRateMode === 'max' ? rateObj.max : rateObj.base;
      const calc = calcTermDeposit(state.depAmount, state.depTerm, appliedRate, state.depCompound, state.depTaxRate);
      return { product: d, rateObj, appliedRate, calc };
    });

    rows.sort((a, b) => b.calc.net - a.calc.net || b.appliedRate - a.appliedRate);

    // 파킹통장 최적 3분할 동일 기간 기준 비교
    const parkingOpt = E.optimizeSplit(state.parkingProducts, state.depAmount, {
      maxAccounts: 3,
      useMaxRate: state.depRateMode === 'max',
      taxRate: state.depTaxRate,
      applyCompound: true,
      allowedCategories: ['internet_bank', 'tier1_bank', 'savings_bank'],
      respectProtectionCap: true
    });
    const parkingTermNet = Math.round(parkingOpt.totalAnnualNet * (state.depTerm / 12));

    const top = rows[0];
    if (top) {
      dom.depTopTitle.textContent = `정기예금 1위 만기 세후 실수령 이자 (${state.depTerm}개월)`;
      dom.depTopNet.textContent = E.formatWon(top.calc.net);
      dom.depTopRate.textContent = `연 ${top.appliedRate.toFixed(2)}%`;
      dom.depTopBankName.textContent = `${top.product.bank} ${top.product.name}`;
      dom.depTotalPayout.textContent = E.formatWon(top.calc.totalPayout);
      dom.depMonthlyAvg.textContent = E.formatWon(top.calc.monthlyAvg);
      dom.depTaxVal.textContent = state.depTaxRate === 0 ? '0원 (비과세)' : E.formatWon(top.calc.tax);
      dom.depParkingRef.textContent = E.formatWon(parkingTermNet);

      const diff = top.calc.net - parkingTermNet;
      if (diff > 0) {
        dom.depVsParkingBadge.className = 'gain-badge';
        dom.depVsParkingBadge.textContent = `🔒 ${state.depTerm}개월 묶어두면 파킹통장 3분할보다 세후 +${E.formatWon(diff)} 더 받아요`;
      } else {
        dom.depVsParkingBadge.className = 'gain-badge neutral';
        dom.depVsParkingBadge.textContent = `💧 현재 조건에서는 언제든 뺄 수 있는 파킹통장이 세후 +${E.formatWon(Math.abs(diff))} 더 유리해요`;
      }
    }

    dom.depTableSub.textContent = `예치금 ${E.formatKoreanAmount(state.depAmount)} · ${state.depTerm}개월 · ${state.depCompound === 'monthly' ? '월복리' : '단리'} · 세율 ${(state.depTaxRate * 100).toFixed(1)}% 기준`;

    dom.depTableBody.innerHTML = rows
      .map((item, idx) => {
        const p = item.product;
        const c = item.calc;
        return `
          <tr onclick="window.open('${escapeHtml(p.officialUrl)}','_blank','noopener')">
            <td><span class="rank-num ${idx < 3 ? 'top3' : ''} num">${idx + 1}</span></td>
            <td>
              <div class="product-cell">
                <div class="bank-dot" style="width:32px;height:32px;border-radius:9px;font-size:0.75rem;background:${p.badgeColor || '#1B64DA'};">${escapeHtml(getBankInitials(p.bank))}</div>
                <div>
                  <div style="font-weight:800;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${escapeHtml(p.name)}</span>
                    ${p.scanMode === 'live' ? '<span class="badge badge-live">자동 수집</span>' : ''}
                  </div>
                  <div style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(p.bank)} · ${escapeHtml((p.conditions || [])[0] || '')}</div>
                </div>
              </div>
            </td>
            <td>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <span class="badge badge-protected">${escapeHtml(p.categoryLabel)}</span>
                ${p.noCondition ? '<span class="badge badge-nocond">조건없음</span>' : ''}
                ${p.compoundOption ? '<span class="badge badge-daily">월복리가능</span>' : ''}
              </div>
            </td>
            <td class="td-right num">
              <div class="rate-strong">최고 ${item.rateObj.max.toFixed(2)}%</div>
              <div class="rate-base">기본 ${item.rateObj.base.toFixed(2)}%</div>
            </td>
            <td class="td-right num">
              <div class="my-yield-main">${E.formatWon(c.net)}</div>
              <div class="my-yield-sub">월 환산 ${E.formatWon(c.monthlyAvg)}</div>
            </td>
            <td class="td-right num" style="font-weight:800;">${E.formatWon(c.totalPayout)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderSavingPane() {
    const termKey = String(state.savTerm);
    const totalRawPrincipal = state.savMonthly * state.savTerm;
    dom.savTotalPrincipalReadout.textContent = `총 납입원금 ${E.formatKoreanAmount(totalRawPrincipal)} (${state.savTerm}개월)`;

    // 1. 직접 금리 계산기 & 표면금리 함정
    const customCalc = calcInstallmentSaving(
      state.savMonthly,
      state.savTerm,
      state.savCustomRate,
      state.savCompound,
      state.savTaxRate,
      null
    );
    dom.savCustomTitle.textContent = `연 ${state.savCustomRate.toFixed(2)}% 적금 만기 세후 실수령 이자 (${state.savTerm}개월)`;
    dom.savCustomNet.textContent = E.formatWon(customCalc.net);
    dom.savRealYieldPct.textContent = `${customCalc.realYieldPct.toFixed(2)}%`;
    dom.savEquivDepSub.textContent = `정기예금 환산 약 연 ${customCalc.equivDepositRate.toFixed(2)}%`;
    dom.savTotalPrincipal.textContent = E.formatWon(customCalc.totalPrincipal);
    dom.savTotalPayout.textContent = E.formatWon(customCalc.totalPayout);
    dom.savGrossVal.textContent = E.formatWon(customCalc.gross);
    dom.savTaxVal.textContent = state.savTaxRate === 0 ? '0원 (비과세)' : E.formatWon(customCalc.tax);
    dom.savTrapBadge.textContent = `💡 표면 연 ${state.savCustomRate.toFixed(1)}% 적금 = 목돈 정기예금 연 ${customCalc.equivDepositRate.toFixed(2)}% 수준 체감 수익`;

    // 2. 적금 상품별 실제 만기 실수령 순위 (월 납입한도 반영!)
    const rows = state.savings.map((s) => {
      const rateObj = s.rates[termKey] || s.rates['12'];
      const appliedRate = state.savRateMode === 'max' ? rateObj.max : rateObj.base;
      const calc = calcInstallmentSaving(
        state.savMonthly,
        state.savTerm,
        appliedRate,
        state.savCompound,
        state.savTaxRate,
        s.maxMonthlyLimit
      );
      return { product: s, rateObj, appliedRate, calc };
    });

    rows.sort((a, b) => b.calc.net - a.calc.net || b.appliedRate - a.appliedRate);

    dom.savTableSub.textContent = `희망 월 납입액 ${E.formatKoreanAmount(state.savMonthly)} · ${state.savTerm}개월 기준 (월 한도 초과 상품은 한도까지만 실수령 계산)`;

    dom.savTableBody.innerHTML = rows
      .map((item, idx) => {
        const p = item.product;
        const c = item.calc;
        return `
          <tr onclick="window.open('${escapeHtml(p.officialUrl)}','_blank','noopener')">
            <td><span class="rank-num ${idx < 3 ? 'top3' : ''} num">${idx + 1}</span></td>
            <td>
              <div class="product-cell">
                <div class="bank-dot" style="width:32px;height:32px;border-radius:9px;font-size:0.75rem;background:${p.badgeColor || '#1B64DA'};">${escapeHtml(getBankInitials(p.bank))}</div>
                <div>
                  <div style="font-weight:800;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${escapeHtml(p.name)}</span>
                    ${p.scanMode === 'live' ? '<span class="badge badge-live">자동 수집</span>' : ''}
                    ${p.noCondition ? '<span class="badge badge-nocond">조건없음</span>' : ''}
                  </div>
                  <div style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(p.bank)} · ${escapeHtml((p.conditions || [])[0] || '')}</div>
                </div>
              </div>
            </td>
            <td class="td-right num">
              <div style="font-weight:700;">월 ${E.formatKoreanAmount(p.maxMonthlyLimit)}</div>
              ${c.limitApplied ? `<div style="font-size:0.72rem;color:var(--warn);font-weight:700;">한도 적용됨</div>` : '<div class="rate-base">전액 납입 가능</div>'}
            </td>
            <td class="td-right num">
              <div class="rate-strong">최고 ${item.rateObj.max.toFixed(2)}%</div>
              <div class="rate-base">기본 ${item.rateObj.base.toFixed(2)}%</div>
            </td>
            <td class="td-right num">
              <div class="my-yield-main">${E.formatWon(c.net)}</div>
              <div class="my-yield-sub">원금 ${E.formatKoreanAmount(c.totalPrincipal)}</div>
            </td>
            <td class="td-right num" style="font-weight:800;">${E.formatWon(c.totalPayout)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function syncUi() {
    document.querySelectorAll('[data-dep-tab]').forEach((btn) => {
      const active = btn.dataset.depTab === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    dom.depositPane.style.display = state.activeTab === 'deposit' ? 'block' : 'none';
    dom.savingPane.style.display = state.activeTab === 'saving' ? 'block' : 'none';

    dom.depAmountInput.value = state.depAmount.toLocaleString('ko-KR');
    dom.depAmountReadout.textContent = E.formatKoreanAmount(state.depAmount);
    dom.depAmountSlider.value = String(Math.min(300000000, Math.max(0, state.depAmount)));

    dom.savMonthlyInput.value = state.savMonthly.toLocaleString('ko-KR');
    dom.savMonthlySlider.value = String(Math.min(3000000, Math.max(100000, state.savMonthly)));
  }

  function renderAll() {
    syncUi();
    renderDepositPane();
    renderSavingPane();
  }

  function bindEvents() {
    document.querySelectorAll('[data-dep-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.depTab;
        renderAll();
      });
    });

    // 정기예금 컨트롤
    dom.depAmountInput.addEventListener('input', (e) => {
      const val = Math.min(1000000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
      state.depAmount = val;
      renderAll();
    });
    dom.depAmountSlider.addEventListener('input', (e) => {
      state.depAmount = parseInt(e.target.value, 10);
      renderAll();
    });
    document.querySelectorAll('[data-dep-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depAmount = parseInt(btn.dataset.depSet, 10);
        renderAll();
      });
    });
    document.querySelectorAll('[data-dep-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depAmount = Math.min(1000000000, state.depAmount + parseInt(btn.dataset.depAdd, 10));
        renderAll();
      });
    });
    document.querySelectorAll('[data-dep-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depTerm = Number(btn.dataset.depTerm);
        document.querySelectorAll('[data-dep-term]').forEach((b) => b.classList.toggle('active', b === btn));
        renderDepositPane();
      });
    });
    document.querySelectorAll('[data-dep-ratemode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depRateMode = btn.dataset.depRatemode;
        document.querySelectorAll('[data-dep-ratemode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderDepositPane();
      });
    });
    document.querySelectorAll('[data-dep-comp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depCompound = btn.dataset.depComp;
        document.querySelectorAll('[data-dep-comp]').forEach((b) => b.classList.toggle('active', b === btn));
        renderDepositPane();
      });
    });
    document.querySelectorAll('[data-dep-tax]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.depTaxRate = parseFloat(btn.dataset.depTax);
        document.querySelectorAll('[data-dep-tax]').forEach((b) => b.classList.toggle('active', b === btn));
        renderDepositPane();
      });
    });
    dom.depCatChips.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-dep-cat]');
      if (!chip) return;
      state.depCategory = chip.dataset.depCat;
      dom.depCatChips.querySelectorAll('[data-dep-cat]').forEach((c) => c.classList.toggle('active', c === chip));
      renderDepositPane();
    });

    // 적금 컨트롤
    dom.savMonthlyInput.addEventListener('input', (e) => {
      const val = Math.min(10000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
      state.savMonthly = val;
      renderAll();
    });
    dom.savMonthlySlider.addEventListener('input', (e) => {
      state.savMonthly = parseInt(e.target.value, 10);
      renderAll();
    });
    document.querySelectorAll('[data-sav-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.savMonthly = parseInt(btn.dataset.savSet, 10);
        renderAll();
      });
    });
    document.querySelectorAll('[data-sav-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.savTerm = Number(btn.dataset.savTerm);
        document.querySelectorAll('[data-sav-term]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSavingPane();
      });
    });
    document.querySelectorAll('[data-sav-ratemode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.savRateMode = btn.dataset.savRatemode;
        document.querySelectorAll('[data-sav-ratemode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSavingPane();
      });
    });
    document.querySelectorAll('[data-sav-comp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.savCompound = btn.dataset.savComp;
        document.querySelectorAll('[data-sav-comp]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSavingPane();
      });
    });
    document.querySelectorAll('[data-sav-tax]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.savTaxRate = parseFloat(btn.dataset.savTax);
        document.querySelectorAll('[data-sav-tax]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSavingPane();
      });
    });
    dom.savCustomRateInput.addEventListener('input', (e) => {
      state.savCustomRate = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
      renderSavingPane();
    });
  }

  async function loadAllData() {
    let depData = null;
    let parkData = null;
    if (window.location.protocol !== 'file:') {
      try {
        const [r1, r2] = await Promise.all([
          fetch('data/deposits.json', { cache: 'no-cache' }),
          fetch('data/products.json', { cache: 'no-cache' })
        ]);
        if (r1.ok) depData = await r1.json();
        if (r2.ok) parkData = await r2.json();
      } catch (_err) {}
    }
    if (!depData && window.__PARKING_DEPOSITS__) depData = window.__PARKING_DEPOSITS__;
    if (!parkData && window.__PARKING_DATA__) parkData = window.__PARKING_DATA__;
    return { depData, parkData };
  }

  async function init() {
    cacheDom();
    const qs = new URLSearchParams(window.location.search);
    if (qs.get('mode') === 'saving') state.activeTab = 'saving';

    const { depData, parkData } = await loadAllData();
    if (!depData) {
      dom.depFreshnessText.textContent = '데이터 로드 오류';
      return;
    }

    state.meta = depData.meta;
    state.deposits = depData.deposits || [];
    state.savings = depData.savings || [];
    state.parkingProducts = parkData ? parkData.products : [];

    const dateStr = (depData.meta.updatedAt || '').slice(0, 10).replace(/-/g, '.');
    dom.depFreshnessText.textContent = `${dateStr} 스캔 · 예금 ${state.deposits.length} · 적금 ${state.savings.length}`;
    dom.depMetaCount.textContent = `예금 ${state.deposits.length} · 적금 ${state.savings.length}`;
    dom.tabDepositCount.textContent = String(state.deposits.length);
    dom.tabSavingCount.textContent = String(state.savings.length);

    bindEvents();
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
