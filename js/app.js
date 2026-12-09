/**
 * 파킹맵(ParkingMap) 프론트엔드 UI 컨트롤러
 * - HTTP 서버 환경에서는 data/products.json fetch 우선, file:// 환경에서는 window.__PARKING_DATA__ 자동 사용
 * - URL 쿼리스트링 상태 동기화 (공유 링크 지원)
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;
  const MAX_AMOUNT = 1000000000; // 10억 원
  const STACK_COLORS = ['#1B64DA', '#0CA678', '#F59F00', '#7950F2', '#E64980'];

  const state = {
    meta: null,
    products: [],
    amount: 30000000,
    maxAccounts: 3,
    useMaxRate: true,
    allowedCategories: new Set(['internet_bank', 'tier1_bank', 'savings_bank', 'cma']),
    respectProtectionCap: true,
    excludeSmallPromo: false,
    applyCompound: true,
    taxFree: false,
    // 갈아타기
    currentAccountKey: 'product:tossbank-account',
    customCurrentRate: 1.2,
    // 전체 비교표 필터
    dirCategory: 'all',
    dirOnlyNoCond: false,
    dirOnlyDaily: false,
    dirOnlyProtected: false,
    dirSearch: '',
    dirSort: 'my_yield'
  };

  const dom = {};

  function cacheDom() {
    const ids = [
      'freshnessText', 'metaProductCount', 'footerUpdatedAt', 'shareUrlBtn',
      'amountInput', 'amountKoreanReadout', 'amountSlider', 'resetAmountBtn',
      'maxAccountsLabel', 'categoryChips',
      'toggleProtection', 'toggleNoSmallPromo', 'toggleCompound', 'toggleTaxFree',
      'kpiMonthlyNet', 'kpiAnnualNet', 'kpiDailyNet', 'kpiAnnualTax', 'kpiCompoundBonus',
      'kpiEffectiveRate', 'kpiRateSub', 'gainVsSingleBadge',
      'lifeCoffee', 'lifeChicken', 'lifeOtt',
      'alertsStack', 'stackedBar', 'allocationList', 'allocCountSummary',
      'protectionCard', 'protectionGrid',
      'currentAccountSelect', 'customRateWrap', 'customRateInput',
      'switchCallout', 'switchCalloutLabel', 'switchCalloutVal', 'switchBars',
      'dirCatTabs', 'dirOnlyNoCond', 'dirOnlyDaily', 'dirOnlyProtected',
      'dirSearch', 'dirSort', 'rateTableBody', 'dirAmountBanner',
      'detailModal', 'modalCloseBtn', 'modalBank', 'modalTitle', 'modalBody',
      'toastEl'
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  function showToast(msg) {
    dom.toastEl.textContent = msg;
    dom.toastEl.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => dom.toastEl.classList.remove('show'), 2200);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getBankInitials(bankName) {
    const clean = bankName.replace(/저축은행|은행|증권|투자/g, '').trim();
    return (clean || bankName).slice(0, 2);
  }

  function getTaxRate() {
    return state.taxFree ? 0 : (state.meta ? state.meta.taxRateStandard : 0.154);
  }

  function getProtectionLimit() {
    return state.meta ? state.meta.depositProtectionLimit : E.DEFAULT_PROTECTION_LIMIT;
  }

  function parseQueryParams() {
    const qs = new URLSearchParams(window.location.search);
    const amt = parseInt(qs.get('amount'), 10);
    if (!Number.isNaN(amt) && amt >= 0 && amt <= MAX_AMOUNT) state.amount = amt;

    const k = parseInt(qs.get('k'), 10);
    if (!Number.isNaN(k) && k >= 1 && k <= 5) state.maxAccounts = k;

    if (qs.get('mode') === 'base') state.useMaxRate = false;
    if (qs.get('tax') === 'free') state.taxFree = true;
    if (qs.get('prot') === '0') state.respectProtectionCap = false;
    if (qs.get('nosmall') === '1') state.excludeSmallPromo = true;

    const cats = qs.get('cats');
    if (cats) {
      const valid = cats.split(',').filter((c) => ['internet_bank', 'tier1_bank', 'savings_bank', 'cma'].includes(c));
      if (valid.length > 0) state.allowedCategories = new Set(valid);
    }
  }

  function buildShareUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('amount', String(state.amount));
    url.searchParams.set('k', String(state.maxAccounts));
    url.searchParams.set('mode', state.useMaxRate ? 'max' : 'base');
    url.searchParams.set('tax', state.taxFree ? 'free' : 'std');
    url.searchParams.set('prot', state.respectProtectionCap ? '1' : '0');
    url.searchParams.set('nosmall', state.excludeSmallPromo ? '1' : '0');
    url.searchParams.set('cats', Array.from(state.allowedCategories).join(','));
    return url.toString();
  }

  function syncControlsFromState() {
    dom.amountInput.value = state.amount.toLocaleString('ko-KR');
    dom.amountKoreanReadout.textContent = E.formatKoreanAmount(state.amount);
    dom.amountSlider.value = String(Math.min(300000000, Math.max(0, state.amount)));

    document.querySelectorAll('[data-max-accounts]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.maxAccounts) === state.maxAccounts);
    });
    dom.maxAccountsLabel.textContent = `최대 ${state.maxAccounts}개`;

    document.querySelectorAll('[data-rate-mode]').forEach((btn) => {
      const isMax = btn.dataset.rateMode === 'max';
      btn.classList.toggle('active', isMax === state.useMaxRate);
    });

    dom.categoryChips.querySelectorAll('[data-cat]').forEach((chip) => {
      chip.classList.toggle('active', state.allowedCategories.has(chip.dataset.cat));
    });

    dom.toggleProtection.checked = state.respectProtectionCap;
    dom.toggleNoSmallPromo.checked = state.excludeSmallPromo;
    dom.toggleCompound.checked = state.applyCompound;
    dom.toggleTaxFree.checked = state.taxFree;
  }

  function renderAll() {
    const taxRate = getTaxRate();
    const protectionLimit = getProtectionLimit();

    const optResult = E.optimizeSplit(state.products, state.amount, {
      maxAccounts: state.maxAccounts,
      useMaxRate: state.useMaxRate,
      taxRate,
      applyCompound: state.applyCompound,
      allowedCategories: Array.from(state.allowedCategories),
      respectProtectionCap: state.respectProtectionCap,
      protectionLimit,
      excludeSmallPromo: state.excludeSmallPromo
    });

    renderKpi(optResult);
    renderAlerts(optResult, protectionLimit);
    renderAllocations(optResult);
    renderProtectionSummary(optResult, protectionLimit);
    renderSwitchCalculator(optResult, taxRate);
    renderDirectoryTable(taxRate);
  }

  function renderKpi(res) {
    dom.kpiMonthlyNet.innerHTML = `${E.formatWon(res.totalMonthlyNet)} <span>/ 월</span>`;
    dom.kpiAnnualNet.textContent = E.formatWon(res.totalAnnualNet);
    dom.kpiDailyNet.textContent = E.formatWon(res.totalDailyNet);
    dom.kpiAnnualTax.textContent = state.taxFree ? '0원 (비과세)' : E.formatWon(res.totalAnnualTax);

    const compoundTotal = res.allocations.reduce((sum, a) => sum + (a.result.compoundBonusNet || 0), 0);
    dom.kpiCompoundBonus.textContent = state.applyCompound ? `+${E.formatWon(compoundTotal)}` : '미적용';

    dom.kpiEffectiveRate.textContent = `${res.effectiveRate.toFixed(2)}%`;
    dom.kpiRateSub.textContent = state.applyCompound
      ? `복리 환산 연 ${(res.effectiveRateCompound || res.effectiveRate).toFixed(2)}%`
      : '세전 단리 가중평균';

    if (res.allocations.length > 1 && res.gainVsSingleAnnual > 0) {
      dom.gainVsSingleBadge.className = 'gain-badge';
      dom.gainVsSingleBadge.textContent = `🔥 1개 통장에 몰아넣을 때보다 연 +${E.formatWon(res.gainVsSingleAnnual)} 더 벌어요`;
    } else if (res.allocations.length === 1) {
      dom.gainVsSingleBadge.className = 'gain-badge neutral';
      dom.gainVsSingleBadge.textContent = `현재 조건에서는 1개 통장 집중이 가장 효율적이에요`;
    } else {
      dom.gainVsSingleBadge.className = 'gain-badge neutral';
      dom.gainVsSingleBadge.textContent = '금액과 금융권을 선택하면 최적 조합이 계산됩니다';
    }

    const life = E.getLifestyleEquivalents(res.totalAnnualNet, res.totalMonthlyNet);
    dom.lifeCoffee.textContent = `월 ${life.monthlyCoffee}잔`;
    dom.lifeChicken.textContent = `연 ${life.annualChicken}마리`;
    dom.lifeOtt.textContent = `연 ${life.annualOttMonths}개월`;
  }

  function renderAlerts(res, protectionLimit) {
    const banners = [];
    if (res.unallocated > 0) {
      banners.push({
        type: 'danger',
        text: `예금자보호 1억 원 분산 또는 통장 한도 제한으로 ${E.formatKoreanAmount(res.unallocated)}이 미배정되었습니다. '최대 쪼갤 통장 수'를 늘리거나 한도 옵션을 조정해 보세요.`
      });
    }
    if (res.comprehensiveTaxWarning) {
      banners.push({
        type: 'warn',
        text: `연 세전 이자가 ${E.formatWon(res.totalAnnualGross)}으로 금융소득종합과세 기준(연 2,000만 원)을 초과합니다. ISA·비과세 상품 분산이나 가족 증여 한도 활용을 함께 검토하세요.`
      });
    }
    const overLimitInsts = res.institutionExposure.filter((inst) => inst.exceedsLimit);
    if (overLimitInsts.length > 0) {
      const names = overLimitInsts.map((i) => i.bank).join(', ');
      banners.push({
        type: 'warn',
        text: `${names}의 원금+예상 이자 합산액이 예금자보호 한도(${E.formatKoreanAmount(protectionLimit)})를 소폭 초과합니다. 안전을 위해 원금을 9,700만 원 이하로 조절하는 것을 권장합니다.`
      });
    }
    if (res.cmaIncluded) {
      banners.push({
        type: 'info',
        text: `추천 조합에 증권사 CMA가 포함되어 있습니다. CMA는 예금자보호 미적용 상품(단, 국공채 RP·초대형 IB 발행어음 운용)이므로 원금보장만 원하시면 좌측에서 '증권사 CMA'를 해제하세요.`
      });
    }

    dom.alertsStack.innerHTML = banners
      .map((b) => `<div class="alert-banner ${b.type}"><span>${escapeHtml(b.text)}</span></div>`)
      .join('');
  }

  function renderAllocations(res) {
    if (res.allocations.length === 0) {
      dom.allocCountSummary.textContent = '조건에 맞는 상품이 없습니다. 금융권 필터를 1개 이상 선택해 주세요.';
      dom.stackedBar.innerHTML = '';
      dom.allocationList.innerHTML = '';
      return;
    }

    dom.allocCountSummary.textContent = `총 ${E.formatKoreanAmount(res.totalAllocated)}을 ${res.allocations.length}개 계좌로 최적 배분 (${state.useMaxRate ? '우대금리 포함' : '조건 없는 기본금리'})`;

    dom.stackedBar.innerHTML = res.allocations
      .map((item, idx) => {
        const pct = res.totalAllocated > 0 ? (item.amount / res.totalAllocated) * 100 : 0;
        const color = STACK_COLORS[idx % STACK_COLORS.length];
        return `<div class="stacked-seg" style="width:${pct.toFixed(2)}%;background:${color};" title="${escapeHtml(item.product.bank)} ${escapeHtml(item.product.name)}: ${pct.toFixed(1)}%"></div>`;
      })
      .join('');

    dom.allocationList.innerHTML = res.allocations
      .map((item, idx) => {
        const p = item.product;
        const r = item.result;
        const pct = res.totalAllocated > 0 ? ((item.amount / res.totalAllocated) * 100).toFixed(1) : '0.0';
        const color = STACK_COLORS[idx % STACK_COLORS.length];

        const tierChips = r.tierBreakdown
          .map(
            (tb) =>
              `<span class="tier-chip num">${E.formatKoreanAmount(tb.amount)} × 연 ${tb.rate.toFixed(2)}%</span>`
          )
          .join('');

        return `
          <article class="alloc-item">
            <div class="alloc-row-top">
              <div class="alloc-bank-info">
                <div class="bank-dot" style="background:${p.badgeColor || color};">${escapeHtml(getBankInitials(p.bank))}</div>
                <div>
                  <div class="alloc-name">
                    <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${color};"></span>
                    <span>${escapeHtml(p.bank)} ${escapeHtml(p.name)}</span>
                    ${p.depositProtected ? '<span class="badge badge-protected">예금자보호</span>' : '<span class="badge badge-cma">CMA</span>'}
                    ${p.dailyCompound ? '<span class="badge badge-daily">일복리</span>' : ''}
                  </div>
                  <div class="alloc-bank-sub num">
                    비중 ${pct}% · 실효 세전 연 ${r.effectiveRate.toFixed(2)}% · ${escapeHtml(p.payoutLabel)}
                  </div>
                </div>
              </div>
              <div class="alloc-amount-col">
                <div class="alloc-deposit num">${E.formatKoreanAmount(item.amount)}</div>
                <div class="alloc-yield num">세후 월 ${E.formatWon(r.monthlyNet)} (연 ${E.formatWon(r.annualNet)})</div>
              </div>
            </div>
            <div class="alloc-tier-pills">
              <div style="display:flex;flex-wrap:wrap;gap:6px;">${tierChips}</div>
              <div class="alloc-actions">
                <button type="button" class="text-btn" data-open-modal="${escapeHtml(p.id)}">조건·구간표</button>
                <a class="text-btn" href="${escapeHtml(p.officialUrl)}" target="_blank" rel="noopener noreferrer">공식 페이지 ↗</a>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderProtectionSummary(res, protectionLimit) {
    if (!res.institutionExposure || res.institutionExposure.length === 0) {
      dom.protectionCard.style.display = 'none';
      return;
    }
    dom.protectionCard.style.display = '';

    dom.protectionGrid.innerHTML = res.institutionExposure
      .map((inst) => {
        const barClass = !inst.depositProtected ? 'cma' : inst.exceedsLimit || inst.nearLimit ? 'warn' : '';
        const statusText = !inst.depositProtected
          ? '예금자보호 미적용 (증권사 운용)'
          : inst.exceedsLimit
            ? `원리금 합산 ${E.formatKoreanAmount(inst.totalWithInterest)} (1억 초과 주의)`
            : `원리금 합산 ${E.formatKoreanAmount(inst.totalWithInterest)} / 1억 안전`;

        return `
          <div class="prot-item">
            <div class="prot-head">
              <span>${escapeHtml(inst.bank)}</span>
              <span class="num">${E.formatKoreanAmount(inst.totalPrincipal)}</span>
            </div>
            <div class="prot-bar">
              <div class="prot-bar-fill ${barClass}" style="width:${inst.depositProtected ? inst.ratioPct.toFixed(1) : 100}%;"></div>
            </div>
            <div class="prot-foot num">${escapeHtml(statusText)}</div>
          </div>
        `;
      })
      .join('');
  }

  function renderSwitchCalculator(optResult, taxRate) {
    let currentAnnualNet = 0;
    let currentLabel = '';

    if (state.currentAccountKey === 'custom') {
      const flatRes = E.calculateFlatRateYield(state.customCurrentRate, state.amount, {
        taxRate,
        applyCompound: state.applyCompound
      });
      currentAnnualNet = flatRes.annualNet;
      currentLabel = `내 현재 통장 (연 ${state.customCurrentRate.toFixed(2)}%)`;
    } else if (state.currentAccountKey.startsWith('flat:')) {
      const rate = parseFloat(state.currentAccountKey.split(':')[1]);
      const flatRes = E.calculateFlatRateYield(rate, state.amount, {
        taxRate,
        applyCompound: state.applyCompound
      });
      currentAnnualNet = flatRes.annualNet;
      currentLabel = `시중은행 일반 입출금 (연 ${rate.toFixed(1)}%)`;
    } else if (state.currentAccountKey.startsWith('product:')) {
      const pid = state.currentAccountKey.split(':')[1];
      const prod = state.products.find((p) => p.id === pid);
      if (prod) {
        const prodRes = E.calculateAccountYield(prod, state.amount, {
          useMaxRate: state.useMaxRate,
          taxRate,
          applyCompound: state.applyCompound
        });
        currentAnnualNet = prodRes.annualNet;
        currentLabel = `${prod.bank} ${prod.name}`;
      }
    }

    const singleNet = optResult.singleBest ? optResult.singleBest.totalAnnualNet : 0;
    const singleName =
      optResult.singleBest && optResult.singleBest.allocations[0]
        ? `${optResult.singleBest.allocations[0].product.bank} ${optResult.singleBest.allocations[0].product.name}`
        : '최적 1개 상품';
    const splitNet = optResult.totalAnnualNet;
    const diff = splitNet - currentAnnualNet;

    if (diff > 0) {
      dom.switchCallout.className = 'switch-callout';
      dom.switchCalloutLabel.textContent = '그대로 두면 1년간 놓치는 세후 이자';
      dom.switchCalloutVal.textContent = `+${E.formatWon(diff)} / 년`;
    } else {
      dom.switchCallout.className = 'switch-callout good';
      dom.switchCalloutLabel.textContent = '이미 최고 수준의 이자를 받고 있어요!';
      dom.switchCalloutVal.textContent = `${E.formatWon(currentAnnualNet)} / 년`;
    }

    const maxVal = Math.max(currentAnnualNet, singleNet, splitNet, 1);
    const rows = [
      { cls: 'current', label: `현재: ${currentLabel}`, val: currentAnnualNet },
      { cls: 'single', label: `단일 최적 1개: ${singleName}`, val: singleNet },
      { cls: 'split', label: `파킹맵 최적 ${optResult.allocations.length}개 쪼개기`, val: splitNet }
    ];

    dom.switchBars.innerHTML = rows
      .map((row) => {
        const rawPct = (row.val / maxVal) * 100;
        const w = row.val > 0 ? Math.max(4, rawPct) : 0;
        const showInside = w >= 24;
        return `
          <div>
            <div class="bar-row-head">
              <span>${escapeHtml(row.label)}</span>
              <span class="num">연 ${E.formatWon(row.val)} (월 ${E.formatWon(row.val / 12)})</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill ${row.cls} num" style="width:${w.toFixed(1)}%;">
                ${showInside ? E.formatWon(row.val) : ''}
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderDirectoryTable(taxRate) {
    dom.dirAmountBanner.textContent = `현재 입력 금액(${E.formatKoreanAmount(state.amount)}) 기준 세후 실수령 이자를 실시간 계산했습니다. 상품을 클릭하면 구간별 상세 금리와 우대조건을 볼 수 있어요.`;

    const q = state.dirSearch.trim().toLowerCase();
    const rows = state.products
      .filter((p) => {
        if (state.dirCategory !== 'all' && p.category !== state.dirCategory) return false;
        if (state.dirOnlyNoCond && !p.noConditionBase) return false;
        if (state.dirOnlyDaily && !p.dailyCompound) return false;
        if (state.dirOnlyProtected && !p.depositProtected) return false;
        if (q && !(p.bank.toLowerCase().includes(q) || p.name.toLowerCase().includes(q) || p.tags.join(' ').toLowerCase().includes(q))) {
          return false;
        }
        return true;
      })
      .map((p) => {
        const yieldRes = E.calculateAccountYield(p, state.amount, {
          useMaxRate: state.useMaxRate,
          taxRate,
          applyCompound: state.applyCompound
        });
        return {
          product: p,
          yieldRes,
          maxRate: E.getHeadlineMaxRate(p, true),
          baseRate: E.getHeadlineMaxRate(p, false)
        };
      });

    rows.sort((a, b) => {
      if (state.dirSort === 'max_rate') return b.maxRate - a.maxRate || b.yieldRes.annualNet - a.yieldRes.annualNet;
      if (state.dirSort === 'base_rate') return b.baseRate - a.baseRate || b.yieldRes.annualNet - a.yieldRes.annualNet;
      return b.yieldRes.annualNet - a.yieldRes.annualNet || b.maxRate - a.maxRate;
    });

    if (rows.length === 0) {
      dom.rateTableBody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--text-muted);">검색 조건에 일치하는 상품이 없습니다.</td></tr>`;
      return;
    }

    dom.rateTableBody.innerHTML = rows
      .map((item, idx) => {
        const p = item.product;
        const y = item.yieldRes;
        return `
          <tr data-open-modal="${escapeHtml(p.id)}">
            <td><span class="rank-num ${idx < 3 ? 'top3' : ''} num">${idx + 1}</span></td>
            <td>
              <div class="product-cell">
                <div class="bank-dot" style="width:32px;height:32px;border-radius:9px;font-size:0.75rem;background:${p.badgeColor || '#1B64DA'};">${escapeHtml(getBankInitials(p.bank))}</div>
                <div>
                  <div style="font-weight:800;">${escapeHtml(p.name)}</div>
                  <div style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(p.bank)} · ${escapeHtml(p.payoutLabel)}</div>
                </div>
              </div>
            </td>
            <td>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                <span class="badge ${p.depositProtected ? 'badge-protected' : 'badge-cma'}">${escapeHtml(p.categoryLabel)}</span>
                ${p.noConditionBase ? '<span class="badge badge-nocond">조건없음</span>' : ''}
                ${p.dailyCompound ? '<span class="badge badge-daily">일복리</span>' : ''}
              </div>
            </td>
            <td class="td-right num">
              <div class="rate-strong">최고 ${item.maxRate.toFixed(2)}%</div>
              <div class="rate-base">기본 ${item.baseRate.toFixed(2)}%</div>
            </td>
            <td class="td-right num">
              <div style="font-weight:700;">연 ${y.effectiveRate.toFixed(2)}%</div>
              ${y.overflowAmount > 0 ? `<div style="font-size:0.72rem;color:var(--warn);">한도초과 ${E.formatKoreanAmount(y.overflowAmount)}</div>` : ''}
            </td>
            <td class="td-right num">
              <div class="my-yield-main">${E.formatWon(y.monthlyNet)}</div>
              <div class="my-yield-sub">하루 ${E.formatWon(y.dailyNet)}</div>
            </td>
            <td class="td-right num" style="font-weight:800;">${E.formatWon(y.annualNet)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function openProductModal(productId) {
    const p = state.products.find((x) => x.id === productId);
    if (!p) return;

    const taxRate = getTaxRate();
    const resMax = E.calculateAccountYield(p, state.amount, { useMaxRate: true, taxRate, applyCompound: state.applyCompound });
    const resBase = E.calculateAccountYield(p, state.amount, { useMaxRate: false, taxRate, applyCompound: state.applyCompound });

    dom.modalBank.textContent = `${p.bank} · ${p.categoryLabel} · ${p.depositProtected ? '예금자보호 1억 원 적용' : '예금자보호 미적용(CMA)'}`;
    dom.modalTitle.textContent = p.name;

    const maxRows = p.maxTiers
      .map((t, i) => {
        const baseT = p.baseTiers[i] || p.baseTiers[p.baseTiers.length - 1];
        return `
          <tr>
            <td>${escapeHtml(E.formatTierRange(t))}</td>
            <td class="num" style="font-weight:700;">연 ${baseT ? baseT.rate.toFixed(2) : '-'}%</td>
            <td class="num" style="font-weight:800;color:var(--brand);">연 ${t.rate.toFixed(2)}%</td>
          </tr>
        `;
      })
      .join('');

    const condList = (p.conditions || []).map((c) => `<li>${escapeHtml(c)}</li>`).join('');

    dom.modalBody.innerHTML = `
      <div class="modal-sim-box">
        <div style="font-size:0.8rem;font-weight:700;color:var(--brand);margin-bottom:6px;">
          내 입력 금액(${E.formatKoreanAmount(state.amount)}) 전액 예치 시 예상 실수령
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-size:0.75rem;color:var(--text-secondary);">우대금리 충족 시 (실효 연 ${resMax.effectiveRate.toFixed(2)}%)</div>
            <div class="num" style="font-size:1.15rem;font-weight:900;color:var(--text-primary);">월 ${E.formatWon(resMax.monthlyNet)} · 연 ${E.formatWon(resMax.annualNet)}</div>
          </div>
          <div>
            <div style="font-size:0.75rem;color:var(--text-secondary);">기본금리만 적용 시 (실효 연 ${resBase.effectiveRate.toFixed(2)}%)</div>
            <div class="num" style="font-size:1.02rem;font-weight:800;color:var(--text-secondary);">월 ${E.formatWon(resBase.monthlyNet)} · 연 ${E.formatWon(resBase.annualNet)}</div>
          </div>
        </div>
      </div>

      <h4 style="margin:0 0 6px;font-size:0.92rem;">구간별 적용 금리표 (세전 연 %)</h4>
      <table class="modal-tier-table">
        <thead>
          <tr><th>잔액 구간</th><th>기본금리</th><th>최고금리</th></tr>
        </thead>
        <tbody>${maxRows}</tbody>
      </table>

      <h4 style="margin:0 0 8px;font-size:0.92rem;">우대조건 및 상품 특징</h4>
      <ul class="modal-conditions">${condList}</ul>

      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding-top:10px;border-top:1px solid var(--border);">
        <span style="font-size:0.78rem;color:var(--text-muted);">이자 지급: ${escapeHtml(p.payoutLabel)}</span>
        <a href="${escapeHtml(p.officialUrl)}" target="_blank" rel="noopener noreferrer" class="btn-primary">금융사 공식 페이지에서 확인 ↗</a>
      </div>
    `;

    dom.detailModal.classList.add('open');
  }

  function closeModal() {
    dom.detailModal.classList.remove('open');
  }

  function bindEvents() {
    // 금액 직접 입력
    dom.amountInput.addEventListener('input', (e) => {
      const digits = e.target.value.replace(/[^0-9]/g, '');
      const val = Math.min(MAX_AMOUNT, parseInt(digits || '0', 10));
      state.amount = val;
      e.target.value = val.toLocaleString('ko-KR');
      dom.amountKoreanReadout.textContent = E.formatKoreanAmount(val);
      dom.amountSlider.value = String(Math.min(300000000, Math.max(0, val)));
      renderAll();
    });

    // 슬라이더
    dom.amountSlider.addEventListener('input', (e) => {
      state.amount = parseInt(e.target.value, 10);
      dom.amountInput.value = state.amount.toLocaleString('ko-KR');
      dom.amountKoreanReadout.textContent = E.formatKoreanAmount(state.amount);
      renderAll();
    });

    // 빠른 금액 버튼
    document.querySelectorAll('.quick-btn[data-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const add = parseInt(btn.dataset.add, 10);
        state.amount = Math.min(MAX_AMOUNT, state.amount + add);
        syncControlsFromState();
        renderAll();
      });
    });

    document.querySelectorAll('.quick-btn[data-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.amount = parseInt(btn.dataset.set, 10);
        syncControlsFromState();
        renderAll();
      });
    });

    dom.resetAmountBtn.addEventListener('click', () => {
      state.amount = 10000000;
      syncControlsFromState();
      renderAll();
    });

    // 최대 통장 수
    document.querySelectorAll('[data-max-accounts]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.maxAccounts = Number(btn.dataset.maxAccounts);
        syncControlsFromState();
        renderAll();
      });
    });

    // 금리 모드
    document.querySelectorAll('[data-rate-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.useMaxRate = btn.dataset.rateMode === 'max';
        syncControlsFromState();
        renderAll();
      });
    });

    // 금융권 필터
    dom.categoryChips.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cat]');
      if (!chip) return;
      const cat = chip.dataset.cat;
      if (state.allowedCategories.has(cat)) {
        if (state.allowedCategories.size === 1) {
          showToast('최소 1개 이상의 금융권을 선택해야 합니다.');
          return;
        }
        state.allowedCategories.delete(cat);
      } else {
        state.allowedCategories.add(cat);
      }
      syncControlsFromState();
      renderAll();
    });

    // 토글
    dom.toggleProtection.addEventListener('change', (e) => {
      state.respectProtectionCap = e.target.checked;
      renderAll();
    });
    dom.toggleNoSmallPromo.addEventListener('change', (e) => {
      state.excludeSmallPromo = e.target.checked;
      renderAll();
    });
    dom.toggleCompound.addEventListener('change', (e) => {
      state.applyCompound = e.target.checked;
      renderAll();
    });
    dom.toggleTaxFree.addEventListener('change', (e) => {
      state.taxFree = e.target.checked;
      renderAll();
    });

    // 갈아타기 계산기
    dom.currentAccountSelect.addEventListener('change', (e) => {
      state.currentAccountKey = e.target.value;
      dom.customRateWrap.style.display = state.currentAccountKey === 'custom' ? 'block' : 'none';
      renderAll();
    });
    dom.customRateInput.addEventListener('input', (e) => {
      state.customCurrentRate = Math.max(0, Math.min(20, parseFloat(e.target.value) || 0));
      renderAll();
    });

    // 전체 비교표 필터
    dom.dirCatTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dir-cat]');
      if (!btn) return;
      state.dirCategory = btn.dataset.dirCat;
      dom.dirCatTabs.querySelectorAll('[data-dir-cat]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderDirectoryTable(getTaxRate());
    });

    dom.dirOnlyNoCond.addEventListener('change', (e) => {
      state.dirOnlyNoCond = e.target.checked;
      renderDirectoryTable(getTaxRate());
    });
    dom.dirOnlyDaily.addEventListener('change', (e) => {
      state.dirOnlyDaily = e.target.checked;
      renderDirectoryTable(getTaxRate());
    });
    dom.dirOnlyProtected.addEventListener('change', (e) => {
      state.dirOnlyProtected = e.target.checked;
      renderDirectoryTable(getTaxRate());
    });
    dom.dirSearch.addEventListener('input', (e) => {
      state.dirSearch = e.target.value;
      renderDirectoryTable(getTaxRate());
    });
    dom.dirSort.addEventListener('change', (e) => {
      state.dirSort = e.target.value;
      renderDirectoryTable(getTaxRate());
    });

    // 상품 상세 모달 오픈 (추천 카드 & 비교표 공통 이벤트 위임)
    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-open-modal]');
      if (!trigger) return;
      if (e.target.closest('a')) return;
      openProductModal(trigger.dataset.openModal);
    });

    dom.modalCloseBtn.addEventListener('click', closeModal);
    dom.detailModal.addEventListener('click', (e) => {
      if (e.target === dom.detailModal) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeModal();
    });

    // 공유 링크 복사
    dom.shareUrlBtn.addEventListener('click', async () => {
      const shareUrl = buildShareUrl();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(shareUrl);
        } else {
          window.history.replaceState({}, '', shareUrl);
        }
        showToast('현재 시뮬레이션 링크가 복사되었습니다!');
      } catch (_err) {
        window.history.replaceState({}, '', shareUrl);
        showToast('주소창에 현재 시뮬레이션 설정이 반영되었습니다.');
      }
    });
  }

  async function loadDataset() {
    if (window.location.protocol !== 'file:') {
      try {
        const resp = await fetch('data/products.json', { cache: 'no-cache' });
        if (resp.ok) return await resp.json();
      } catch (_err) {
        // Fallback to bundle
      }
    }
    if (window.__PARKING_DATA__) return window.__PARKING_DATA__;
    throw new Error('파킹통장 데이터를 불러올 수 없습니다.');
  }

  async function init() {
    cacheDom();
    parseQueryParams();

    try {
      const dataset = await loadDataset();
      state.meta = dataset.meta;
      state.products = dataset.products;

      const updatedDate = (dataset.meta.updatedAt || '').slice(0, 10).replace(/-/g, '.');
      dom.freshnessText.textContent = `${updatedDate} 스캔 · ${dataset.products.length}개 상품`;
      dom.metaProductCount.textContent = `${dataset.products.length}개`;
      dom.footerUpdatedAt.textContent = `데이터 기준일: ${dataset.meta.updatedAt || dataset.meta.version}`;

      bindEvents();
      syncControlsFromState();
      renderAll();
    } catch (err) {
      dom.freshnessText.textContent = '데이터 로드 오류';
      console.error(err);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
