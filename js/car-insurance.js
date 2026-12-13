/**
 * 파킹맵(ParkingMap) 본인인증 없는 예상 자동차보험료 & 사고 할증(보험 vs 자비) 계산기
 * - 탭 1: 차종·차량가액·연령·가입경력·운전자범위·사고이력·자차·특약 기반 다이렉트 예상 보험료 구간 산출
 * - 탭 2: 사고 발생 시 자비처리 vs 보험처리(자기부담금 + 3년 할증 + 무사고할인 상실) 손익분기점 & 환입 가이드
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const CAR_TYPES = {
    compact:   { label: '경차',      defaultVal: 14000000, liabFactor: 0.88, ownRate: 0.0118, isEco: false },
    mid_small: { label: '준중형',    defaultVal: 22000000, liabFactor: 1.00, ownRate: 0.0135, isEco: false },
    mid:       { label: '중형·준대형', defaultVal: 32000000, liabFactor: 1.06, ownRate: 0.0140, isEco: false },
    suv:       { label: '중대형 SUV', defaultVal: 38000000, liabFactor: 1.10, ownRate: 0.0138, isEco: false },
    ev:        { label: '전기차',    defaultVal: 46000000, liabFactor: 1.12, ownRate: 0.0160, isEco: true  },
    import:    { label: '수입차',    defaultVal: 60000000, liabFactor: 1.16, ownRate: 0.0195, isEco: false }
  };

  const AGE_FACTORS = {
    age21: { label: '만 21~23세', factor: 1.88 },
    age24: { label: '만 24~25세', factor: 1.52 },
    age26: { label: '만 26~29세', factor: 1.25 },
    age30: { label: '만 30~34세', factor: 1.08 },
    age35: { label: '만 35~49세', factor: 1.00 },
    age50: { label: '만 50~64세', factor: 1.05 },
    age65: { label: '만 65세 이상', factor: 1.22 }
  };

  const EXP_FACTORS = {
    exp0: { label: '첫차 (0년)', factor: 1.50 },
    exp1: { label: '경력 1년',   factor: 1.22 },
    exp2: { label: '경력 2년',   factor: 1.08 },
    exp3: { label: '경력 3년+',  factor: 1.00 }
  };

  const SCOPE_FACTORS = {
    one:    { label: '1인 한정', factor: 1.00 },
    couple: { label: '부부 한정', factor: 1.08 },
    family: { label: '가족 한정', factor: 1.18 },
    any:    { label: '누구나',   factor: 1.32 }
  };

  const ACC_FACTORS = {
    '0': 0.95,
    '1': 1.18,
    '2': 1.42
  };

  const state = {
    tab: 'estimate', // 'estimate' | 'surcharge'
    data: null,
    // 탭 1: 예상 보험료
    carType: 'mid_small',
    carValue: 22000000,
    ageBand: 'age30',
    expBand: 'exp3',
    driverScope: 'one',
    recentAcc: '0',
    includeOwnCar: true,
    annualKm: 7000,
    childStage: 'none',
    ubiScore: 'score80',
    hasBlackbox: true,
    hasAdas: true,
    lastEstimatedAvg: 700000,
    // 탭 2: 사고 할증
    repairCost: 1500000,
    currentPremium: 800000,
    threshold: 2000000,
    deductibleRate: 0.2,
    priorAccidents: 0,
    hasBodilyInjury: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
  function round1000(n) {
    return Math.round((n || 0) / 1000) * 1000;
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

  function calcInsurerDiscounts(insurer, km, isEco, childStage, ubiScore, hasBb, hasAdas) {
    let mult = 1.0;
    const childPct = (insurer.childDiscount && insurer.childDiscount[childStage]) || 0;
    if (childPct > 0) mult *= (1 - childPct / 100);
    const ubiPct = (insurer.ubiDiscount && insurer.ubiDiscount[ubiScore]) || 0;
    if (ubiPct > 0) mult *= (1 - ubiPct / 100);
    if (hasBb && insurer.blackboxPct > 0) mult *= (1 - insurer.blackboxPct / 100);
    if (hasAdas && insurer.adasPct > 0) mult *= (1 - insurer.adasPct / 100);
    const preRate = Math.min(0.48, 1 - mult);
    const mileagePct = getMileageRate(insurer, km, isEco);
    return { preRate, mileagePct };
  }

  function estimateForProfile(opts) {
    const ct = CAR_TYPES[opts.carType] || CAR_TYPES.mid_small;
    const ageF = (AGE_FACTORS[opts.ageBand] || AGE_FACTORS.age30).factor;
    const expF = (EXP_FACTORS[opts.expBand] || EXP_FACTORS.exp3).factor;
    const scopeF = (SCOPE_FACTORS[opts.driverScope] || SCOPE_FACTORS.one).factor;
    const accF = ACC_FACTORS[String(opts.recentAcc)] || 0.95;

    // 1) 책임 + 대인Ⅱ·대물(5억)·자상·긴급출동 기본 원가 (만35~49세·3년+·1인 기준)
    const liabBase = 435000 * ct.liabFactor;
    // 2) 자차(자기차량손해) 원가 (차량가액 × 차종별 요율)
    const ownBase = opts.includeOwnCar
      ? Math.max(120000, Math.min(3500000, opts.carValue * ct.ownRate))
      : 0;

    const grossBeforeSpecial = (liabBase + ownBase) * ageF * expF * scopeF * accF;
    const ownShare = (liabBase + ownBase) > 0 ? ownBase / (liabBase + ownBase) : 0;

    // 8개사 공시 특약·마일리지 평균율 산출
    const insurers = (state.data && state.data.insurers) || [];
    let avgPreRate = 0.16;
    let avgMileagePct = 24;
    const insurerRows = [];

    if (insurers.length > 0) {
      let sumPre = 0;
      let sumMil = 0;
      insurers.forEach((ins) => {
        const d = calcInsurerDiscounts(ins, opts.annualKm, ct.isEco, opts.childStage, opts.ubiScore, opts.hasBlackbox, opts.hasAdas);
        sumPre += d.preRate;
        sumMil += d.mileagePct;
        insurerRows.push({ ins, prePct: d.preRate * 100, mileagePct: d.mileagePct });
      });
      avgPreRate = sumPre / insurers.length;
      avgMileagePct = sumMil / insurers.length;
    }

    const upfrontAvg = round1000(grossBeforeSpecial * (1 - avgPreRate));
    const upfrontLow = round1000(upfrontAvg * 0.89);
    const upfrontHigh = round1000(upfrontAvg * 1.13);
    const mileageRefund = round1000(upfrontAvg * (avgMileagePct / 100));
    const netYear = Math.max(0, upfrontAvg - mileageRefund);
    const ownUpfrontWon = round1000(upfrontAvg * ownShare);

    return {
      upfrontAvg,
      upfrontLow,
      upfrontHigh,
      mileageRefund,
      avgMileagePct,
      avgPrePct: avgPreRate * 100,
      netYear,
      netMonth: Math.round(netYear / 12),
      ownUpfrontWon,
      ownSharePct: ownShare * 100,
      insurerRows
    };
  }

  function renderEstimateTab() {
    const res = estimateForProfile(state);
    state.lastEstimatedAvg = res.upfrontAvg;

    const ct = CAR_TYPES[state.carType] || CAR_TYPES.mid_small;
    const ageLbl = (AGE_FACTORS[state.ageBand] || AGE_FACTORS.age30).label;
    const expLbl = (EXP_FACTORS[state.expBand] || EXP_FACTORS.exp3).label;
    const scopeLbl = (SCOPE_FACTORS[state.driverScope] || SCOPE_FACTORS.one).label;

    $('ciCarValueReadout').textContent = fmtMan(state.carValue);
    $('ciKmValue').textContent = state.annualKm.toLocaleString('ko-KR') + ' km';

    $('ciEstMain').textContent = '연 ' + fmtWon(res.upfrontAvg);
    $('ciRangeBadge').textContent = '예상 구간 ' + fmtMan(res.upfrontLow) + ' ~ ' + fmtMan(res.upfrontHigh);
    $('ciEstSub').textContent =
      ct.label + '(' + fmtMan(state.carValue) + ') · ' + ageLbl + ' · ' + expLbl + ' · ' + scopeLbl +
      (state.includeOwnCar ? ' · 자차 포함' : ' · 자차 제외') + ' (선할인 평균 -' + res.avgPrePct.toFixed(1) + '%)';

    $('ciEstNetYear').textContent = fmtWon(res.netYear);
    $('ciEstNetMonth').textContent = '월 환산 약 ' + fmtWon(res.netMonth);

    $('ciEstMileage').textContent = res.mileageRefund > 0 ? '-' + fmtWon(res.mileageRefund) : '0원';
    $('ciEstMileagePct').textContent = res.avgMileagePct > 0
      ? '8개사 평균 ' + res.avgMileagePct.toFixed(1) + '% 환급'
      : '주행거리 환급 구간 초과';

    $('ciEstOwnCar').textContent = state.includeOwnCar ? fmtWon(res.ownUpfrontWon) : '0원 (미가입)';
    $('ciEstOwnCarSub').textContent = state.includeOwnCar
      ? '전체 보험료의 약 ' + res.ownSharePct.toFixed(0) + '%'
      : '책임·대인·대물만 가입';

    // 맞춤 보험료 절감 팁 생성
    const tips = [];

    if (state.expBand === 'exp0') {
      const withExp3 = estimateForProfile(Object.assign({}, state, { expBand: 'exp3' }));
      const saveExp = Math.max(0, res.upfrontAvg - withExp3.upfrontAvg);
      tips.push({
        badge: '🔥 첫차 필수 절감',
        tone: 'blue',
        title: '운전 경력 인정(군 운전병·가족보험 종피보험자) 시 최대 연 ' + fmtWon(saveExp) + ' 절약',
        desc: '첫차(경력 0년)는 약 50% 할증이 붙습니다. 군 운전병·관공서/법인차 운전 경력이 있거나 부모님 차량 보험에 경력인정자로 등록해 두셨다면 1~3년 경력을 인정받아 보험료를 크게 낮출 수 있습니다.'
      });
    }

    if (state.ageBand === 'age21' || state.ageBand === 'age24') {
      const at26 = estimateForProfile(Object.assign({}, state, { ageBand: 'age26' }));
      const save26 = Math.max(0, res.upfrontAvg - at26.upfrontAvg);
      tips.push({
        badge: '🎂 연령 특약 팁',
        tone: 'green',
        title: '만 26세가 되는 날 특약 변경 시 연 약 ' + fmtWon(save26) + ' 인하',
        desc: '만 26세 생일이 지나면 보험 기간 중에도 앱에서 연령 특약을 즉시 변경해 남은 기간 차액을 환급받을 수 있습니다. 첫차라면 부모님 명의 가족한정(+경력인정)과 본인 단독 가입 견적을 꼭 비교해 보세요.'
      });
    } else if (state.ageBand === 'age26') {
      const at30 = estimateForProfile(Object.assign({}, state, { ageBand: 'age30' }));
      const save30 = Math.max(0, res.upfrontAvg - at30.upfrontAvg);
      tips.push({
        badge: '🎂 연령 특약 팁',
        tone: 'green',
        title: '만 30세 전환 시 연 약 ' + fmtWon(save30) + ' 추가 인하',
        desc: '만 30세 생일이 보험 기간 도중에 있다면 생일 직후 앱에서 연령 한정 특약을 변경해 남은 기간 보험료 차액을 돌려받으실 수 있습니다.'
      });
    }

    if (state.includeOwnCar && state.carValue <= 12000000) {
      tips.push({
        badge: '🚗 중고차 자차 점검',
        tone: 'amber',
        title: '차량가액 ' + fmtMan(state.carValue) + ' 기준 자차 제외 시 연 ' + fmtWon(res.ownUpfrontWon) + ' 절약',
        desc: '차량가액이 1,000만 원 이하 노후 중고차라면 자차 보험료 대비 실제 보상 한도가 낮아 자차를 빼는 분도 많습니다. 단, 단독사고·침수·도난 수리비는 전액 자비 부담이 되니 신중히 결정하세요.'
      });
    }

    if (state.ubiScore === 'none') {
      const withUbi = estimateForProfile(Object.assign({}, state, { ubiScore: 'score80' }));
      const saveUbi = Math.max(0, res.upfrontAvg - withUbi.upfrontAvg);
      tips.push({
        badge: '📱 안전운전 점수 팁',
        tone: 'green',
        title: '티맵·카카오내비 80점 이상 달성 시 연 약 ' + fmtWon(saveUbi) + ' 즉시 할인',
        desc: '500~1,000km 주행 후 안전운전 점수 80점 이상이면 보험사별로 8~16% 선할인이 적용됩니다. 가입 중에도 점수를 채우면 중도 적용·환급이 가능합니다.'
      });
    }

    tips.push({
      badge: '🔍 실견적 비교 팁',
      tone: 'blue',
      title: '같은 조건이라도 보험사별 기본 요율이 ' + fmtMan(res.upfrontHigh - res.upfrontLow) + '까지 차이 납니다',
      desc: '위 금액은 통계 기반 추정 구간(' + fmtMan(res.upfrontLow) + ' ~ ' + fmtMan(res.upfrontHigh) + ')입니다. 만기 30일 전 보험다모아 또는 주요 다이렉트 3곳 이상에서 실제 동일 조건 견적을 비교하면 가장 저렴한 곳을 찾을 수 있습니다.'
    });

    $('ciTipsList').innerHTML = tips.map((t) =>
      '<div class="ye-action-item tone-' + t.tone + '">' +
        '<div class="ye-action-badge">' + t.badge + '</div>' +
        '<div class="ye-action-title">' + t.title + '</div>' +
        '<div class="ye-action-desc">' + t.desc + '</div>' +
      '</div>'
    ).join('');

    // 연령 × 경력별 참고표 렌더
    const matrixBody = $('ciAgeMatrixBody');
    if (matrixBody) {
      const ageKeys = ['age21', 'age24', 'age26', 'age30', 'age35', 'age50', 'age65'];
      matrixBody.innerHTML = ageKeys.map((ak) => {
        const e0 = estimateForProfile(Object.assign({}, state, { ageBand: ak, expBand: 'exp0' })).upfrontAvg;
        const e1 = estimateForProfile(Object.assign({}, state, { ageBand: ak, expBand: 'exp1' })).upfrontAvg;
        const e3 = estimateForProfile(Object.assign({}, state, { ageBand: ak, expBand: 'exp3' })).upfrontAvg;
        const isMe = ak === state.ageBand;
        return '<tr' + (isMe ? ' style="background:#f5f9ff;"' : '') + '>' +
          '<td><strong>' + AGE_FACTORS[ak].label + '</strong>' + (isMe ? ' <span class="pill pill-blue" style="font-size:0.7rem;padding:2px 6px;">선택</span>' : '') + '</td>' +
          '<td class="td-right num">' + fmtWon(e0) + '</td>' +
          '<td class="td-right num">' + fmtWon(e1) + '</td>' +
          '<td class="td-right num" style="color:var(--brand);font-weight:700;">' + fmtWon(e3) + '</td>' +
        '</tr>';
      }).join('');
    }

    // 8개사 특약·마일리지 참고표 렌더
    const tbody = $('ciTableBody');
    if (tbody) {
      const sorted = res.insurerRows.slice().sort((a, b) => (b.prePct + b.mileagePct) - (a.prePct + a.mileagePct));
      tbody.innerHTML = sorted.map((row) =>
        '<tr>' +
          '<td><strong>' + esc(row.ins.shortName) + '</strong><div style="font-size:0.74rem;color:var(--text-muted);">' + esc(row.ins.highlight) + '</div></td>' +
          '<td class="td-right num">' + row.prePct.toFixed(1) + '%</td>' +
          '<td class="td-right num" style="color:var(--brand);font-weight:700;">' + (row.mileagePct > 0 ? row.mileagePct.toFixed(1) + '%' : '-') + '</td>' +
          '<td class="td-right"><a href="' + esc(row.ins.officialUrl) + '" target="_blank" rel="noopener noreferrer" style="color:var(--brand);font-weight:700;font-size:0.82rem;">견적 확인 ↗</a></td>' +
        '</tr>'
      ).join('');
    }
  }

  /**
   * 탭 2: 사고 시 보험처리 vs 자비처리 3년 총비용 시뮬레이션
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
    const noClaimFactors = priorAcc === 0 ? [0.95, 0.90, 0.86] : [0.97, 0.93, 0.89];

    let claimMultiplier1 = exceedsThreshold ? 1.15 : 1.06;
    if (priorAcc === 1) claimMultiplier1 += exceedsThreshold ? 0.14 : 0.10;
    else if (priorAcc >= 2) claimMultiplier1 += 0.24;
    if (hasBodily) claimMultiplier1 += 0.16;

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
      yearly.push({ year: y + 1, noClaimPrem, claimPrem, delta });
    }

    const insuranceTotalCost = deductible + totalDelta;
    const selfPayTotalCost = safeRepair;
    const diff = selfPayTotalCost - insuranceTotalCost;

    return {
      deductible,
      exceedsThreshold,
      totalDelta,
      insuranceTotalCost,
      selfPayTotalCost,
      diff,
      recommend: diff > 50000 ? 'insurance' : (diff < -50000 ? 'self' : 'close'),
      yearly
    };
  }

  function findBreakEvenRepair(annualPrem, threshold, deductRate, priorAcc, hasBodily) {
    for (let cost = 100000; cost <= 5000000; cost += 50000) {
      const sim = simulateClaim(cost, annualPrem, threshold, deductRate, priorAcc, hasBodily);
      if (sim.insuranceTotalCost <= sim.selfPayTotalCost) return cost;
    }
    return 5000000;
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

    const card = $('scVerdictCard');
    const badge = $('scVerdictBadge');
    const title = $('scVerdictTitle');
    const desc = $('scVerdictDesc');

    if (sim.recommend === 'insurance') {
      if (card) card.style.borderColor = 'var(--brand)';
      if (badge) { badge.className = 'pill pill-blue'; badge.textContent = '보험처리 유리'; }
      if (title) title.textContent = '보험처리가 약 ' + fmtWon(Math.abs(sim.diff)) + ' 더 유리합니다';
      if (desc) desc.textContent = '수리비(' + fmtWon(sim.selfPayTotalCost) + ')가 자기부담금과 향후 3년 보험료 증가 합계(' + fmtWon(sim.insuranceTotalCost) + ')보다 큽니다.';
    } else if (sim.recommend === 'self') {
      if (card) card.style.borderColor = 'var(--profit)';
      if (badge) { badge.className = 'pill pill-green'; badge.textContent = '자비처리 유리'; }
      if (title) title.textContent = '자비처리가 약 ' + fmtWon(Math.abs(sim.diff)) + ' 더 유리합니다';
      if (desc) desc.textContent = '보험처리 시 자기부담금(' + fmtWon(sim.deductible) + ')과 3년 보험료 증가분(' + fmtWon(sim.totalDelta) + ')을 합치면 오히려 수리비보다 손해입니다.';
    } else {
      if (card) card.style.borderColor = '#D97706';
      if (badge) { badge.className = 'pill pill-amber'; badge.textContent = '손익 비슷 (환입 추천)'; }
      if (title) title.textContent = '자비·보험처리 차이가 ' + fmtWon(Math.abs(sim.diff)) + '으로 비슷합니다';
      if (desc) desc.textContent = '우선 보험처리 후 내년 갱신 때 실제 할증폭을 보고 환입(보험금 반납) 여부를 결정하는 것이 가장 안전합니다.';
    }

    $('scSelfPay').textContent = fmtWon(sim.selfPayTotalCost);
    $('scClaimTotal').textContent = fmtWon(sim.insuranceTotalCost);
    $('scDeductible').textContent = fmtWon(sim.deductible);
    $('scDelta3Yr').textContent = '+' + fmtWon(sim.totalDelta);
    $('scBreakEven').textContent = '약 ' + fmtMan(breakEven) + ' 이상';

    const threshBadge = $('scThresholdStatus');
    if (threshBadge) {
      threshBadge.innerHTML = sim.exceedsThreshold
        ? '<span class="pill pill-red">물적 할증기준(' + fmtMan(state.threshold) + ') 초과 → 등급 할증</span>'
        : '<span class="pill pill-gray">물적 할증기준(' + fmtMan(state.threshold) + ') 이하 → 등급 동결·3년 할인 유예</span>';
    }

    const yBody = $('scYearlyBody');
    if (yBody) {
      yBody.innerHTML = sim.yearly.map((row) =>
        '<tr>' +
          '<td><strong>' + row.year + '년차 갱신</strong></td>' +
          '<td class="td-right num">' + fmtWon(row.noClaimPrem) + '</td>' +
          '<td class="td-right num" style="color:var(--danger);font-weight:700;">' + fmtWon(row.claimPrem) + '</td>' +
          '<td class="td-right num" style="color:var(--danger);font-weight:700;">+' + fmtWon(row.delta) + '</td>' +
        '</tr>'
      ).join('') +
      '<tr style="background:#FFF7ED;font-weight:800;">' +
        '<td>3년 누적 보험료 증가</td><td class="td-right num">-</td><td class="td-right num">-</td>' +
        '<td class="td-right num" style="color:var(--danger);">+' + fmtWon(sim.totalDelta) + '</td>' +
      '</tr>';
    }
  }

  function switchTab(tabName) {
    state.tab = tabName === 'surcharge' ? 'surcharge' : 'estimate';
    const estPane = $('ciEstimatePane');
    const surPane = $('ciSurchargePane');
    if (estPane) estPane.style.display = state.tab === 'estimate' ? '' : 'none';
    if (surPane) surPane.style.display = state.tab === 'surcharge' ? '' : 'none';
    document.querySelectorAll('[data-ci-tab]').forEach((btn) => {
      const isAct = btn.getAttribute('data-ci-tab') === state.tab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
    if (state.tab === 'estimate') renderEstimateTab();
    else renderSurchargeTab();
  }

  function syncEstimateInputs() {
    $('ciCarValueInput').value = state.carValue.toLocaleString('ko-KR');
    $('ciCarValueReadout').textContent = fmtMan(state.carValue);
    $('ciKmSlider').value = String(state.annualKm);
    $('ciKmValue').textContent = state.annualKm.toLocaleString('ko-KR') + ' km';
    document.querySelectorAll('[data-ci-val]').forEach((b) => {
      b.classList.toggle('active', Number(b.getAttribute('data-ci-val')) === state.carValue);
    });
  }

  function syncSurchargeInputs() {
    $('scRepairInput').value = state.repairCost.toLocaleString('ko-KR');
    $('scRepairReadout').textContent = fmtMan(state.repairCost);
    $('scCurPremiumInput').value = state.currentPremium.toLocaleString('ko-KR');
    $('scCurPremiumReadout').textContent = fmtMan(state.currentPremium);
  }

  function bindEvents() {
    document.querySelectorAll('[data-ci-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-ci-tab')));
    });

    // 탭 1 이벤트
    $('ciCarTypeSelect').addEventListener('change', (e) => {
      state.carType = e.target.value;
      const def = CAR_TYPES[state.carType];
      if (def) {
        state.carValue = def.defaultVal;
        syncEstimateInputs();
      }
      renderEstimateTab();
    });

    const valInput = $('ciCarValueInput');
    valInput.addEventListener('input', () => {
      state.carValue = Math.min(300000000, parseWon(valInput.value));
      document.querySelectorAll('[data-ci-val]').forEach((b) => {
        b.classList.toggle('active', Number(b.getAttribute('data-ci-val')) === state.carValue);
      });
      renderEstimateTab();
    });
    valInput.addEventListener('blur', () => {
      state.carValue = Math.max(1000000, Math.min(300000000, state.carValue || 10000000));
      syncEstimateInputs();
      renderEstimateTab();
    });

    document.querySelectorAll('[data-ci-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.carValue = Number(btn.getAttribute('data-ci-val'));
        syncEstimateInputs();
        renderEstimateTab();
      });
    });

    $('ciAgeSelect').addEventListener('change', (e) => { state.ageBand = e.target.value; renderEstimateTab(); });
    $('ciExpSelect').addEventListener('change', (e) => { state.expBand = e.target.value; renderEstimateTab(); });
    $('ciScopeSelect').addEventListener('change', (e) => { state.driverScope = e.target.value; renderEstimateTab(); });
    $('ciAccSelect').addEventListener('change', (e) => { state.recentAcc = e.target.value; renderEstimateTab(); });
    $('ciOwnCarToggle').addEventListener('change', (e) => { state.includeOwnCar = e.target.checked; renderEstimateTab(); });

    $('ciKmSlider').addEventListener('input', (e) => {
      state.annualKm = Number(e.target.value);
      $('ciKmValue').textContent = state.annualKm.toLocaleString('ko-KR') + ' km';
      renderEstimateTab();
    });

    $('ciChildSelect').addEventListener('change', (e) => { state.childStage = e.target.value; renderEstimateTab(); });
    $('ciUbiSelect').addEventListener('change', (e) => { state.ubiScore = e.target.value; renderEstimateTab(); });
    $('ciBlackboxToggle').addEventListener('change', (e) => { state.hasBlackbox = e.target.checked; renderEstimateTab(); });
    $('ciAdasToggle').addEventListener('change', (e) => { state.hasAdas = e.target.checked; renderEstimateTab(); });

    // 예상 보험료를 탭 2로 바로 넘기기
    const toScBtn = $('ciToSurchargeBtn');
    if (toScBtn) {
      toScBtn.addEventListener('click', () => {
        state.currentPremium = Math.max(200000, Math.min(5000000, state.lastEstimatedAvg));
        syncSurchargeInputs();
        switchTab('surcharge');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // 탭 2 이벤트
    const repInput = $('scRepairInput');
    repInput.addEventListener('input', () => {
      state.repairCost = Math.min(30000000, parseWon(repInput.value));
      $('scRepairReadout').textContent = fmtMan(state.repairCost);
      renderSurchargeTab();
    });
    repInput.addEventListener('blur', () => { syncSurchargeInputs(); renderSurchargeTab(); });
    document.querySelectorAll('[data-sc-repair]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.repairCost = Number(btn.getAttribute('data-sc-repair'));
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    });

    const curInput = $('scCurPremiumInput');
    curInput.addEventListener('input', () => {
      const v = parseWon(curInput.value);
      if (v > 0) {
        state.currentPremium = Math.min(5000000, v);
        $('scCurPremiumReadout').textContent = fmtMan(state.currentPremium);
        renderSurchargeTab();
      }
    });
    curInput.addEventListener('blur', () => {
      state.currentPremium = Math.max(200000, Math.min(5000000, state.currentPremium));
      syncSurchargeInputs();
      renderSurchargeTab();
    });
    document.querySelectorAll('[data-sc-prem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.currentPremium = Number(btn.getAttribute('data-sc-prem'));
        syncSurchargeInputs();
        renderSurchargeTab();
      });
    });

    $('scThresholdSelect').addEventListener('change', (e) => { state.threshold = Number(e.target.value); renderSurchargeTab(); });
    $('scDeductibleSelect').addEventListener('change', (e) => { state.deductibleRate = Number(e.target.value); renderSurchargeTab(); });
    $('scPriorSelect').addEventListener('change', (e) => { state.priorAccidents = Number(e.target.value); renderSurchargeTab(); });
    $('scBodilyToggle').addEventListener('change', (e) => { state.hasBodilyInjury = e.target.checked; renderSurchargeTab(); });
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
    }

    bindEvents();
    syncEstimateInputs();
    syncSurchargeInputs();

    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'surcharge') {
      switchTab('surcharge');
    } else {
      switchTab('estimate');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
