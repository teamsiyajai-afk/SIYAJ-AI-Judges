import type {
  AdminCapComplianceSummary,
  BudgetCategoryItem,
  BudgetBalanceStatus,
  BudgetRecoveryPlan,
  CrisisAssessment,
  CurrencyCode,
  EngineCategoryComparison,
  ExpensePriorityClass,
  Language,
  PivotScenarioMetrics,
  PortfolioCurrencySummary,
  PortfolioDiagnostics,
  PortfolioProjectDiagnostic,
  Project,
  RecoveryPlan,
  RecoveryScenario,
  ShockEngineOutput,
  ShockParameters,
} from '../types/index.ts';
import {
  assertFiniteNonNegativeNumber,
  validateShockParameters,
} from '../lib/budgetValidation.ts';

/**
 * Deterministic expense priority classifier:
 * - critical: core materials, equipment, medical/food deliverables (protected first)
 * - flexible: personnel schedules, logistics corridors, subcontractors
 * - admin: overhead, risk & contingency reserve, administrative allowances
 */
export function classifyCategoryPriority(category: Pick<BudgetCategoryItem, 'key' | 'priorityClass'>): ExpensePriorityClass {
  if (category.priorityClass) return category.priorityClass;
  const k = category.key.toLowerCase();
  if (
    k.includes('procurement') ||
    k.includes('equipment') ||
    k.includes('critical') ||
    k.includes('commodity') ||
    k.includes('wheat') ||
    k.includes('medical')
  ) {
    return 'critical';
  }
  if (k.includes('contingency') || k.includes('admin') || k.includes('overhead') || k.includes('reserve')) {
    return 'admin';
  }
  return 'flexible';
}

export function computeBudgetBalanceCheck(
  totalRevised: number,
  availableCeiling: number
): { status: BudgetBalanceStatus; varianceAmount: number; uncoveredDeficit: number; surplusAmount: number } {
  const diff = Math.round(availableCeiling - totalRevised);
  const tolerance = Math.max(5, Math.round(availableCeiling * 0.002));
  if (Math.abs(diff) <= tolerance) {
    return {
      status: 'balanced',
      varianceAmount: 0,
      uncoveredDeficit: 0,
      surplusAmount: 0,
    };
  }
  if (diff > 0) {
    return {
      status: 'surplus',
      varianceAmount: diff,
      uncoveredDeficit: 0,
      surplusAmount: diff,
    };
  }
  return {
    status: 'deficit',
    varianceAmount: Math.abs(diff),
    uncoveredDeficit: Math.abs(diff),
    surplusAmount: 0,
  };
}

export function calculateDefaultShockFromCrisis(
  project: Project,
  crisis?: CrisisAssessment | null
): ShockParameters {
  if (!crisis || project.originalBudget <= 0) {
    return {
      inflationPct: 12,
      delayDays: 21,
      adminReductionCapPct: 25,
    };
  }
  const ratioPct = Math.round((crisis.costImpact / project.originalBudget) * 100);
  return {
    inflationPct: Math.max(0, Math.min(60, ratioPct || 15)),
    delayDays: Math.max(0, Math.min(180, crisis.scheduleDelayDays || 30)),
    adminReductionCapPct: 25,
  };
}

function getBaseDurationDays(project: Project): number {
  const start = new Date(project.startDate).getTime();
  const end = new Date(project.endDate).getTime();
  if (!Number.isNaN(start) && !Number.isNaN(end) && end > start) {
    return Math.max(30, Math.round((end - start) / (1000 * 60 * 60 * 24)));
  }
  return 240;
}

/**
 * Programmatic Budget Reallocation & Shock Engine.
 * Strictly deterministic TypeScript arithmetic:
 * 1. Calculates inflation cost exposure per category (higher exposure on procurement/logistics).
 * 2. Calculates time-delay carrying/supervision penalty (higher exposure on personnel/subcontractors).
 * 3. Protects 'critical' items while applying bounded reductions to 'admin' (up to adminReductionCapPct)
 *    and adjustable trims to 'flexible' items to fit availableCeiling where feasible.
 * 4. Reports remaining uncovered deficit honestly when ceiling + bounded cuts cannot absorb full shock.
 * 5. Computes 3 interactive strategic scenarios directly from this project's numbers.
 */
export function runShockAndReallocationEngine(
  project: Project,
  baseCategories: BudgetCategoryItem[],
  params: ShockParameters,
  lang: Language = 'en'
): ShockEngineOutput {
  const validParams = validateShockParameters(params);
  const inflationPct = validParams.inflationPct;
  const delayDays = validParams.delayDays;
  const adminCapPct = validParams.adminReductionCapPct;
  const validOriginalBudget = assertFiniteNonNegativeNumber(
    project.originalBudget,
    'project.originalBudget'
  );

  for (const cat of baseCategories) {
    assertFiniteNonNegativeNumber(cat.originalAmount, `categories[${cat.key}].originalAmount`);
  }

  const originalTotal = baseCategories.reduce((sum, c) => sum + Math.max(0, c.originalAmount), 0);
  const availableCeiling = assertFiniteNonNegativeNumber(
    Math.round(validParams.availableCeilingOverride ?? validOriginalBudget),
    'availableCeiling'
  );

  // Step 1 & 2: Compute shocked figures per category
  const shockedLines = baseCategories.map((cat) => {
    const priorityClass = classifyCategoryPriority(cat);
    const baseAmt = Math.max(0, Math.round(cat.originalAmount));

    // Procurement & logistics carry full inflation weight; personnel/subcontractors ~55%; admin ~25%
    const inflationSensitivity =
      cat.key === 'procurement' || cat.key === 'logistics'
        ? 1.0
        : priorityClass === 'admin'
        ? 0.25
        : 0.55;

    // Delay penalty: ~0.09% of category per delay day for flexible field/logistics, 0.04% for admin, 0.02% for fixed equipment
    const dailyDelayRate =
      priorityClass === 'flexible' ? 0.0009 : priorityClass === 'admin' ? 0.00045 : 0.0002;

    const inflationIncrease = Math.round(baseAmt * (inflationPct / 100) * inflationSensitivity);
    const delayPenalty = Math.round(baseAmt * delayDays * dailyDelayRate);
    const shockedAmount = baseAmt + inflationIncrease + delayPenalty;

    return {
      cat,
      priorityClass,
      baseAmt,
      inflationIncrease,
      delayPenalty,
      shockedAmount,
    };
  });

  const inflationImpactTotal = shockedLines.reduce((s, x) => s + x.inflationIncrease, 0);
  const delayPenaltyTotal = shockedLines.reduce((s, x) => s + x.delayPenalty, 0);
  const shockedTotal = shockedLines.reduce((s, x) => s + x.shockedAmount, 0);

  // Step 3: Compute bounded reductions needed to meet availableCeiling
  const gapNeeded = Math.max(0, shockedTotal - availableCeiling);

  // Maximum reducible capacity per class under strict governance caps
  const maxAdminCuts = shockedLines.map((line) =>
    line.priorityClass === 'admin' ? Math.round(line.shockedAmount * (adminCapPct / 100)) : 0
  );
  const totalMaxAdminCut = maxAdminCuts.reduce((s, v) => s + v, 0);

  // Flexible lines can absorb up to 35% compression/re-sequencing before touching Critical deliverables
  const maxFlexCuts = shockedLines.map((line) =>
    line.priorityClass === 'flexible' ? Math.round(line.shockedAmount * 0.35) : 0
  );
  const totalMaxFlexCut = maxFlexCuts.reduce((s, v) => s + v, 0);

  let remainingGapToCut = gapNeeded;

  // Apply Admin reduction first (within adminReductionCapPct)
  const adminCutFactor =
    totalMaxAdminCut > 0 ? Math.min(1, remainingGapToCut / totalMaxAdminCut) : 0;
  const adminCutsApplied = maxAdminCuts.map((cap) => Math.round(cap * adminCutFactor));
  remainingGapToCut = Math.max(
    0,
    remainingGapToCut - adminCutsApplied.reduce((s, v) => s + v, 0)
  );

  // Apply Flexible reduction second (up to 35% cap)
  const flexCutFactor =
    totalMaxFlexCut > 0 ? Math.min(1, remainingGapToCut / totalMaxFlexCut) : 0;
  const flexCutsApplied = maxFlexCuts.map((cap) => Math.round(cap * flexCutFactor));

  const categories: EngineCategoryComparison[] = shockedLines.map((line, idx) => {
    const reductionApplied = adminCutsApplied[idx] + flexCutsApplied[idx];
    const revisedAmount = Math.max(0, line.shockedAmount - reductionApplied);
    const varianceFromOriginal = revisedAmount - line.baseAmt;

    let rationale = '';
    if (line.priorityClass === 'critical') {
      rationale =
        lang === 'ar'
          ? 'بند حرج محمي: استيعاب أثر التضخم لحماية المخرجات الأساسية دون تخفيض.'
          : 'Protected Critical line: absorbed essential price shock to safeguard core deliverables.';
    } else if (line.priorityClass === 'admin') {
      rationale =
        reductionApplied > 0
          ? lang === 'ar'
            ? `خفض إداري محكوم ضمن سقف ${adminCapPct}% لامتصاص الفجوة المالية.`
            : `Bounded Admin trim within ${adminCapPct}% cap to absorb shock gap.`
          : lang === 'ar'
          ? 'بند إداري/احتياطي مستقر دون الحاجة لخفض إضافي.'
          : 'Admin/reserve line held steady without extra reduction.';
    } else {
      rationale =
        reductionApplied > 0
          ? lang === 'ar'
            ? 'إعادة جدولة وترشيد مرن للعمليات الميدانية لتخفيف الضغط المالي.'
            : 'Flexible re-sequencing applied across field operations to offset cost surge.'
          : lang === 'ar'
          ? 'بند تشغيلي مرن مهيأ للاستجابة الزمنية.'
          : 'Flexible operational line aligned to schedule adjustment.';
    }

    return {
      id: line.cat.id,
      key: line.cat.key,
      label: line.cat.label,
      priorityClass: line.priorityClass,
      originalAmount: line.baseAmt,
      shockedAmount: line.shockedAmount,
      revisedAmount,
      inflationIncrease: line.inflationIncrease,
      delayPenalty: line.delayPenalty,
      reductionApplied,
      varianceFromOriginal,
      rationale,
    };
  });

  const adminCapEnforcedResult = enforceAdminBudgetShareCap(
    categories.map((c) => ({
      priorityClass: c.priorityClass,
      originalAmount: c.originalAmount,
      revisedAmount: c.revisedAmount,
    })),
    availableCeiling,
    validParams.maxAdminBudgetSharePct ?? project.maxAdminBudgetSharePct
  );

  const finalCategories: EngineCategoryComparison[] = categories.map((cat, idx) => {
    const cappedRevised = adminCapEnforcedResult.adjustedAmounts[idx];
    const extraAdminTrim = Math.max(0, cat.revisedAmount - cappedRevised);
    if (extraAdminTrim === 0) return cat;
    return {
      ...cat,
      revisedAmount: cappedRevised,
      reductionApplied: cat.reductionApplied + extraAdminTrim,
      varianceFromOriginal: cappedRevised - cat.originalAmount,
      rationale:
        lang === 'ar'
          ? `تم ضبط البند الإداري التزاماً بسقف المصاريف الإدارية (${adminCapEnforcedResult.compliance.maxAdminBudgetSharePct}% من إجمالي الميزانية).`
          : `Admin line trimmed to enforce the independent ${adminCapEnforcedResult.compliance.maxAdminBudgetSharePct}% administrative budget share cap.`,
    };
  });

  const revisedTotal = finalCategories.reduce((s, c) => s + c.revisedAmount, 0);
  const totalReductionsApplied = finalCategories.reduce((s, c) => s + c.reductionApplied, 0);
  const balance = computeBudgetBalanceCheck(revisedTotal, availableCeiling);

  // Step 4: Build 3 interactive project-derived Pivot Scenarios
  const baseDuration = getBaseDurationDays(project);
  const criticalTotal = categories
    .filter((c) => c.priorityClass === 'critical')
    .reduce((s, c) => s + c.shockedAmount, 0);
  const flexibleTotal = categories
    .filter((c) => c.priorityClass === 'flexible')
    .reduce((s, c) => s + c.shockedAmount, 0);
  const adminTotal = categories
    .filter((c) => c.priorityClass === 'admin')
    .reduce((s, c) => s + c.shockedAmount, 0);

  // Scenario 1: Impact First (conservative) — 100% Critical protection, strict admin cut up to cap, 10% flexible trim, controlled extension
  const s1AdminCut = Math.round(adminTotal * (adminCapPct / 100));
  const s1FlexCut = Math.round(flexibleTotal * 0.1);
  const s1Savings = s1AdminCut + s1FlexCut;
  const s1Cost = Math.max(0, shockedTotal - s1Savings);
  const s1Balance = computeBudgetBalanceCheck(s1Cost, availableCeiling);
  const s1Extension = Math.round(delayDays * 0.85);

  // Scenario 2: Balanced Pivot (balanced) — Balanced compression across flexible (22%) + admin (0.85 * cap), recovers 40% of delay
  const s2AdminCut = Math.round(adminTotal * ((adminCapPct * 0.85) / 100));
  const s2FlexCut = Math.round(flexibleTotal * 0.22);
  const s2Savings = s2AdminCut + s2FlexCut;
  const s2Cost = Math.max(0, shockedTotal - s2Savings);
  const s2Balance = computeBudgetBalanceCheck(s2Cost, availableCeiling);
  const s2Extension = Math.max(5, Math.round(delayDays * 0.55));

  // Scenario 3: Local Substitution (emergency) — Substitutes imported procurement exposure (cuts 35% of inflation shock on critical/logistics + 28% flex)
  const s3InflationOffset = Math.round(inflationImpactTotal * 0.45);
  const s3AdminCut = Math.round(adminTotal * (adminCapPct / 100));
  const s3FlexCut = Math.round(flexibleTotal * 0.25);
  const s3Savings = s3InflationOffset + s3AdminCut + s3FlexCut;
  const s3Cost = Math.max(0, shockedTotal - s3Savings);
  const s3Balance = computeBudgetBalanceCheck(s3Cost, availableCeiling);
  const s3Extension = Math.max(3, Math.round(delayDays * 0.3));

  const buildWeights = (critVal: number, flexVal: number, adminVal: number) => {
    const total = Math.max(1, critVal + flexVal + adminVal);
    const out: Record<string, number> = {};
    categories.forEach((cat) => {
      const classSum =
        cat.priorityClass === 'critical'
          ? criticalTotal
          : cat.priorityClass === 'flexible'
          ? flexibleTotal
          : adminTotal;
      const classTarget =
        cat.priorityClass === 'critical'
          ? critVal
          : cat.priorityClass === 'flexible'
          ? flexVal
          : adminVal;
      const shareWithinClass = classSum > 0 ? cat.shockedAmount / classSum : 1 / categories.length;
      out[cat.key] = Math.max(4, Math.round(((classTarget * shareWithinClass) / total) * 100));
    });
    return out;
  };

  const scenarios: PivotScenarioMetrics[] = [
    {
      type: 'conservative',
      codeNameEn: 'Impact First',
      codeNameAr: 'حماية الأثر أولاً',
      titleEn: 'Impact First: Full Core Scope Protection',
      titleAr: 'حماية الأثر أولاً: صيانة النطاق الحيوي بالكامل',
      summaryEn: `Protects 100% of Critical deliverables for "${project.name}" while absorbing ${s1Savings.toLocaleString()} through bounded Admin cuts (${adminCapPct}% cap) and minor flexible phasing.`,
      summaryAr: `يحمي 100% من البنود الحرجة لمشروع "${project.name}" مع تحقيق وفورات بمقدار ${s1Savings.toLocaleString()} عبر سقف الخفض الإداري (${adminCapPct}%) وإعادة جدولة محدودة للبنود المرنة.`,
      projectedCost: s1Cost,
      achievedSavings: s1Savings,
      netBalance: availableCeiling - s1Cost,
      balanceStatus: s1Balance.status,
      beneficiaryImpactPct: 98,
      adjustedDurationDays: baseDuration + s1Extension,
      delayMitigatedDays: Math.max(0, delayDays - s1Extension),
      recommendedCeilingRatio: Number(
        Math.max(0.7, Math.min(1.15, availableCeiling > 0 ? s1Cost / Math.max(1, originalTotal) : 1)).toFixed(2)
      ),
      categoryWeightsPct: buildWeights(criticalTotal, flexibleTotal - s1FlexCut, adminTotal - s1AdminCut),
      tradeOffEn: 'Highest beneficiary & specification protection; accepts longer schedule extension.',
      tradeOffAr: 'أعلى حماية للمستفيدين والمواصفات مقابل تمديد زمني أطول.',
    },
    {
      type: 'balanced',
      codeNameEn: 'Balanced Pivot',
      codeNameAr: 'التحول المتوازن',
      titleEn: 'Balanced Pivot: Phased Re-engineering & Cost Fit',
      titleAr: 'التحول المتوازن: إعادة هندسة مرحلية ومواءمة التكلفة',
      summaryEn: `Combines parallel activity sequencing and targeted flexible/admin reallocation (${s2Savings.toLocaleString()} saved) to balance cost discipline with schedule recovery.`,
      summaryAr: `يجمع بين التوازي في تنفيذ الأنشطة وإعادة التوجيه المتوازن للبنود المرنة والإدارية (وفورات ${s2Savings.toLocaleString()}) لتحقيق توازن بين السقف المالي والجدول الزمني.`,
      projectedCost: s2Cost,
      achievedSavings: s2Savings,
      netBalance: availableCeiling - s2Cost,
      balanceStatus: s2Balance.status,
      beneficiaryImpactPct: 92,
      adjustedDurationDays: baseDuration + s2Extension,
      delayMitigatedDays: Math.max(0, delayDays - s2Extension),
      recommendedCeilingRatio: Number(
        Math.max(0.7, Math.min(1.1, availableCeiling > 0 ? s2Cost / Math.max(1, originalTotal) : 0.95)).toFixed(2)
      ),
      categoryWeightsPct: buildWeights(criticalTotal, flexibleTotal - s2FlexCut, adminTotal - s2AdminCut),
      tradeOffEn: 'Compresses schedule delay by ~45% with moderate scope phasing on peripheral work.',
      tradeOffAr: 'يقلص التأخير الزمني بنحو 45% مع ترحيل جزئي للأعمال غير الجوهرية.',
    },
    {
      type: 'emergency',
      codeNameEn: 'Local Substitution',
      codeNameAr: 'الاستبدال المحلي',
      titleEn: 'Local Substitution: Domestic Sourcing & Lead-Time Recovery',
      titleAr: 'الاستبدال المحلي: التوريد الإقليمي واسترداد زمن التنفيذ',
      summaryEn: `Replaces inflation-exposed imported items with qualified local/regional equivalents, neutralizing ${s3Savings.toLocaleString()} in cost escalation and cutting lead-time exposure.`,
      summaryAr: `يستبدل المدخلات المستوردة المعرضة للتضخم ببدائل محلية وإقليمية معتمدة، مما يعوض ${s3Savings.toLocaleString()} من فجوة التكلفة ويقلص زمن التوريد.`,
      projectedCost: s3Cost,
      achievedSavings: s3Savings,
      netBalance: availableCeiling - s3Cost,
      balanceStatus: s3Balance.status,
      beneficiaryImpactPct: 88,
      adjustedDurationDays: baseDuration + s3Extension,
      delayMitigatedDays: Math.max(0, delayDays - s3Extension),
      recommendedCeilingRatio: Number(
        Math.max(0.65, Math.min(1.05, availableCeiling > 0 ? s3Cost / Math.max(1, originalTotal) : 0.9)).toFixed(2)
      ),
      categoryWeightsPct: buildWeights(
        Math.max(0, criticalTotal - Math.round(s3InflationOffset * 0.7)),
        Math.max(0, flexibleTotal - s3FlexCut - Math.round(s3InflationOffset * 0.3)),
        Math.max(0, adminTotal - s3AdminCut)
      ),
      tradeOffEn: 'Fastest fiscal & delivery stabilization; requires rapid local supplier QA verification.',
      tradeOffAr: 'أسرع استقرار مالي وزمني مقابل الحاجة لفحص جودة الموردين المحليين.',
    },
  ];

  return {
    originalTotal,
    availableCeiling,
    inflationImpactTotal,
    delayPenaltyTotal,
    shockedTotal,
    totalReductionsApplied,
    revisedTotal,
    uncoveredDeficit: balance.uncoveredDeficit,
    surplusAmount: balance.surplusAmount,
    balanceStatus: balance.status,
    categories: finalCategories,
    scenarios,
    adminCapCompliance: adminCapEnforcedResult.compliance,
  };
}

/**
 * Enforces an independent administrative budget share ceiling (`maxAdminBudgetSharePct`,
 * expressed as a percentage of total budget, strictly distinct from `adminReductionCapPct`).
 * Guarantees zero rounding drift across multiple admin lines and never fabricates balance.
 */
export function enforceAdminBudgetShareCap(
  lines: Array<{
    priorityClass: ExpensePriorityClass;
    originalAmount: number;
    revisedAmount: number;
  }>,
  availableCeiling: number,
  maxAdminBudgetSharePct?: number | null
): {
  adjustedAmounts: number[];
  compliance: AdminCapComplianceSummary;
} {
  const origTotal = lines.reduce((s, l) => s + Math.max(0, Math.round(l.originalAmount)), 0);
  const adminBefore = lines
    .filter((l) => l.priorityClass === 'admin')
    .reduce((s, l) => s + Math.max(0, Math.round(l.originalAmount)), 0);
  const adminShareBeforePct =
    origTotal > 0 ? Math.round((adminBefore / origTotal) * 1000) / 10 : 0;

  const adjustedAmounts = lines.map((l) => Math.max(0, Math.round(l.revisedAmount)));
  const nonAdminAfter = lines.reduce(
    (s, l, i) => (l.priorityClass === 'admin' ? s : s + adjustedAmounts[i]),
    0
  );
  const adminAfterRaw = lines.reduce(
    (s, l, i) => (l.priorityClass === 'admin' ? s + adjustedAmounts[i] : s),
    0
  );
  const totalAfterRaw = nonAdminAfter + adminAfterRaw;

  if (
    maxAdminBudgetSharePct === undefined ||
    maxAdminBudgetSharePct === null ||
    !Number.isFinite(maxAdminBudgetSharePct)
  ) {
    const adminShareAfterPct =
      totalAfterRaw > 0 ? Math.round((adminAfterRaw / totalAfterRaw) * 1000) / 10 : 0;
    return {
      adjustedAmounts,
      compliance: {
        capConfigured: false,
        maxAdminBudgetSharePct: null,
        adminAmountBefore: adminBefore,
        adminShareBeforePct,
        adminAmountAfter: adminAfterRaw,
        adminShareAfterPct,
        exceededBefore: false,
        exceededAfter: false,
        capEnforced: false,
        excessAdminTrimmed: 0,
        remainingBreachAmount: 0,
      },
    };
  }

  const capPct = Math.max(0, Math.min(100, Math.round(maxAdminBudgetSharePct * 10) / 10));
  const p = capPct / 100;
  const exceededBefore = origTotal > 0 && (adminBefore / origTotal) * 100 > capPct + 1e-6;

  // Enforce BOTH: admin <= capPct% of revised total AND admin <= capPct% of available ceiling
  const maxByRatio =
    p <= 0 ? 0 : p >= 1 ? adminAfterRaw : Math.floor((p / (1 - p)) * nonAdminAfter + 1e-9);
  const maxByCeiling = p <= 0 ? 0 : Math.floor(Math.max(0, availableCeiling) * p + 1e-9);
  const maxAllowedAdmin = p >= 1 ? adminAfterRaw : Math.max(0, Math.min(maxByRatio, maxByCeiling));

  let excessAdminTrimmed = 0;
  let capEnforced = false;

  if (adminAfterRaw > maxAllowedAdmin) {
    const targetTrim = adminAfterRaw - maxAllowedAdmin;
    const adminIndices = lines
      .map((l, idx) => (l.priorityClass === 'admin' ? idx : -1))
      .filter((idx) => idx >= 0);

    if (adminIndices.length > 0 && adminAfterRaw > 0) {
      let trimmedSoFar = 0;
      const trims = adminIndices.map((idx) => {
        const amt = adjustedAmounts[idx];
        const t = Math.min(amt, Math.round((targetTrim * amt) / adminAfterRaw));
        trimmedSoFar += t;
        return { idx, amt, trim: t };
      });

      let remainder = targetTrim - trimmedSoFar;
      for (const item of trims) {
        if (remainder === 0) break;
        if (remainder > 0 && item.trim < item.amt) {
          const delta = Math.min(remainder, item.amt - item.trim);
          item.trim += delta;
          remainder -= delta;
        } else if (remainder < 0 && item.trim > 0) {
          const delta = Math.min(Math.abs(remainder), item.trim);
          item.trim -= delta;
          remainder += delta;
        }
      }

      for (const item of trims) {
        adjustedAmounts[item.idx] = Math.max(0, item.amt - item.trim);
        excessAdminTrimmed += item.trim;
      }
      capEnforced = excessAdminTrimmed > 0;
    }
  }

  const adminAfterFinal = lines.reduce(
    (s, l, i) => (l.priorityClass === 'admin' ? s + adjustedAmounts[i] : s),
    0
  );
  const totalAfterFinal = nonAdminAfter + adminAfterFinal;
  const adminShareAfterPct =
    totalAfterFinal > 0 ? Math.round((adminAfterFinal / totalAfterFinal) * 1000) / 10 : 0;
  const exceededAfter =
    totalAfterFinal > 0 && (adminAfterFinal / totalAfterFinal) * 100 > capPct + 1e-6;
  const remainingBreachAmount = exceededAfter
    ? Math.max(0, adminAfterFinal - maxAllowedAdmin)
    : 0;

  return {
    adjustedAmounts,
    compliance: {
      capConfigured: true,
      maxAdminBudgetSharePct: capPct,
      adminAmountBefore: adminBefore,
      adminShareBeforePct,
      adminAmountAfter: adminAfterFinal,
      adminShareAfterPct,
      exceededBefore,
      exceededAfter,
      capEnforced,
      excessAdminTrimmed,
      remainingBreachAmount,
    },
  };
}

/**
 * Converts deterministic Shock Engine scenario metrics into standard RecoveryScenario objects
 * compatible with Firestore schema and AI output views.
 */
export function buildEngineRecoveryScenarios(
  project: Project,
  crisis: CrisisAssessment,
  baseCategories: BudgetCategoryItem[],
  params: ShockParameters,
  lang: Language
): RecoveryScenario[] {
  const output = runShockAndReallocationEngine(project, baseCategories, params, lang);

  return output.scenarios.map((sc) => {
    const budgetAdjustments = output.categories.map((cat) => ({
      categoryKey: cat.key,
      categoryLabel: cat.label,
      recommendedSharePct: sc.categoryWeightsPct[cat.key] || 20,
      rationale: cat.rationale,
    }));

    if (lang === 'ar') {
      return {
        type: sc.type,
        title: sc.titleAr,
        summary: sc.summaryAr,
        assumptions: [
          `تم حساب الإسقاطات بناءً على تضخم ${params.inflationPct}% وتأخير ${params.delayDays} يوماً وسقف خفض إداري ${params.adminReductionCapPct}%.`,
          `التكلفة المتوقعة: ${sc.projectedCost.toLocaleString()} ${project.currency} · الوفورات المحققة: ${sc.achievedSavings.toLocaleString()} ${project.currency}.`,
          `تغطية المستفيدين المتوقعة: ${sc.beneficiaryImpactPct}% (${sc.tradeOffAr}).`,
        ],
        risks: [
          sc.balanceStatus === 'deficit'
            ? `يظل هناك عجز غير مغطى بمقدار ${Math.abs(sc.netBalance).toLocaleString()} ${project.currency} يتطلب موافقة مانح أو ترحيل مرحلة.`
            : 'يتطلب انضباطاً أسبوعياً في الصرف والالتزام بسقوف البنود المرنة.',
          sc.type === 'emergency'
            ? 'اعتماد موردين محليين بديلين يتطلب فحص مطابقة فنية سريعاً.'
            : 'تمديد الجدول الزمني قد يضغط على نوافذ الصرف الموسمية.',
        ],
        tradeOffs: [sc.tradeOffAr],
        timelineExtensionDays: Math.max(0, sc.adjustedDurationDays - getBaseDurationDays(project)),
        recommendedAvailableCeilingRatio: sc.recommendedCeilingRatio,
        recommendedActions: [
          {
            action:
              sc.type === 'conservative'
                ? 'تثبيت البنود الحرجة بالكامل وتطبيق خفض إداري محكوم ضمن السقف المحدد.'
                : sc.type === 'balanced'
                ? 'إعادة هيكلة الأنشطة المرنة وتشغيل المسارات الحرجة بالتوازي.'
                : 'تفعيل اتفاقيات الاستبدال المحلي للمدخلات المستوردة المتأثرة بالتضخم.',
            owner: 'مدير البرنامج والإدارة المالية',
            timeframe: 'الأسبوع 1 - 2',
            priority: 'high',
          },
          {
            action: `مواءمة سجل الميزانية والتحقق من حالة التوازن (${sc.balanceStatus === 'deficit' ? 'معالجة العجز' : 'مطابقة السقف'}).`,
            owner: 'المراقب المالي',
            timeframe: 'الأسبوع 2',
            priority: 'high',
          },
        ],
        budgetAdjustments,
      };
    }

    return {
      type: sc.type,
      title: sc.titleEn,
      summary: sc.summaryEn,
      assumptions: [
        `Calculated projection under ${params.inflationPct}% inflation, ${params.delayDays} delay days, and ${params.adminReductionCapPct}% admin reduction cap.`,
        `Projected Cost: ${sc.projectedCost.toLocaleString()} ${project.currency} · Achieved Savings: ${sc.achievedSavings.toLocaleString()} ${project.currency}.`,
        `Estimated beneficiary retention: ${sc.beneficiaryImpactPct}% (${sc.tradeOffEn}).`,
      ],
      risks: [
        sc.balanceStatus === 'deficit'
          ? `Remaining uncovered deficit of ${Math.abs(sc.netBalance).toLocaleString()} ${project.currency} requires donor waiver or scope phasing.`
          : 'Requires weekly line-item variance enforcement across flexible categories.',
        sc.type === 'emergency'
          ? 'Local supplier substitution requires accelerated technical QA acceptance.'
          : 'Schedule extension may tighten quarterly donor disbursement windows.',
      ],
      tradeOffs: [sc.tradeOffEn],
      timelineExtensionDays: Math.max(0, sc.adjustedDurationDays - getBaseDurationDays(project)),
      recommendedAvailableCeilingRatio: sc.recommendedCeilingRatio,
      recommendedActions: [
        {
          action:
            sc.type === 'conservative'
              ? 'Lock 100% of Critical deliverables and execute bounded Admin reductions within cap.'
              : sc.type === 'balanced'
              ? 'Re-sequence Flexible field workpackages and run parallel critical-path execution.'
              : 'Activate pre-vetted local substitution agreements for inflation-exposed imports.',
          owner: 'Program Director & Finance Lead',
          timeframe: 'Weeks 1–2',
          priority: 'high',
        },
        {
          action: `Enforce budget ledger alignment and verify balance status (${sc.balanceStatus}).`,
          owner: 'Finance Controller',
          timeframe: 'Week 2',
          priority: 'high',
        },
      ],
      budgetAdjustments,
    };
  });
}

/**
 * Classifies a project task/activity into Critical / Flexible / Admin based on
 * explicit priorityClass or domain keywords.
 */
export function classifyActivityPriority(activity: {
  title: string;
  priorityClass?: ExpensePriorityClass;
  section?: string;
}): ExpensePriorityClass {
  if (activity.priorityClass) return activity.priorityClass;
  const text = `${activity.title} ${activity.section || ''}`.toLowerCase();
  if (
    text.includes('critical') ||
    text.includes('core') ||
    text.includes('wheat') ||
    text.includes('grain') ||
    text.includes('flour') ||
    text.includes('medical') ||
    text.includes('vaccine') ||
    text.includes('water') ||
    text.includes('life') ||
    text.includes('قمح') ||
    text.includes('حرج') ||
    text.includes('طبي') ||
    text.includes('مياه') ||
    text.includes('أساسي')
  ) {
    return 'critical';
  }
  if (
    text.includes('admin') ||
    text.includes('overhead') ||
    text.includes('contingency') ||
    text.includes('monitoring') ||
    text.includes('verification') ||
    text.includes('إداري') ||
    text.includes('احتياط') ||
    text.includes('رقابة')
  ) {
    return 'admin';
  }
  return 'flexible';
}

/**
 * Builds categorized BudgetCategoryItem lines directly from Project activities
 * so Tasks -> Financial Engine -> Reports stay arithmetically synchronized.
 */
export function buildCategoriesFromProjectActivities(
  activities: Array<{
    id: string;
    title: string;
    allocatedBudget: number;
    priorityClass?: ExpensePriorityClass;
    section?: string;
    inflationPct?: number;
    fundingStatus?: 'funded' | 'at_risk' | 'unfunded' | 'deferred';
  }>,
  fallbackOriginalBudget: number,
  lang: Language = 'en'
): BudgetCategoryItem[] {
  if (!activities || activities.length === 0) {
    return [];
  }

  const buckets: Record<
    ExpensePriorityClass,
    { original: number; revised: number; linkedIds: string[]; titles: string[] }
  > = {
    critical: { original: 0, revised: 0, linkedIds: [], titles: [] },
    flexible: { original: 0, revised: 0, linkedIds: [], titles: [] },
    admin: { original: 0, revised: 0, linkedIds: [], titles: [] },
  };

  for (const act of activities) {
    const cls = classifyActivityPriority(act);
    const base = Math.max(0, Math.round(act.allocatedBudget || 0));
    const inf = Math.max(0, Number(act.inflationPct || 0));
    const revised =
      act.fundingStatus === 'deferred'
        ? Math.round(base * 0.5)
        : Math.round(base * (1 + inf / 100));
    buckets[cls].original += base;
    buckets[cls].revised += revised;
    buckets[cls].linkedIds.push(act.id);
    buckets[cls].titles.push(act.title);
  }

  const sumOriginal =
    buckets.critical.original + buckets.flexible.original + buckets.admin.original;
  const unallocated = Math.max(0, Math.round(fallbackOriginalBudget - sumOriginal));
  if (unallocated > 0) {
    buckets.admin.original += unallocated;
    buckets.admin.revised += unallocated;
  }

  const result: BudgetCategoryItem[] = [];
  if (buckets.critical.original > 0 || buckets.critical.linkedIds.length > 0) {
    result.push({
      id: 'cat_tasks_critical',
      key: 'procurement',
      label:
        lang === 'ar'
          ? 'مهام وأنشطة أساسية محمية (حرجة)'
          : 'Core Protected Deliverables (Critical Tasks)',
      originalAmount: buckets.critical.original,
      revisedAmount: buckets.critical.revised,
      notes: buckets.critical.titles.slice(0, 3).join(' · '),
      priorityClass: 'critical',
      linkedActivityIds: buckets.critical.linkedIds,
    });
  }
  if (buckets.flexible.original > 0 || buckets.flexible.linkedIds.length > 0) {
    result.push({
      id: 'cat_tasks_flexible',
      key: 'logistics',
      label:
        lang === 'ar'
          ? 'أنشطة تشغيلية ولوجستية قابلة لإعادة الجدولة (مرنة)'
          : 'Operational & Delivery Workstreams (Flexible Tasks)',
      originalAmount: buckets.flexible.original,
      revisedAmount: buckets.flexible.revised,
      notes: buckets.flexible.titles.slice(0, 3).join(' · '),
      priorityClass: 'flexible',
      linkedActivityIds: buckets.flexible.linkedIds,
    });
  }
  if (buckets.admin.original > 0 || buckets.admin.linkedIds.length > 0) {
    result.push({
      id: 'cat_tasks_admin',
      key: 'contingency',
      label:
        lang === 'ar'
          ? 'التنسيق الإداري والاحتياطي التشغيلي'
          : 'Admin Coordination & Contingency Reserve',
      originalAmount: buckets.admin.original,
      revisedAmount: buckets.admin.revised,
      notes: buckets.admin.titles.slice(0, 3).join(' · '),
      priorityClass: 'admin',
      linkedActivityIds: buckets.admin.linkedIds,
    });
  }

  return result;
}

/**
 * Applies a chosen RecoveryScenario through deterministic Financial Engine protection
 * so Critical categories are shielded and Admin/Flexible bounds remain consistent.
 */
export function applyScenarioToBudgetCategories(
  project: Project,
  baseCategories: BudgetCategoryItem[],
  scenario: RecoveryScenario,
  shockParams: ShockParameters,
  lang: Language = 'en'
): {
  availableBudget: number;
  categories: BudgetCategoryItem[];
  engineOutput: ShockEngineOutput;
} {
  const validOriginalBudget = assertFiniteNonNegativeNumber(
    project.originalBudget,
    'project.originalBudget'
  );
  const validRatio = assertFiniteNonNegativeNumber(
    scenario.recommendedAvailableCeilingRatio,
    'scenario.recommendedAvailableCeilingRatio'
  );
  const validShockParams = validateShockParameters(shockParams);
  const safeCeiling = assertFiniteNonNegativeNumber(
    Math.round(validOriginalBudget * validRatio),
    'availableBudget'
  );
  const seeded = baseCategories.map((c) => {
    const match = scenario.budgetAdjustments.find((a) => a.categoryKey === c.key);
    const priorityClass = classifyCategoryPriority(c);
    const recommendedRevised = match
      ? Math.round((safeCeiling * Math.max(0, match.recommendedSharePct)) / 100)
      : c.revisedAmount;
    const protectedRevised =
      priorityClass === 'critical'
        ? Math.max(c.originalAmount, recommendedRevised)
        : recommendedRevised;
    return {
      ...c,
      priorityClass,
      revisedAmount: protectedRevised,
      notes: match ? match.rationale : c.notes,
    };
  });

  const engineOutput = runShockAndReallocationEngine(
    project,
    seeded,
    { ...validShockParams, availableCeilingOverride: safeCeiling },
    lang
  );

  // Use the minimum of bounded engine output vs protected target where feasible,
  // prioritizing critical items first
  const finalCategories: BudgetCategoryItem[] = seeded.map((cat) => {
    const engCat = engineOutput.categories.find((ec) => ec.id === cat.id || ec.key === cat.key);
    return {
      ...cat,
      priorityClass: engCat ? engCat.priorityClass : classifyCategoryPriority(cat),
      revisedAmount: engCat ? engCat.revisedAmount : cat.revisedAmount,
    };
  });

  return {
    availableBudget: safeCeiling,
    categories: finalCategories,
    engineOutput,
  };
}

/**
 * Deterministic cross-module portfolio health & currency-aware evaluator.
 * Automatically recalculates whenever projects, crises, recovery plans, or budgets change,
 * surfacing missing budgets, allocation variance, out-of-sync baselines, and mixed currencies
 * without inventing or silently converting cross-currency sums.
 */
export function evaluatePortfolioDiagnostics(
  projects: Project[],
  crises: CrisisAssessment[],
  recoveryPlans: RecoveryPlan[],
  budgetPlans: BudgetRecoveryPlan[],
  defaultCurrency: CurrencyCode = 'USD'
): PortfolioDiagnostics {
  const currencyMap = new Map<CurrencyCode, PortfolioCurrencySummary>();
  const byProjectId: Record<string, PortfolioProjectDiagnostic> = {};

  let projectsWithoutBudgetCount = 0;
  let staleBudgetProjectCount = 0;
  let activityMismatchProjectCount = 0;
  let latestUpdatedAtMs = 0;

  const trackIso = (iso?: string): number => {
    if (!iso) return 0;
    const ms = new Date(iso).getTime();
    if (!Number.isNaN(ms) && ms > latestUpdatedAtMs) {
      latestUpdatedAtMs = ms;
    }
    return Number.isNaN(ms) ? 0 : ms;
  };

  for (const c of crises) trackIso(c.createdAt);
  for (const r of recoveryPlans) trackIso(r.generatedAt);

  for (const proj of projects) {
    const cur = proj.currency || defaultCurrency;
    const projMs = trackIso(proj.updatedAt);

    let bucket = currencyMap.get(cur);
    if (!bucket) {
      bucket = {
        currency: cur,
        projectCount: 0,
        originalBudgetSum: 0,
        projectsWithBudgetCount: 0,
        availableBudgetSum: 0,
        revisedPlannedSum: 0,
        crisisCostImpactSum: 0,
      };
      currencyMap.set(cur, bucket);
    }

    const safeOrig = Number.isFinite(proj.originalBudget) ? Math.max(0, proj.originalBudget) : 0;
    bucket.projectCount += 1;
    bucket.originalBudgetSum += safeOrig;

    const projCrises = crises.filter((c) => c.projectId === proj.id);
    const hasCrisis = projCrises.length > 0;
    const crisisCostImpact = projCrises.reduce(
      (s, c) => s + (Number.isFinite(c.costImpact) ? Math.max(0, c.costImpact) : 0),
      0
    );
    bucket.crisisCostImpactSum += crisisCostImpact;

    const hasAdoptedScenario = projCrises.some((c) => c.status === 'plan_adopted') ||
      recoveryPlans.some((r) => r.projectId === proj.id && Boolean(r.selectedScenarioType));

    const activityBudgetSum = (proj.activities || []).reduce(
      (s, a) => s + (Number.isFinite(a.allocatedBudget) ? Math.max(0, a.allocatedBudget) : 0),
      0
    );
    const activityVariance = Math.round(safeOrig - activityBudgetSum);
    const tolerance = Math.max(5, Math.round(safeOrig * 0.005));
    const hasActivityAllocationMismatch =
      (proj.activities || []).length > 0 && Math.abs(activityVariance) > tolerance;
    if (hasActivityAllocationMismatch) {
      activityMismatchProjectCount += 1;
    }

    const bPlan = budgetPlans.find((b) => b.projectId === proj.id);
    let budgetBaselineMismatch = false;
    let budgetOutdatedAgainstProject = false;
    let uncoveredDeficit = 0;
    let projLatestMs = projMs;

    if (!bPlan) {
      projectsWithoutBudgetCount += 1;
    } else {
      bucket.projectsWithBudgetCount += 1;
      const bMs = trackIso(bPlan.updatedAt);
      if (bMs > projLatestMs) projLatestMs = bMs;

      const safeAvail = Number.isFinite(bPlan.availableBudget)
        ? Math.max(0, bPlan.availableBudget)
        : 0;
      const planOrigSum = bPlan.categories.reduce(
        (s, c) => s + (Number.isFinite(c.originalAmount) ? Math.max(0, c.originalAmount) : 0),
        0
      );
      const planRevSum = bPlan.categories.reduce(
        (s, c) => s + (Number.isFinite(c.revisedAmount) ? Math.max(0, c.revisedAmount) : 0),
        0
      );

      bucket.availableBudgetSum += safeAvail;
      bucket.revisedPlannedSum += planRevSum;

      budgetBaselineMismatch = Math.abs(planOrigSum - safeOrig) > tolerance;
      budgetOutdatedAgainstProject =
        budgetBaselineMismatch || (projMs > 0 && bMs > 0 && projMs > bMs && safeAvail !== safeOrig);
      if (budgetBaselineMismatch) {
        staleBudgetProjectCount += 1;
      }

      uncoveredDeficit = computeBudgetBalanceCheck(planRevSum, safeAvail).uncoveredDeficit;
    }

    byProjectId[proj.id] = {
      projectId: proj.id,
      currency: cur,
      hasBudgetPlan: Boolean(bPlan),
      hasCrisis,
      hasAdoptedScenario,
      activityBudgetSum,
      activityVariance,
      hasActivityAllocationMismatch,
      budgetBaselineMismatch,
      budgetOutdatedAgainstProject,
      uncoveredDeficit,
      latestTimestamp:
        projLatestMs > 0 ? new Date(projLatestMs).toISOString() : proj.updatedAt || '',
    };
  }

  const currencies = Array.from(currencyMap.values()).sort(
    (a, b) => b.projectCount - a.projectCount || a.currency.localeCompare(b.currency)
  );
  const primaryCurrency = currencies[0]?.currency || defaultCurrency;
  const unaddressedCrisisCount = crises.filter((c) => c.status !== 'plan_adopted').length;

  return {
    currencies,
    isMixedCurrency: currencies.length > 1,
    primaryCurrency,
    projectsWithoutBudgetCount,
    staleBudgetProjectCount,
    activityMismatchProjectCount,
    unaddressedCrisisCount,
    latestUpdatedAt: latestUpdatedAtMs > 0 ? new Date(latestUpdatedAtMs).toISOString() : null,
    byProjectId,
  };
}

