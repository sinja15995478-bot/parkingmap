/**
 * 파킹맵(ParkingMap) 자동차보험 특약 할인 비교 & 사고 할증(보험 vs 자비) 계산기
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    tab: 'discount', // 'discount' | 'surcharge'
    data: null,
    // 탭 1: 특약 할인 비교
    basePremium: 900000,
    annualKm: 5000,
    isEcoVehicle: false,
    childStage: 'none', // none | fetus | age0to1 | age2to6 | age7to12
    ubiScore: 'score80', // none | score90 | score80 | score70
    hasBlackbox: true,
    hasAdas: true,
    includeNoAccident3Yr: false,
    includeExtraSpecial: false,
    showAllInsurers: false,
    // 탭 2: 사고 보험처리 vs 자비처리 할증 손익
    repairCost: 1500000,
    currentPremium: 800000,
    threshold: 2000000,
    deductibleRate: 0.2, // 0.2 (20%, 20~50만) | 0.3 (30%, 30~50만)
    priorAccidents: 0, // 0 | 1 | 2
    hasBodilyInjury: false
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

  function getMileageRate(insurer, km, isEco) {
    if (km > insurer.mileageMaxKm) return 0;
    const tiers = insurer.mileageTiers || [];
    for (let i = 0; i < tiers.length; i++) {
      if (km <= tiers[i].maxKm) {
        const bonus = isEco ? (insurer.evMileageBonus || 0) : 0;
        return Math.min(52, Number((tiers[i].rate + bonus).toFixed(1)));
      }
    }
    return 0;
  }

  /**
   * 국내 손해보험사 표준 요율 적용 방식(복리 곱셈식 할인)으로 보험사별 예상 절약액 계산
   * 1) 선할인 특약 순차 곱셈 -> 2) 선할인 결제 보험료에 마일리지 환급률 적용(후할인)
   */
  function evaluateInsurer(insurer) {
    const base = Math.max(100000, state.basePremium);
    const applied = [];
    let multiplier = 1.0;

    function applyPreDiscount(label, pct) {
      if (!pct || pct <= 0) return;
      multiplier *= (1 - pct / 100);
      applied.push({ label, pct, type: 'pre' });
    }

    const childPct = (insurer.childDiscount && insurer.childDiscount[state.childStage]) || 0;
    if (childPct > 0) {
      const childLabelMap = {
        fetus: '태아할인',
        age0to1: '자녀(0~1세)',
        age2to6: '자녀(2~6세)',
        age7to12: '자녀(7~12세)'
      };
      applyPreDiscount(childLabelMap[state.childStage] || '자녀할인', childPct);
    }

    const ubiPct = (insurer.ubiDiscount && insurer.ubiDiscount[state.ubiScore]) || 0;
    if (ubiPct > 0) {
      applyPreDiscount('안전운전(UBI)', ubiPct);
    }

    if (state.hasBlackbox && insurer.blackboxPct > 0) {
      applyPreDiscount('블랙박스', insurer.blackboxPct);
    }

    if (state.hasAdas && insurer.adasPct > 0) {
      applyPreDiscount('첨단안전장치', insurer.adasPct);
    }

    if (state.includeNoAccident3Yr && insurer.noAccident3YrPct > 0) {
      applyPreDiscount('3년 무사고', insurer.noAccident3YrPct);
    }

    if (state.includeExtraSpecial && insurer.extraSpecial && insurer.extraSpecial.pct > 0) {
      applyPreDiscount(insurer.extraSpecial.label, insurer.extraSpecial.pct);
    }

    // 선할인 최대 과도 중첩 방지 안전 캡 (실무상 총 선할인 60% 이내)
    const effectivePreRate = Math.min(0.60, 1 - multiplier);
    const upfrontPremium = Math.round(base * (1 - effectivePreRate));
    const preDiscountAmount = base - upfrontPremium;

    const mileagePct = getMileageRate(insurer, state.annualKm, state.isEcoVehicle);
    const mileageRefund = Math.round(upfrontPremium * (mileagePct / 100));
    if (mileagePct > 0) {
      applied.push({ label: '마일리지 환급', pct: mileagePct, type: 'post' });
    }

    const netPremium = Math.max(0, upfrontPremium - mileageRefund);
    const totalSaved = Math.max(0, base - netPremium);
    const totalDiscountPct = base > 0 ? (totalSaved / base) * 100 : 0;

    return {
      insurer,
      base,
      upfrontPremium,
      preDiscountAmount,
      preDiscountPct: effectivePreRate * 100,
      mileagePct,
      mileageRefund,
      netPremium,
      totalSaved,
      totalDiscountPct,
      applied
    };
  }

  function renderDiscountTab() {
    if (!state.data || !state.data.insurers) return;

    const results = state.data.insurers
      .map(evaluateInsurer)
      .sort((a, b) => b.totalSaved - a.totalSaved || a.netPremium - b.netPremium);

    const best = results[0];
    const avgSaved = Math.round(results.reduce((s, r) => s + r.totalSaved, 0) / results.length);
    const maxSaved = Math.max(1, best.totalSaved);

    // 1. 요약 카드
    const bestNameEl = document.getElementById('ciBestName');
    const bestNetEl = document.getElementById('ciBestNet');
    const bestSavedBadge = document.getElementById('ciBestSavedBadge');
    const bestSubEl = document.getElementById('ciBestSub');
    if (bestNameEl) bestNameEl.textContent = best.insurer.name;
    if (bestNetEl) bestNetEl.textContent = fmtWon(best.netPremium);
    if (bestSavedBadge) {
      bestSavedBadge.textContent = `최대 ${fmtWon(best.totalSaved)} 절약 (-${best.totalDiscountPct.toFixed(1)}%)`;
    }
    if (bestSubEl) {
      bestSubEl.textContent = `기준 보험료 ${fmtWon(best.base)} → 선할인 결제 ${fmtWon(best.upfrontPremium)} → 만기 마일리지 환급 ${fmtWon(best.mileageRefund)}`;
    }

    const kpiPre = document.getElementById('ciKpiPre');
    const kpiMileage = document.getElementById('ciKpiMileage');
    const kpiAvg = document.getElementById('ciKpiAvg');
    if (kpiPre) kpiPre.textContent = `-${fmtWon(best.preDiscountAmount)} (-${best.preDiscountPct.toFixed(1)}%)`;
    if (kpiMileage) kpiMileage.textContent = best.mileageRefund > 0 ? `+${fmtWon(best.mileageRefund)} (${best.mileagePct.toFixed(1)}%)` : '0원 (한도 초과)';
    if (kpiAvg) kpiAvg.textContent = `-${fmtWon(avgSaved)}`;

    // 2. 보험사별 카드 리스트 (모바일에서는 상위 3개 우선 표시 + 더보기)
    const listEl = document.getElementById('ciRankingList');
    const moreWrap = document.getElementById('ciMoreWrap');
    const moreBtn = document.getElementById('ciMoreBtn');
    const isMob = window.innerWidth <= 768;
    const MOBILE_LIMIT = 3;
    const displayResults = (isMob && !state.showAllInsurers && results.length > MOBILE_LIMIT)
      ? results.slice(0, MOBILE_LIMIT)
      : results;
    if (moreWrap && moreBtn) {
      if (isMob && results.length > MOBILE_LIMIT) {
        moreWrap.classList.add('has-more');
        moreBtn.textContent = state.showAllInsurers
          ? '상위 3개 보험사만 보기 ▴'
          : `나머지 ${results.length - MOBILE_LIMIT}개 보험사 더보기 (전체 ${results.length}개) ▾`;
      } else {
        moreWrap.classList.remove('has-more');
      }
    }
    if (listEl) {
      listEl.innerHTML = displayResults.map((r, idx) => {
        const barPct = Math.max(12, Math.round((r.totalSaved / maxSaved) * 100));
        const rankBadge = idx === 0
          ? '<span class="pill pill-green">최대 할인 1위</span>'
          : `<span class="pill pill-gray">${idx + 1}위</span>`;
        const pillsHtml = r.applied.length > 0
          ? r.applied.map((a) => `<span class="pill ${a.type === 'post' ? 'pill-blue' : 'pill-gray'}">${esc(a.label)} ${a.pct.toFixed(1)}%</span>`).join(' ')
          : '<span class="pill pill-gray">선택된 할인 특약 없음</span>';

        return `
          <div class="alloc-card" style="padding:16px 18px;border:1px solid var(--border);border-radius:14px;background:#fff;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <span class="bank-dot" style="background:${esc(r.insurer.badgeColor)};width:36px;height:36px;font-size:0.78rem;flex-shrink:0;">${esc(r.insurer.shortName.slice(0, 2))}</span>
                <div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <strong style="font-size:0.98rem;">${esc(r.insurer.name)}</strong>
                    ${rankBadge}
                  </div>
                  <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;">${esc(r.insurer.highlight)}</div>
                </div>
              </div>
              <div style="text-align:right;">
                <div class="num" style="font-size:1.15rem;font-weight:800;color:var(--brand);">${fmtWon(r.netPremium)}</div>
                <div class="num" style="font-size:0.8rem;color:var(--accent-green);font-weight:700;">총 -${fmtWon(r.totalSaved)} (-${r.totalDiscountPct.toFixed(1)}%)</div>
              </div>
            </div>

            <div style="margin:10px 0 8px;background:var(--bg-subtle);height:8px;border-radius:999px;overflow:hidden;">
              <div style="height:100%;width:${barPct}%;background:${idx === 0 ? 'var(--accent-green)' : 'var(--brand)'};border-radius:999px;"></div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:0.8rem;color:var(--text-sub);">
              <div>선할인 결제 <strong class="num">${fmtWon(r.upfrontPremium)}</strong> · 마일리지 환급 <strong class="num" style="color:var(--brand);">${fmtWon(r.mileageRefund)}</strong></div>
              <a href="${esc(r.insurer.officialUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--brand);font-weight:700;">공식 다이렉트 견적 ↗</a>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;">${pillsHtml}</div>
          </div>
        `;
      }).join('');
    }

    // 3. 상세 비교표
    const tbody = document.getElementById('ciTableBody');
    if (tbody) {
      tbody.innerHTML = results.map((r, idx) => `
        <tr ${idx === 0 ? 'style="background:#F0F9FF;"' : ''}>
          <td><strong>${esc(r.insurer.shortName)}</strong></td>
          <td class="td-right num">${r.preDiscountPct.toFixed(1)}%</td>
          <td class="td-right num">${r.mileagePct > 0 ? r.mileagePct.toFixed(1) + '%' : '-'}</td>
          <td class="td-right num" style="color:var(--brand);font-weight:700;">${fmtWon(r.mileageRefund)}</td>
          <td class="td-right num"><strong>${fmtWon(r.netPremium)}</strong></td>
          <td class="td-right num" style="color:var(--accent-green);font-weight:700;">-${fmtWon(r.totalSaved)}</td>
        </tr>
      `).join('');
    }
  }

  /**
   * 사고 시 보험처리 vs 자비처리 3년 총비용 시뮬레이션
   */
  function simulateClaim(repair, annualPrem, threshold, deductRate, priorAcc, hasBodily) {
    const safeRepair = Math.max(0, repair);
    const safePrem = Math.max(100000, annualPrem);
    const minDeduct = deductRate >= 0.3 ? 300000 : 200000;
    const maxDeduct = 500000;
    const deductible = safeRepair === 0
      ? 0
      : Math.min(safeRepair, Math.min(maxDeduct, Math.max(minDeduct, Math.round(safeRepair * deductRate))));

    const exceedsThreshold = safeRepair > threshold;
    // 무사고 유지 시 향후 3년 예상 보험료 (매년 약 5% 무사고 할인 적용 가정, 하한 0.85)
    const noClaimFactors = priorAcc === 0 ? [0.95, 0.90, 0.86] : [0.97, 0.93, 0.89];

    // 보험처리 시 향후 3년 예상 보험료 배수 (등급 할증 + 3년 무사고 할인 상실 + 사고건수별 특성요율)
    let claimMultiplier1 = 1.0;
    if (exceedsThreshold) {
      // 물적 할증기준 초과 (1등급 할증 + 사고건수요율)
      claimMultiplier1 = 1.15;
    } else {
      // 물적 할증기준 이하 (0.5점 누적 -> 등급 동결 + 사고건수요율 소폭 상승)
      claimMultiplier1 = 1.06;
    }

    // 최근 3년 내 기존 사고가 있으면 2건 이상 중대할증/누적 1점 이상 반영
    if (priorAcc === 1) {
      claimMultiplier1 += exceedsThreshold ? 0.14 : 0.10;
    } else if (priorAcc >= 2) {
      claimMultiplier1 += 0.24;
    }

    // 대인사고 포함 시 상해급수(12~14급 경상 기준 1점 이상 추가) 할증 반영
    if (hasBodily) {
      claimMultiplier1 += 0.16;
    }

    // 2~3년차에도 사고 이력이 3년간 유지되므로 할증폭이 서서히만 완화됨
    const claimFactors = [
      claimMultiplier1,
      Math.max(1.02, claimMultiplier1 - 0.02),
      Math.max(1.00, claimMultiplier1 - 0.04)
    ];

    const yearly = [];
    let totalDelta = 0;
    for (let y = 0; y < 3; y++) {
      const noClaimPrem = Math.round(safePrem * noClaimFactors[y]);
      const claimPrem = Math.round(safePrem * claimFactors[y]);
      const delta = Math.max(0, claimPrem - noClaimPrem);
      totalDelta += delta;
      yearly.push({
        year: y + 1,
        noClaimPrem,
        claimPrem,
        delta
      });
    }

    const totalClaimCost = deductible + totalDelta;
    const selfPayCost = safeRepair;
    const diff = selfPayCost - totalClaimCost; // >0이면 보험처리 유리, <0이면 자비처리 유리

    return {
      repair: safeRepair,
      deductible,
      exceedsThreshold,
      totalDelta,
      totalClaimCost,
      selfPayCost,
      diff,
      yearly
    };
  }

  function findBreakEvenRepair(annualPrem, threshold, deductRate, priorAcc, hasBodily) {
    // 10만 원 단위로 10만~1,000만 원 스캔해 보험처리가 자비처리보다 유리해지는 최초 수리비 계산
    for (let r = 100000; r <= 10000000; r += 50000) {
      const sim = simulateClaim(r, annualPrem, threshold, deductRate, priorAcc, hasBodily);
      if (sim.diff > 0) return r;
    }
    return null;
  }

  function renderSurchargeTab() {
    const sim = simulateClaim(
      state.repairCost,
      state.currentPremium,
      state.threshold,
      state.deductibleRate,
      state.priorAccidents,
      state.hasBodilyInjury
    );
    const breakEven = findBreakEvenRepair(
      state.currentPremium,
      state.threshold,
      state.deductibleRate,
      state.priorAccidents,
      state.hasBodilyInjury
    );

    const verdictTitle = document.getElementById('scVerdictTitle');
    const verdictBadge = document.getElementById('scVerdictBadge');
    const verdictDesc = document.getElementById('scVerdictDesc');
    const verdictCard = document.getElementById('scVerdictCard');

    const absDiff = Math.abs(sim.diff);
    if (sim.diff < -50000) {
      if (verdictTitle) verdictTitle.textContent = `자비처리가 약 ${fmtWon(absDiff)} 유리합니다`;
      if (verdictBadge) {
        verdictBadge.textContent = '자비처리 추천';
        verdictBadge.className = 'pill pill-green';
      }
      if (verdictCard) verdictCard.style.borderColor = '#10B981';
      if (verdictDesc) {
        verdictDesc.textContent = `자기부담금(${fmtWon(sim.deductible)})과 3년간 예상 보험료 증가분(${fmtWon(sim.totalDelta)}) 합계가 수리비보다 큽니다. 3년 무사고 할인을 지키는 편이 경제적입니다.`;
      }
    } else if (sim.diff > 50000) {
      if (verdictTitle) verdictTitle.textContent = `보험처리가 약 ${fmtWon(absDiff)} 유리합니다`;
      if (verdictBadge) {
        verdictBadge.textContent = '보험처리 추천';
        verdictBadge.className = 'pill pill-blue';
      }
      if (verdictCard) verdictCard.style.borderColor = '#2563EB';
      if (verdictDesc) {
        verdictDesc.textContent = `수리비(${fmtWon(sim.selfPayCost)})가 자기부담금+3년 할증 합계(${fmtWon(sim.totalClaimCost)})보다 훨씬 큽니다. 보험처리 후 갱신 시 환입 여부만 최종 확인하세요.`;
      }
    } else {
      if (verdictTitle) verdictTitle.textContent = '자비처리와 보험처리 비용이 거의 비슷합니다';
      if (verdictBadge) {
        verdictBadge.textContent = '경계 구간 · 환입 활용';
        verdictBadge.className = 'pill pill-amber';
      }
      if (verdictCard) verdictCard.style.borderColor = '#F59E0B';
      if (verdictDesc) {
        verdictDesc.textContent = '우선 보험처리해 두고, 내년 보험 갱신 안내서를 받은 뒤 실제 할증액을 확인해 "환입제도(보험금 반납)"로 처리 취소할지 결정하는 전략이 가장 안전합니다.';
      }
    }

    const elSelf = document.getElementById('scSelfPay');
    const elClaim = document.getElementById('scClaimTotal');
    const elDeduct = document.getElementById('scDeductible');
    const elDelta = document.getElementById('scDelta3Yr');
    const elBreak = document.getElementById('scBreakEven');
    const elStatus = document.getElementById('scThresholdStatus');

    if (elSelf) elSelf.textContent = fmtWon(sim.selfPayCost);
    if (elClaim) elClaim.textContent = fmtWon(sim.totalClaimCost);
    if (elDeduct) elDeduct.textContent = fmtWon(sim.deductible);
    if (elDelta) elDelta.textContent = `+${fmtWon(sim.totalDelta)}`;
    if (elBreak) elBreak.textContent = breakEven ? `약 ${fmtMan(breakEven)}` : '1,000만 원 초과';
    if (elStatus) {
      if (state.hasBodilyInjury) {
        elStatus.innerHTML = '<span class="pill pill-red">대인사고 포함 (상해급수 할증)</span>';
      } else if (sim.exceedsThreshold) {
        elStatus.innerHTML = `<span class="pill pill-red">할증기준(${fmtMan(state.threshold)}) 초과 · 1등급 할증</span>`;
      } else {
        elStatus.innerHTML = `<span class="pill pill-amber">할증기준(${fmtMan(state.threshold)}) 이하 · 3년 무사고 할인 유예</span>`;
      }
    }

    // 3년 보험료 추이표
    const tbody = document.getElementById('scYearlyBody');
    if (tbody) {
      tbody.innerHTML = sim.yearly.map((row) => `
        <tr>
          <td><strong>${row.year}년차 갱신</strong></td>
          <td class="td-right num">${fmtWon(row.noClaimPrem)}</td>
          <td class="td-right num" style="color:var(--accent-red);font-weight:700;">${fmtWon(row.claimPrem)}</td>
          <td class="td-right num" style="color:var(--accent-red);">+${fmtWon(row.delta)}</td>
        </tr>
      `).join('') + `
        <tr style="background:var(--bg-subtle);font-weight:800;">
          <td>3년 누적 합계</td>
          <td class="td-right num">${fmtWon(sim.yearly.reduce((s, r) => s + r.noClaimPrem, 0))}</td>
          <td class="td-right num" style="color:var(--accent-red);">${fmtWon(sim.yearly.reduce((s, r) => s + r.claimPrem, 0))}</td>
          <td class="td-right num" style="color:var(--accent-red);">+${fmtWon(sim.totalDelta)}</td>
        </tr>
      `;
    }
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('[data-ci-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-ci-tab') === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const p1 = document.getElementById('ciDiscountPane');
    const p2 = document.getElementById('ciSurchargePane');
    if (p1) p1.style.display = tab === 'discount' ? '' : 'none';
    if (p2) p2.style.display = tab === 'surcharge' ? '' : 'none';
    if (tab === 'discount') renderDiscountTab();
    else renderSurchargeTab();
  }

  function syncDiscountInputs() {
    const premInput = document.getElementById('ciBasePremiumInput');
    const premReadout = document.getElementById('ciBasePremiumReadout');
    const kmSlider = document.getElementById('ciKmSlider');
    const kmVal = document.getElementById('ciKmValue');
    if (premInput) premInput.value = state.basePremium.toLocaleString('ko-KR');
    if (premReadout) premReadout.textContent = fmtMan(state.basePremium);
    if (kmSlider) kmSlider.value = String(state.annualKm);
    if (kmVal) kmVal.textContent = `${state.annualKm.toLocaleString('ko-KR')} km`;
  }

  function syncSurchargeInputs() {
    const repInput = document.getElementById('scRepairInput');
    const repReadout = document.getElementById('scRepairReadout');
    const curInput = document.getElementById('scCurPremiumInput');
    const curReadout = document.getElementById('scCurPremiumReadout');
    if (repInput) repInput.value = state.repairCost.toLocaleString('ko-KR');
    if (repReadout) repReadout.textContent = fmtMan(state.repairCost);
    if (curInput) curInput.value = state.currentPremium.toLocaleString('ko-KR');
    if (curReadout) curReadout.textContent = fmtMan(state.currentPremium);
  }

  function bindEvents() {
    // 탭 전환
    document.querySelectorAll('[data-ci-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-ci-tab')));
    });

    // 탭 1 입력
    const premInput = document.getElementById('ciBasePremiumInput');
    if (premInput) {
      premInput.addEventListener('input', () => {
        const v = parseWon(premInput.value);
        if (v > 0) {
          state.basePremium = Math.min(5000000, v);
          const r = document.getElementById('ciBasePremiumReadout');
          if (r) r.textContent = fmtMan(state.basePremium);
          renderDiscountTab();
        }
      });
      premInput.addEventListener('blur', () => {
        state.basePremium = Math.max(200000, Math.min(5000000, state.basePremium));
        syncDiscountInputs();
        renderDiscountTab();
      });
    }

    document.querySelectorAll('[data-ci-prem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.basePremium = Number(btn.getAttribute('data-ci-prem'));
        syncDiscountInputs();
        renderDiscountTab();
      });
    });

    const kmSlider = document.getElementById('ciKmSlider');
    if (kmSlider) {
      kmSlider.addEventListener('input', () => {
        state.annualKm = Number(kmSlider.value);
        const kmVal = document.getElementById('ciKmValue');
        if (kmVal) kmVal.textContent = `${state.annualKm.toLocaleString('ko-KR')} km`;
        renderDiscountTab();
      });
    }

    document.querySelectorAll('[data-ci-km]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.annualKm = Number(btn.getAttribute('data-ci-km'));
        syncDiscountInputs();
        renderDiscountTab();
      });
    });

    const childSel = document.getElementById('ciChildSelect');
    if (childSel) {
      childSel.addEventListener('change', () => {
        state.childStage = childSel.value;
        renderDiscountTab();
      });
    }

    const ubiSel = document.getElementById('ciUbiSelect');
    if (ubiSel) {
      ubiSel.addEventListener('change', () => {
        state.ubiScore = ubiSel.value;
        renderDiscountTab();
      });
    }

    const bindToggle = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        state[key] = el.checked;
        renderDiscountTab();
      });
    };
    bindToggle('ciEcoToggle', 'isEcoVehicle');
    bindToggle('ciBlackboxToggle', 'hasBlackbox');
    bindToggle('ciAdasToggle', 'hasAdas');
    bindToggle('ciNoAccToggle', 'includeNoAccident3Yr');
    bindToggle('ciExtraToggle', 'includeExtraSpecial');

    const moreBtn = document.getElementById('ciMoreBtn');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        state.showAllInsurers = !state.showAllInsurers;
        renderDiscountTab();
      });
    }

    // 탭 2 입력
    const repInput = document.getElementById('scRepairInput');
    if (repInput) {
      repInput.addEventListener('input', () => {
        const v = parseWon(repInput.value);
        state.repairCost = Math.min(30000000, v);
        const r = document.getElementById('scRepairReadout');
        if (r) r.textContent = fmtMan(state.repairCost);
        renderSurchargeTab();
      });
      repInput.addEventListener('blur', () => {
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    }

    document.querySelectorAll('[data-sc-repair]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.repairCost = Number(btn.getAttribute('data-sc-repair'));
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    });

    const curInput = document.getElementById('scCurPremiumInput');
    if (curInput) {
      curInput.addEventListener('input', () => {
        const v = parseWon(curInput.value);
        if (v > 0) {
          state.currentPremium = Math.min(5000000, v);
          const r = document.getElementById('scCurPremiumReadout');
          if (r) r.textContent = fmtMan(state.currentPremium);
          renderSurchargeTab();
        }
      });
      curInput.addEventListener('blur', () => {
        state.currentPremium = Math.max(200000, Math.min(5000000, state.currentPremium));
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    }

    document.querySelectorAll('[data-sc-prem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.currentPremium = Number(btn.getAttribute('data-sc-prem'));
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    });

    const thSel = document.getElementById('scThresholdSelect');
    if (thSel) {
      thSel.addEventListener('change', () => {
        state.threshold = Number(thSel.value);
        renderSurchargeTab();
      });
    }

    const dedSel = document.getElementById('scDeductibleSelect');
    if (dedSel) {
      dedSel.addEventListener('change', () => {
        state.deductibleRate = Number(dedSel.value);
        renderSurchargeTab();
      });
    }

    const priorSel = document.getElementById('scPriorSelect');
    if (priorSel) {
      priorSel.addEventListener('change', () => {
        state.priorAccidents = Number(priorSel.value);
        renderSurchargeTab();
      });
    }

    const bodilyEl = document.getElementById('scBodilyToggle');
    if (bodilyEl) {
      bodilyEl.addEventListener('change', () => {
        state.hasBodilyInjury = bodilyEl.checked;
        renderSurchargeTab();
      });
    }
  }

  async function init() {
    try {
      if (window.__PARKING_CAR_INSURANCE__) {
        state.data = window.__PARKING_CAR_INSURANCE__;
      } else {
        const res = await fetch('data/car-insurance.json');
        state.data = await res.json();
      }
    } catch (err) {
      console.error('자동차보험 데이터 로드 오류:', err);
      return;
    }

    bindEvents();
    syncDiscountInputs();
    syncSurchargeInputs();

    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'surcharge') {
      switchTab('surcharge');
    } else {
      switchTab('discount');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
