/**
 * 파킹맵(ParkingMap) 2026 연말정산 막판 절세 계산기 엔진
 * - data/statutory-rates.json (window.__PARKING_STATUTORY__) 의 최신 시행일 요율·공제한도 자동 연동
 * - 신용카드(15%) → 체크·현금(30%) → 전통시장·대중교통(40%) 법정 공제 순서 반영
 * - 연금저축(600만) + IRP(합산 900만) 세액공제 (16.5% / 13.2%)
 * - 월세 세액공제 (총급여 8,000만 이하, 연 1,000만 한도, 18.7% / 16.5%) 및 초과 시 현금영수증 30% 전환 가이드
 * - 주택청약저축 소득공제 (총급여 7,000만 이하, 연 300만 × 40%) + 고향사랑기부제 10만 전액공제
 * - 실제 결정세액(산출세액 - 근로소득·자녀세액공제) 상한을 반영해 과납입 방지
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  let ACTIVE = {
    year: 2026,
    pensionRate: 0.0475,
    pensionMinBase: 410000,
    pensionMaxBase: 6590000,
    healthRate: 0.03595,
    healthMaxFee: 4591740,
    ltcRateOfHealth: 0.1314,
    empRate: 0.009,
    yearEndTax: {
      cardThresholdPct: 0.25,
      creditCardRate: 0.15,
      debitCashRate: 0.30,
      cultureRate: 0.30,
      marketTransitRate: 0.40,
      cardBasicCapUnder70m: 3000000,
      cardBasicCapOver70m: 2500000,
      cardExtraCapUnder70m: 3000000,
      cardExtraCapOver70m: 2000000,
      cardSalaryTier: 70000000,
      pensionSavingsCap: 6000000,
      pensionIrpTotalCap: 9000000,
      pensionSalaryTier: 55000000,
      pensionCreditRateLow: 0.165,
      pensionCreditRateHigh: 0.132,
      isaTransferBonusCap: 3000000,
      rentSalaryMax: 80000000,
      rentSalaryTier: 55000000,
      rentAnnualCap: 10000000,
      rentCreditRateLow: 0.187,
      rentCreditRateHigh: 0.165,
      housingSubSalaryMax: 70000000,
      housingSubAnnualCap: 3000000,
      housingSubDedRate: 0.40,
      hometownFullCreditCap: 100000,
      hometownExcessCreditRate: 0.165
    }
  };

  function resolveStatutory() {
    const src = window.__PARKING_STATUTORY__;
    if (!src || !Array.isArray(src.schedules) || src.schedules.length === 0) return;
    const today = new Date().toISOString().slice(0, 10);
    const eligible = src.schedules
      .filter((s) => !s.effectiveFrom || s.effectiveFrom <= today)
      .sort((a, b) => String(b.effectiveFrom || '').localeCompare(String(a.effectiveFrom || '')));
    const picked = eligible[0] || src.schedules[0];
    if (picked) {
      ACTIVE = Object.assign({}, ACTIVE, picked, {
        yearEndTax: Object.assign({}, ACTIVE.yearEndTax, picked.yearEndTax || {})
      });
    }
  }

  const state = {
    salary: 50000000,
    dependents: 1,
    children: 0,
    creditCard: 10000000,
    debitCash: 5000000,
    marketTransit: 1500000,
    pensionSavings: 3000000,
    irp: 1000000,
    annualRent: 0,
    housingSub: 0,
    homeless: true,
    hometown10: true
  };

  function $(id) { return document.getElementById(id); }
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

  // 종합소득세 8구간 산출세액 (국세 기준) & 한계세율(지방세 포함)
  function calcProgressiveTax(taxBase) {
    const b = Math.max(0, taxBase);
    let tax = 0;
    let marginal = 0.06;
    if (b <= 14000000) { tax = b * 0.06; marginal = 0.06; }
    else if (b <= 50000000) { tax = 840000 + (b - 14000000) * 0.15; marginal = 0.15; }
    else if (b <= 88000000) { tax = 6240000 + (b - 50000000) * 0.24; marginal = 0.24; }
    else if (b <= 150000000) { tax = 15360000 + (b - 88000000) * 0.35; marginal = 0.35; }
    else if (b <= 300000000) { tax = 37060000 + (b - 150000000) * 0.38; marginal = 0.38; }
    else if (b <= 500000000) { tax = 94060000 + (b - 300000000) * 0.40; marginal = 0.40; }
    else if (b <= 1000000000) { tax = 174060000 + (b - 500000000) * 0.42; marginal = 0.42; }
    else { tax = 384060000 + (b - 1000000000) * 0.45; marginal = 0.45; }
    return { nationalTax: Math.round(tax), marginalWithLocal: +(marginal * 1.1).toFixed(4) };
  }

  // 근로소득공제 + 4대보험(연간) + 인적공제 → 추가 소득공제 적용 전 기본 과세표준 계산
  function calcBaselineTaxProfile(salary, dependents, children) {
    const gross = Math.max(0, salary);
    let earnedDed = 0;
    if (gross <= 5000000) earnedDed = gross * 0.7;
    else if (gross <= 15000000) earnedDed = 3500000 + (gross - 5000000) * 0.4;
    else if (gross <= 45000000) earnedDed = 7500000 + (gross - 15000000) * 0.15;
    else if (gross <= 100000000) earnedDed = 12000000 + (gross - 45000000) * 0.05;
    else earnedDed = 14750000 + (gross - 100000000) * 0.02;
    earnedDed = Math.min(20000000, earnedDed);

    const earnedIncome = Math.max(0, gross - earnedDed);
    const monthlyGross = Math.round(gross / 12);
    const pensionBase = monthlyGross === 0
      ? 0
      : Math.min(ACTIVE.pensionMaxBase, Math.max(ACTIVE.pensionMinBase, monthlyGross));
    const annualPension = floor10(pensionBase * ACTIVE.pensionRate) * 12;
    const annualHealth = Math.min(ACTIVE.healthMaxFee, floor10(monthlyGross * ACTIVE.healthRate)) * 12;
    const annualLtc = floor10((annualHealth / 12) * ACTIVE.ltcRateOfHealth) * 12;
    const annualEmp = floor10(monthlyGross * ACTIVE.empRate) * 12;
    const annualInsuranceDed = annualPension + annualHealth + annualLtc + annualEmp;

    const personalDed = Math.max(1, dependents) * 1500000;
    const baseTaxable = Math.max(0, earnedIncome - personalDed - annualInsuranceDed);

    const baseProg = calcProgressiveTax(baseTaxable);
    const calcTax = baseProg.nationalTax;

    // 근로소득세액공제
    let earnedTaxCredit = calcTax <= 1300000 ? calcTax * 0.55 : 715000 + (calcTax - 1300000) * 0.3;
    let creditCap = 740000;
    if (gross > 33000000 && gross <= 70000000) {
      creditCap = Math.max(660000, 740000 - (gross - 33000000) * 0.008);
    } else if (gross > 70000000 && gross <= 120000000) {
      creditCap = Math.max(500000, 660000 - (gross - 70000000) * 0.5);
    } else if (gross > 120000000) {
      creditCap = Math.max(200000, 500000 - (gross - 120000000) * 0.5);
    }
    earnedTaxCredit = Math.min(earnedTaxCredit, creditCap);

    // 자녀세액공제 (2025~2026: 1명 25만, 2명 55만, 3명+ 55만+(n-2)*40만)
    let childCredit = 0;
    if (children === 1) childCredit = 250000;
    else if (children === 2) childCredit = 550000;
    else if (children >= 3) childCredit = 550000 + (children - 2) * 400000;

    // 표준세액공제 13만원 (국세) 반영 전, 연말정산 항목 적용 전 기본 결정세액(지방소득세 포함)
    const baseDeterminedNational = Math.max(0, calcTax - earnedTaxCredit - childCredit);
    const baseDeterminedTotal = Math.round(baseDeterminedNational * 1.1);

    return {
      earnedIncome,
      annualInsuranceDed,
      personalDed,
      baseTaxable,
      marginalWithLocal: baseProg.marginalWithLocal,
      baseDeterminedTotal,
      earnedTaxCredit,
      childCredit
    };
  }

  // 신용·체크·전통시장 카드 소득공제 (공제율 낮은 신용카드부터 25% 문턱 차감)
  function calcCardDeduction(salary, credit, debit, market) {
    const ye = ACTIVE.yearEndTax;
    const threshold = Math.round(salary * ye.cardThresholdPct);
    const totalSpent = credit + debit + market;

    let rem = threshold;
    const usedCreditForThresh = Math.min(credit, rem); rem -= usedCreditForThresh;
    const usedDebitForThresh = Math.min(debit, rem); rem -= usedDebitForThresh;
    const usedMarketForThresh = Math.min(market, rem); rem -= usedMarketForThresh;

    const excessCredit = Math.max(0, credit - usedCreditForThresh);
    const excessDebit = Math.max(0, debit - usedDebitForThresh);
    const excessMarket = Math.max(0, market - usedMarketForThresh);

    const basicCap = salary <= ye.cardSalaryTier ? ye.cardBasicCapUnder70m : ye.cardBasicCapOver70m;
    const extraCap = salary <= ye.cardSalaryTier ? ye.cardExtraCapUnder70m : ye.cardExtraCapOver70m;

    const rawBasic = excessCredit * ye.creditCardRate + excessDebit * ye.debitCashRate;
    const rawMarket = excessMarket * ye.marketTransitRate;

    const basicDed = Math.min(basicCap, rawBasic + rawMarket);
    const overflowBasic = Math.max(0, (rawBasic + rawMarket) - basicCap);
    // 기본한도 초과분 중 전통시장·대중교통 해당분은 추가한도로 구제
    const extraDed = Math.min(extraCap, Math.min(rawMarket, overflowBasic));
    const totalDed = Math.round(basicDed + extraDed);

    const remainToThreshold = Math.max(0, threshold - totalSpent);
    const remainBasicRoom = Math.max(0, basicCap - Math.min(basicCap, rawBasic + rawMarket));
    const debitNeededForBasicCap = remainBasicRoom > 0
      ? Math.ceil(remainBasicRoom / ye.debitCashRate)
      : 0;

    return {
      threshold,
      totalSpent,
      remainToThreshold,
      basicCap,
      extraCap,
      basicDed: Math.round(basicDed),
      extraDed: Math.round(extraDed),
      totalDed,
      remainBasicRoom: Math.round(remainBasicRoom),
      debitNeededForBasicCap
    };
  }

  function evaluateAll() {
    const ye = ACTIVE.yearEndTax;
    const base = calcBaselineTaxProfile(state.salary, state.dependents, state.children);

    // 1) 월세 세액공제 vs 8,000만 초과 현금영수증 전환 판정
    const rentEligible = state.homeless && state.salary > 0 && state.salary <= ye.rentSalaryMax;
    const rentConvertToCashReceipt = !rentEligible && state.homeless && state.annualRent > 0;
    const effectiveDebit = state.debitCash + (rentConvertToCashReceipt ? state.annualRent : 0);

    // 2) 카드 소득공제
    const card = calcCardDeduction(state.salary, state.creditCard, effectiveDebit, state.marketTransit);

    // 3) 주택청약저축 소득공제 (총급여 7,000만 이하 무주택 세대주)
    const housingEligible = state.homeless && state.salary > 0 && state.salary <= ye.housingSubSalaryMax;
    const housingPaidCapped = housingEligible ? Math.min(ye.housingSubAnnualCap, state.housingSub) : 0;
    const housingDed = Math.round(housingPaidCapped * ye.housingSubDedRate);

    // 4) 소득공제(카드 + 청약) 반영 후 실제 세금 절감액 (누진구간 이동까지 정확 반영)
    const totalIncomeDed = card.totalDed + housingDed;
    const afterTaxable = Math.max(0, base.baseTaxable - totalIncomeDed);
    const afterProg = calcProgressiveTax(afterTaxable);
    const baseNational = calcProgressiveTax(base.baseTaxable).nationalTax;
    const incomeDedTaxSavingTotal = Math.round(Math.max(0, baseNational - afterProg.nationalTax) * 1.1);

    // 카드 vs 청약 비례 배분
    const cardTaxSaving = totalIncomeDed > 0
      ? Math.round(incomeDedTaxSavingTotal * (card.totalDed / totalIncomeDed))
      : 0;
    const housingTaxSaving = Math.max(0, incomeDedTaxSavingTotal - cardTaxSaving);

    // 소득공제 반영 후 남은 결정세액 상한 (지방세 포함)
    const afterNationalAfterBasicCredits = Math.max(0, afterProg.nationalTax - base.earnedTaxCredit - base.childCredit);
    const remainingTaxCapForCredits = Math.round(afterNationalAfterBasicCredits * 1.1);

    // 5) 연금저축 + IRP 세액공제
    const pensionRate = state.salary <= ye.pensionSalaryTier ? ye.pensionCreditRateLow : ye.pensionCreditRateHigh;
    const pensionRecog = Math.min(ye.pensionSavingsCap, state.pensionSavings);
    const irpTotalRecog = Math.min(ye.pensionIrpTotalCap, pensionRecog + state.irp);
    const pensionCreditRaw = Math.round(irpTotalRecog * pensionRate);
    const pensionRoomWon = Math.max(0, ye.pensionIrpTotalCap - irpTotalRecog);
    const pensionMaxCreditRaw = Math.round(ye.pensionIrpTotalCap * pensionRate);

    // 6) 월세 세액공제
    const rentRate = state.salary <= ye.rentSalaryTier ? ye.rentCreditRateLow : ye.rentCreditRateHigh;
    const rentPaidCapped = rentEligible ? Math.min(ye.rentAnnualCap, state.annualRent) : 0;
    const rentCreditRaw = Math.round(rentPaidCapped * rentRate);
    const rentMaxCreditRaw = rentEligible ? Math.round(ye.rentAnnualCap * rentRate) : 0;

    // 7) 고향사랑기부제 10만 원 (전액 세액공제 + 3만 원 답례품)
    const hometownCreditRaw = state.hometown10 ? ye.hometownFullCreditCap : 0;
    const hometownGiftValue = state.hometown10 ? 30000 : 0;

    // 8) 결정세액 상한 캡 적용 (세액공제 합계는 남은 결정세액을 넘을 수 없음)
    const totalTaxCreditsRaw = pensionCreditRaw + rentCreditRaw + hometownCreditRaw;
    const totalTaxCreditsActual = Math.min(remainingTaxCapForCredits, totalTaxCreditsRaw);
    const creditCappedLost = Math.max(0, totalTaxCreditsRaw - totalTaxCreditsActual);

    // 실제 총 절세(환급) 효과 = 소득공제 절세 + 결정세액 한도 내 세액공제
    const totalTaxSavingActual = Math.min(base.baseDeterminedTotal, incomeDedTaxSavingTotal + totalTaxCreditsActual);

    // 9) 12월 31일 전 추가 행동 시 최대 추가 환급 여력 (결정세액 남은 여유 한도 내)
    const remainingCapAfterCurrent = Math.max(0, remainingTaxCapForCredits - totalTaxCreditsActual);
    const extraPensionPotentialRaw = Math.round(pensionRoomWon * pensionRate);
    const extraHometownPotentialRaw = state.hometown10 ? 0 : ye.hometownFullCreditCap;
    const extraCardPotentialRaw = Math.round(card.remainBasicRoom * afterProg.marginalWithLocal);
    const extraUpsideCapped = Math.min(
      remainingCapAfterCurrent,
      extraPensionPotentialRaw + extraHometownPotentialRaw + extraCardPotentialRaw
    );
    // 결정세액 낭비 없이 넣을 수 있는 최적 연금/IRP 추가 납입액
    const optimalExtraPensionDeposit = pensionRate > 0
      ? Math.min(pensionRoomWon, Math.floor(remainingCapAfterCurrent / pensionRate))
      : 0;

    return {
      base,
      card,
      afterProg,
      rentEligible,
      rentConvertToCashReceipt,
      housingEligible,
      housingDed,
      cardTaxSaving,
      housingTaxSaving,
      incomeDedTaxSavingTotal,
      pensionRate,
      irpTotalRecog,
      pensionRoomWon,
      pensionCreditRaw,
      pensionMaxCreditRaw,
      rentRate,
      rentPaidCapped,
      rentCreditRaw,
      rentMaxCreditRaw,
      hometownCreditRaw,
      hometownGiftValue,
      remainingTaxCapForCredits,
      totalTaxCreditsRaw,
      totalTaxCreditsActual,
      creditCappedLost,
      totalTaxSavingActual,
      remainingCapAfterCurrent,
      extraPensionPotentialRaw,
      extraHometownPotentialRaw,
      extraCardPotentialRaw,
      extraUpsideCapped,
      optimalExtraPensionDeposit
    };
  }

  function render() {
    const r = evaluateAll();
    const ye = ACTIVE.yearEndTax;

    // 입력 옆 한글 읽기 보조
    $('yeSalaryReadout').textContent = fmtMan(state.salary);
    $('yeCreditReadout').textContent = fmtMan(state.creditCard);
    $('yeDebitReadout').textContent = fmtMan(state.debitCash);
    $('yeMarketReadout').textContent = fmtMan(state.marketTransit);
    $('yePensionReadout').textContent = fmtMan(state.pensionSavings);
    $('yeIrpReadout').textContent = fmtMan(state.irp);
    $('yeRentReadout').textContent = fmtMan(state.annualRent);
    $('yeHousingReadout').textContent = fmtMan(state.housingSub);
    $('yeThresholdBadge').textContent = '25% 문턱 ' + fmtMan(r.card.threshold);

    // 히어로 & KPI
    $('yeHeroEyebrow').textContent = ACTIVE.year + ' 귀속 연말정산 · 12월 31일 전 막판 절세 처방';
    $('yeKpiLabel').textContent = ACTIVE.year + ' 연말정산 예상 총 절세(환급) 효과';
    $('yeBracketPill').textContent = '한계세율 ' + (r.afterProg.marginalWithLocal * 100).toFixed(1) + '% 구간';
    $('yeTotalSaving').textContent = '연 ' + fmtWon(r.totalTaxSavingActual);

    const bonusText = r.hometownGiftValue > 0 ? ' (+ 고향사랑 답례품 3만원 별도)' : '';
    $('yeTotalSubline').textContent =
      '소득공제 절세 ' + fmtWon(r.incomeDedTaxSavingTotal) +
      ' + 세액공제 ' + fmtWon(r.totalTaxCreditsActual) + bonusText;

    // 12월 31일 전 추가 절세 여력 배너
    if (state.salary <= 0) {
      $('yeUpsideTitle').textContent = '연봉(총급여)을 입력해 주세요';
      $('yeUpsideDesc').textContent = '총급여를 입력하면 카드 25% 문턱과 연금·IRP 추가 환급 여력을 자동 계산합니다.';
    } else if (r.extraUpsideCapped > 10000) {
      $('yeUpsideTitle').textContent = '⚡ 12월 31일 전 최대 +' + fmtWon(r.extraUpsideCapped) + ' 더 돌려받을 수 있어요!';
      const parts = [];
      if (r.optimalExtraPensionDeposit > 0) {
        parts.push('연금·IRP ' + fmtMan(r.optimalExtraPensionDeposit) + ' 추가 납입(+' + fmtWon(Math.round(r.optimalExtraPensionDeposit * r.pensionRate)) + ')');
      }
      if (r.card.remainBasicRoom > 0 && r.card.debitNeededForBasicCap > 0) {
        parts.push('남은 지출 체크카드(30%) 결제');
      }
      if (!state.hometown10) {
        parts.push('고향사랑기부 10만원(+10만 환급 & 3만 답례품)');
      }
      $('yeUpsideDesc').textContent = parts.length > 0
        ? '추천 행동: ' + parts.join(' · ')
        : '현재 한도 여유분을 채우면 추가 세액 환급이 가능합니다.';
    } else if (r.remainingCapAfterCurrent === 0 && r.base.baseDeterminedTotal > 0) {
      $('yeUpsideTitle').textContent = '✅ 결정세액 0원 달성! 이미 낸 세금을 100% 돌려받는 구간입니다';
      $('yeUpsideDesc').textContent = '추가로 연금·IRP나 기부금을 더 넣어도 환급액이 늘어나지 않으므로, 올해는 추가 납입을 멈추는 게 유리합니다.';
    } else {
      $('yeUpsideTitle').textContent = '✅ 주요 세액공제 한도를 거의 완벽하게 채우셨습니다!';
      $('yeUpsideDesc').textContent = '연금·IRP 900만 한도와 카드 기본한도를 알차게 활용 중입니다. 남은 기간은 전통시장·대중교통(40%)이나 혜택 좋은 신용카드를 활용하세요.';
    }

    // 결정세액 상한 경고
    const capWarnEl = $('yeCapWarn');
    if (r.creditCappedLost > 1000) {
      capWarnEl.hidden = false;
      capWarnEl.innerHTML =
        '<strong>⚠️ 결정세액 상한 주의:</strong> 입력하신 세액공제 합계(' + fmtWon(r.totalTaxCreditsRaw) +
        ')가 예상 결정세액(' + fmtWon(r.remainingTaxCapForCredits) + ')을 <strong>' + fmtWon(r.creditCappedLost) +
        '</strong> 초과합니다. 초과분은 환급되지 않으므로 연금·IRP 납입액을 조정하는 것이 유리합니다.';
    } else {
      capWarnEl.hidden = true;
    }

    // 3개 KPI 박스
    $('yeKpiPension').textContent = fmtWon(r.pensionCreditRaw);
    $('yeKpiPensionSub').textContent = '공제율 ' + (r.pensionRate * 100).toFixed(1) + '% · 여유 ' + fmtMan(r.pensionRoomWon);

    $('yeKpiCard').textContent = fmtWon(r.cardTaxSaving + r.housingTaxSaving);
    $('yeKpiCardSub').textContent = '카드공제 ' + fmtMan(r.card.totalDed) + (r.housingDed > 0 ? ' + 청약 ' + fmtMan(r.housingDed) : '');

    $('yeKpiRent').textContent = fmtWon(r.rentCreditRaw + r.hometownCreditRaw);
    $('yeKpiRentSub').textContent = r.rentConvertToCashReceipt
      ? '월세→현금영수증 30% 전환'
      : (r.rentCreditRaw > 0 ? '월세 ' + (r.rentRate * 100).toFixed(1) + '%' : '월세 0원') + (state.hometown10 ? ' · 기부 +3만 답례품' : '');

    // 카드 25% 프로그레스 바
    const pct = r.card.threshold > 0 ? Math.min(100, Math.round((r.card.totalSpent / r.card.threshold) * 100)) : 100;
    $('yeCardProgressFill').style.width = pct + '%';
    $('yeCardProgressFill').className = 'ye-progress-fill' + (r.card.remainToThreshold === 0 ? ' over' : '');
    $('yeCardProgressText').textContent = r.card.remainToThreshold === 0
      ? '문턱 돌파 (+' + fmtMan(r.card.totalSpent - r.card.threshold) + ' 공제 적용 중)'
      : pct + '% (문턱까지 ' + fmtMan(r.card.remainToThreshold) + ' 남음)';
    $('yeCardSpentLabel').textContent = '총 사용액 ' + fmtMan(r.card.totalSpent);
    $('yeCardThresholdLabel').textContent = '25% 기준 ' + fmtMan(r.card.threshold);

    // 카드 상태 필
    const statusPill = $('yeCardStatusPill');
    if (r.card.remainToThreshold > 0) {
      statusPill.textContent = '신용카드 구간';
      statusPill.className = 'pill pill-blue';
    } else if (r.card.remainBasicRoom > 0) {
      statusPill.textContent = '체크카드 황금구간';
      statusPill.className = 'pill pill-green';
    } else {
      statusPill.textContent = '기본한도 100% 달성';
      statusPill.className = 'pill pill-amber';
    }

    // 맞춤 액션 플랜 카드 렌더
    const actions = [];

    // Action 1: 카드 전략
    if (r.card.remainToThreshold > 0) {
      actions.push({
        badge: '💳 카드 전략',
        tone: 'blue',
        title: '아직 총급여 25%까지 ' + fmtMan(r.card.remainToThreshold) + ' 남았습니다',
        desc: '최저사용 기준(25%) 미만은 어떤 카드를 써도 소득공제가 0원입니다. 남은 ' + fmtMan(r.card.remainToThreshold) +
          '까지는 포인트·할인 혜택이 좋은 <strong>신용카드</strong>를 먼저 쓰시고, 25%를 넘기는 순간부터 <strong>체크카드·현금영수증(30%)</strong>으로 갈아타세요.'
      });
    } else if (r.card.remainBasicRoom > 0) {
      actions.push({
        badge: '💳 카드 황금구간',
        tone: 'green',
        title: '남은 연말 지출은 체크카드·현금영수증(30%)으로 결제하세요',
        desc: '이미 25% 문턱을 넘겼습니다! 기본공제 한도(' + fmtMan(r.card.basicCap) + ')까지 <strong>' + fmtMan(r.card.remainBasicRoom) +
          '</strong>의 공제 여력이 남아 있으며, 체크카드·현금영수증으로 약 <strong>' + fmtMan(r.card.debitNeededForBasicCap) +
          '</strong> 더 결제하면 한도를 꽉 채워 최대 <strong>' + fmtWon(r.extraCardPotentialRaw) + '</strong> 추가 절세가 가능합니다.'
      });
    } else {
      actions.push({
        badge: '💳 한도 달성',
        tone: 'amber',
        title: '카드 기본한도(' + fmtMan(r.card.basicCap) + ') 100% 달성! 추가한도만 챙기세요',
        desc: '일반 신용·체크카드는 더 써도 소득공제가 늘어나지 않습니다. 이제 일반 결제는 <strong>혜택 좋은 신용카드</strong>를 쓰고, <strong>전통시장·대중교통(40% · 추가한도 ' + fmtMan(r.card.extraCap) + ')</strong>만 별도 공제로 챙기세요.'
      });
    }

    // Action 2: 연금저축·IRP 전략
    if (r.pensionRoomWon > 0) {
      if (r.optimalExtraPensionDeposit > 0) {
        const expectedBack = Math.round(r.optimalExtraPensionDeposit * r.pensionRate);
        const capHint = r.optimalExtraPensionDeposit < r.pensionRoomWon
          ? ' (결정세액 한도상 ' + fmtMan(r.optimalExtraPensionDeposit) + '까지만 넣는 게 낭비 없는 최적액입니다)'
          : '';
        actions.push({
          badge: '🏦 연금·IRP 막판 납입',
          tone: 'blue',
          title: '12월 31일 전 ' + fmtMan(r.optimalExtraPensionDeposit) + ' 추가 납입 시 +' + fmtWon(expectedBack) + ' 확정 환급',
          desc: '현재 ' + fmtMan(r.irpTotalRecog) + ' 납입 중(한도 900만). ' +
            '<strong>' + (r.pensionRate * 100).toFixed(1) + '%</strong> 세액공제가 즉시 적용됩니다' + capHint +
            '. 연금저축 600만 우선 채운 뒤 나머지를 IRP로 채우는 구성을 추천합니다.'
        });
      } else {
        actions.push({
          badge: '🏦 연금·IRP 납입 주의',
          tone: 'amber',
          title: '한도 여유(' + fmtMan(r.pensionRoomWon) + ')는 있지만 이미 결정세액이 0원입니다',
          desc: '현재 다른 공제만으로도 납부할 세금이 0원에 도달했습니다. 올해 연금·IRP에 추가 납입해도 세액공제 환급이 늘어나지 않으므로 내년으로 미루는 것이 유리합니다.'
        });
      }
    } else {
      actions.push({
        badge: '🏦 연금·IRP 풀납입',
        tone: 'green',
        title: '연금·IRP 900만 원 한도 100% 완료 (' + fmtWon(r.pensionCreditRaw) + ' 공제)',
        desc: '만기 3년 이상 된 ISA 계좌가 있다면 만기 후 60일 내 연금계좌로 이체해 <strong>최대 300만 원 추가 세액공제(+' + fmtWon(Math.round(ye.isaTransferBonusCap * r.pensionRate)) + ')</strong> 보너스를 노려보세요.'
      });
    }

    // Action 3: 월세 또는 현금영수증 전환 전략
    if (r.rentConvertToCashReceipt) {
      actions.push({
        badge: '🏠 월세 꿀팁 (초과자)',
        tone: 'green',
        title: '총급여 8,000만 초과! 월세 ' + fmtMan(state.annualRent) + '을 현금영수증(30%)으로 전환하세요',
        desc: '월세 세액공제(총급여 8,000만 이하)는 대상 밖이지만, 홈택스 <strong>주택임차료 현금영수증</strong>을 신청하면 월세 전액이 30% 소득공제에 자동 합산됩니다(위 계산에 이미 반영됨).'
      });
    } else if (r.rentEligible && state.annualRent > 0) {
      actions.push({
        badge: '🏠 월세 세액공제',
        tone: 'green',
        title: '월세 ' + fmtMan(r.rentPaidCapped) + ' × ' + (r.rentRate * 100).toFixed(1) + '% = ' + fmtWon(r.rentCreditRaw) + ' 환급',
        desc: '임대차계약서 사본, 주민등록등본(전입신고 필수), 계좌이체 내역서만 회사에 제출하면 집주인 동의 없이도 공제받을 수 있습니다.'
      });
    }

    // Action 4: 고향사랑기부제
    if (!state.hometown10 && r.remainingCapAfterCurrent >= 100000) {
      actions.push({
        badge: '🎁 12월 보너스 팁',
        tone: 'green',
        title: '고향사랑기부제 10만 원 참여 시 전액 환급 + 3만 원 답례품 공짜',
        desc: '결정세액 여유가 충분하므로 12월 31일 전 타 지자체에 10만 원 기부 시 10만 원 전액 세액공제 + 3만 원 답례품(한우·쌀·상품권 등)으로 실질 +3만 원 확정 이득입니다.'
      });
    }

    $('yeActionList').innerHTML = actions.map(function (a) {
      return '<div class="ye-action-item tone-' + a.tone + '">' +
        '<div class="ye-action-badge">' + a.badge + '</div>' +
        '<div class="ye-action-title">' + a.title + '</div>' +
        '<div class="ye-action-desc">' + a.desc + '</div>' +
        '</div>';
    }).join('');

    // 상세 테이블 렌더
    const maxCardDed = r.card.basicCap;
    const maxCardSaving = Math.round(maxCardDed * r.afterProg.marginalWithLocal);
    const maxHousingSaving = r.housingEligible
      ? Math.round(ye.housingSubAnnualCap * ye.housingSubDedRate * r.afterProg.marginalWithLocal)
      : 0;

    const rows = [
      {
        name: '신용·체크·전통시장 카드',
        sub: '소득공제 ' + fmtMan(r.card.totalDed) + ' (기본한도 ' + fmtMan(r.card.basicCap) + ')',
        cur: fmtWon(r.cardTaxSaving),
        rem: r.card.remainBasicRoom > 0 ? '+' + fmtWon(r.extraCardPotentialRaw) : '한도 달성',
        max: fmtWon(Math.max(r.cardTaxSaving, maxCardSaving))
      },
      {
        name: '연금저축 · 개인형 IRP',
        sub: '납입 ' + fmtMan(r.irpTotalRecog) + ' / 900만 (' + (r.pensionRate * 100).toFixed(1) + '%)',
        cur: fmtWon(r.pensionCreditRaw),
        rem: r.pensionRoomWon > 0 ? '+' + fmtWon(r.extraPensionPotentialRaw) : '한도 달성',
        max: fmtWon(r.pensionMaxCreditRaw)
      },
      {
        name: '월세 세액공제 (무주택)',
        sub: r.rentEligible
          ? '공제율 ' + (r.rentRate * 100).toFixed(1) + '% (한도 1,000만)'
          : (r.rentConvertToCashReceipt ? '현금영수증 30%로 합산됨' : '총급여 8,000만 초과/유주택'),
        cur: fmtWon(r.rentCreditRaw),
        rem: r.rentEligible && state.annualRent < ye.rentAnnualCap
          ? '+' + fmtWon(r.rentMaxCreditRaw - r.rentCreditRaw)
          : '-',
        max: r.rentEligible ? fmtWon(r.rentMaxCreditRaw) : '-'
      },
      {
        name: '주택청약종합저축 (40%)',
        sub: r.housingEligible ? '소득공제 ' + fmtMan(r.housingDed) + ' (연 300만 한도)' : '총급여 7,000만 초과/유주택',
        cur: fmtWon(r.housingTaxSaving),
        rem: r.housingEligible && state.housingSub < ye.housingSubAnnualCap
          ? '+' + fmtWon(Math.max(0, maxHousingSaving - r.housingTaxSaving))
          : '-',
        max: r.housingEligible ? fmtWon(maxHousingSaving) : '-'
      },
      {
        name: '고향사랑기부제 (10만원)',
        sub: '전액 세액공제 + 3만 원 답례품',
        cur: fmtWon(r.hometownCreditRaw),
        rem: state.hometown10 ? '적용 중' : '+100,000원',
        max: '100,000원 (+답례품)'
      }
    ];

    $('yeDetailBody').innerHTML = rows.map(function (row) {
      return '<tr>' +
        '<td><strong>' + row.name + '</strong><div style="font-size:0.75rem;color:var(--text-muted);margin-top:2px;">' + row.sub + '</div></td>' +
        '<td class="num" style="text-align:right;font-weight:700;">' + row.cur + '</td>' +
        '<td class="num" style="text-align:right;color:var(--brand);font-weight:600;">' + row.rem + '</td>' +
        '<td class="num" style="text-align:right;color:var(--text-secondary);">' + row.max + '</td>' +
        '</tr>';
    }).join('');

    $('yeTaxBaseNote').textContent =
      '* 예상 과세표준 ' + fmtMan(Math.max(0, r.base.baseTaxable - r.card.totalDed - r.housingDed)) +
      ' · 공제 전 예상 결정세액(지방세 포함) ' + fmtWon(r.base.baseDeterminedTotal) +
      ' · ' + ACTIVE.year + '년 4대보험 요율(국민연금 ' + (ACTIVE.pensionRate * 100).toFixed(2) + '%, 건강보험 ' + (ACTIVE.healthRate * 100).toFixed(3) + '%) 자동 반영';
  }

  function bindMoneyInput(id, key, onAfter) {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', function () {
      state[key] = parseWon(el.value);
      if (onAfter) onAfter();
      render();
    });
    el.addEventListener('blur', function () {
      el.value = state[key].toLocaleString('ko-KR');
    });
  }

  function bindEvents() {
    bindMoneyInput('yeSalaryInput', 'salary', function () {
      document.querySelectorAll('[data-ye-sal]').forEach(function (b) {
        b.classList.toggle('active', parseInt(b.dataset.yeSal, 10) === state.salary);
      });
    });
    bindMoneyInput('yeCreditInput', 'creditCard');
    bindMoneyInput('yeDebitInput', 'debitCash');
    bindMoneyInput('yeMarketInput', 'marketTransit');
    bindMoneyInput('yePensionInput', 'pensionSavings');
    bindMoneyInput('yeIrpInput', 'irp');
    bindMoneyInput('yeRentInput', 'annualRent', function () {
      document.querySelectorAll('[data-ye-rent]').forEach(function (b) {
        b.classList.toggle('active', parseInt(b.dataset.yeRent, 10) === state.annualRent);
      });
    });
    bindMoneyInput('yeHousingInput', 'housingSub');

    document.querySelectorAll('[data-ye-sal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.salary = parseInt(btn.dataset.yeSal, 10);
        $('yeSalaryInput').value = state.salary.toLocaleString('ko-KR');
        document.querySelectorAll('[data-ye-sal]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        render();
      });
    });

    document.querySelectorAll('[data-ye-rent]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.annualRent = parseInt(btn.dataset.yeRent, 10);
        $('yeRentInput').value = state.annualRent.toLocaleString('ko-KR');
        document.querySelectorAll('[data-ye-rent]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        render();
      });
    });

    const fillBtn = $('yeFillPensionBtn');
    if (fillBtn) {
      fillBtn.addEventListener('click', function () {
        state.pensionSavings = ACTIVE.yearEndTax.pensionSavingsCap;
        state.irp = Math.max(0, ACTIVE.yearEndTax.pensionIrpTotalCap - state.pensionSavings);
        $('yePensionInput').value = state.pensionSavings.toLocaleString('ko-KR');
        $('yeIrpInput').value = state.irp.toLocaleString('ko-KR');
        render();
      });
    }

    $('yeDependentsSelect').addEventListener('change', function (e) {
      state.dependents = parseInt(e.target.value, 10) || 1;
      render();
    });
    $('yeChildrenSelect').addEventListener('change', function (e) {
      state.children = parseInt(e.target.value, 10) || 0;
      render();
    });
    $('yeHomelessToggle').addEventListener('change', function (e) {
      state.homeless = e.target.checked;
      render();
    });
    $('yeHometownToggle').addEventListener('change', function (e) {
      state.hometown10 = e.target.checked;
      render();
    });
  }

  function init() {
    resolveStatutory();
    bindEvents();
    render();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
