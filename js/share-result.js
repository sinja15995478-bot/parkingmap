/**
 * 파킹맵(ParkingMap) 전 계산기 공통 결과 공유 · URL 복원 · 공유 결과 요약 카드 엔진
 * - 8개 계산기(파킹통장·예적금·대출·환율·연봉·전월세·자동차보험·월배당) 모두 지원
 * - '🔗 결과 링크 복사' / '💬 요약+링크 복사' 클릭 시 현재 입력값과 탭 상태를 URL 쿼리로 직렬화
 * - 공유받은 URL(?shared=1&...) 접속 시 입력값·탭 자동 복원 + 화면 최상단 '공유된 계산 결과 요약 카드' 즉시 표시
 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function txt(id) {
    const el = $(id);
    return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }
  function numVal(id) {
    const el = $(id);
    if (!el) return '';
    return String(el.value || '').replace(/,/g, '').trim();
  }
  function setInputVal(id, val, fireBlur) {
    const el = $(id);
    if (!el || val == null || val === '') return;
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (fireBlur) el.dispatchEvent(new Event('blur', { bubbles: true }));
  }
  function setCheckVal(id, val) {
    const el = $(id);
    if (!el || val == null) return;
    const target = val === '1' || val === 'true';
    if (el.checked !== target) {
      el.checked = target;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  function clickAttr(attr, val) {
    if (val == null || val === '') return;
    const btn = document.querySelector('[' + attr + '="' + val + '"]');
    if (btn) btn.click();
  }
  function activeAttr(attr) {
    const el = document.querySelector('[' + attr + '].active');
    return el ? el.getAttribute(attr) : '';
  }
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function showShareToast(msg) {
    let toast = document.getElementById('shareResultToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'shareResultToast';
      toast.className = 'toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(showShareToast._t);
    showShareToast._t = setTimeout(function () { toast.classList.remove('show'); }, 2600);
  }

  async function copyText(str) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch (_e) { /* fallback */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch (_e2) {
      return false;
    }
  }

  // 8개 계산기별 직렬화 · 복원 · 요약카드 스펙
  const PAGES = {
    index: {
      detect: function () { return !!$('kpiMonthlyNet'); },
      mountSelectors: ['.kpi-card', '#etfUsPane .etf-vs-grid', '#etfKrPane .etf-vs-grid'],
      serialize: function () {
        const p = new URLSearchParams();
        p.set('shared', '1');
        p.set('amount', numVal('amountInput'));
        p.set('k', activeAttr('data-max-accounts') || '3');
        p.set('mode', activeAttr('data-rate-mode') || 'max');
        p.set('tax', ($('toggleTaxFree') && $('toggleTaxFree').checked) ? 'free' : 'std');
        p.set('prot', ($('toggleProtection') && $('toggleProtection').checked) ? '1' : '0');
        p.set('nosmall', ($('toggleNoSmallPromo') && $('toggleNoSmallPromo').checked) ? '1' : '0');
        p.set('tab', activeAttr('data-mode-tab') || 'bank');
        if (activeAttr('data-mode-tab') === 'etf') {
          p.set('emkt', activeAttr('data-etf-market') || 'kr');
          if ($('etfUsFxSlider')) p.set('fxd', $('etfUsFxSlider').value);
        }
        return p;
      },
      restore: function (qs) {
        // index.html은 app.js가 기본 쿼리(amount,k,mode,tax,prot,nosmall,tab)를 이미 복원함. 추가 미국ETF/환율만 복원.
        if (qs.get('tab') === 'etf' && qs.get('emkt') === 'us') {
          clickAttr('data-etf-market', 'us');
          if (qs.get('fxd')) setInputVal('etfUsFxSlider', qs.get('fxd'));
        }
      },
      summarize: function () {
        const isEtf = activeAttr('data-mode-tab') === 'etf';
        const amt = txt('amountKoreanReadout') || (txt('etfAmountReadout') || numVal('amountInput') + '원');
        if (isEtf) {
          const isUs = activeAttr('data-etf-market') === 'us';
          const grid = isUs ? $('etfUsVsGrid') : $('etfVsGrid');
          const hi = grid ? grid.querySelector('.vs-card.highlight') : null;
          const mainVal = hi ? (hi.querySelector('.vs-card-annual') || {}).textContent || '' : '';
          const subVal = hi ? (hi.querySelector('.vs-card-name') || {}).textContent || '' : '';
          return {
            title: isUs ? '미국 달러 파킹 ETF 계산 결과' : '국내 파킹형 ETF(ISA) 계산 결과',
            chips: [amt, isUs ? '🇺🇸 미국 달러 파킹' : '🇰🇷 국내 파킹형 ETF'],
            headline: mainVal.trim() || '파킹형 ETF 비교 결과',
            subline: subVal.trim(),
            items: [
              { label: '비교 금액', val: amt },
              { label: '비교 유형', val: isUs ? '미국 단기국채 + 환율 시나리오' : '국내 파킹형 ETF (ISA 절세)' },
              { label: '예상 수익', val: mainVal.trim() || '-' }
            ]
          };
        }
        return {
          title: '파킹통장 최적 쪼개기 결과',
          chips: [amt, '최대 ' + (activeAttr('data-max-accounts') || '3') + '개 통장', activeAttr('data-rate-mode') === 'base' ? '조건없음(기본)' : '우대금리 포함'],
          headline: '월 세후 ' + txt('kpiMonthlyNet').replace(/\s*\/\s*월/, ''),
          subline: txt('allocCountSummary') || ('연 세후 실수령 ' + txt('kpiAnnualNet')),
          items: [
            { label: '연 세후 실수령', val: txt('kpiAnnualNet') },
            { label: '실효 세전 금리', val: txt('kpiEffectiveRate') },
            { label: '하루 세후 이자', val: txt('kpiDailyNet') || '-' }
          ]
        };
      }
    },

    salary: {
      detect: function () { return !!$('salAnnualInput'); },
      mountSelectors: ['#salPane_salary .result-column > .card:first-child', '#salPane_severance .result-column > .card:first-child', '#salPane_unemp .result-column > .card:first-child'],
      serialize: function () {
        const p = new URLSearchParams();
        const tab = activeAttr('data-sal-tab') || 'salary';
        p.set('shared', '1');
        p.set('tab', tab);
        if (tab === 'salary') {
          p.set('annual', numVal('salAnnualInput'));
          p.set('nontax', numVal('salNonTaxInput'));
          p.set('dep', numVal('salDependentsSelect'));
          p.set('child', numVal('salChildrenSelect'));
          p.set('raise', numVal('salRaiseInput'));
        } else if (tab === 'severance') {
          p.set('wage', numVal('sevWageInput'));
          p.set('bonus', numVal('sevBonusInput'));
          p.set('leave', numVal('sevLeaveInput'));
          p.set('yrs', numVal('sevYearsInput'));
          p.set('mos', numVal('sevMonthsInput'));
        } else {
          p.set('uwage', numVal('unempWageInput'));
          p.set('uten', numVal('unempTenureSelect'));
          p.set('uhr', numVal('unempHoursSelect'));
          p.set('uage', ($('unempAgeToggle') && $('unempAgeToggle').checked) ? '1' : '0');
        }
        return p;
      },
      restore: function (qs) {
        const tab = qs.get('tab') || 'salary';
        clickAttr('data-sal-tab', tab);
        if (tab === 'salary') {
          setInputVal('salAnnualInput', qs.get('annual'), true);
          setInputVal('salNonTaxInput', qs.get('nontax'), true);
          setInputVal('salDependentsSelect', qs.get('dep'));
          setInputVal('salChildrenSelect', qs.get('child'));
          setInputVal('salRaiseInput', qs.get('raise'), true);
        } else if (tab === 'severance') {
          setInputVal('sevWageInput', qs.get('wage'), true);
          setInputVal('sevBonusInput', qs.get('bonus'), true);
          setInputVal('sevLeaveInput', qs.get('leave'), true);
          setInputVal('sevYearsInput', qs.get('yrs'));
          setInputVal('sevMonthsInput', qs.get('mos'));
        } else {
          setInputVal('unempWageInput', qs.get('uwage'), true);
          setInputVal('unempTenureSelect', qs.get('uten'));
          setInputVal('unempHoursSelect', qs.get('uhr'));
          setCheckVal('unempAgeToggle', qs.get('uage'));
        }
      },
      summarize: function () {
        const tab = activeAttr('data-sal-tab') || 'salary';
        if (tab === 'severance') {
          return {
            title: '퇴직금 · IRP 절세 계산 결과',
            chips: ['월급 ' + txt('sevWageReadout'), '근속 ' + numVal('sevYearsInput') + '년 ' + numVal('sevMonthsInput') + '개월'],
            headline: '세전 퇴직금 ' + txt('sevGross'),
            subline: '일시금 세후 ' + txt('sevLumpNet') + ' · IRP 연금 시 ' + txt('sevIrpSaved') + ' 절세',
            items: [
              { label: '일시금 세후 실수령', val: txt('sevLumpNet') },
              { label: 'IRP 연금 수령 시', val: txt('sevIrpNet') },
              { label: 'IRP 퇴직소득세 절세', val: txt('sevIrpSaved') }
            ]
          };
        }
        if (tab === 'unemp') {
          return {
            title: '2026 실업급여 계산 결과',
            chips: ['퇴직전 월급 ' + txt('unempWageReadout'), txt('unempDays')],
            headline: '총 ' + txt('unempTotal'),
            subline: txt('unempCapNote') + ' · 월(30일) 약 ' + txt('unempMonthly'),
            items: [
              { label: '월(30일) 예상액', val: txt('unempMonthly') },
              { label: '1일 구직급여액', val: txt('unempDaily') },
              { label: '예상 지급일수', val: txt('unempDays') }
            ]
          };
        }
        return {
          title: '2026 연봉 실수령액 계산 결과',
          chips: ['연봉 ' + txt('salAnnualReadout'), '부양가족 ' + numVal('salDependentsSelect') + '명'],
          headline: '월 실수령 ' + txt('salMonthlyNet'),
          subline: txt('salRaiseTitle'),
          items: [
            { label: '세전 월급', val: txt('salMonthlyGross') },
            { label: '월 공제 합계', val: txt('salTotalDeduct') },
            { label: '연간 실수령액', val: txt('salAnnualNet') }
          ]
        };
      }
    },

    deposit: {
      detect: function () { return !!$('depAmountInput'); },
      mountSelectors: ['#depositPane .kpi-card', '#savingPane .kpi-card'],
      serialize: function () {
        const p = new URLSearchParams();
        const tab = activeAttr('data-dep-tab') || 'deposit';
        p.set('shared', '1');
        p.set('tab', tab);
        if (tab === 'deposit') {
          p.set('amt', numVal('depAmountInput'));
          p.set('term', activeAttr('data-dep-term') || '12');
          p.set('rmode', activeAttr('data-dep-ratemode') || 'max');
          p.set('tax', activeAttr('data-dep-tax') || '0.154');
        } else {
          p.set('mamt', numVal('savMonthlyInput'));
          p.set('sterm', activeAttr('data-sav-term') || '12');
          p.set('srmode', activeAttr('data-sav-ratemode') || 'max');
          p.set('stax', activeAttr('data-sav-tax') || '0.154');
        }
        return p;
      },
      restore: function (qs) {
        const tab = qs.get('tab') || 'deposit';
        clickAttr('data-dep-tab', tab);
        if (tab === 'deposit') {
          setInputVal('depAmountInput', qs.get('amt'), true);
          clickAttr('data-dep-term', qs.get('term'));
          clickAttr('data-dep-ratemode', qs.get('rmode'));
          clickAttr('data-dep-tax', qs.get('tax'));
        } else {
          setInputVal('savMonthlyInput', qs.get('mamt'), true);
          clickAttr('data-sav-term', qs.get('sterm'));
          clickAttr('data-sav-ratemode', qs.get('srmode'));
          clickAttr('data-sav-tax', qs.get('stax'));
        }
      },
      summarize: function () {
        const tab = activeAttr('data-dep-tab') || 'deposit';
        if (tab === 'saving') {
          return {
            title: '적금 만기 세후 이자 계산 결과',
            chips: ['월 ' + Number(numVal('savMonthlyInput') || 0).toLocaleString('ko-KR') + '원', (activeAttr('data-sav-term') || '12') + '개월'],
            headline: '만기 세후 이자 ' + txt('savCustomNet'),
            subline: '만기 총 수령액 ' + txt('savTotalPayout') + ' · 실효 수익률 ' + txt('savRealYieldPct'),
            items: [
              { label: '총 납입원금', val: txt('savTotalPrincipal') },
              { label: '만기 총 수령액', val: txt('savTotalPayout') },
              { label: '이자소득세', val: txt('savTaxVal') }
            ]
          };
        }
        return {
          title: '정기예금 만기 세후 이자 결과',
          chips: [txt('depAmountReadout') || numVal('depAmountInput') + '원', (activeAttr('data-dep-term') || '12') + '개월'],
          headline: '만기 세후 ' + txt('depTopNet'),
          subline: txt('depTopBankName') + ' (' + txt('depTopRate') + ') · ' + txt('depVsParkingBadge'),
          items: [
            { label: '만기 총 수령액', val: txt('depTotalPayout') },
            { label: '월 환산 이자', val: txt('depMonthlyAvg') },
            { label: '파킹통장 3분할', val: txt('depParkingRef') }
          ]
        };
      }
    },

    loan: {
      detect: function () { return !!$('loanAmountInput'); },
      mountSelectors: ['#repayPane .kpi-card', '#prepayPane .kpi-card', '#refiVerdictCard'],
      serialize: function () {
        const p = new URLSearchParams();
        const tab = activeAttr('data-loan-tab') || 'repay';
        p.set('shared', '1');
        p.set('tab', tab);
        if (tab === 'repay') {
          p.set('amt', numVal('loanAmountInput'));
          p.set('term', numVal('loanTermInput'));
          p.set('tunit', activeAttr('data-term-unit') || 'year');
          p.set('rate', numVal('loanRateInput'));
          p.set('method', activeAttr('data-repay-method') || 'equal_pmt');
        } else if (tab === 'refi') {
          p.set('rbal', numVal('refiBalanceInput'));
          p.set('ror', numVal('refiOldRateInput'));
          p.set('rnr', numVal('refiNewRateInput'));
          p.set('ryr', activeAttr('data-refi-yr') || '20');
          p.set('rfee', numVal('refiFeeRateInput'));
          p.set('relap', numVal('refiElapsedSlider'));
          p.set('rext', numVal('refiExtraCostInput'));
        } else {
          p.set('pamt', numVal('prepayAmountInput'));
          p.set('pfee', numVal('prepayFeeRateInput'));
          p.set('prate', numVal('prepayLoanRateInput'));
          p.set('pelap', numVal('prepayElapsedSlider'));
        }
        return p;
      },
      restore: function (qs) {
        const tab = qs.get('tab') || 'repay';
        clickAttr('data-loan-tab', tab);
        if (tab === 'repay') {
          setInputVal('loanAmountInput', qs.get('amt'), true);
          clickAttr('data-term-unit', qs.get('tunit'));
          setInputVal('loanTermInput', qs.get('term'), true);
          setInputVal('loanRateInput', qs.get('rate'), true);
          clickAttr('data-repay-method', qs.get('method'));
        } else if (tab === 'refi') {
          setInputVal('refiBalanceInput', qs.get('rbal'), true);
          setInputVal('refiOldRateInput', qs.get('ror'), true);
          setInputVal('refiNewRateInput', qs.get('rnr'), true);
          clickAttr('data-refi-yr', qs.get('ryr'));
          setInputVal('refiFeeRateInput', qs.get('rfee'), true);
          setInputVal('refiElapsedSlider', qs.get('relap'));
          setInputVal('refiExtraCostInput', qs.get('rext'), true);
        } else {
          setInputVal('prepayAmountInput', qs.get('pamt'), true);
          setInputVal('prepayFeeRateInput', qs.get('pfee'), true);
          setInputVal('prepayLoanRateInput', qs.get('prate'), true);
          setInputVal('prepayElapsedSlider', qs.get('pelap'));
        }
      },
      summarize: function () {
        const tab = activeAttr('data-loan-tab') || 'repay';
        if (tab === 'refi') {
          return {
            title: '대환대출 갈아타기 손익 판정 결과',
            chips: ['잔액 ' + txt('refiBalanceReadout'), numVal('refiOldRateInput') + '% → ' + numVal('refiNewRateInput') + '%'],
            headline: txt('refiVerdictTitle'),
            subline: txt('refiVerdictDesc'),
            items: [
              { label: '월 상환액 절감', val: txt('refiMonthlySave') },
              { label: '초기 갈아타기 비용', val: txt('refiSwitchCost') },
              { label: '본전 회수 기간', val: txt('refiBreakEven') }
            ]
          };
        }
        if (tab === 'prepay') {
          return {
            title: '중도상환수수료 손익 계산 결과',
            chips: ['상환금 ' + txt('prepayAmountReadout'), '수수료율 ' + numVal('prepayFeeRateInput') + '%'],
            headline: '중도상환수수료 ' + txt('prepayFeeWon'),
            subline: txt('prepayVerdictBadge'),
            items: [
              { label: '예상 절감 이자', val: txt('prepaySavedInt') },
              { label: '순이익', val: txt('prepayNetGain') },
              { label: '본전 회수 기간', val: txt('prepayBreakEvenMonths') }
            ]
          };
        }
        return {
          title: '대출 이자 · 월 상환액 계산 결과',
          chips: [txt('loanAmountReadout'), '연 ' + numVal('loanRateInput') + '%', txt('loanTotalTermSub')],
          headline: '월 상환 ' + txt('loanMonthlyValue'),
          subline: txt('loanMainLabel') + ' · 총 이자 비율 ' + txt('loanInterestRatio'),
          items: [
            { label: '대출 원금', val: txt('loanKpiPrincipal') },
            { label: '총 대출이자', val: txt('loanKpiTotalInterest') },
            { label: '총 상환금액', val: txt('loanKpiTotalRepay') }
          ]
        };
      }
    },

    exchange: {
      detect: function () { return !!$('fxCurrencySelect'); },
      mountSelectors: ['.result-column > .card:first-child'],
      serialize: function () {
        const p = new URLSearchParams();
        p.set('shared', '1');
        p.set('cur', numVal('fxCurrencySelect'));
        p.set('famt', numVal('fxForeignInput'));
        return p;
      },
      restore: function (qs) {
        if (qs.get('cur')) setInputVal('fxCurrencySelect', qs.get('cur'));
        if (qs.get('famt')) setInputVal('fxForeignInput', qs.get('famt'));
      },
      summarize: function () {
        return {
          title: '실시간 환율 계산 결과',
          chips: [txt('fxForeignLabel'), txt('fxUnitRateHint')],
          headline: txt('fxResultMain') || (numVal('fxForeignInput') + ' ' + txt('fxForeignCode')),
          subline: txt('fxResultHeadline'),
          items: [
            { label: '외화 금액', val: numVal('fxForeignInput') + ' ' + txt('fxForeignCode') },
            { label: '환산 원화', val: txt('fxKrwKoreanReadout') || (numVal('fxKrwInput') + '원') },
            { label: '기준 환율', val: txt('fxUnitRateHint') }
          ]
        };
      }
    },

    realestate: {
      detect: function () { return !!$('reJeonseInput'); },
      mountSelectors: ['#reRentVerdictCard', '#rePane_broker .result-column > .card', '#rePane_acqtax .result-column > .card'],
      serialize: function () {
        const p = new URLSearchParams();
        const tab = activeAttr('data-re-tab') || 'rent';
        p.set('shared', '1');
        p.set('tab', tab);
        if (tab === 'rent') {
          p.set('jdep', numVal('reJeonseInput'));
          p.set('jloan', numVal('reLoanInput'));
          p.set('lrate', numVal('reLoanRateInput'));
          p.set('orate', numVal('reOppRateInput'));
          p.set('wdep', numVal('reWolseDepInput'));
          p.set('wmon', numVal('reWolseMonInput'));
        } else if (tab === 'broker') {
          p.set('btype', numVal('brkTypeSelect'));
          p.set('bprice', numVal('brkPriceInput'));
          p.set('bmon', numVal('brkMonthlyInput'));
          p.set('bvat', ($('brkVatToggle') && $('brkVatToggle').checked) ? '1' : '0');
        } else {
          p.set('aprice', numVal('acqPriceInput'));
          p.set('ahouse', numVal('acqHouseSelect'));
          p.set('a85', ($('acqOver85Toggle') && $('acqOver85Toggle').checked) ? '1' : '0');
          p.set('afirst', ($('acqFirstHomeToggle') && $('acqFirstHomeToggle').checked) ? '1' : '0');
        }
        return p;
      },
      restore: function (qs) {
        const tab = qs.get('tab') || 'rent';
        clickAttr('data-re-tab', tab);
        if (tab === 'rent') {
          setInputVal('reJeonseInput', qs.get('jdep'), true);
          setInputVal('reLoanInput', qs.get('jloan'), true);
          setInputVal('reLoanRateInput', qs.get('lrate'));
          setInputVal('reOppRateInput', qs.get('orate'));
          setInputVal('reWolseDepInput', qs.get('wdep'), true);
          setInputVal('reWolseMonInput', qs.get('wmon'), true);
        } else if (tab === 'broker') {
          setInputVal('brkTypeSelect', qs.get('btype'));
          setInputVal('brkPriceInput', qs.get('bprice'), true);
          setInputVal('brkMonthlyInput', qs.get('bmon'), true);
          setCheckVal('brkVatToggle', qs.get('bvat'));
        } else {
          setInputVal('acqPriceInput', qs.get('aprice'), true);
          setInputVal('acqHouseSelect', qs.get('ahouse'));
          setCheckVal('acqOver85Toggle', qs.get('a85'));
          setCheckVal('acqFirstHomeToggle', qs.get('afirst'));
        }
      },
      summarize: function () {
        const tab = activeAttr('data-re-tab') || 'rent';
        if (tab === 'broker') {
          return {
            title: '부동산 법정 복비 계산 결과',
            chips: [txt('brkPriceReadout'), txt('brkRateLabel')],
            headline: '최대 중개보수 ' + txt('brkTotalFee'),
            subline: '중개보수 ' + txt('brkFeeOnly') + ' + 부가세 ' + txt('brkVatOnly'),
            items: [
              { label: '중개보수(세전)', val: txt('brkFeeOnly') },
              { label: '부가세(VAT)', val: txt('brkVatOnly') },
              { label: '법정 상한요율', val: txt('brkRateLabel') }
            ]
          };
        }
        if (tab === 'acqtax') {
          return {
            title: '주택 취득세 계산 결과',
            chips: ['취득가 ' + txt('acqPriceReadout'), txt('acqTotalRateBadge')],
            headline: '총 취득세 ' + txt('acqTotalTax'),
            subline: txt('acqDiscountNote'),
            items: [
              { label: '취득세 본세', val: txt('acqBaseTax') },
              { label: '지방교육세', val: txt('acqEduTax') },
              { label: '농어촌특별세', val: txt('acqAgriTax') }
            ]
          };
        }
        return {
          title: '전세 vs 월세 손익 비교 결과',
          chips: ['전세 ' + txt('reJeonseReadout'), '대출 ' + txt('reLoanReadout') + ' (' + numVal('reLoanRateInput') + '%)'],
          headline: txt('reRentTitle'),
          subline: txt('reRentDesc'),
          items: [
            { label: '전세 월 실질비', val: txt('reJeonseMonthly') },
            { label: '월세 월 실질비', val: txt('reWolseMonthly') },
            { label: '손익분기 월세', val: txt('reBreakEvenWolse') }
          ]
        };
      }
    },

    carInsurance: {
      detect: function () { return !!$('ciEstMain'); },
      mountSelectors: ['#ciEstimatePane .hero-result-card', '#scVerdictCard'],
      serialize: function () {
        const p = new URLSearchParams();
        const tab = activeAttr('data-ci-tab') || 'estimate';
        p.set('shared', '1');
        p.set('tab', tab);
        if (tab === 'estimate') {
          p.set('ct', numVal('ciCarTypeSelect'));
          p.set('cv', numVal('ciCarValueInput'));
          p.set('age', numVal('ciAgeSelect'));
          p.set('exp', numVal('ciExpSelect'));
          p.set('sc', numVal('ciScopeSelect'));
          p.set('acc', numVal('ciAccSelect'));
          p.set('own', ($('ciOwnCarToggle') && $('ciOwnCarToggle').checked) ? '1' : '0');
          p.set('km', numVal('ciKmSlider'));
          p.set('child', numVal('ciChildSelect'));
          p.set('ubi', numVal('ciUbiSelect'));
          p.set('bb', ($('ciBlackboxToggle') && $('ciBlackboxToggle').checked) ? '1' : '0');
          p.set('adas', ($('ciAdasToggle') && $('ciAdasToggle').checked) ? '1' : '0');
        } else {
          p.set('rep', numVal('scRepairInput'));
          p.set('cprem', numVal('scCurPremiumInput'));
          p.set('th', numVal('scThresholdSelect'));
          p.set('ded', numVal('scDeductibleSelect'));
          p.set('prior', numVal('scPriorSelect'));
          p.set('bod', ($('scBodilyToggle') && $('scBodilyToggle').checked) ? '1' : '0');
        }
        return p;
      },
      restore: function (qs) {
        const tab = qs.get('tab') === 'surcharge' ? 'surcharge' : 'estimate';
        clickAttr('data-ci-tab', tab);
        if (tab === 'estimate') {
          if (qs.get('ct')) setInputVal('ciCarTypeSelect', qs.get('ct'));
          setInputVal('ciCarValueInput', qs.get('cv'), true);
          if (qs.get('age')) setInputVal('ciAgeSelect', qs.get('age'));
          if (qs.get('exp')) setInputVal('ciExpSelect', qs.get('exp'));
          if (qs.get('sc')) setInputVal('ciScopeSelect', qs.get('sc'));
          if (qs.get('acc')) setInputVal('ciAccSelect', qs.get('acc'));
          setCheckVal('ciOwnCarToggle', qs.get('own'));
          setInputVal('ciKmSlider', qs.get('km'));
          if (qs.get('child')) setInputVal('ciChildSelect', qs.get('child'));
          if (qs.get('ubi')) setInputVal('ciUbiSelect', qs.get('ubi'));
          setCheckVal('ciBlackboxToggle', qs.get('bb'));
          setCheckVal('ciAdasToggle', qs.get('adas'));
        } else {
          setInputVal('scRepairInput', qs.get('rep'), true);
          setInputVal('scCurPremiumInput', qs.get('cprem'), true);
          setInputVal('scThresholdSelect', qs.get('th'));
          setInputVal('scDeductibleSelect', qs.get('ded'));
          setInputVal('scPriorSelect', qs.get('prior'));
          setCheckVal('scBodilyToggle', qs.get('bod'));
        }
      },
      summarize: function () {
        const tab = activeAttr('data-ci-tab') || 'estimate';
        if (tab === 'surcharge') {
          return {
            title: '자동차보험 사고 보험처리 vs 자비처리 결과',
            chips: ['수리비 ' + txt('scRepairReadout'), '연 보험료 ' + txt('scCurPremiumReadout')],
            headline: txt('scVerdictTitle'),
            subline: txt('scVerdictDesc'),
            items: [
              { label: '자비처리 부담', val: txt('scSelfPay') },
              { label: '보험처리 3년 부담', val: txt('scClaimTotal') },
              { label: '손익분기 수리비', val: txt('scBreakEven') }
            ]
          };
        }
        return {
          title: '예상 자동차보험료 계산 결과',
          chips: ['차량가액 ' + txt('ciCarValueReadout'), '연간 ' + txt('ciKmValue')],
          headline: '예상 결제 ' + txt('ciEstMain'),
          subline: txt('ciRangeBadge') + ' · ' + txt('ciEstSub'),
          items: [
            { label: '마일리지 후 실질', val: txt('ciEstNetYear') },
            { label: '예상 마일리지 환급', val: txt('ciEstMileage') },
            { label: '자차 담보 비중', val: txt('ciEstOwnCar') }
          ]
        };
      }
    },

    dividend: {
      detect: function () { return !!$('divPrincipalInput'); },
      mountSelectors: ['#divPane_invest .result-column > .card:first-child', '#divPane_target > .card:first-child'],
      serialize: function () {
        const p = new URLSearchParams();
        p.set('shared', '1');
        p.set('market', activeAttr('data-div-market') || 'kr');
        p.set('mode', activeAttr('data-div-mode') || 'invest');
        p.set('ticker', numVal('divEtfSelect'));
        p.set('prin', numVal('divPrincipalInput'));
        p.set('madd', numVal('divMonthlyAddInput'));
        p.set('yld', numVal('divYieldInput'));
        p.set('grw', numVal('divGrowthInput'));
        p.set('yrs', numVal('divYearsSlider'));
        p.set('acc', numVal('divAccountSelect'));
        p.set('drip', ($('divReinvestToggle') && $('divReinvestToggle').checked) ? '1' : '0');
        p.set('tmon', numVal('divTargetInput'));
        return p;
      },
      restore: function (qs) {
        if (qs.get('market')) clickAttr('data-div-market', qs.get('market'));
        if (qs.get('mode')) clickAttr('data-div-mode', qs.get('mode'));
        if (qs.get('ticker')) setInputVal('divEtfSelect', qs.get('ticker'));
        setInputVal('divPrincipalInput', qs.get('prin'), true);
        setInputVal('divMonthlyAddInput', qs.get('madd'), true);
        if (qs.get('yld')) setInputVal('divYieldInput', qs.get('yld'));
        if (qs.get('grw')) setInputVal('divGrowthInput', qs.get('grw'));
        if (qs.get('yrs')) setInputVal('divYearsSlider', qs.get('yrs'));
        if (qs.get('acc')) setInputVal('divAccountSelect', qs.get('acc'));
        setCheckVal('divReinvestToggle', qs.get('drip'));
        setInputVal('divTargetInput', qs.get('tmon'), true);
      },
      summarize: function () {
        const mode = activeAttr('data-div-mode') || 'invest';
        const isUs = activeAttr('data-div-market') === 'us';
        if (mode === 'target') {
          return {
            title: '목표 월배당 필요 원금 역산 결과',
            chips: [isUs ? '🇺🇸 미국 직투' : '🇰🇷 국내 상장 ETF', '목표 월 ' + txt('divTargetReadout')],
            headline: txt('divTargetTitle'),
            subline: '아래 표에서 종목별 필요 투자 원금과 보유 주수를 확인하세요.',
            items: [
              { label: '목표 세후 월배당', val: txt('divTargetReadout') },
              { label: '시장 구분', val: isUs ? '미국 직투 (원천징수 15%)' : '국내 상장 월배당 ETF' },
              { label: '비교 종목 수', val: isUs ? '10종' : '12종' }
            ]
          };
        }
        return {
          title: '월배당 ETF 시뮬레이션 결과',
          chips: [isUs ? '🇺🇸 미국 직투' : '🇰🇷 국내 월배당', '초기 ' + txt('divPrincipalReadout'), txt('divYearsValue')],
          headline: '월배당 ' + txt('divHeroMonthly'),
          subline: txt('divFutureBadge') + ' · ' + txt('divHeroSub'),
          items: [
            { label: '1년차 연배당', val: txt('divKpiAnnualNet') },
            { label: '세금·절세', val: txt('divKpiTaxSaved') },
            { label: '매수 가능 주수', val: txt('divKpiShares') }
          ]
        };
      }
    },

    yearend: {
      detect: function () { return !!$('yeTotalSaving'); },
      mountSelectors: ['.ye-hero-card'],
      serialize: function () {
        const p = new URLSearchParams();
        p.set('shared', '1');
        p.set('sal', numVal('yeSalaryInput'));
        p.set('dep', numVal('yeDependentsSelect'));
        p.set('ch', numVal('yeChildrenSelect'));
        p.set('cc', numVal('yeCreditInput'));
        p.set('dc', numVal('yeDebitInput'));
        p.set('mk', numVal('yeMarketInput'));
        p.set('ps', numVal('yePensionInput'));
        p.set('irp', numVal('yeIrpInput'));
        p.set('rent', numVal('yeRentInput'));
        p.set('hs', numVal('yeHousingInput'));
        p.set('hl', ($('yeHomelessToggle') && $('yeHomelessToggle').checked) ? '1' : '0');
        p.set('ht', ($('yeHometownToggle') && $('yeHometownToggle').checked) ? '1' : '0');
        return p;
      },
      restore: function (qs) {
        setInputVal('yeSalaryInput', qs.get('sal'), true);
        if (qs.get('dep')) setInputVal('yeDependentsSelect', qs.get('dep'));
        if (qs.get('ch')) setInputVal('yeChildrenSelect', qs.get('ch'));
        setInputVal('yeCreditInput', qs.get('cc'), true);
        setInputVal('yeDebitInput', qs.get('dc'), true);
        setInputVal('yeMarketInput', qs.get('mk'), true);
        setInputVal('yePensionInput', qs.get('ps'), true);
        setInputVal('yeIrpInput', qs.get('irp'), true);
        setInputVal('yeRentInput', qs.get('rent'), true);
        setInputVal('yeHousingInput', qs.get('hs'), true);
        setCheckVal('yeHomelessToggle', qs.get('hl'));
        setCheckVal('yeHometownToggle', qs.get('ht'));
      },
      summarize: function () {
        return {
          title: '연말정산 막판 절세 결과',
          chips: ['연봉 ' + txt('yeSalaryReadout'), txt('yeBracketPill'), txt('yeCardStatusPill')],
          headline: '예상 총 절세 ' + txt('yeTotalSaving'),
          subline: txt('yeUpsideTitle'),
          items: [
            { label: '연금·IRP 공제', val: txt('yeKpiPension') },
            { label: '카드·청약 절세', val: txt('yeKpiCard') },
            { label: '월세·고향기부', val: txt('yeKpiRent') }
          ]
        };
      }
    },

    dailyInterest: {
      detect: function () { return !!$('diPrimaryNet'); },
      mountSelectors: ['.di-hero-card'],
      serialize: function () {
        const p = new URLSearchParams();
        p.set('shared', '1');
        p.set('amt', numVal('diAmountInput'));
        p.set('rate', numVal('diRateInput'));
        p.set('days', numVal('diDaysInput'));
        p.set('tax', numVal('diTaxSelect'));
        p.set('comp', ($('diCompoundToggle') && $('diCompoundToggle').checked) ? '1' : '0');
        return p;
      },
      restore: function (qs) {
        setInputVal('diAmountInput', qs.get('amt'), true);
        if (qs.get('rate')) setInputVal('diRateInput', qs.get('rate'));
        if (qs.get('days')) setInputVal('diDaysInput', qs.get('days'));
        if (qs.get('tax')) setInputVal('diTaxSelect', qs.get('tax'));
        setCheckVal('diCompoundToggle', qs.get('comp'));
      },
      summarize: function () {
        return {
          title: '파킹통장 일일·한달 이자 계산 결과',
          chips: [txt('diAmountReadout'), txt('diRateReadout'), txt('diDaysReadout')],
          headline: txt('diHeroLabel') + ' ' + txt('diPrimaryNet'),
          subline: txt('diPrimarySub'),
          items: [
            { label: '하루(1일) 세후', val: txt('diOneDayNet') },
            { label: '한달(30일) 세후', val: txt('diMonthNet') },
            { label: '1년(365일) 세후', val: txt('diYearNet') }
          ]
        };
      }
    }
  };

  function getActivePageSpec() {
    const keys = Object.keys(PAGES);
    for (let i = 0; i < keys.length; i++) {
      if (PAGES[keys[i]].detect()) return { key: keys[i], spec: PAGES[keys[i]] };
    }
    return null;
  }

  function buildCleanShareUrl(spec) {
    const base = window.location.origin + window.location.pathname;
    const params = spec.serialize();
    return base + '?' + params.toString();
  }

  function buildSummaryCopyText(spec, url) {
    const s = spec.summarize();
    const chipStr = (s.chips || []).filter(Boolean).slice(0, 3).join(' · ');
    return '📌 파킹맵 · ' + s.title + (chipStr ? ' (' + chipStr + ')' : '') + '\n' +
      '결과 확인하기 👇\n' + url;
  }

  function mountShareButtons(spec) {
    spec.mountSelectors.forEach(function (sel) {
      const target = document.querySelector(sel);
      if (!target || target.querySelector('.share-action-row')) return;
      const row = document.createElement('div');
      row.className = 'share-action-row';
      row.innerHTML =
        '<button type="button" class="share-btn-primary" data-share-copy="url">🔗 이 결과 링크 공유</button>' +
        '<button type="button" class="share-btn-sub" data-share-copy="summary">✉️ 제목+링크 복사</button>';
      target.appendChild(row);
    });

    // index.html 상단 기존 #shareUrlBtn도 shared=1 포함으로 업그레이드
    const legacyBtn = $('shareUrlBtn');
    if (legacyBtn && !legacyBtn.dataset.shareUpgraded) {
      legacyBtn.dataset.shareUpgraded = '1';
      legacyBtn.addEventListener('click', function (ev) {
        ev.stopImmediatePropagation();
        const url = buildCleanShareUrl(spec);
        copyText(url).then(function () {
          try { window.history.replaceState({}, '', url); } catch (_e) {}
          showShareToast('결과 링크가 복사되었습니다.');
        });
      }, true);
    } else if (!legacyBtn) {
      // 서브 계산기 페이지 상단 헤더에도 '🔗 결과 공유' 버튼 자동 추가
      const headerActions = document.querySelector('.header-actions');
      if (headerActions && !headerActions.querySelector('[data-share-copy="url"]')) {
        const topBtn = document.createElement('button');
        topBtn.type = 'button';
        topBtn.className = 'btn-outline';
        topBtn.setAttribute('data-share-copy', 'url');
        topBtn.textContent = '결과 공유';
        headerActions.appendChild(topBtn);
      }
    }

    document.addEventListener('click', function (ev) {
      const btn = ev.target.closest('[data-share-copy]');
      if (!btn) return;
      const mode = btn.getAttribute('data-share-copy');
      const url = buildCleanShareUrl(spec);
      try { window.history.replaceState({}, '', url); } catch (_e) {}
      if (mode === 'summary') {
        const text = buildSummaryCopyText(spec, url);
        copyText(text).then(function () {
          showShareToast('제목과 결과 링크가 복사되었습니다.');
        });
      } else {
        copyText(url).then(function () {
          showShareToast('결과 링크가 복사되었습니다.');
        });
      }
    });
  }

  function renderSharedResultBanner(spec) {
    const main = document.querySelector('main.container');
    if (!main) return;
    const old = $('sharedResultBanner');
    if (old) old.remove();

    const s = spec.summarize();
    const banner = document.createElement('section');
    banner.id = 'sharedResultBanner';
    banner.className = 'shared-result-banner';
    banner.setAttribute('aria-label', '공유된 계산 결과 요약');

    const chipsHtml = (s.chips || []).filter(Boolean).map(function (c) {
      return '<span class="srb-chip">' + esc(c) + '</span>';
    }).join('');
    const itemsHtml = (s.items || []).map(function (it) {
      return '<div class="srb-item"><span class="srb-item-label">' + esc(it.label) + '</span><strong class="srb-item-val num">' + esc(it.val || '-') + '</strong></div>';
    }).join('');

    banner.innerHTML =
      '<div class="srb-head">' +
        '<div class="srb-badge-wrap">' +
          '<span class="srb-badge">📌 공유된 계산 결과</span>' +
          '<span class="srb-title">' + esc(s.title) + '</span>' +
        '</div>' +
        '<button type="button" class="srb-close" id="srbCloseBtn" aria-label="공유 요약 닫기">✕</button>' +
      '</div>' +
      (chipsHtml ? '<div class="srb-chips">' + chipsHtml + '</div>' : '') +
      '<div class="srb-headline num">' + esc(s.headline) + '</div>' +
      (s.subline ? '<p class="srb-subline">' + esc(s.subline) + '</p>' : '') +
      '<div class="srb-grid">' + itemsHtml + '</div>' +
      '<div class="srb-actions">' +
        '<button type="button" class="btn-primary srb-recalc-btn" id="srbRecalcBtn">내 조건으로 다시 계산하기 ↓</button>' +
        '<button type="button" class="btn-outline" data-share-copy="summary">💬 나도 공유하기</button>' +
      '</div>';

    main.insertBefore(banner, main.firstChild);

    const closeBtn = $('srbCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', function () { banner.remove(); });
    const recalcBtn = $('srbRecalcBtn');
    if (recalcBtn) {
      recalcBtn.addEventListener('click', function () {
        const panel = document.querySelector('.control-panel, .etf-top-bar');
        if (panel) {
          panel.style.scrollMarginTop = '118px';
          panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }
  }

  function init() {
    const found = getActivePageSpec();
    if (!found) return;
    const spec = found.spec;

    mountShareButtons(spec);

    const qs = new URLSearchParams(window.location.search);
    if (qs.get('shared') === '1') {
      // 각 페이지 스크립트 초기화(비동기 fetch 포함)가 끝난 직후 안전하게 복원 및 요약 카드 렌더링
      setTimeout(function () {
        try {
          spec.restore(qs);
        } catch (_err) { /* ignore */ }
        setTimeout(function () {
          renderSharedResultBanner(spec);
        }, 120);
      }, 180);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
