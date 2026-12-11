/**
 * 파킹맵(ParkingMap) 실시간 양방향 환율 계산기 & 환전 우대율 수수료 비교
 */
(function () {
  'use strict';

  const E = window.ParkingEngine;
  const QUICK_CODES = ['USD', 'JPY', 'EUR', 'CNY', 'GBP', 'THB', 'VND'];

  const state = {
    meta: null,
    currencies: [],
    selectedCode: 'USD',
    foreignAmount: 100,
    krwAmount: 0,
    lastEdited: 'foreign', // 'foreign' | 'krw'
    direction: 'buy' // 'buy' (외화 살 때) | 'sell' (외화 팔 때)
  };

  const dom = {};

  function cacheDom() {
    const ids = [
      'fxFreshnessText', 'fxLiveRefreshBtn', 'fxQuickCurrencyBar',
      'fxUnitRateHint', 'fxCurrencySelect',
      'fxForeignLabel', 'fxForeignInput', 'fxForeignCode', 'fxForeignPresets',
      'fxKrwInput', 'fxKrwKoreanReadout',
      'fxResultHeadline', 'fxResultMain', 'fxSavingsBadge', 'fxBoxRate', 'fxBoxSpread',
      'fxTier100', 'fxTier90', 'fxTier50', 'fxTier0',
      'fxQuickTableTitle', 'fxLeftColHead', 'fxRightColHead',
      'fxForeignToKrwBody', 'fxKrwToForeignBody', 'fxAllTableBody', 'fxToastEl'
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  function showToast(msg) {
    dom.fxToastEl.textContent = msg;
    dom.fxToastEl.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => dom.fxToastEl.classList.remove('show'), 2200);
  }

  function getCur() {
    return state.currencies.find((c) => c.code === state.selectedCode) || state.currencies[0];
  }

  function krwPerOne(cur) {
    return cur.krwPerUnit / cur.unit;
  }

  function fmtForeign(val, cur) {
    if (!Number.isFinite(val)) return '0';
    const decimals = cur.unit >= 100 ? 0 : val >= 1000 ? 2 : 2;
    return val.toLocaleString('ko-KR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function calcEffectiveKrw(baseKrw, spreadPct, discountRatio, direction) {
    const effSpread = (spreadPct / 100) * (1 - discountRatio);
    const mult = direction === 'buy' ? 1 + effSpread : 1 - effSpread;
    return Math.round(baseKrw * mult);
  }

  function buildStaticSelectors() {
    dom.fxCurrencySelect.innerHTML = state.currencies
      .map(
        (c) =>
          `<option value="${c.code}">${c.flag} ${c.name} (${c.code}) — ${c.krwPerUnit.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원</option>`
      )
      .join('');

    dom.fxQuickCurrencyBar.innerHTML = state.currencies
      .filter((c) => QUICK_CODES.includes(c.code))
      .map(
        (c) =>
          `<button type="button" class="filter-chip ${c.code === state.selectedCode ? 'active' : ''}" data-fx-pick="${c.code}">${c.flag} ${c.code} <span class="num" style="opacity:0.8;">${c.krwPerUnit.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}</span></button>`
      )
      .join('');
  }

  function renderForeignPresets(cur) {
    const presets =
      cur.code === 'JPY'
        ? [1000, 5000, 10000, 30000, 50000, 100000]
        : cur.code === 'VND'
          ? [100000, 500000, 1000000, 2000000, 5000000, 10000000]
          : [1, 8, 10, 50, 100, 1000];

    dom.fxForeignPresets.innerHTML = presets
      .map(
        (v) =>
          `<button type="button" class="quick-btn" data-fx-foreign="${v}">${cur.symbol}${v.toLocaleString('ko-KR')}</button>`
      )
      .join('');
  }

  function renderAll() {
    const cur = getCur();
    if (!cur) return;

    const unitRate = krwPerOne(cur);
    if (state.lastEdited === 'foreign') {
      state.krwAmount = Math.round(state.foreignAmount * unitRate);
    } else {
      state.foreignAmount = unitRate > 0 ? state.krwAmount / unitRate : 0;
    }

    // 입력창 동기화 (현재 포커스 중인 창 덮어쓰기 방지)
    if (document.activeElement !== dom.fxForeignInput) {
      dom.fxForeignInput.value =
        cur.unit >= 100
          ? Math.round(state.foreignAmount).toLocaleString('ko-KR')
          : Number(state.foreignAmount.toFixed(2)).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
    }
    if (document.activeElement !== dom.fxKrwInput) {
      dom.fxKrwInput.value = Math.round(state.krwAmount).toLocaleString('ko-KR');
    }

    dom.fxCurrencySelect.value = cur.code;
    dom.fxQuickCurrencyBar.querySelectorAll('[data-fx-pick]').forEach((b) => {
      b.classList.toggle('active', b.dataset.fxPick === cur.code);
    });

    dom.fxForeignLabel.textContent = `${cur.flag} ${cur.name} (${cur.code})`;
    dom.fxForeignCode.textContent = cur.code;
    dom.fxUnitRateHint.textContent = `${cur.unit} ${cur.code} = ${cur.krwPerUnit.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원`;
    dom.fxKrwKoreanReadout.textContent = E.formatKoreanAmount(state.krwAmount);

    renderForeignPresets(cur);

    // KPI 결과
    const baseKrw = state.foreignAmount * unitRate;
    const t100 = Math.round(baseKrw);
    const t90 = calcEffectiveKrw(baseKrw, cur.cashSpreadPct, 0.9, state.direction);
    const t50 = calcEffectiveKrw(baseKrw, cur.cashSpreadPct, 0.5, state.direction);
    const t0 = calcEffectiveKrw(baseKrw, cur.cashSpreadPct, 0.0, state.direction);
    const savedVsAirport = Math.abs(t0 - t100);

    if (state.lastEdited === 'foreign') {
      dom.fxResultHeadline.textContent = `${fmtForeign(state.foreignAmount, cur)} ${cur.code} → 한국돈 (매매기준율)`;
      dom.fxResultMain.textContent = E.formatWon(t100);
    } else {
      dom.fxResultHeadline.textContent = `${E.formatKoreanAmount(state.krwAmount)} → ${cur.name} (매매기준율)`;
      dom.fxResultMain.textContent = `${cur.symbol}${fmtForeign(state.foreignAmount, cur)} ${cur.code}`;
    }

    dom.fxBoxRate.textContent = `${cur.krwPerUnit.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원`;
    dom.fxBoxSpread.textContent = `${cur.unit} ${cur.code} 기준 · 현찰 스프레드 약 ${cur.cashSpreadPct.toFixed(2)}%`;

    dom.fxTier100.textContent = E.formatWon(t100);
    dom.fxTier90.textContent = E.formatWon(t90);
    dom.fxTier50.textContent = E.formatWon(t50);
    dom.fxTier0.textContent = E.formatWon(t0);

    dom.fxSavingsBadge.className = 'gain-badge';
    dom.fxSavingsBadge.textContent =
      state.direction === 'buy'
        ? `💸 공항 현찰 대신 트래블카드(100% 우대) 쓰면 ${E.formatWon(savedVsAirport)} 절약!`
        : `💸 공항 현찰 매도 대신 100% 우대 환전 시 ${E.formatWon(savedVsAirport)} 더 수령!`;

    // 빠른 환산표 2단
    dom.fxQuickTableTitle.textContent = `${cur.flag} ${cur.name} ↔ 한국돈 빠른 환산표`;
    dom.fxLeftColHead.textContent = `${cur.code} 금액`;
    dom.fxRightColHead.textContent = `환산 ${cur.code}`;

    const fList =
      cur.code === 'JPY'
        ? [100, 500, 1000, 3000, 5000, 10000, 50000, 100000]
        : cur.code === 'VND'
          ? [10000, 50000, 100000, 500000, 1000000, 5000000, 10000000]
          : [1, 5, 8, 10, 50, 100, 500, 1000];

    dom.fxForeignToKrwBody.innerHTML = fList
      .map(
        (v) => `
        <tr data-fx-row-foreign="${v}">
          <td class="num" style="font-weight:700;">${cur.symbol}${v.toLocaleString('ko-KR')} ${cur.code}</td>
          <td class="td-right num" style="font-weight:800;color:var(--brand);">${E.formatWon(v * unitRate)}</td>
        </tr>
      `
      )
      .join('');

    const kList = [10000, 50000, 100000, 300000, 500000, 1000000, 5000000, 10000000];
    dom.fxKrwToForeignBody.innerHTML = kList
      .map(
        (k) => `
        <tr data-fx-row-krw="${k}">
          <td class="num" style="font-weight:700;">${E.formatKoreanAmount(k)}</td>
          <td class="td-right num" style="font-weight:800;color:var(--profit);">${cur.symbol}${fmtForeign(k / unitRate, cur)} ${cur.code}</td>
        </tr>
      `
      )
      .join('');

    // 주요 12개국 전체 환율표
    dom.fxAllTableBody.innerHTML = state.currencies
      .map((c) => {
        const buyCash = c.krwPerUnit * (1 + c.cashSpreadPct / 100);
        const sellCash = c.krwPerUnit * (1 - c.cashSpreadPct / 100);
        const buy90 = c.krwPerUnit * (1 + (c.cashSpreadPct / 100) * 0.1);
        const isSel = c.code === cur.code;
        return `
          <tr data-fx-pick="${c.code}" style="${isSel ? 'background:#eef4ff;' : ''}">
            <td>
              <strong>${c.flag} ${c.name}</strong>
              <span style="font-size:0.78rem;color:var(--text-muted);margin-left:4px;">${c.code}</span>
            </td>
            <td class="td-right num" style="font-weight:800;color:var(--brand);">${c.krwPerUnit.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원</td>
            <td class="td-right num">${buyCash.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원</td>
            <td class="td-right num">${sellCash.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원</td>
            <td class="td-right num" style="color:var(--profit);font-weight:700;">${buy90.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}원</td>
          </tr>
        `;
      })
      .join('');
  }

  async function refreshLiveFromApi(silent) {
    try {
      const resp = await fetch('https://open.er-api.com/v6/latest/USD', { cache: 'no-cache' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const er = await resp.json();
      if (er.result === 'success' && er.rates && er.rates.KRW) {
        const krwPerUsd = Number(er.rates.KRW);
        state.currencies.forEach((c) => {
          const r = Number(er.rates[c.code]);
          if (r > 0) c.krwPerUnit = Math.round((krwPerUsd / r) * c.unit * 100) / 100;
        });
        dom.fxFreshnessText.textContent = `실시간 환율 반영됨 (${state.currencies.length}통화)`;
        buildStaticSelectors();
        renderAll();
        if (!silent) showToast('최신 실시간 환율을 불러왔습니다!');
      }
    } catch (_err) {
      if (!silent) showToast('실시간 갱신 실패 — 최근 자동 스캔 환율을 사용 중입니다.');
    }
  }

  function bindEvents() {
    dom.fxCurrencySelect.addEventListener('change', (e) => {
      state.selectedCode = e.target.value;
      const cur = getCur();
      if (state.lastEdited === 'foreign') {
        state.foreignAmount = cur.code === 'JPY' ? 10000 : cur.code === 'VND' ? 1000000 : 100;
      }
      renderAll();
    });

    document.addEventListener('click', (e) => {
      const pick = e.target.closest('[data-fx-pick]');
      if (pick) {
        state.selectedCode = pick.dataset.fxPick;
        const cur = getCur();
        if (state.lastEdited === 'foreign') {
          state.foreignAmount = cur.code === 'JPY' ? 10000 : cur.code === 'VND' ? 1000000 : 100;
        }
        renderAll();
        return;
      }

      const fBtn = e.target.closest('[data-fx-foreign]');
      if (fBtn) {
        state.lastEdited = 'foreign';
        state.foreignAmount = parseFloat(fBtn.dataset.fxForeign);
        dom.fxForeignInput.blur();
        renderAll();
        return;
      }

      const kBtn = e.target.closest('[data-fx-krw]');
      if (kBtn) {
        state.lastEdited = 'krw';
        state.krwAmount = parseInt(kBtn.dataset.fxKrw, 10);
        dom.fxKrwInput.blur();
        renderAll();
        return;
      }

      const rowF = e.target.closest('[data-fx-row-foreign]');
      if (rowF) {
        state.lastEdited = 'foreign';
        state.foreignAmount = parseFloat(rowF.dataset.fxRowForeign);
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const rowK = e.target.closest('[data-fx-row-krw]');
      if (rowK) {
        state.lastEdited = 'krw';
        state.krwAmount = parseInt(rowK.dataset.fxRowKrw, 10);
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    dom.fxForeignInput.addEventListener('input', (e) => {
      const clean = e.target.value.replace(/[^0-9.]/g, '');
      state.lastEdited = 'foreign';
      state.foreignAmount = Math.max(0, parseFloat(clean) || 0);
      renderAll();
    });

    dom.fxKrwInput.addEventListener('input', (e) => {
      const clean = e.target.value.replace(/[^0-9]/g, '');
      state.lastEdited = 'krw';
      state.krwAmount = Math.max(0, parseInt(clean, 10) || 0);
      renderAll();
    });

    document.querySelectorAll('[data-fx-dir]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.direction = btn.dataset.fxDir;
        document.querySelectorAll('[data-fx-dir]').forEach((b) => b.classList.toggle('active', b === btn));
        renderAll();
      });
    });

    dom.fxLiveRefreshBtn.addEventListener('click', () => refreshLiveFromApi(false));
  }

  async function loadFxData() {
    if (window.location.protocol !== 'file:') {
      try {
        const r = await fetch('data/fx.json', { cache: 'no-cache' });
        if (r.ok) return await r.json();
      } catch (_err) {}
    }
    return window.__PARKING_FX__ || null;
  }

  async function init() {
    cacheDom();
    const qs = new URLSearchParams(window.location.search);
    const curParam = (qs.get('cur') || '').toUpperCase();
    const amtParam = parseFloat(qs.get('amount') || '');
    const krwParam = parseInt(qs.get('krw') || '', 10);

    const fxData = await loadFxData();
    if (!fxData || !fxData.currencies) {
      dom.fxFreshnessText.textContent = '환율 로드 오류';
      return;
    }

    state.meta = fxData.meta;
    state.currencies = fxData.currencies;
    if (curParam && state.currencies.some((c) => c.code === curParam)) {
      state.selectedCode = curParam;
      if (curParam === 'JPY') state.foreignAmount = 10000;
      if (curParam === 'VND') state.foreignAmount = 1000000;
    }
    if (!Number.isNaN(amtParam) && amtParam > 0) {
      state.lastEdited = 'foreign';
      state.foreignAmount = amtParam;
    } else if (!Number.isNaN(krwParam) && krwParam > 0) {
      state.lastEdited = 'krw';
      state.krwAmount = krwParam;
    }

    const d = (fxData.meta.updatedAt || '').slice(0, 10).replace(/-/g, '.');
    dom.fxFreshnessText.textContent = `${d} 기준 · ${state.currencies.length}통화`;

    buildStaticSelectors();
    bindEvents();
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
