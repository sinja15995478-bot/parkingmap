/**
 * 파킹맵(ParkingMap) 핵심 이자 계산 및 최적 통장 쪼개기 엔진
 * - 구간별 누진 금리 정밀 계산
 * - 일복리(365) / 월복리(12) / 분기복리(4) / 단리 비교
 * - 세후 실수령액 (일반과세 15.4% / 비과세 0%) 및 금융소득종합과세(연 2,000만 원) 감지
 * - 최대 1~5개 통장 조합 탐색을 통한 최적 자금 배분 알고리즘 (금융사별 1억 원 예금자보호 한도 준수)
 */
(function (global) {
  'use strict';

  const DEFAULT_PROTECTION_LIMIT = 100000000; // 1억 원 (2025.9.1 시행)
  const COMPREHENSIVE_TAX_THRESHOLD = 20000000; // 금융소득종합과세 연 2,000만 원

  function getTiers(product, useMaxRate) {
    return useMaxRate ? product.maxTiers : product.baseTiers;
  }

  function getHeadlineMaxRate(product, useMaxRate) {
    const tiers = getTiers(product, useMaxRate);
    return tiers.reduce((acc, t) => Math.max(acc, t.rate), 0);
  }

  function getCompoundFactor(annualRatePct, payoutCycle, applyCompound) {
    const r = annualRatePct / 100;
    if (!applyCompound || r <= 0) return r;
    if (payoutCycle === 'daily') return Math.pow(1 + r / 365, 365) - 1;
    if (payoutCycle === 'monthly') return Math.pow(1 + r / 12, 12) - 1;
    if (payoutCycle === 'quarterly') return Math.pow(1 + r / 4, 4) - 1;
    return r;
  }

  /**
   * 단일 계좌에 특정 금액(deposit)을 넣었을 때의 세전/세후 이자 및 구간별 내역 계산
   */
  function calculateAccountYield(product, deposit, options) {
    const opts = Object.assign(
      { useMaxRate: true, taxRate: 0.154, applyCompound: true },
      options || {}
    );

    const safeDeposit = Math.max(0, Math.floor(deposit || 0));
    const cap = product.maxDepositLimit != null ? product.maxDepositLimit : Infinity;
    const effectiveDeposit = Math.min(safeDeposit, cap);
    const overflowAmount = Math.max(0, safeDeposit - effectiveDeposit);

    const tiers = getTiers(product, opts.useMaxRate);
    let annualGrossSimple = 0;
    let annualGrossCompound = 0;
    const tierBreakdown = [];

    for (let i = 0; i < tiers.length; i++) {
      const t = tiers[i];
      const tMin = t.min || 0;
      const tMax = t.max == null ? Infinity : t.max;
      if (effectiveDeposit <= tMin) break;

      const slice = Math.max(0, Math.min(effectiveDeposit, tMax) - tMin);
      if (slice <= 0) continue;

      const simpleGross = slice * (t.rate / 100);
      const compGross = slice * getCompoundFactor(t.rate, product.payoutCycle, opts.applyCompound);

      annualGrossSimple += simpleGross;
      annualGrossCompound += compGross;

      tierBreakdown.push({
        min: tMin,
        max: t.max,
        rate: t.rate,
        amount: slice,
        annualGross: compGross,
        annualNet: compGross * (1 - opts.taxRate)
      });
    }

    const annualGross = opts.applyCompound ? annualGrossCompound : annualGrossSimple;
    const annualTax = Math.floor(annualGross * opts.taxRate);
    const annualNet = Math.max(0, Math.round(annualGross - annualTax));
    const monthlyNet = Math.round(annualNet / 12);
    const dailyNet = Math.round(annualNet / 365);
    const compoundBonusNet = Math.max(
      0,
      Math.round((annualGrossCompound - annualGrossSimple) * (1 - opts.taxRate))
    );

    const effectiveRateSimple = safeDeposit > 0 ? (annualGrossSimple / safeDeposit) * 100 : 0;
    const effectiveRateCompound = safeDeposit > 0 ? (annualGrossCompound / safeDeposit) * 100 : 0;

    return {
      deposit: safeDeposit,
      effectiveDeposit,
      overflowAmount,
      annualGross: Math.round(annualGross),
      annualGrossSimple: Math.round(annualGrossSimple),
      annualTax,
      annualNet,
      monthlyNet,
      dailyNet,
      compoundBonusNet,
      effectiveRate: effectiveRateSimple,
      effectiveRateCompound,
      tierBreakdown
    };
  }

  /**
   * 단순 고정 금리(예: 현재 사용 중인 일반 입출금 통장 등) 계산
   */
  function calculateFlatRateYield(annualRatePct, deposit, options) {
    const opts = Object.assign({ taxRate: 0.154, payoutCycle: 'monthly', applyCompound: true }, options || {});
    const safeDeposit = Math.max(0, Math.floor(deposit || 0));
    const annualGrossSimple = safeDeposit * (annualRatePct / 100);
    const annualGross = safeDeposit * getCompoundFactor(annualRatePct, opts.payoutCycle, opts.applyCompound);
    const annualTax = Math.floor(annualGross * opts.taxRate);
    const annualNet = Math.max(0, Math.round(annualGross - annualTax));
    return {
      deposit: safeDeposit,
      annualGross: Math.round(annualGross),
      annualGrossSimple: Math.round(annualGrossSimple),
      annualTax,
      annualNet,
      monthlyNet: Math.round(annualNet / 12),
      dailyNet: Math.round(annualNet / 365),
      effectiveRate: annualRatePct
    };
  }

  /**
   * 계좌가 구간 상승형(상위 구간 금리가 하위 구간보다 높음)인지 판별
   */
  function hasIncreasingTier(tiers) {
    for (let i = 1; i < tiers.length; i++) {
      if (tiers[i].rate > tiers[i - 1].rate) return true;
    }
    return false;
  }

  /**
   * 주어진 상품 부분집합(subset)에 대해 총 금액(totalAmount)을 가장 높은 이자가 나오도록 배분
   */
  function allocateSubsetGreedy(subset, totalAmount, options, priorityProductId) {
    const useMaxRate = options.useMaxRate;
    const respectProtectionCap = options.respectProtectionCap;
    const protectionLimit = options.protectionLimit || DEFAULT_PROTECTION_LIMIT;

    const allocMap = new Map();
    const instUsed = new Map();

    subset.forEach((p) => {
      allocMap.set(p.id, 0);
      if (!instUsed.has(p.institutionId)) instUsed.set(p.institutionId, 0);
    });

    let remaining = totalAmount;

    // Cache by product and remaining institution budget within this simulation.
    function exposure(p, amount) {
      return amount + calculateAccountYield(p, amount, options).annualGross;
    }

    function getRemainingCap(p) {
      const current = allocMap.get(p.id);
      const acctCap = p.maxDepositLimit != null ? Math.max(0, p.maxDepositLimit - current) : Infinity;
      let instCap = Infinity;
      if (respectProtectionCap && p.depositProtected) {
        const budget = protectionLimit - instUsed.get(p.institutionId) + exposure(p, current);
        const key = p.id + ':' + budget;
        let limit = options.principalCaps.get(key);
        if (limit === undefined) {
          let low = 0;
          let high = Math.floor(Math.min(totalAmount, budget, p.maxDepositLimit ?? Infinity));
          if (exposure(p, high) <= budget) low = high;
          while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (exposure(p, mid) <= budget) low = mid;
            else high = mid - 1;
          }
          limit = low;
          options.principalCaps.set(key, limit);
        }
        instCap = Math.max(0, limit - current);
      }
      return Math.min(acctCap, instCap);
    }

    function addAmount(p, amt) {
      if (amt <= 0) return 0;
      const actual = Math.min(amt, remaining, getRemainingCap(p));
      if (actual <= 0) return 0;
      allocMap.set(p.id, allocMap.get(p.id) + actual);
      if (respectProtectionCap && p.depositProtected) {
        const next = allocMap.get(p.id);
        instUsed.set(p.institutionId, instUsed.get(p.institutionId) +
          exposure(p, next) - exposure(p, next - actual));
      }
      remaining -= actual;
      return actual;
    }

    // 구간 상승형 계좌(예: 케이뱅크 5천만 초과 우대, SC Hi통장)를 우선 배정해보는 분기 지원
    if (priorityProductId) {
      const pri = subset.find((p) => p.id === priorityProductId);
      if (pri) {
        addAmount(pri, remaining);
      }
    }

    // 단계적으로 각 계좌의 '현재 채울 수 있는 다음 구간' 중 최고 수익률 구간을 선택 (exact progressive greedy)
    const nextTierIdx = new Map();
    subset.forEach((p) => nextTierIdx.set(p.id, 0));

    while (remaining > 0) {
      let bestChoice = null;
      for (let i = 0; i < subset.length; i++) {
        const p = subset[i];
        if (p.id === priorityProductId) continue;
        const capLeft = getRemainingCap(p);
        if (capLeft <= 0) continue;

        const tiers = getTiers(p, useMaxRate);
        const curAllocated = allocMap.get(p.id);
        let idx = nextTierIdx.get(p.id);

        while (idx < tiers.length && tiers[idx].max != null && curAllocated >= tiers[idx].max) {
          idx++;
        }
        nextTierIdx.set(p.id, idx);
        if (idx >= tiers.length) continue;

        const t = tiers[idx];
        const tMax = t.max == null ? Infinity : t.max;
        const tierLeft = Math.max(0, tMax - curAllocated);
        const allocatable = Math.min(remaining, capLeft, tierLeft);
        if (allocatable <= 0) continue;

        const effYield = getCompoundFactor(t.rate, p.payoutCycle, options.applyCompound);
        // 동률이면 1금융권 > 조건없음 > 일복리 순으로 미세 가산점
        const tieBreaker =
          (p.depositProtected ? 1e-6 : 0) +
          (p.noConditionBase ? 5e-7 : 0) +
          (p.dailyCompound ? 2e-7 : 0);
        const score = effYield + tieBreaker;

        if (!bestChoice || score > bestChoice.score) {
          bestChoice = { product: p, amount: allocatable, score };
        }
      }

      if (!bestChoice) break;
      addAmount(bestChoice.product, bestChoice.amount);
    }

    // 결과 집계
    const allocations = [];
    let totalAnnualGross = 0;
    let totalAnnualGrossSimple = 0;
    let totalAnnualTax = 0;
    let totalAnnualNet = 0;
    let totalAllocated = 0;

    for (let i = 0; i < subset.length; i++) {
      const p = subset[i];
      const amt = allocMap.get(p.id);
      if (amt <= 0) continue;
      const res = calculateAccountYield(p, amt, options);
      allocations.push({ product: p, amount: amt, result: res });
      totalAnnualGross += res.annualGross;
      totalAnnualGrossSimple += res.annualGrossSimple;
      totalAnnualTax += res.annualTax;
      totalAnnualNet += res.annualNet;
      totalAllocated += amt;
    }

    allocations.sort((a, b) => b.amount - a.amount);

    return {
      allocations,
      totalAllocated,
      unallocated: Math.max(0, totalAmount - totalAllocated),
      totalAnnualGross,
      totalAnnualGrossSimple,
      totalAnnualTax,
      totalAnnualNet,
      totalMonthlyNet: Math.round(totalAnnualNet / 12),
      totalDailyNet: Math.round(totalAnnualNet / 365),
      effectiveRate: totalAmount > 0 ? (totalAnnualGrossSimple / totalAmount) * 100 : 0,
      effectiveRateCompound: totalAmount > 0 ? (totalAnnualGross / totalAmount) * 100 : 0
    };
  }

  function allocateSubsetBest(subset, totalAmount, options) {
    let best = allocateSubsetGreedy(subset, totalAmount, options, null);
    for (let i = 0; i < subset.length; i++) {
      const p = subset[i];
      if (hasIncreasingTier(getTiers(p, options.useMaxRate))) {
        const alt = allocateSubsetGreedy(subset, totalAmount, options, p.id);
        if (
          alt.totalAllocated > best.totalAllocated ||
          (alt.totalAllocated === best.totalAllocated && alt.totalAnnualNet > best.totalAnnualNet)
        ) {
          best = alt;
        }
      }
    }
    return best;
  }

  /**
   * 조합 생성기 C(arr, k)
   */
  function combinations(arr, k) {
    const out = [];
    const cur = [];
    function helper(start) {
      if (cur.length === k) {
        out.push(cur.slice());
        return;
      }
      for (let i = start; i <= arr.length - (k - cur.length); i++) {
        cur.push(arr[i]);
        helper(i + 1);
        cur.pop();
      }
    }
    helper(0);
    return out;
  }

  /**
   * 최적 통장 쪼개기 시뮬레이터 메인 함수
   */
  function optimizeSplit(allProducts, totalAmount, userOptions) {
    const options = Object.assign(
      {
        maxAccounts: 3,
        useMaxRate: true,
        taxRate: 0.154,
        applyCompound: true,
        allowedCategories: ['internet_bank', 'tier1_bank', 'savings_bank', 'cma'],
        onlyNoCondition: false,
        respectProtectionCap: true,
        protectionLimit: DEFAULT_PROTECTION_LIMIT,
        excludeSmallPromo: false
      },
      userOptions || {}
    );

    options.principalCaps = new Map();
    const safeTotal = Math.max(0, Math.floor(totalAmount || 0));

    // 1. 필터링
    const filtered = allProducts.filter((p) => {
      if (!options.allowedCategories.includes(p.category)) return false;
      if (options.onlyNoCondition && !p.noConditionBase) return false;
      if (options.excludeSmallPromo) {
        const tiers = getTiers(p, options.useMaxRate);
        const firstMax = tiers[0] && tiers[0].max;
        if (firstMax != null && firstMax <= 2000000 && tiers.length > 1 && tiers[0].rate - tiers[1].rate >= 1.5) {
          return false;
        }
      }
      return true;
    });

    if (filtered.length === 0 || safeTotal === 0) {
      return {
        allocations: [],
        totalAllocated: 0,
        unallocated: safeTotal,
        totalAnnualGross: 0,
        totalAnnualTax: 0,
        totalAnnualNet: 0,
        totalMonthlyNet: 0,
        totalDailyNet: 0,
        effectiveRate: 0,
        singleBest: null,
        gainVsSingleAnnual: 0,
        institutionExposure: [],
        comprehensiveTaxWarning: false,
        cmaIncluded: false,
        candidateCount: filtered.length
      };
    }

    // 2. 단일 통장 최선안(K=1) 계산 (비교 기준)
    let singleBest = null;
    for (let i = 0; i < filtered.length; i++) {
      const candidate = allocateSubsetBest([filtered[i]], safeTotal, options);
      if (
        !singleBest ||
        candidate.totalAllocated > singleBest.totalAllocated ||
        (candidate.totalAllocated === singleBest.totalAllocated &&
          candidate.totalAnnualNet > singleBest.totalAnnualNet)
      ) {
        singleBest = candidate;
      }
    }

    // 3. 수학적으로 지배되는 무제한 단일구간 비보호 상품(예: 하위 금리 발행어음 CMA) 제거 -> 전역 최적성 100% 보존
    let bestFlatCma = null;
    const nonDominated = [];
    for (let i = 0; i < filtered.length; i++) {
      const p = filtered[i];
      const tiers = getTiers(p, options.useMaxRate);
      const isFlatUnlimitedCma =
        !p.depositProtected &&
        p.maxDepositLimit == null &&
        tiers.length === 1 &&
        tiers[0].max == null;
      if (isFlatUnlimitedCma) {
        const y = getCompoundFactor(tiers[0].rate, p.payoutCycle, options.applyCompound);
        if (!bestFlatCma || y > bestFlatCma.y) {
          bestFlatCma = { p, y };
        }
      } else {
        nonDominated.push(p);
      }
    }
    if (bestFlatCma) nonDominated.push(bestFlatCma.p);

    const maxK = Math.min(Math.max(1, options.maxAccounts), nonDominated.length, 5);

    // 4. k = 2 .. maxK 전역 최적해 탐색
    //    k <= 3 (및 후보 <= 18일 때 k == 4): nonDominated 전체 전수 탐색
    //    후보 > 18일 때 k == 4: k=3 상위 80개 조합에 나머지 모든 상품을 1개씩 결합 (모바일 10ms 이내 & 단조성 유지)
    //    k == 5: k=4 상위 60개 조합에 나머지 모든 상품을 1개씩 결합
    let overallBest = singleBest;
    const MIN_GAIN_PER_EXTRA_ACCOUNT = 1000;
    let topK3Subsets = [];
    let topK4Subsets = [];
    const useBeamFor4 = nonDominated.length > 18;

    function evaluateCandidate(res, currentBest) {
      if (
        !currentBest ||
        res.totalAllocated > currentBest.totalAllocated ||
        (res.totalAllocated === currentBest.totalAllocated && res.totalAnnualNet > currentBest.totalAnnualNet)
      ) {
        return res;
      }
      return currentBest;
    }

    const directMaxK = useBeamFor4 ? Math.min(maxK, 3) : Math.min(maxK, 4);
    for (let k = 2; k <= directMaxK; k++) {
      const combos = combinations(nonDominated, k);
      let bestForK = null;
      const collectFor3 = k === 3 && useBeamFor4 && maxK >= 4;
      const collectFor4 = k === 4 && !useBeamFor4 && maxK === 5;
      const scored = collectFor3 || collectFor4 ? [] : null;

      for (let c = 0; c < combos.length; c++) {
        const res = allocateSubsetBest(combos[c], safeTotal, options);
        bestForK = evaluateCandidate(res, bestForK);
        if (scored) {
          scored.push({ combo: combos[c], totalAllocated: res.totalAllocated, net: res.totalAnnualNet });
        }
      }

      if (scored) {
        scored.sort((a, b) => b.totalAllocated - a.totalAllocated || b.net - a.net);
        if (collectFor3) {
          topK3Subsets = scored.slice(0, 80).map((s) => s.combo);
        } else if (collectFor4) {
          topK4Subsets = scored.slice(0, 60).map((s) => s.combo);
        }
      }

      if (bestForK) {
        const extraAccounts = Math.max(0, bestForK.allocations.length - overallBest.allocations.length);
        const gain = bestForK.totalAnnualNet - overallBest.totalAnnualNet;
        if (
          bestForK.totalAllocated > overallBest.totalAllocated ||
          (bestForK.totalAllocated === overallBest.totalAllocated &&
            gain >= extraAccounts * MIN_GAIN_PER_EXTRA_ACCOUNT)
        ) {
          overallBest = bestForK;
        }
      }
    }

    if (useBeamFor4 && maxK >= 4 && topK3Subsets.length > 0) {
      const seen4 = new Set();
      let bestFor4 = null;
      const scoredFor4 = maxK === 5 ? [] : null;
      for (let i = 0; i < topK3Subsets.length; i++) {
        const baseCombo = topK3Subsets[i];
        const baseIds = new Set(baseCombo.map((p) => p.id));
        for (let j = 0; j < nonDominated.length; j++) {
          const cand = nonDominated[j];
          if (baseIds.has(cand.id)) continue;
          const combo4 = baseCombo.concat([cand]);
          const key = combo4.map((p) => p.id).sort().join('|');
          if (seen4.has(key)) continue;
          seen4.add(key);
          const res = allocateSubsetBest(combo4, safeTotal, options);
          bestFor4 = evaluateCandidate(res, bestFor4);
          if (scoredFor4) {
            scoredFor4.push({ combo: combo4, totalAllocated: res.totalAllocated, net: res.totalAnnualNet });
          }
        }
      }

      if (scoredFor4) {
        scoredFor4.sort((a, b) => b.totalAllocated - a.totalAllocated || b.net - a.net);
        topK4Subsets = scoredFor4.slice(0, 60).map((s) => s.combo);
      }

      if (bestFor4) {
        const extraAccounts = Math.max(0, bestFor4.allocations.length - overallBest.allocations.length);
        const gain = bestFor4.totalAnnualNet - overallBest.totalAnnualNet;
        if (
          bestFor4.totalAllocated > overallBest.totalAllocated ||
          (bestFor4.totalAllocated === overallBest.totalAllocated &&
            gain >= extraAccounts * MIN_GAIN_PER_EXTRA_ACCOUNT)
        ) {
          overallBest = bestFor4;
        }
      }
    }

    if (maxK === 5 && topK4Subsets.length > 0) {
      const seen5 = new Set();
      let bestFor5 = null;
      for (let i = 0; i < topK4Subsets.length; i++) {
        const baseCombo = topK4Subsets[i];
        const baseIds = new Set(baseCombo.map((p) => p.id));
        for (let j = 0; j < nonDominated.length; j++) {
          const cand = nonDominated[j];
          if (baseIds.has(cand.id)) continue;
          const combo5 = baseCombo.concat([cand]);
          const key = combo5.map((p) => p.id).sort().join('|');
          if (seen5.has(key)) continue;
          seen5.add(key);
          const res = allocateSubsetBest(combo5, safeTotal, options);
          bestFor5 = evaluateCandidate(res, bestFor5);
        }
      }

      if (bestFor5) {
        const extraAccounts = Math.max(0, bestFor5.allocations.length - overallBest.allocations.length);
        const gain = bestFor5.totalAnnualNet - overallBest.totalAnnualNet;
        if (
          bestFor5.totalAllocated > overallBest.totalAllocated ||
          (bestFor5.totalAllocated === overallBest.totalAllocated &&
            gain >= extraAccounts * MIN_GAIN_PER_EXTRA_ACCOUNT)
        ) {
          overallBest = bestFor5;
        }
      }
    }

    // 5. 금융사별 예금자보호 노출도 집계
    const instMap = new Map();
    let cmaIncluded = false;
    overallBest.allocations.forEach((item) => {
      const p = item.product;
      if (!p.depositProtected) cmaIncluded = true;
      const existing = instMap.get(p.institutionId) || {
        institutionId: p.institutionId,
        bank: p.bank,
        depositProtected: p.depositProtected,
        totalPrincipal: 0,
        totalAnnualGross: 0,
        totalAnnualNet: 0,
        accounts: []
      };
      existing.totalPrincipal += item.amount;
      existing.totalAnnualGross += item.result.annualGross;
      existing.totalAnnualNet += item.result.annualNet;
      existing.accounts.push(p.name);
      instMap.set(p.institutionId, existing);
    });

    const institutionExposure = Array.from(instMap.values()).map((inst) => {
      // 예금자보호법 원리금 합산은 원금 + 세전 이자 기준
      const totalWithInterest = inst.totalPrincipal + inst.totalAnnualGross;
      return Object.assign({}, inst, {
        totalWithInterest,
        ratioPct: Math.min(100, (totalWithInterest / options.protectionLimit) * 100),
        exceedsLimit: inst.depositProtected && totalWithInterest > options.protectionLimit,
        nearLimit: inst.depositProtected && totalWithInterest >= options.protectionLimit * 0.95
      });
    });

    return Object.assign({}, overallBest, {
      singleBest,
      gainVsSingleAnnual: Math.max(0, overallBest.totalAnnualNet - (singleBest ? singleBest.totalAnnualNet : 0)),
      institutionExposure,
      comprehensiveTaxWarning: overallBest.totalAnnualGross >= COMPREHENSIVE_TAX_THRESHOLD,
      cmaIncluded,
      candidateCount: filtered.length
    });
  }

  /**
   * 체감 수익 환산 (커피, 치킨, OTT)
   */
  function getLifestyleEquivalents(annualNet, monthlyNet) {
    return {
      monthlyCoffee: (monthlyNet / 4500).toFixed(1),
      annualCoffee: Math.floor(annualNet / 4500),
      monthlyChicken: (monthlyNet / 22000).toFixed(1),
      annualChicken: Math.floor(annualNet / 22000),
      annualOttMonths: (annualNet / 13500).toFixed(1)
    };
  }

  /**
   * 한국 원화 표기 유틸 (예: 30000000 -> "3,000만 원", 125000000 -> "1억 2,500만 원")
   */
  function formatKoreanAmount(amount) {
    const n = Math.round(amount || 0);
    if (n === 0) return '0원';
    const eok = Math.floor(n / 100000000);
    const man = Math.floor((n % 100000000) / 10000);
    const rest = n % 10000;
    const parts = [];
    if (eok > 0) parts.push(eok.toLocaleString('ko-KR') + '억');
    if (man > 0) parts.push(man.toLocaleString('ko-KR') + '만');
    if (rest > 0 && eok === 0) parts.push(rest.toLocaleString('ko-KR'));
    return parts.join(' ') + '원';
  }

  function formatWon(amount) {
    return Math.round(amount || 0).toLocaleString('ko-KR') + '원';
  }

  function formatTierRange(tier) {
    const minStr = tier.min === 0 ? '0원' : formatKoreanAmount(tier.min);
    if (tier.max == null) {
      return tier.min === 0 ? '금액 제한 없음' : `${minStr} 초과`;
    }
    if (tier.min === 0) {
      return `${formatKoreanAmount(tier.max)} 이하`;
    }
    return `${minStr} 초과 ~ ${formatKoreanAmount(tier.max)} 이하`;
  }

  /**
   * 파킹형 ETF 수익 계산 (일반계좌 15.4% vs ISA 일반형 200만 비과세 + 9.9% vs ISA 서민형 400만 비과세 + 9.9%)
   * 참고: 네이버 금융 3개월 기준가 수익률에는 운용 총보수(TER)가 이미 차감 반영되어 있음
   */
  function calculateEtfYield(etf, deposit, options) {
    const opts = Object.assign(
      { accountType: 'isa_normal', taxRateStandard: 0.154 },
      options || {}
    );
    const safeDeposit = Math.max(0, Math.floor(deposit || 0));
    const annRate = Number(etf.annualizedYieldPct || 0);
    const annualGross = Math.round(safeDeposit * (annRate / 100));

    const generalTax = Math.floor(annualGross * opts.taxRateStandard);
    const generalAnnualNet = Math.max(0, annualGross - generalTax);

    let taxFreeLimit = 0;
    let appliedTax = generalTax;
    if (opts.accountType === 'isa_normal') {
      taxFreeLimit = 2000000;
      appliedTax = Math.floor(Math.max(0, annualGross - taxFreeLimit) * 0.099);
    } else if (opts.accountType === 'isa_low') {
      taxFreeLimit = 4000000;
      appliedTax = Math.floor(Math.max(0, annualGross - taxFreeLimit) * 0.099);
    }

    const annualNet = Math.max(0, annualGross - appliedTax);
    const monthlyNet = Math.round(annualNet / 12);
    const dailyNet = Math.round(annualNet / 365);
    const taxSavedVsGeneral = Math.max(0, generalTax - appliedTax);
    const buyableShares = etf.nowVal > 0 ? Math.floor(safeDeposit / etf.nowVal) : 0;

    return {
      deposit: safeDeposit,
      annualGross,
      generalTax,
      generalAnnualNet,
      appliedTax,
      annualNet,
      monthlyNet,
      dailyNet,
      taxSavedVsGeneral,
      buyableShares
    };
  }

  function formatAumKorean(aumEok) {
    const v = Math.round(aumEok || 0);
    if (v >= 10000) {
      const jo = Math.floor(v / 10000);
      const eok = v % 10000;
      return eok > 0 ? `${jo}조 ${eok.toLocaleString('ko-KR')}억` : `${jo}조`;
    }
    return `${v.toLocaleString('ko-KR')}억`;
  }

  global.ParkingEngine = {
    DEFAULT_PROTECTION_LIMIT,
    COMPREHENSIVE_TAX_THRESHOLD,
    getTiers,
    getHeadlineMaxRate,
    calculateAccountYield,
    calculateFlatRateYield,
    calculateEtfYield,
    optimizeSplit,
    getLifestyleEquivalents,
    formatKoreanAmount,
    formatAumKorean,
    formatWon,
    formatTierRange
  };

  // 모바일 상단 가로 메뉴 활성 칩 자동 중앙 정렬 + 모바일 아코디언(.m-fold / FAQ) 자동 접기
  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      const mql = window.matchMedia('(max-width: 768px)');

      function syncFoldState(isMobile) {
        document.querySelectorAll('details.m-fold').forEach(function (el) {
          if (isMobile) {
            if (!el.dataset.userToggled) el.removeAttribute('open');
          } else {
            el.setAttribute('open', '');
          }
        });
        if (isMobile) {
          document.querySelectorAll('details.faq-item[open]').forEach(function (el) {
            if (!el.dataset.userToggled) el.removeAttribute('open');
          });
        }
      }

      document.querySelectorAll('details.m-fold, details.faq-item').forEach(function (el) {
        el.addEventListener('toggle', function () {
          // 사용자가 직접 클릭한 상태는 리사이즈 시 존중
          if (document.activeElement && el.contains(document.activeElement)) {
            el.dataset.userToggled = '1';
          }
        });
      });

      syncFoldState(mql.matches);
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', function (e) { syncFoldState(e.matches); });
      }

      // 연도 자동 반영 (1월 1일 자정 직후 스캔 전 접속자도 최신 연도로 표시)
      const curYear = String(new Date().getFullYear());
      document.querySelectorAll('.footer-bottom span').forEach(function (sp) {
        if (/©\s*20\d{2}\s+ParkingMap/.test(sp.textContent || '')) {
          sp.textContent = sp.textContent.replace(/©\s*20\d{2}\s+ParkingMap/, '© ' + curYear + ' ParkingMap');
        }
      });
      document.querySelectorAll('.hero-eyebrow').forEach(function (ey) {
        if (/^20\d{2}\s+(파킹통장|정기예금)/.test((ey.textContent || '').trim())) {
          ey.textContent = ey.textContent.replace(/20\d{2}(\s+(?:파킹통장|정기예금))/, curYear + '$1');
        }
      });

      if (mql.matches) {
        const activeLink = document.querySelector('.header-nav a.nav-active, .header-nav a[style*="var(--brand)"]');
        if (activeLink && typeof activeLink.scrollIntoView === 'function') {
          activeLink.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
        }
      }

      // 모바일 하단 실시간 결과 미니 바 (입력 패널 조작 중 결과 카드가 화면 밖에 있을 때만 자동 표시)
      const stickyConfigs = [
        { valId: 'kpiMonthlyNet', label: '예상 월 세후 실수령 이자' },
        { valId: 'diPrimaryNet', label: '예상 세후 실수령 이자' },
        { valId: 'depTopNet', label: '정기예금 1위 만기 세후 이자' },
        { valId: 'loanMonthlyValue', label: '매월 상환금액' },
        { valId: 'divHeroMonthly', label: '1년차 예상 세후 월배당' },
        { valId: 'salMonthlyNet', label: '월 예상 실수령액' },
        { valId: 'yeTotalSaving', label: '연말정산 예상 총 절세액' },
        { valId: 'ciEstMain', label: '예상 다이렉트 자동차보험료' },
        { valId: 'reJeonseMonthly', label: '전세 월 실질 주거비' }
      ];
      const matched = stickyConfigs.find(function (c) { return document.getElementById(c.valId); });
      if (matched && typeof IntersectionObserver !== 'undefined') {
        const valEl = document.getElementById(matched.valId);
        const cardEl = valEl.closest('.card') || valEl;
        const bar = document.createElement('div');
        bar.className = 'mobile-sticky-result';
        bar.id = 'mobileStickyResultBar';
        bar.innerHTML =
          '<div class="msr-info">' +
            '<span class="msr-label">' + matched.label + '</span>' +
            '<span class="msr-value num" id="msrValueText">-</span>' +
          '</div>' +
          '<button type="button" class="msr-btn" id="msrJumpBtn">결과 보기 ↓</button>';
        document.body.appendChild(bar);

        const msrText = document.getElementById('msrValueText');
        const msrBtn = document.getElementById('msrJumpBtn');

        function syncBarValue() {
          const raw = (valEl.textContent || '').replace(/\s+/g, ' ').trim();
          if (msrText) msrText.textContent = raw || '-';
        }
        syncBarValue();

        const mo = new MutationObserver(syncBarValue);
        mo.observe(valEl, { childList: true, subtree: true, characterData: true });

        let cardVisible = false;
        function updateBarVisibility() {
          const isMobile = mql.matches;
          const cardHiddenByTab = cardEl.offsetParent === null;
          const rect = cardEl.getBoundingClientRect();
          const isBelowViewport = rect.top > window.innerHeight - 60;
          bar.classList.toggle('visible', isMobile && !cardHiddenByTab && !cardVisible && isBelowViewport);
        }

        const io = new IntersectionObserver(function (entries) {
          cardVisible = entries[0] && entries[0].isIntersecting;
          updateBarVisibility();
        }, { threshold: 0.15 });
        io.observe(cardEl);

        window.addEventListener('scroll', updateBarVisibility, { passive: true });
        window.addEventListener('resize', updateBarVisibility, { passive: true });
        if (msrBtn) {
          msrBtn.addEventListener('click', function () {
            cardEl.style.scrollMarginTop = '118px';
            cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        }
        setTimeout(updateBarVisibility, 250);
      }
    });
  }
})(window);
