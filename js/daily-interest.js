/**
 * 파킹맵(ParkingMap) 일일 이자 계산기 · 파킹통장 하루·한달 이자 계산 엔진
 * - 금액 · 연 금리(%) · 예치 일수(1일~3,650일) · 과세유형 · 일복리(매일 이자 받기) 실시간 계산
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;

  const state = {
    amount: 10000000,
    ratePct: 3.0,
    days: 30,
    taxRate: 0.154,
    dailyCompound: false
  };

  function $(id) { return document.getElementById(id); }
  function parseWon(str) {
    const n = parseInt(String(str || '').replace(/[^0-9]/g, ''), 10);
    return isNaN(n) ? 0 : n;
  }
  function fmtWon(n) {
    return Math.round(n || 0).toLocaleString('ko-KR') + '원';
  }
  function fmtWonExact(n) {
    if (n > 0 && n < 100) return n.toFixed(1).replace(/\.0$/, '') + '원';
    return Math.round(n || 0).toLocaleString('ko-KR') + '원';
  }
  function fmtMan(n) {
    return E ? E.formatKoreanAmount(Math.round(n || 0)) : fmtWon(n);
  }

  function calcInterest(principal, ratePct, days, taxRate, isCompound) {
    const p = Math.max(0, principal);
    const r = Math.max(0, ratePct) / 100.0;
    const d = Math.max(0, Math.round(days));
    if (p === 0 || r === 0 || d === 0) {
      return { gross: 0, tax: 0, net: 0 };
    }
    if (!isCompound) {
      const gross = p * r * (d / 365.0);
      const tax = Math.floor((gross * taxRate) / 10) * 10;
      const net = Math.max(0, gross - tax);
      return { gross, tax, net };
    }
    // 매일 이자 받기 (일복리): 세후 일일 이자가 매일 원금에 가산
    const dailyNetRate = (r / 365.0) * (1 - taxRate);
    const finalBalance = p * Math.pow(1 + dailyNetRate, d);
    const net = Math.max(0, finalBalance - p);
    const gross = taxRate < 1 ? net / (1 - taxRate) : net;
    const tax = Math.max(0, gross - net);
    return { gross, tax, net };
  }

  function daysLabel(d) {
    if (d === 1) return '하루 (1일)';
    if (d === 7) return '일주일 (7일)';
    if (d === 30) return '한달 (30일)';
    if (d === 31) return '한달 (31일)';
    if (d === 90) return '3개월 (90일)';
    if (d === 180) return '6개월 (180일)';
    if (d === 365) return '1년 (365일)';
    return d.toLocaleString('ko-KR') + '일';
  }

  function taxLabel(t) {
    if (t === 0) return '비과세 0%';
    if (Math.abs(t - 0.014) < 0.001) return '비과세(농특세 1.4%)';
    if (Math.abs(t - 0.095) < 0.001) return '세금우대 9.5%';
    return '일반과세 15.4%';
  }

  function renderMatrix() {
    const body = $('diMatrixBody');
    if (!body) return;
    const amounts = [1000000, 5000000, 10000000, 30000000, 50000000, 100000000];
    const rates = [2.0, 2.5, 3.0, 3.5];
    body.innerHTML = amounts.map(function (amt) {
      const cells = rates.map(function (rt) {
        const d1 = calcInterest(amt, rt, 1, 0.154, false);
        const d30 = calcInterest(amt, rt, 30, 0.154, false);
        return '<td class="td-right num"><strong>' + fmtWonExact(d1.net) + '</strong><div style="font-size:0.74rem;color:var(--text-muted);">월 ' + fmtWon(d30.net) + '</div></td>';
      }).join('');
      return '<tr><td><strong>' + fmtMan(amt) + '</strong></td>' + cells + '</tr>';
    }).join('');
  }

  function render() {
    $('diAmountReadout').textContent = fmtMan(state.amount);
    $('diRateReadout').textContent = '연 ' + Number(state.ratePct || 0).toFixed(2) + '%';
    $('diDaysReadout').textContent = daysLabel(state.days);

    const cur = calcInterest(state.amount, state.ratePct, state.days, state.taxRate, state.dailyCompound);
    const d1 = calcInterest(state.amount, state.ratePct, 1, state.taxRate, false);
    const d30 = calcInterest(state.amount, state.ratePct, 30, state.taxRate, state.dailyCompound);
    const ySimple = calcInterest(state.amount, state.ratePct, 365, state.taxRate, false);
    const yComp = calcInterest(state.amount, state.ratePct, 365, state.taxRate, true);
    const yShown = state.dailyCompound ? yComp : ySimple;

    $('diHeroLabel').textContent = daysLabel(state.days) + ' 예상 세후 실수령 이자';
    $('diTaxPill').textContent = taxLabel(state.taxRate) + ' · ' + (state.dailyCompound ? '일복리' : '단리');
    $('diPrimaryNet').textContent = fmtWonExact(cur.net);
    $('diPrimarySub').textContent =
      '세전 이자 ' + fmtWonExact(cur.gross) + ' − 세금 ' + fmtWon(cur.tax) +
      ' (연 ' + Number(state.ratePct || 0).toFixed(2) + '% · ' + daysLabel(state.days) + ')';

    $('diOneDayNet').textContent = fmtWonExact(d1.net);
    $('diOneDayGross').textContent = '세전 ' + fmtWonExact(d1.gross);

    $('diMonthNet').textContent = fmtWon(d30.net);
    $('diMonthGross').textContent = '세전 ' + fmtWon(d30.gross);

    $('diYearNet').textContent = fmtWon(yShown.net);
    $('diYearTax').textContent = '세금 ' + fmtWon(yShown.tax);

    // 일복리 vs 단리 차이 안내 + 원단위 절사 팁
    const compDiffYear = Math.max(0, Math.round(yComp.net - ySimple.net));
    if (d1.gross > 0 && d1.gross < 65 && state.taxRate > 0) {
      $('diCompoundTitle').textContent = '💡 소액 원단위 절사 꿀팁! 하루 세전 이자 ' + fmtWonExact(d1.gross);
      $('diCompoundDesc').textContent =
        '하루 세전 이자가 65원 미만이면 매일 이자 받기 시 이자소득세(10원 미만 절사)가 0원 처리되는 구간입니다. 1년 기준 일복리 자체 차이는 +' +
        fmtWon(compDiffYear) + '이며, 절사 효과까지 더하면 체감 수익률이 소폭 높아집니다.';
    } else {
      $('diCompoundTitle').textContent = '💡 매일 이자 받기(일복리) 적용 시 1년 기준 +' + fmtWon(compDiffYear) + ' 추가 수익';
      $('diCompoundDesc').textContent =
        '단리 연 ' + fmtWon(ySimple.net) + ' vs 일복리 연 ' + fmtWon(yComp.net) +
        ' (' + fmtMan(state.amount) + ' · 연 ' + Number(state.ratePct || 0).toFixed(2) + '% 기준). ' +
        '여유자금이 크고 기간이 길수록 매일 이자 받기가 유리합니다.';
    }

    // 메인 파킹통장 쪼개기 계산기로 내 금액 그대로 넘기기
    const splitLink = $('diSplitLink');
    if (splitLink) {
      splitLink.href = './?amount=' + Math.max(100000, state.amount);
    }

    // 기간별 테이블
    const periods = [1, 7, 15, 30, 31, 90, 180, 365];
    $('diPeriodBody').innerHTML = periods.map(function (d) {
      const res = calcInterest(state.amount, state.ratePct, d, state.taxRate, state.dailyCompound);
      const isActive = d === state.days;
      return '<tr' + (isActive ? ' style="background:#f5f9ff;"' : '') + '>' +
        '<td><strong>' + daysLabel(d) + '</strong>' + (isActive ? ' <span class="pill pill-blue" style="margin-left:4px;font-size:0.7rem;padding:2px 6px;">선택</span>' : '') + '</td>' +
        '<td class="td-right num">' + fmtWonExact(res.gross) + '</td>' +
        '<td class="td-right num">' + fmtWon(res.tax) + '</td>' +
        '<td class="td-right num" style="color:var(--brand);font-weight:800;">' + fmtWonExact(res.net) + '</td>' +
        '</tr>';
    }).join('');
  }

  function bindEvents() {
    const amtEl = $('diAmountInput');
    amtEl.addEventListener('input', function () {
      state.amount = parseWon(amtEl.value);
      document.querySelectorAll('[data-di-amt]').forEach(function (b) {
        b.classList.toggle('active', parseInt(b.dataset.diAmt, 10) === state.amount);
      });
      render();
    });
    amtEl.addEventListener('blur', function () {
      amtEl.value = state.amount.toLocaleString('ko-KR');
    });

    const rateEl = $('diRateInput');
    rateEl.addEventListener('input', function () {
      state.ratePct = Math.max(0, Math.min(30, parseFloat(rateEl.value) || 0));
      document.querySelectorAll('[data-di-rate]').forEach(function (b) {
        b.classList.toggle('active', Math.abs(parseFloat(b.dataset.diRate) - state.ratePct) < 0.001);
      });
      render();
    });

    const daysEl = $('diDaysInput');
    daysEl.addEventListener('input', function () {
      state.days = Math.max(1, Math.min(3650, parseInt(daysEl.value, 10) || 1));
      document.querySelectorAll('[data-di-days]').forEach(function (b) {
        b.classList.toggle('active', parseInt(b.dataset.diDays, 10) === state.days);
      });
      render();
    });

    document.querySelectorAll('[data-di-amt]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.amount = parseInt(btn.dataset.diAmt, 10);
        amtEl.value = state.amount.toLocaleString('ko-KR');
        document.querySelectorAll('[data-di-amt]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        render();
      });
    });

    document.querySelectorAll('[data-di-rate]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.ratePct = parseFloat(btn.dataset.diRate);
        rateEl.value = String(state.ratePct);
        document.querySelectorAll('[data-di-rate]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        render();
      });
    });

    document.querySelectorAll('[data-di-days]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.days = parseInt(btn.dataset.diDays, 10);
        daysEl.value = String(state.days);
        document.querySelectorAll('[data-di-days]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        render();
      });
    });

    $('diTaxSelect').addEventListener('change', function (e) {
      state.taxRate = parseFloat(e.target.value);
      if (isNaN(state.taxRate)) state.taxRate = 0.154;
      render();
    });

    $('diCompoundToggle').addEventListener('change', function (e) {
      state.dailyCompound = e.target.checked;
      render();
    });
  }

  function init() {
    bindEvents();
    renderMatrix();
    render();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
