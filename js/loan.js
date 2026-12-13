/**
 * 파킹맵(ParkingMap) 대출 이자 · 3가지 상환방식 비교 · 중도상환수수료 계산기
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    activeTab: 'repay', // 'repay' | 'prepay'
    principal: 200000000,
    termUnit: 'year', // 'year' | 'month'
    termValue: 30,
    graceMonths: 0,
    annualRate: 4.2,
    method: 'equal_pmt', // 'equal_pmt' | 'equal_prin' | 'bullet'
    scheduleView: 'yearly', // 'yearly' | 'monthly'
    // 중도상환수수료
    prepayAmount: 30000000,
    prepayFeeRate: 0.7,
    prepayLoanRate: 4.2,
    prepayTotalDays: 1095,
    prepayElapsedMonths: 12,
    // 대환대출(갈아타기) 손익 판정
    refiBalance: 200000000,
    refiOldRate: 4.8,
    refiNewRate: 3.9,
    refiYears: 20,
    refiFeeRate: 0.7,
    refiElapsedMonths: 12,
    refiExtraCost: 150000
  };

  const dom = {};

  function cacheDom() {
    const ids = [
      'repayPane', 'prepayPane', 'refiPane',
      'loanAmountInput', 'loanAmountReadout', 'loanAmountSlider', 'loanResetBtn',
      'loanTermSummary', 'loanTermInput', 'loanTermUnitLabel', 'loanRateInput',
      'loanMainLabel', 'loanMonthlyValue', 'loanMethodSubBadge',
      'loanInterestRatio', 'loanTotalTermSub',
      'loanKpiPrincipal', 'loanKpiTotalInterest', 'loanKpiTotalRepay', 'loanKpiFirstInterest',
      'loanVsParkingCallout', 'loanMethodCompareGrid',
      'scheduleSubtitle', 'schedCol1', 'schedColTotal', 'scheduleTableBody',
      'prepayAmountInput', 'prepayAmountReadout', 'prepayFeeRateInput', 'prepayLoanRateInput',
      'prepayElapsedLabel', 'prepayElapsedSlider',
      'prepayFeeWon', 'prepayVerdictBadge', 'prepayRemainRatio', 'prepayRemainDaysSub',
      'prepayKpiAmt', 'prepaySavedInt', 'prepayNetGain', 'prepayBreakEvenMonths',
      'refiBalanceInput', 'refiBalanceReadout', 'refiOldRateInput', 'refiNewRateInput',
      'refiYearsLabel', 'refiFeeRateInput', 'refiElapsedLabel', 'refiElapsedSlider',
      'refiExtraCostInput', 'refiExtraCostReadout',
      'refiVerdictCard', 'refiVerdictBadge', 'refiRateDropBadge', 'refiVerdictTitle', 'refiVerdictDesc',
      'refiMonthlySave', 'refiMonthlyCompare', 'refiSwitchCost', 'refiSwitchCostSub',
      'refiBreakEven', 'refiBreakEvenSub', 'refiHorizonBody'
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  function getTotalMonths() {
    const raw = Math.max(1, Math.floor(state.termValue || 1));
    return state.termUnit === 'year' ? Math.min(600, raw * 12) : Math.min(600, raw);
  }

  /**
   * 상환방식별 회차 스케줄 계산
   */
  function simulateLoan(principal, totalMonths, graceMonths, annualRatePct, method) {
    const P = Math.max(0, Math.floor(principal || 0));
    const n = Math.max(1, totalMonths);
    const g = method === 'bullet' ? 0 : Math.min(graceMonths, Math.max(0, n - 1));
    const repayMonths = Math.max(1, n - g);
    const r = (Number(annualRatePct) || 0) / 100 / 12;

    const schedule = [];
    let balance = P;
    let totalInterest = 0;
    let totalPaid = 0;

    let fixedMonthlyPmt = 0;
    if (method === 'equal_pmt') {
      if (r === 0) {
        fixedMonthlyPmt = P / repayMonths;
      } else {
        const pow = Math.pow(1 + r, repayMonths);
        fixedMonthlyPmt = (P * r * pow) / (pow - 1);
      }
    }
    const fixedMonthlyPrin = P / repayMonths;

    for (let m = 1; m <= n; m++) {
      const interest = balance * r;
      let prin = 0;

      if (method === 'bullet') {
        prin = m === n ? balance : 0;
      } else if (m <= g) {
        prin = 0;
      } else if (method === 'equal_pmt') {
        prin = m === n ? balance : Math.min(balance, Math.max(0, fixedMonthlyPmt - interest));
      } else {
        prin = m === n ? balance : Math.min(balance, fixedMonthlyPrin);
      }

      const payment = prin + interest;
      balance = Math.max(0, balance - prin);
      totalInterest += interest;
      totalPaid += payment;

      schedule.push({
        month: m,
        principal: Math.round(prin),
        interest: Math.round(interest),
        payment: Math.round(payment),
        balance: Math.round(balance)
      });
    }

    const firstRow = schedule[0] || { payment: 0, interest: 0 };
    const firstRepayRow = schedule[g] || firstRow;
    const lastRow = schedule[schedule.length - 1] || firstRow;

    return {
      method,
      principal: P,
      totalMonths: n,
      graceMonths: g,
      totalInterest: Math.round(totalInterest),
      totalPaid: Math.round(totalPaid),
      firstPayment: firstRow.payment,
      firstRepayPayment: firstRepayRow.payment,
      lastPayment: lastRow.payment,
      firstInterest: firstRow.interest,
      interestRatioPct: P > 0 ? (totalInterest / P) * 100 : 0,
      schedule
    };
  }

  function renderRepayPane() {
    const totalMonths = getTotalMonths();
    const years = Math.floor(totalMonths / 12);
    const remM = totalMonths % 12;
    dom.loanTermSummary.textContent =
      years > 0
        ? (remM > 0 ? `${years}년 ${remM}개월 (${totalMonths}개월)` : `${years}년 (${totalMonths}개월)`)
        : `${totalMonths}개월`;

    const resEqualPmt = simulateLoan(state.principal, totalMonths, state.graceMonths, state.annualRate, 'equal_pmt');
    const resEqualPrin = simulateLoan(state.principal, totalMonths, state.graceMonths, state.annualRate, 'equal_prin');
    const resBullet = simulateLoan(state.principal, totalMonths, 0, state.annualRate, 'bullet');

    const activeRes =
      state.method === 'equal_pmt'
        ? resEqualPmt
        : state.method === 'equal_prin'
          ? resEqualPrin
          : resBullet;

    const methodLabels = {
      equal_pmt: '원리금균등',
      equal_prin: '원금균등',
      bullet: '만기일시'
    };

    if (state.method === 'equal_pmt') {
      dom.loanMainLabel.textContent =
        activeRes.graceMonths > 0
          ? `거치 후 매월 상환액 (${methodLabels[state.method]})`
          : `매월 상환금액 (${methodLabels[state.method]})`;
      dom.loanMonthlyValue.innerHTML = `${E.formatWon(activeRes.firstRepayPayment)} <span>/ 월</span>`;
      const saveIfPrin = Math.max(0, resEqualPmt.totalInterest - resEqualPrin.totalInterest);
      dom.loanMethodSubBadge.className = 'gain-badge neutral';
      dom.loanMethodSubBadge.textContent =
        activeRes.graceMonths > 0
          ? `거치기간(${activeRes.graceMonths}개월) 월 이자 ${E.formatWon(activeRes.firstPayment)} · 원금균등 선택 시 총 이자 ${E.formatWon(saveIfPrin)} 절감`
          : `매월 동일 금액 납부 · 원금균등으로 바꾸면 총 이자 ${E.formatWon(saveIfPrin)} 절감`;
    } else if (state.method === 'equal_prin') {
      dom.loanMainLabel.textContent = `첫 달 상환금액 (${methodLabels[state.method]} · 매월 감소)`;
      dom.loanMonthlyValue.innerHTML = `${E.formatWon(activeRes.firstRepayPayment)} <span>/ 첫 달</span>`;
      const savedVsPmt = Math.max(0, resEqualPmt.totalInterest - resEqualPrin.totalInterest);
      dom.loanMethodSubBadge.className = 'gain-badge';
      dom.loanMethodSubBadge.textContent = `🔥 원리금균등보다 총 이자 ${E.formatWon(savedVsPmt)} 절감 · 마지막 달 ${E.formatWon(activeRes.lastPayment)}`;
    } else {
      dom.loanMainLabel.textContent = `매월 납부 이자 (${methodLabels[state.method]})`;
      dom.loanMonthlyValue.innerHTML = `${E.formatWon(activeRes.firstPayment)} <span>/ 월</span>`;
      dom.loanMethodSubBadge.className = 'gain-badge neutral';
      dom.loanMethodSubBadge.textContent = `만기(${totalMonths}회차)에 원금 ${E.formatKoreanAmount(state.principal)} 일시 상환`;
    }

    dom.loanInterestRatio.textContent = `${activeRes.interestRatioPct.toFixed(1)}%`;
    dom.loanTotalTermSub.textContent = `총 ${totalMonths}회 상환`;
    dom.loanKpiPrincipal.textContent = E.formatKoreanAmount(activeRes.principal);
    dom.loanKpiTotalInterest.textContent = E.formatWon(activeRes.totalInterest);
    dom.loanKpiTotalRepay.textContent = E.formatWon(activeRes.totalPaid);
    dom.loanKpiFirstInterest.textContent = E.formatWon(activeRes.firstInterest);

    // 킬러 위젯: 대출 상환 vs 예금/파킹통장 세후 손익분기점
    const breakEvenPreTaxRate = state.annualRate / (1 - 0.154);
    dom.loanVsParkingCallout.innerHTML = `
      <span>
        <strong>💡 여유자금 판단 공식 (대출 갚기 vs 파킹통장·예금):</strong>
        연 <strong>${state.annualRate.toFixed(2)}%</strong> 대출을 갚는 것은 이자소득세(15.4%) 감안 시
        <strong>세전 연 ${breakEvenPreTaxRate.toFixed(2)}% 예금·파킹통장에 넣는 것과 동일한 세후 효과</strong>입니다.
        (비상금 외 여유자금은 연 ${breakEvenPreTaxRate.toFixed(2)}% 이상 확정 수익처가 없다면 대출 상환이 유리!)
      </span>
    `;

    // 3가지 상환방식 비교 카드
    const cards = [
      {
        key: 'equal_pmt',
        title: '원리금균등상환',
        badge: '매월 동일',
        res: resEqualPmt,
        payText: `매월 ${E.formatWon(resEqualPmt.firstRepayPayment)}`
      },
      {
        key: 'equal_prin',
        title: '원금균등상환',
        badge: '총이자 최소',
        res: resEqualPrin,
        payText: `첫 달 ${E.formatWon(resEqualPrin.firstRepayPayment)} → 말월 ${E.formatWon(resEqualPrin.lastPayment)}`
      },
      {
        key: 'bullet',
        title: '만기일시상환',
        badge: '월부담 최소',
        res: resBullet,
        payText: `매월 이자 ${E.formatWon(resBullet.firstPayment)}`
      }
    ];

    dom.loanMethodCompareGrid.innerHTML = cards
      .map((c) => {
        const isLowest = c.key === 'equal_prin';
        const isSelected = c.key === state.method;
        return `
          <div class="vs-card ${isLowest ? 'highlight' : ''}" style="${isSelected ? 'outline:2px solid var(--brand);outline-offset:1px;' : ''}">
            <div class="vs-card-eyebrow">
              <span>${c.title}</span>
              <span class="badge ${isLowest ? 'badge-daily' : 'badge-nocond'}">${c.badge}</span>
            </div>
            <div class="vs-card-name num" style="font-size:0.84rem;color:var(--text-secondary);">${c.payText}</div>
            <div class="vs-card-annual num" style="font-size:1.35rem;">총 이자 ${E.formatWon(c.res.totalInterest)}</div>
            <div class="vs-card-meta num">총 상환액 ${E.formatKoreanAmount(c.res.totalPaid)}</div>
          </div>
        `;
      })
      .join('');

    renderScheduleTable(activeRes);
  }

  function renderScheduleTable(res) {
    if (state.scheduleView === 'yearly') {
      dom.schedCol1.textContent = '연차';
      if (dom.schedColTotal) dom.schedColTotal.textContent = '연 총 납입액';
      dom.scheduleSubtitle.textContent = '연도별 총 납입액·원금·이자 합계와 연말 남은 대출원금입니다.';
      const years = Math.ceil(res.schedule.length / 12);
      const rows = [];
      for (let y = 1; y <= years; y++) {
        const slice = res.schedule.slice((y - 1) * 12, y * 12);
        const yPrin = slice.reduce((s, x) => s + x.principal, 0);
        const yInt = slice.reduce((s, x) => s + x.interest, 0);
        const yPay = slice.reduce((s, x) => s + x.payment, 0);
        const endBal = slice[slice.length - 1].balance;
        rows.push(`
          <tr>
            <td class="num" style="font-weight:700;">${y}년차</td>
            <td class="td-right num" style="font-weight:800;color:var(--brand);">${E.formatWon(yPay)}</td>
            <td class="td-right num">${E.formatWon(yPrin)}</td>
            <td class="td-right num" style="color:var(--warn);">${E.formatWon(yInt)}</td>
            <td class="td-right num">${E.formatWon(endBal)}</td>
          </tr>
        `);
      }
      dom.scheduleTableBody.innerHTML = rows.join('');
    } else {
      dom.schedCol1.textContent = '회차';
      if (dom.schedColTotal) dom.schedColTotal.textContent = '월 총 납입액';
      dom.scheduleSubtitle.textContent =
        res.schedule.length > 120
          ? `초기 120회차(10년) 상세 내역을 표시합니다. 전체 추이는 '연도별 요약'을 확인하세요.`
          : `전체 ${res.schedule.length}회차 월별 상세 상환 내역입니다.`;
      const shown = res.schedule.slice(0, 120);
      dom.scheduleTableBody.innerHTML = shown
        .map(
          (row) => `
          <tr>
            <td class="num" style="font-weight:700;">${row.month}회차</td>
            <td class="td-right num" style="font-weight:800;color:var(--brand);">${E.formatWon(row.payment)}</td>
            <td class="td-right num">${E.formatWon(row.principal)}</td>
            <td class="td-right num" style="color:var(--warn);">${E.formatWon(row.interest)}</td>
            <td class="td-right num">${E.formatWon(row.balance)}</td>
          </tr>
        `
        )
        .join('');
    }
  }

  function renderPrepayPane() {
    const totalDays = state.prepayTotalDays;
    const totalMonths = Math.round(totalDays / 30.4167);
    dom.prepayElapsedSlider.max = String(totalMonths);
    if (state.prepayElapsedMonths > totalMonths) {
      state.prepayElapsedMonths = totalMonths;
      dom.prepayElapsedSlider.value = String(totalMonths);
    }

    const elapsedDays = Math.min(totalDays, Math.round((state.prepayElapsedMonths / totalMonths) * totalDays));
    const remainDays = Math.max(0, totalDays - elapsedDays);
    const remainRatio = totalDays > 0 ? remainDays / totalDays : 0;

    const fee = Math.round(state.prepayAmount * (state.prepayFeeRate / 100) * remainRatio);
    const savedInterest = Math.round(state.prepayAmount * (state.prepayLoanRate / 100) * (remainDays / 365));
    const netGain = savedInterest - fee;
    const monthlyInterestSaved = (state.prepayAmount * (state.prepayLoanRate / 100)) / 12;
    const breakEvenMonths = monthlyInterestSaved > 0 ? fee / monthlyInterestSaved : 0;

    dom.prepayAmountReadout.textContent = E.formatKoreanAmount(state.prepayAmount);
    dom.prepayElapsedLabel.textContent =
      remainDays === 0 ? `${state.prepayElapsedMonths}개월 경과 (수수료 면제)` : `${state.prepayElapsedMonths}개월 경과`;
    dom.prepayFeeWon.textContent = E.formatWon(fee);
    dom.prepayRemainRatio.textContent = `${(remainRatio * 100).toFixed(1)}%`;
    dom.prepayRemainDaysSub.textContent = `잔여 ${remainDays}일 / ${totalDays}일`;
    dom.prepayKpiAmt.textContent = E.formatKoreanAmount(state.prepayAmount);
    dom.prepaySavedInt.textContent = E.formatWon(savedInterest);
    dom.prepayNetGain.textContent = (netGain >= 0 ? '+' : '') + E.formatWon(netGain);
    dom.prepayNetGain.style.color = netGain >= 0 ? 'var(--profit)' : 'var(--warn)';
    dom.prepayBreakEvenMonths.textContent = fee === 0 ? '즉시 (면제)' : `약 ${breakEvenMonths.toFixed(1)}개월`;

    if (fee === 0) {
      dom.prepayVerdictBadge.className = 'gain-badge';
      dom.prepayVerdictBadge.textContent = '🎉 수수료 면제 구간입니다! 부담 없이 중도상환할 수 있어요';
    } else if (netGain > 0) {
      dom.prepayVerdictBadge.className = 'gain-badge';
      dom.prepayVerdictBadge.textContent = `✅ 수수료 내고 지금 갚아도 잔여기간 순수 +${E.formatWon(netGain)} 이득이에요`;
    } else {
      dom.prepayVerdictBadge.className = 'gain-badge neutral';
      dom.prepayVerdictBadge.textContent = `⚠️ 잔여기간이 짧아 수수료가 아끼는 이자보다 ${E.formatWon(Math.abs(netGain))} 더 큽니다`;
    }
  }

  function renderRefiPane() {
    if (!dom.refiPane) return;
    const months = Math.max(12, state.refiYears * 12);
    const oldSim = simulateLoan(state.refiBalance, months, 0, state.refiOldRate, 'equal_pmt');
    const newSim = simulateLoan(state.refiBalance, months, 0, state.refiNewRate, 'equal_pmt');

    const totalDays = 1095;
    const elapsedDays = Math.min(totalDays, Math.round(state.refiElapsedMonths * 30.4167));
    const remainRatio = Math.max(0, (totalDays - elapsedDays) / totalDays);
    const prepayFee = Math.round(state.refiBalance * (state.refiFeeRate / 100) * remainRatio);
    const totalSwitchCost = prepayFee + Math.max(0, state.refiExtraCost);

    const rateDiff = state.refiOldRate - state.refiNewRate;
    const monthlySave = oldSim.firstPayment - newSim.firstPayment;
    const totalInterestSaved = oldSim.totalInterest - newSim.totalInterest;
    const totalNetGain = totalInterestSaved - totalSwitchCost;

    // 실제 누적 이자 절감액이 초기 비용을 넘는 회차 탐색
    let breakEvenMonth = 0;
    let cumIntSaved = 0;
    for (let i = 0; i < months; i++) {
      cumIntSaved += (oldSim.schedule[i].interest - newSim.schedule[i].interest);
      if (breakEvenMonth === 0 && cumIntSaved >= totalSwitchCost) {
        breakEvenMonth = i + 1;
      }
    }

    dom.refiBalanceReadout.textContent = E.formatKoreanAmount(state.refiBalance);
    dom.refiYearsLabel.textContent = `${state.refiYears}년 (${months}개월)`;
    dom.refiElapsedLabel.textContent =
      remainRatio === 0 ? `${state.refiElapsedMonths}개월 경과 (수수료 면제)` : `${state.refiElapsedMonths}개월 경과`;
    dom.refiExtraCostReadout.textContent = E.formatKoreanAmount(state.refiExtraCost);

    dom.refiRateDropBadge.textContent =
      rateDiff > 0
        ? `금리 -${rateDiff.toFixed(2)}%p 인하`
        : (rateDiff < 0 ? `금리 +${Math.abs(rateDiff).toFixed(2)}%p 상승` : '금리 동일');
    dom.refiRateDropBadge.style.color = rateDiff > 0 ? 'var(--profit)' : 'var(--danger)';

    if (rateDiff <= 0) {
      dom.refiVerdictCard.style.borderColor = 'var(--danger)';
      dom.refiVerdictBadge.className = 'pill pill-red';
      dom.refiVerdictBadge.textContent = '현행 유지 유리';
      dom.refiVerdictTitle.textContent = '새 금리가 현재 금리보다 낮아야 갈아타기가 유리합니다';
      dom.refiVerdictDesc.textContent = `현재 금리(${state.refiOldRate.toFixed(2)}%)보다 낮은 금리로 비교해 보세요.`;
    } else if (totalNetGain > 0) {
      dom.refiVerdictCard.style.borderColor = 'var(--brand)';
      dom.refiVerdictBadge.className = 'pill pill-blue';
      dom.refiVerdictBadge.textContent = '갈아타기 유리';
      dom.refiVerdictTitle.textContent = `갈아타면 만기까지 순수 +${E.formatWon(totalNetGain)} 이득입니다`;
      dom.refiVerdictDesc.textContent =
        `초기 비용(${E.formatWon(totalSwitchCost)})을 빼고도 총 이자가 ${E.formatWon(totalInterestSaved)} 줄어들며, ` +
        (totalSwitchCost === 0 ? '수수료가 없어 첫 달부터 바로 이득입니다.' : `약 ${breakEvenMonth}개월 유지하면 초기 비용 본전을 회수합니다.`);
    } else {
      dom.refiVerdictCard.style.borderColor = '#D97706';
      dom.refiVerdictBadge.className = 'pill pill-amber';
      dom.refiVerdictBadge.textContent = '현행 유지 유리';
      dom.refiVerdictTitle.textContent = `초기 비용이 더 커서 현행 유지가 ${E.formatWon(Math.abs(totalNetGain))} 유리합니다`;
      dom.refiVerdictDesc.textContent =
        `잔여기간 이자 절감(${E.formatWon(totalInterestSaved)})보다 중도상환수수료·부대비용(${E.formatWon(totalSwitchCost)})이 더 큽니다. 3년 면제 시점 이후 갈아타기를 고려해 보세요.`;
    }

    dom.refiMonthlySave.textContent = (monthlySave >= 0 ? '-' : '+') + E.formatWon(Math.abs(monthlySave)) + ' /월';
    dom.refiMonthlyCompare.textContent = `${E.formatWon(oldSim.firstPayment)} → ${E.formatWon(newSim.firstPayment)}`;
    dom.refiSwitchCost.textContent = E.formatWon(totalSwitchCost);
    dom.refiSwitchCostSub.textContent = `수수료 ${E.formatWon(prepayFee)} + 부대 ${E.formatWon(state.refiExtraCost)}`;
    dom.refiBreakEven.textContent =
      rateDiff <= 0 ? '회수 불가' : (totalSwitchCost === 0 ? '즉시 (0개월)' : (breakEvenMonth > 0 ? `약 ${breakEvenMonth}개월` : '만기 내 불가'));
    dom.refiBreakEvenSub.textContent =
      breakEvenMonth > 0 && totalSwitchCost > 0
        ? `약 ${(breakEvenMonth / 12).toFixed(1)}년 이상 보유 시 이득`
        : (totalSwitchCost === 0 && rateDiff > 0 ? '첫 달부터 순이익' : '금리차 확대 필요');

    // 보유 시점별 누적 순이익 표
    const horizons = [12, 36, 60, months].filter((m, idx, arr) => m <= months && arr.indexOf(m) === idx);
    dom.refiHorizonBody.innerHTML = horizons.map((hm) => {
      let saved = 0;
      for (let i = 0; i < hm; i++) {
        saved += (oldSim.schedule[i].interest - newSim.schedule[i].interest);
      }
      const net = Math.round(saved - totalSwitchCost);
      const lbl = hm === months ? `전체 만기 (${state.refiYears}년)` : `${hm / 12}년 보유 시`;
      const verdict = net > 0
        ? '<span class="pill pill-green">이득</span>'
        : '<span class="pill pill-gray">본전 전</span>';
      return `<tr${hm === months ? ' style="background:#f5f9ff;font-weight:800;"' : ''}>` +
        `<td><strong>${lbl}</strong></td>` +
        `<td class="td-right num">${E.formatWon(saved)}</td>` +
        `<td class="td-right num" style="color:${net >= 0 ? 'var(--brand)' : 'var(--danger)'};font-weight:800;">${net >= 0 ? '+' : ''}${E.formatWon(net)}</td>` +
        `<td class="td-right">${verdict}</td>` +
      '</tr>';
    }).join('');
  }

  function syncUi() {
    document.querySelectorAll('[data-loan-tab]').forEach((btn) => {
      const active = btn.dataset.loanTab === state.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    dom.repayPane.style.display = state.activeTab === 'repay' ? 'block' : 'none';
    dom.prepayPane.style.display = state.activeTab === 'prepay' ? 'block' : 'none';
    if (dom.refiPane) dom.refiPane.style.display = state.activeTab === 'refi' ? 'block' : 'none';

    dom.loanAmountInput.value = state.principal.toLocaleString('ko-KR');
    dom.loanAmountReadout.textContent = E.formatKoreanAmount(state.principal);
    dom.loanAmountSlider.value = String(Math.min(1000000000, Math.max(10000000, state.principal)));

    dom.prepayAmountInput.value = state.prepayAmount.toLocaleString('ko-KR');
    dom.prepayAmountReadout.textContent = E.formatKoreanAmount(state.prepayAmount);

    if (dom.refiBalanceInput) dom.refiBalanceInput.value = state.refiBalance.toLocaleString('ko-KR');
    if (dom.refiExtraCostInput) dom.refiExtraCostInput.value = state.refiExtraCost.toLocaleString('ko-KR');
  }

  function renderAll() {
    syncUi();
    renderRepayPane();
    renderPrepayPane();
    renderRefiPane();
  }

  function bindEvents() {
    document.querySelectorAll('[data-loan-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.loanTab;
        renderAll();
      });
    });

    dom.loanAmountInput.addEventListener('input', (e) => {
      state.principal = Math.min(3000000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
      renderAll();
    });
    dom.loanAmountSlider.addEventListener('input', (e) => {
      state.principal = parseInt(e.target.value, 10);
      renderAll();
    });
    document.querySelectorAll('[data-loan-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.principal = parseInt(btn.dataset.loanSet, 10);
        renderAll();
      });
    });
    dom.loanResetBtn.addEventListener('click', () => {
      state.principal = 200000000;
      state.termUnit = 'year';
      state.termValue = 30;
      state.graceMonths = 0;
      state.annualRate = 4.2;
      state.method = 'equal_pmt';
      dom.loanTermInput.value = '30';
      dom.loanTermUnitLabel.textContent = '년';
      dom.loanRateInput.value = '4.2';
      document.querySelectorAll('[data-term-unit]').forEach((b) => b.classList.toggle('active', b.dataset.termUnit === 'year'));
      document.querySelectorAll('[data-grace-months]').forEach((b) => b.classList.toggle('active', b.dataset.graceMonths === '0'));
      document.querySelectorAll('[data-repay-method]').forEach((b) => b.classList.toggle('active', b.dataset.repayMethod === 'equal_pmt'));
      renderAll();
    });

    document.querySelectorAll('[data-term-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextUnit = btn.dataset.termUnit;
        if (nextUnit === state.termUnit) return;
        state.termValue = nextUnit === 'month' ? state.termValue * 12 : Math.max(1, Math.round(state.termValue / 12));
        state.termUnit = nextUnit;
        dom.loanTermInput.max = nextUnit === 'year' ? '50' : '600';
        dom.loanTermInput.value = String(state.termValue);
        dom.loanTermUnitLabel.textContent = nextUnit === 'year' ? '년' : '개월';
        document.querySelectorAll('[data-term-unit]').forEach((b) => b.classList.toggle('active', b === btn));
        renderRepayPane();
      });
    });

    dom.loanTermInput.addEventListener('input', (e) => {
      state.termValue = Math.max(1, parseInt(e.target.value || '1', 10));
      renderRepayPane();
    });

    document.querySelectorAll('[data-loan-years]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const y = Number(btn.dataset.loanYears);
        state.termValue = state.termUnit === 'year' ? y : y * 12;
        dom.loanTermInput.value = String(state.termValue);
        renderRepayPane();
      });
    });

    document.querySelectorAll('[data-grace-months]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.graceMonths = Number(btn.dataset.graceMonths);
        document.querySelectorAll('[data-grace-months]').forEach((b) => b.classList.toggle('active', b === btn));
        renderRepayPane();
      });
    });

    dom.loanRateInput.addEventListener('input', (e) => {
      state.annualRate = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
      renderRepayPane();
    });
    document.querySelectorAll('[data-loan-rate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.annualRate = parseFloat(btn.dataset.loanRate);
        dom.loanRateInput.value = String(state.annualRate);
        renderRepayPane();
      });
    });

    document.querySelectorAll('[data-repay-method]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.method = btn.dataset.repayMethod;
        document.querySelectorAll('[data-repay-method]').forEach((b) => b.classList.toggle('active', b === btn));
        renderRepayPane();
      });
    });

    document.querySelectorAll('[data-sched-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scheduleView = btn.dataset.schedView;
        document.querySelectorAll('[data-sched-view]').forEach((b) => b.classList.toggle('active', b === btn));
        renderRepayPane();
      });
    });

    // 중도상환수수료 컨트롤
    dom.prepayAmountInput.addEventListener('input', (e) => {
      state.prepayAmount = Math.min(3000000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
      renderAll();
    });
    document.querySelectorAll('[data-prepay-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.prepayAmount = parseInt(btn.dataset.prepaySet, 10);
        renderAll();
      });
    });
    dom.prepayFeeRateInput.addEventListener('input', (e) => {
      state.prepayFeeRate = Math.max(0, Math.min(10, parseFloat(e.target.value) || 0));
      renderPrepayPane();
    });
    document.querySelectorAll('[data-prepay-feerate]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.prepayFeeRate = parseFloat(btn.dataset.prepayFeerate);
        dom.prepayFeeRateInput.value = String(state.prepayFeeRate);
        renderPrepayPane();
      });
    });
    dom.prepayLoanRateInput.addEventListener('input', (e) => {
      state.prepayLoanRate = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
      renderPrepayPane();
    });
    document.querySelectorAll('[data-prepay-totaldays]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.prepayTotalDays = Number(btn.dataset.prepayTotaldays);
        document.querySelectorAll('[data-prepay-totaldays]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPrepayPane();
      });
    });
    dom.prepayElapsedSlider.addEventListener('input', (e) => {
      state.prepayElapsedMonths = parseInt(e.target.value, 10);
      renderPrepayPane();
    });

    // 대환대출(갈아타기) 컨트롤
    if (dom.refiBalanceInput) {
      dom.refiBalanceInput.addEventListener('input', (e) => {
        state.refiBalance = Math.min(3000000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
        document.querySelectorAll('[data-refi-bal]').forEach((b) => b.classList.toggle('active', parseInt(b.dataset.refiBal, 10) === state.refiBalance));
        renderRefiPane();
      });
      dom.refiBalanceInput.addEventListener('blur', () => {
        dom.refiBalanceInput.value = state.refiBalance.toLocaleString('ko-KR');
      });
      document.querySelectorAll('[data-refi-bal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.refiBalance = parseInt(btn.dataset.refiBal, 10);
          dom.refiBalanceInput.value = state.refiBalance.toLocaleString('ko-KR');
          document.querySelectorAll('[data-refi-bal]').forEach((b) => b.classList.toggle('active', b === btn));
          renderRefiPane();
        });
      });
      dom.refiOldRateInput.addEventListener('input', (e) => {
        state.refiOldRate = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
        renderRefiPane();
      });
      dom.refiNewRateInput.addEventListener('input', (e) => {
        state.refiNewRate = Math.max(0, Math.min(30, parseFloat(e.target.value) || 0));
        renderRefiPane();
      });
      document.querySelectorAll('[data-refi-yr]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.refiYears = parseInt(btn.dataset.refiYr, 10);
          document.querySelectorAll('[data-refi-yr]').forEach((b) => b.classList.toggle('active', b === btn));
          renderRefiPane();
        });
      });
      dom.refiFeeRateInput.addEventListener('input', (e) => {
        state.refiFeeRate = Math.max(0, Math.min(10, parseFloat(e.target.value) || 0));
        document.querySelectorAll('[data-refi-fee]').forEach((b) => b.classList.toggle('active', Math.abs(parseFloat(b.dataset.refiFee) - state.refiFeeRate) < 0.001));
        renderRefiPane();
      });
      document.querySelectorAll('[data-refi-fee]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.refiFeeRate = parseFloat(btn.dataset.refiFee);
          dom.refiFeeRateInput.value = String(state.refiFeeRate);
          document.querySelectorAll('[data-refi-fee]').forEach((b) => b.classList.toggle('active', b === btn));
          renderRefiPane();
        });
      });
      dom.refiElapsedSlider.addEventListener('input', (e) => {
        state.refiElapsedMonths = parseInt(e.target.value, 10);
        renderRefiPane();
      });
      dom.refiExtraCostInput.addEventListener('input', (e) => {
        state.refiExtraCost = Math.min(50000000, parseInt(e.target.value.replace(/[^0-9]/g, '') || '0', 10));
        renderRefiPane();
      });
      dom.refiExtraCostInput.addEventListener('blur', () => {
        dom.refiExtraCostInput.value = state.refiExtraCost.toLocaleString('ko-KR');
      });
    }
  }

  function init() {
    cacheDom();
    const qs = new URLSearchParams(window.location.search);
    if (qs.get('tab') === 'prepay') state.activeTab = 'prepay';
    else if (qs.get('tab') === 'refi') state.activeTab = 'refi';
    bindEvents();
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
