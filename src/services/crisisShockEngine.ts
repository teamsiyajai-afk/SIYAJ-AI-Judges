import type {
  AdminCapComplianceSummary,
  BudgetCategoryItem,
  BudgetRecoveryPlan,
  CrisisAssessment,
  CrisisShockAiAdvisorReport,
  CrisisShockInputs,
  CrisisShockScenarioResult,
  CrisisShockSimulationOutput,
  ExpensePriorityClass,
  ImpactDimensionEntry,
  Language,
  LocalAlternativeInputs,
  LocalAlternativeRangeBand,
  LocalAlternativeRangeProjection,
  PhasedRecoveryActionRow,
  Project,
  SeverityLevel,
  ShockEarlyWarningIndicator,
  ShockLineItemComparison,
  ShockScenarioId,
} from '../types/index.ts';
import {
  classifyCategoryPriority,
  computeBudgetBalanceCheck,
  enforceAdminBudgetShareCap,
} from './financialEngine.ts';
import {
  assertFiniteNonNegativeNumber,
  validateShockParameters,
} from '../lib/budgetValidation.ts';

export const TAIZ_WHEAT_PROJECT_ID = 'proj_wheat_taiz_05';
export const TAIZ_WHEAT_CRISIS_ID = 'crisis_wheat_taiz_05';
export const TAIZ_WHEAT_BUDGET_ID = 'bplan_wheat_taiz_05';
export const TAIZ_WHEAT_MODEL_XLSX_URL = '/samples/Siyaj_AI_Financial_Model_and_Simulator.xlsx';

export const TAIZ_WHEAT_EXCEL_SHEETS = {
  inputsAndShocks: '1_نموذج_الإدخال_والصدمات',
  threeScenariosEngine: '2_محرك_السيناريوهات_الثلاثة',
  platformEconomicsExcluded: '3_الجدوى_المالية_ولوحة_البيانات',
} as const;

export interface TaizWheatLineSpec {
  id: string;
  key: string;
  labelAr: string;
  labelEn: string;
  priorityClass: ExpensePriorityClass;
  baselineAmount: number;
}

/**
 * Exact baseline values from Sheet 1 (1_نموذج_الإدخال_والصدمات) of
 * Siyaj_AI_Financial_Model_and_Simulator.xlsx.
 * Sheet 3 (3_الجدوى_المالية_ولوحة_البيانات) is strictly SIYAJ AI platform economics
 * and is intentionally excluded from all project calculations.
 */
export const TAIZ_WHEAT_EXCEL_BASELINE = {
  projectId: TAIZ_WHEAT_PROJECT_ID,
  nameAr: 'دعم سلسلة قيمة القمح وتحسين الأمن الغذائي الريفي – تعز',
  nameEn: 'Taiz Wheat Value Chain Support & Rural Food Security – Taiz',
  crisisTitleAr: 'أزمة ارتفاع تكاليف المدخلات الزراعية وتعطل الإمدادات – تعز',
  crisisTitleEn: 'Agricultural Input Cost Escalation and Supply Chain Disruption – Taiz',
  currency: 'USD' as const,
  originalBudget: 100000,
  targetBeneficiaries: 400,
  defaultInputs: {
    shockActive: true,
    inflationPct: 30,
    delayDays: 45,
    reductionCapPct: 50,
    availableCeilingOverride: 100000,
    targetBeneficiaries: 400,
    localAlternatives: {
      localCostDeltaPct: 12,
      localAvailabilityPct: 80,
      localQualityFactorPct: 90,
      localLeadTimeDays: 12,
      localAvailableQuantityPct: 80,
      supplierCapacityPct: 100,
      qualityCertificationRequired: true,
      certificationLeadDays: 4,
      availabilityBasis: 'theoretical',
    },
  } satisfies CrisisShockInputs,
  lines: [
    {
      id: 'bcat_wheat_seeds',
      key: 'procurement',
      labelAr: 'شراء البذور والأسمدة',
      labelEn: 'Seeds & Fertilizers Procurement',
      priorityClass: 'critical',
      baselineAmount: 55000,
    },
    {
      id: 'bcat_wheat_training',
      key: 'training',
      labelAr: 'التدريب والإرشاد الزراعي',
      labelEn: 'Agricultural Training & Extension',
      priorityClass: 'flexible',
      baselineAmount: 15000,
    },
    {
      id: 'bcat_wheat_me',
      key: 'me_transport',
      labelAr: 'المتابعة والتقييم والنقل',
      labelEn: 'M&E & Field Transport',
      priorityClass: 'flexible',
      baselineAmount: 12000,
    },
    {
      id: 'bcat_wheat_admin',
      key: 'admin',
      labelAr: 'الإدارة واللوجستيات',
      labelEn: 'Administration & Logistics',
      priorityClass: 'admin',
      baselineAmount: 18000,
    },
  ] satisfies TaizWheatLineSpec[],
};

export function createDefaultShockInputsForProject(
  project: Project,
  crisis?: CrisisAssessment | null
): CrisisShockInputs {
  if (project.id === TAIZ_WHEAT_PROJECT_ID) {
    return {
      ...TAIZ_WHEAT_EXCEL_BASELINE.defaultInputs,
      maxAdminBudgetSharePct: project.maxAdminBudgetSharePct,
      donorProfileId: project.donorProfileId,
      localAlternatives: { ...TAIZ_WHEAT_EXCEL_BASELINE.defaultInputs.localAlternatives },
    };
  }
  const orig = Math.max(1, project.originalBudget || 100000);
  const inferredInflation = crisis
    ? Math.max(5, Math.min(60, Math.round((crisis.costImpact / orig) * 100) || 20))
    : 20;
  return {
    shockActive: true,
    inflationPct: inferredInflation,
    delayDays: crisis ? Math.max(0, Math.min(180, crisis.scheduleDelayDays || 30)) : 30,
    reductionCapPct: 35,
    maxAdminBudgetSharePct: project.maxAdminBudgetSharePct,
    donorProfileId: project.donorProfileId,
    availableCeilingOverride: project.originalBudget,
    targetBeneficiaries: project.targetBeneficiaries || 400,
    localAlternatives: {
      localCostDeltaPct: 12,
      localAvailabilityPct: 75,
      localQualityFactorPct: 90,
      localLeadTimeDays: 14,
      localAvailableQuantityPct: 75,
      supplierCapacityPct: 85,
      qualityCertificationRequired: true,
      certificationLeadDays: 4,
      availabilityBasis: 'theoretical',
    },
  };
}

export function sanitizeLocalAlternativeInputs(
  raw?: Partial<LocalAlternativeInputs>
): Required<LocalAlternativeInputs> {
  const delta = Number(raw?.localCostDeltaPct);
  const avail = Number(raw?.localAvailabilityPct);
  const quality = Number(raw?.localQualityFactorPct);
  const leadTime = Number(raw?.localLeadTimeDays);
  const availQty = Number(raw?.localAvailableQuantityPct);
  const capacity = Number(raw?.supplierCapacityPct);
  const certDays = Number(raw?.certificationLeadDays);
  const safeAvail = Number.isFinite(avail) ? Math.max(0, Math.min(100, Math.round(avail))) : 80;
  const qaRequired = raw?.qualityCertificationRequired ?? true;
  const safeCertDays = qaRequired
    ? Number.isFinite(certDays)
      ? Math.max(0, Math.min(60, Math.round(certDays)))
      : 4
    : 0;

  return {
    localCostDeltaPct: Number.isFinite(delta)
      ? Math.max(-30, Math.min(100, Math.round(delta * 10) / 10))
      : 12,
    localAvailabilityPct: safeAvail,
    localQualityFactorPct: Number.isFinite(quality)
      ? Math.max(40, Math.min(100, Math.round(quality)))
      : 90,
    localLeadTimeDays: Number.isFinite(leadTime)
      ? Math.max(0, Math.min(180, Math.round(leadTime)))
      : 12,
    localAvailableQuantityPct: Number.isFinite(availQty)
      ? Math.max(0, Math.min(100, Math.round(availQty)))
      : safeAvail,
    supplierCapacityPct: Number.isFinite(capacity)
      ? Math.max(0, Math.min(100, Math.round(capacity)))
      : 100,
    qualityCertificationRequired: qaRequired,
    certificationLeadDays: safeCertDays,
    availabilityBasis: raw?.availabilityBasis === 'confirmed' ? 'confirmed' : 'theoretical',
  };
}

function normalizeBudgetLines(
  project: Project,
  budgetPlan?: BudgetRecoveryPlan | null
): Array<{
  id: string;
  key: string;
  labelAr: string;
  labelEn: string;
  priorityClass: ExpensePriorityClass;
  baselineAmount: number;
}> {
  if (
    project.id === TAIZ_WHEAT_PROJECT_ID &&
    (!budgetPlan || budgetPlan.categories.length === 0)
  ) {
    return TAIZ_WHEAT_EXCEL_BASELINE.lines.map((l) => ({ ...l }));
  }

  const rawCats: BudgetCategoryItem[] = budgetPlan?.categories || [];
  if (rawCats.length === 0) {
    const orig = Math.max(0, Math.round(project.originalBudget || 0));
    return [
      {
        id: 'cat_crit',
        key: 'procurement',
        labelAr: 'المدخلات والأنشطة الحرجة',
        labelEn: 'Core Critical Deliverables',
        priorityClass: 'critical',
        baselineAmount: Math.round(orig * 0.55),
      },
      {
        id: 'cat_flex',
        key: 'operations',
        labelAr: 'الأنشطة التشغيلية المرنة',
        labelEn: 'Flexible Field Operations',
        priorityClass: 'flexible',
        baselineAmount: Math.round(orig * 0.27),
      },
      {
        id: 'cat_admin',
        key: 'admin',
        labelAr: 'الإدارة واللوجستيات',
        labelEn: 'Administration & Logistics',
        priorityClass: 'admin',
        baselineAmount: Math.max(0, orig - Math.round(orig * 0.55) - Math.round(orig * 0.27)),
      },
    ];
  }

  return rawCats.map((cat) => {
    const matchedTaiz = TAIZ_WHEAT_EXCEL_BASELINE.lines.find(
      (l) => l.id === cat.id || l.key === cat.key
    );
    const priorityClass = classifyCategoryPriority(cat);
    const amount = assertFiniteNonNegativeNumber(Math.round(cat.originalAmount), `category.${cat.key}`);
    return {
      id: cat.id,
      key: cat.key,
      labelAr: matchedTaiz ? matchedTaiz.labelAr : cat.label,
      labelEn: matchedTaiz ? matchedTaiz.labelEn : cat.label,
      priorityClass,
      baselineAmount: amount,
    };
  });
}

function classifyRiskLevel(
  deficitRatioPct: number,
  delayDays: number,
  beneficiaryCoveragePct: number
): SeverityLevel {
  if (deficitRatioPct >= 10 || delayDays >= 45 || beneficiaryCoveragePct < 80) {
    return 'critical';
  }
  if (deficitRatioPct >= 3 || delayDays >= 28 || beneficiaryCoveragePct < 92) {
    return 'high';
  }
  if (deficitRatioPct > 0 || delayDays >= 14 || beneficiaryCoveragePct < 98) {
    return 'medium';
  }
  return 'low';
}

/**
 * Allocates target reduction across non-critical lines while strictly respecting
 * `maxCutPct` on every line item and ensuring zero rounding drift.
 */
function allocateBoundedReductions(
  lines: Array<{
    id: string;
    key: string;
    labelAr: string;
    labelEn: string;
    priorityClass: ExpensePriorityClass;
    baselineAmount: number;
  }>,
  targetCut: number,
  maxCutPct: number,
  mode: 'admin_first' | 'proportional'
): Map<string, { reduction: number; capped: boolean }> {
  const result = new Map<string, { reduction: number; capped: boolean }>();
  for (const l of lines) {
    result.set(l.id, { reduction: 0, capped: false });
  }
  if (targetCut <= 0 || maxCutPct <= 0) return result;

  const capOf = (amount: number) => Math.round(amount * (maxCutPct / 100));

  const applyToSubset = (
    subset: typeof lines,
    needed: number
  ): number => {
    if (needed <= 0 || subset.length === 0) return 0;
    const totalCap = subset.reduce((s, l) => s + capOf(l.baselineAmount), 0);
    if (totalCap <= 0) return 0;

    if (needed >= totalCap) {
      let applied = 0;
      for (const l of subset) {
        const cap = capOf(l.baselineAmount);
        result.set(l.id, { reduction: cap, capped: true });
        applied += cap;
      }
      return applied;
    }

    const totalBase = subset.reduce((s, l) => s + l.baselineAmount, 0);
    let applied = 0;
    const items = subset.map((l) => {
      const cap = capOf(l.baselineAmount);
      const raw = totalBase > 0 ? Math.min(cap, Math.round((needed * l.baselineAmount) / totalBase)) : 0;
      applied += raw;
      return { l, cap, cut: raw };
    });

    // Reconcile 1-2 dollar rounding remainder strictly within caps
    let remainder = Math.round(needed - applied);
    for (const item of items) {
      if (remainder === 0) break;
      if (remainder > 0 && item.cut < item.cap) {
        const delta = Math.min(remainder, item.cap - item.cut);
        item.cut += delta;
        remainder -= delta;
        applied += delta;
      } else if (remainder < 0 && item.cut > 0) {
        const delta = Math.min(Math.abs(remainder), item.cut);
        item.cut -= delta;
        remainder += delta;
        applied -= delta;
      }
    }

    for (const item of items) {
      result.set(item.l.id, {
        reduction: item.cut,
        capped: item.cap > 0 && item.cut >= item.cap,
      });
    }
    return applied;
  };

  if (mode === 'admin_first') {
    const adminLines = lines.filter((l) => l.priorityClass === 'admin');
    const flexLines = lines.filter((l) => l.priorityClass === 'flexible');
    const cutAdmin = applyToSubset(adminLines, targetCut);
    const remaining = Math.max(0, targetCut - cutAdmin);
    applyToSubset(flexLines, remaining);
  } else {
    const nonCritical = lines.filter((l) => l.priorityClass !== 'critical');
    applyToSubset(nonCritical, targetCut);
  }

  return result;
}

/**
 * Deterministic Crisis & Shock Simulation Engine for SIYAJ AI.
 * Reuses `computeBudgetBalanceCheck`, `classifyCategoryPriority`, and `validateShockParameters`
 * from the core financial engine — no duplicated balance/validation logic and no fabricated numbers.
 * Never mutates the original `project` or `budgetPlan` objects.
 */
export function runCrisisShockSimulation(
  project: Project,
  budgetPlan: BudgetRecoveryPlan | null | undefined,
  rawInputs: CrisisShockInputs
): CrisisShockSimulationOutput {
  const effectiveAdminShareCapPct =
    rawInputs.maxAdminBudgetSharePct !== undefined
      ? rawInputs.maxAdminBudgetSharePct
      : budgetPlan?.shockParams?.maxAdminBudgetSharePct !== undefined
      ? budgetPlan.shockParams.maxAdminBudgetSharePct
      : project.maxAdminBudgetSharePct;

  const validShock = validateShockParameters({
    inflationPct: rawInputs.inflationPct,
    delayDays: rawInputs.delayDays,
    adminReductionCapPct: rawInputs.reductionCapPct,
    maxAdminBudgetSharePct: effectiveAdminShareCapPct,
    availableCeilingOverride: rawInputs.availableCeilingOverride,
  });

  const localAlt = sanitizeLocalAlternativeInputs(rawInputs.localAlternatives);
  const shockActive = Boolean(rawInputs.shockActive);
  const importCutoff = Boolean(rawInputs.importCutoff);
  const effectiveInflationPct = shockActive ? validShock.inflationPct : 0;
  const effectiveDelayDays = shockActive ? validShock.delayDays : 0;
  const reductionCapPct = validShock.adminReductionCapPct;
  const maxAdminBudgetSharePct = validShock.maxAdminBudgetSharePct;

  const baseLines = normalizeBudgetLines(project, budgetPlan);
  const originalBudget = baseLines.reduce((s, l) => s + l.baselineAmount, 0);
  const availableCeiling = Math.round(
    validShock.availableCeilingOverride ?? (originalBudget > 0 ? originalBudget : project.originalBudget)
  );

  // Helper to apply independent Admin Budget Share Cap after any scenario reallocation
  const applyScenarioAdminShareCap = (
    scenarioLines: ShockLineItemComparison[]
  ): { lines: ShockLineItemComparison[]; compliance: AdminCapComplianceSummary } => {
    const res = enforceAdminBudgetShareCap(
      scenarioLines.map((l) => ({
        priorityClass: l.priorityClass,
        originalAmount: l.baselineAmount,
        revisedAmount: l.revisedAmount,
      })),
      availableCeiling,
      maxAdminBudgetSharePct
    );
    const updatedLines = scenarioLines.map((l, idx) => {
      const nextRevised = res.adjustedAmounts[idx];
      if (nextRevised === l.revisedAmount) return l;
      const newReduction = Math.max(0, l.shockedAmount - nextRevised);
      return {
        ...l,
        revisedAmount: nextRevised,
        reductionAmount: newReduction,
        reductionPct:
          l.baselineAmount > 0 ? Math.round((newReduction / l.baselineAmount) * 1000) / 10 : 0,
        varianceFromBaseline: nextRevised - l.baselineAmount,
        cappedAtLimit: true,
      };
    });
    return { lines: updatedLines, compliance: res.compliance };
  };

  const criticalBase = baseLines
    .filter((l) => l.priorityClass === 'critical')
    .reduce((s, l) => s + l.baselineAmount, 0);
  const flexibleBase = baseLines
    .filter((l) => l.priorityClass === 'flexible')
    .reduce((s, l) => s + l.baselineAmount, 0);
  const adminBase = baseLines
    .filter((l) => l.priorityClass === 'admin')
    .reduce((s, l) => s + l.baselineAmount, 0);
  const reallocatablePool = flexibleBase + adminBase;

  const targetBeneficiaries = Math.max(
    1,
    Math.round(rawInputs.targetBeneficiaries ?? project.targetBeneficiaries ?? 400)
  );

  // Baseline snapshot (immutable copy)
  const baselineSnapshot = {
    originalBudget,
    criticalTotal: criticalBase,
    flexibleTotal: flexibleBase,
    adminTotal: adminBase,
    reallocatablePool,
    targetBeneficiaries,
    riskLevelBefore: 'low' as SeverityLevel,
    lines: baseLines.map((l) => ({
      id: l.id,
      key: l.key,
      labelAr: l.labelAr,
      labelEn: l.labelEn,
      priorityClass: l.priorityClass,
      amount: l.baselineAmount,
      sharePct: originalBudget > 0 ? Math.round((l.baselineAmount / originalBudget) * 1000) / 10 : 0,
    })),
  };

  // Unmitigated Shock calculations
  const shockedCriticalCost = Math.round(criticalBase * (1 + effectiveInflationPct / 100));
  const criticalCostIncrease = shockedCriticalCost - criticalBase;
  const grossShockedTotal = shockedCriticalCost + flexibleBase + adminBase;
  const grossFundingGap = Math.max(0, grossShockedTotal - availableCeiling);
  const maxAllowableSavings = baseLines
    .filter((l) => l.priorityClass !== 'critical')
    .reduce((s, l) => s + Math.round(l.baselineAmount * (reductionCapPct / 100)), 0);
  const minUncoveredDeficitIfProtected = Math.max(0, grossFundingGap - maxAllowableSavings);
  const beneficiariesIfUnmitigated =
    shockedCriticalCost > 0
      ? Math.min(
          targetBeneficiaries,
          Math.round(targetBeneficiaries * (Math.min(criticalBase, availableCeiling) / shockedCriticalCost))
        )
      : targetBeneficiaries;
  const beneficiariesAtRiskIfUnmitigated = Math.max(
    0,
    targetBeneficiaries - beneficiariesIfUnmitigated
  );
  const unmitigatedBalance = computeBudgetBalanceCheck(grossShockedTotal, availableCeiling);
  const unmitigatedRisk = shockActive
    ? classifyRiskLevel(
        availableCeiling > 0 ? (grossFundingGap / availableCeiling) * 100 : 0,
        effectiveDelayDays,
        targetBeneficiaries > 0 ? (beneficiariesIfUnmitigated / targetBeneficiaries) * 100 : 100
      )
    : 'low';

  // =========================================================================
  // SCENARIO 1: Impact Protection (حماية الأثر)
  // Protects 100% of shocked critical inputs; cuts Admin first up to cap, then Flexible up to cap.
  // Honestly surfaces uncoveredDeficit whenever grossFundingGap > maxAllowableSavings.
  // =========================================================================
  const s1CutMap = allocateBoundedReductions(baseLines, grossFundingGap, reductionCapPct, 'admin_first');
  const s1Lines: ShockLineItemComparison[] = baseLines.map((l) => {
    const shockedAmount =
      l.priorityClass === 'critical'
        ? Math.round(l.baselineAmount * (1 + effectiveInflationPct / 100))
        : l.baselineAmount;
    const cutInfo = s1CutMap.get(l.id) || { reduction: 0, capped: false };
    const revisedAmount = Math.max(0, shockedAmount - cutInfo.reduction);
    return {
      id: l.id,
      key: l.key,
      labelAr: l.labelAr,
      labelEn: l.labelEn,
      priorityClass: l.priorityClass,
      baselineAmount: l.baselineAmount,
      shockedAmount,
      revisedAmount,
      reductionAmount: cutInfo.reduction,
      reductionPct:
        l.baselineAmount > 0 ? Math.round((cutInfo.reduction / l.baselineAmount) * 1000) / 10 : 0,
      varianceFromBaseline: revisedAmount - l.baselineAmount,
      cappedAtLimit: cutInfo.capped,
    };
  });

  const s1AdminCapped = applyScenarioAdminShareCap(s1Lines);
  const s1FinalLines = s1AdminCapped.lines;
  const s1AdminCompliance = s1AdminCapped.compliance;

  const s1NonCriticalRevised = s1FinalLines
    .filter((l) => l.priorityClass !== 'critical')
    .reduce((s, l) => s + l.revisedAmount, 0);
  const s1NonCriticalSavings = reallocatablePool - s1NonCriticalRevised;
  const s1TotalRevised = s1FinalLines.reduce((s, l) => s + l.revisedAmount, 0);
  const s1Balance = computeBudgetBalanceCheck(s1TotalRevised, availableCeiling);
  const s1FundedCritical = importCutoff && shockActive
    ? 0
    : Math.min(
        shockedCriticalCost,
        Math.max(0, availableCeiling - s1NonCriticalRevised)
      );
  const s1Beneficiaries =
    shockedCriticalCost > 0
      ? Math.min(targetBeneficiaries, Math.round(targetBeneficiaries * (s1FundedCritical / shockedCriticalCost)))
      : targetBeneficiaries;
  const s1CoveragePct =
    targetBeneficiaries > 0 ? Math.round((s1Beneficiaries / targetBeneficiaries) * 1000) / 10 : 100;
  const s1MaxCutPct = Math.max(0, ...s1FinalLines.map((l) => l.reductionPct));
  const s1Delay = effectiveDelayDays;

  const scenario1: CrisisShockScenarioResult = {
    id: 'impact_protection',
    mappedRecoveryType: 'conservative',
    titleAr: 'السيناريو 1: حماية الأثر',
    titleEn: 'Scenario 1: Impact Protection',
    taglineAr: 'تغطية 100% من المدخلات الزراعية الحرجة مع ضغط البنود الإدارية ثم المرنة ضمن السقف',
    taglineEn: 'Protects 100% of critical agricultural inputs by trimming Admin first, then Flexible within cap',
    summaryAr:
      importCutoff && shockActive
        ? `توقف الاستيراد بالكامل يعطّل تنفيذ هذا السيناريو المعتمد كلياً على الواردات رغم الحماية المالية؛ يتطلب التحول إلى البدائل المحلية المؤكدة أو تعليق التوريد.`
        : s1Balance.uncoveredDeficit > 0
        ? `يحمي بند البذور والأسمدة بالكامل (${shockedCriticalCost.toLocaleString()} ${project.currency}) ويستنفد الحد الأقصى للوفورات (${s1NonCriticalSavings.toLocaleString()} ${project.currency} عند سقف خفض ${reductionCapPct}%)، لكنه يكشف بوضوح عن عجز غير مغطى بمقدار ${s1Balance.uncoveredDeficit.toLocaleString()} ${project.currency} يتطلب تمويلاً تكميلياً أو إعادة جدولة.`
        : `يحمي بند البذور والأسمدة بالكامل (${shockedCriticalCost.toLocaleString()} ${project.currency}) ويحافظ على ${s1Beneficiaries} مزارع ضمن سقف الميزانية (${availableCeiling.toLocaleString()} ${project.currency}) عبر وفورات غير حرجة قدرها ${s1NonCriticalSavings.toLocaleString()} ${project.currency} (نسبة المصاريف الإدارية بعد التعديل: ${s1AdminCompliance.adminShareAfterPct}%).`,
    summaryEn:
      importCutoff && shockActive
        ? `Total import cutoff halts this 100% import-dependent scenario despite budget protection; requires switching to verified local alternatives.`
        : s1Balance.uncoveredDeficit > 0
        ? `Protects full critical inputs (${shockedCriticalCost.toLocaleString()} ${project.currency}) and applies maximum allowable cuts (${s1NonCriticalSavings.toLocaleString()} ${project.currency} at ${reductionCapPct}% cap), honestly reporting an uncovered deficit of ${s1Balance.uncoveredDeficit.toLocaleString()} ${project.currency}.`
        : `Protects 100% of critical inputs (${shockedCriticalCost.toLocaleString()} ${project.currency}) and retains ${s1Beneficiaries} beneficiaries inside the ${availableCeiling.toLocaleString()} ${project.currency} ceiling via ${s1NonCriticalSavings.toLocaleString()} ${project.currency} in bounded savings (post-reallocation admin share: ${s1AdminCompliance.adminShareAfterPct}%).`,
    totalBaselineBudget: originalBudget,
    availableCeiling,
    shockedCriticalCost,
    fundedCriticalCost: s1FundedCritical,
    nonCriticalSavings: s1NonCriticalSavings,
    totalRevisedCost: s1TotalRevised,
    uncoveredDeficit: s1Balance.uncoveredDeficit,
    surplusAmount: s1Balance.surplusAmount,
    balanceStatus: s1Balance.status,
    withinBudgetCeiling: s1Balance.uncoveredDeficit === 0,
    maxReductionAppliedPct: s1MaxCutPct,
    beneficiariesTarget: targetBeneficiaries,
    beneficiariesReached: s1Beneficiaries,
    beneficiaryCoveragePct: s1CoveragePct,
    effectiveQualityFactorPct: 100,
    effectiveDelayDays: s1Delay,
    delayMitigatedDays: 0,
    riskLevelAfter: shockActive
      ? classifyRiskLevel(
          availableCeiling > 0 ? (s1Balance.uncoveredDeficit / availableCeiling) * 100 : 0,
          s1Delay,
          s1CoveragePct
        )
      : 'low',
    lines: s1FinalLines,
    tradeOffsAr: [
      `يضغط بند الإدارة واللوجستيات حتى سقف ${reductionCapPct}% مما يقلص هامش الإشراف الميداني.`,
      `لا يعالج التأخير اللوجستي (+${s1Delay} يوماً) لأنه يعتمد كلياً على قناة التوريد المستوردة.`,
      ...(s1AdminCompliance.capConfigured
        ? [
            `سقف المصاريف الإدارية المستقل (${s1AdminCompliance.maxAdminBudgetSharePct}% من الميزانية): النسبة قبل التعديل ${s1AdminCompliance.adminShareBeforePct}% وبعد التعديل ${s1AdminCompliance.adminShareAfterPct}%.`,
          ]
        : []),
    ],
    tradeOffsEn: [
      `Compresses Administration & Logistics up to the ${reductionCapPct}% cap, tightening operational supervision.`,
      `Does not mitigate the +${s1Delay}-day import supply delay since sourcing remains fully import-dependent.`,
      ...(s1AdminCompliance.capConfigured
        ? [
            `Independent Admin Budget Share Cap (${s1AdminCompliance.maxAdminBudgetSharePct}% of budget): share moved from ${s1AdminCompliance.adminShareBeforePct}% to ${s1AdminCompliance.adminShareAfterPct}%.`,
          ]
        : []),
    ],
    assumptionsAr: [
      `تضخم المدخلات الحرجة = +${effectiveInflationPct}%، وسقف الخفض الأقصى للبنود المرنة والإدارية = ${reductionCapPct}%.`,
      'أولوية الخفض: الإدارة واللوجستيات أولاً ثم التدريب والمتابعة بالتناسب دون المساس بالبند الحرج.',
    ],
    assumptionsEn: [
      `Critical input inflation = +${effectiveInflationPct}%; maximum non-critical reduction cap = ${reductionCapPct}%.`,
      'Cut order: Administration & Logistics first, then Training & M&E proportionally while shielding Critical inputs.',
    ],
    adminCapCompliance: s1AdminCompliance,
  };

  // =========================================================================
  // SCENARIO 2: Balanced Adjustment (التعديل المتوازن)
  // Moderates non-critical cuts to 65% of the reductionCapPct (preserving Training, M&E, Admin),
  // balances inside the budget ceiling via phased critical scope if gap remains, and runs parallel field prep.
  // =========================================================================
  const balancedCapPct = Math.round(Math.min(reductionCapPct, reductionCapPct * 0.65) * 10) / 10;
  const s2CutMap = allocateBoundedReductions(baseLines, grossFundingGap, balancedCapPct, 'proportional');
  const s2NonCriticalSavingsRaw = Array.from(s2CutMap.values()).reduce((s, v) => s + v.reduction, 0);
  const s2ResidualAfterNonCrit = Math.max(0, grossFundingGap - s2NonCriticalSavingsRaw);
  // Up to 25% of critical scope may be phased to keep budget balanced; anything beyond remains honest uncovered deficit
  const maxPhasableCritical = Math.round(shockedCriticalCost * 0.25);
  const s2CriticalPhasing = Math.min(s2ResidualAfterNonCrit, maxPhasableCritical);

  const s2Lines: ShockLineItemComparison[] = baseLines.map((l) => {
    if (l.priorityClass === 'critical') {
      const shockedAmount = Math.round(l.baselineAmount * (1 + effectiveInflationPct / 100));
      const share = criticalBase > 0 ? l.baselineAmount / criticalBase : 1;
      const phasedCut = Math.round(s2CriticalPhasing * share);
      const revisedAmount = Math.max(0, shockedAmount - phasedCut);
      return {
        id: l.id,
        key: l.key,
        labelAr: l.labelAr,
        labelEn: l.labelEn,
        priorityClass: l.priorityClass,
        baselineAmount: l.baselineAmount,
        shockedAmount,
        revisedAmount,
        reductionAmount: phasedCut,
        reductionPct: shockedAmount > 0 ? Math.round((phasedCut / shockedAmount) * 1000) / 10 : 0,
        varianceFromBaseline: revisedAmount - l.baselineAmount,
        cappedAtLimit: phasedCut >= maxPhasableCritical && maxPhasableCritical > 0,
      };
    }
    const cutInfo = s2CutMap.get(l.id) || { reduction: 0, capped: false };
    const revisedAmount = Math.max(0, l.baselineAmount - cutInfo.reduction);
    return {
      id: l.id,
      key: l.key,
      labelAr: l.labelAr,
      labelEn: l.labelEn,
      priorityClass: l.priorityClass,
      baselineAmount: l.baselineAmount,
      shockedAmount: l.baselineAmount,
      revisedAmount,
      reductionAmount: cutInfo.reduction,
      reductionPct:
        l.baselineAmount > 0 ? Math.round((cutInfo.reduction / l.baselineAmount) * 1000) / 10 : 0,
      varianceFromBaseline: revisedAmount - l.baselineAmount,
      cappedAtLimit: cutInfo.capped,
    };
  });

  const s2AdminCapped = applyScenarioAdminShareCap(s2Lines);
  const s2FinalLines = s2AdminCapped.lines;
  const s2AdminCompliance = s2AdminCapped.compliance;

  const s2NonCriticalRevised = s2FinalLines
    .filter((l) => l.priorityClass !== 'critical')
    .reduce((s, l) => s + l.revisedAmount, 0);
  const s2NonCriticalSavings = reallocatablePool - s2NonCriticalRevised;
  const s2TotalRevised = s2FinalLines.reduce((s, l) => s + l.revisedAmount, 0);
  const s2Balance = computeBudgetBalanceCheck(s2TotalRevised, availableCeiling);
  const s2FundedCritical =
    importCutoff && shockActive
      ? 0
      : Math.min(
          s2FinalLines
            .filter((l) => l.priorityClass === 'critical')
            .reduce((s, l) => s + l.revisedAmount, 0),
          Math.max(0, availableCeiling - s2NonCriticalRevised)
        );
  const s2Beneficiaries =
    shockedCriticalCost > 0
      ? Math.min(targetBeneficiaries, Math.round(targetBeneficiaries * (s2FundedCritical / shockedCriticalCost)))
      : targetBeneficiaries;
  const s2CoveragePct =
    targetBeneficiaries > 0 ? Math.round((s2Beneficiaries / targetBeneficiaries) * 1000) / 10 : 100;
  const s2Delay = shockActive ? Math.round(effectiveDelayDays * 0.65) : 0;
  const s2DelayMitigated = Math.max(0, effectiveDelayDays - s2Delay);
  const s2MaxCutPct = Math.max(
    0,
    ...s2FinalLines.filter((l) => l.priorityClass !== 'critical').map((l) => l.reductionPct)
  );

  const scenario2: CrisisShockScenarioResult = {
    id: 'balanced_adjustment',
    mappedRecoveryType: 'balanced',
    titleAr: 'السيناريو 2: التعديل المتوازن',
    titleEn: 'Scenario 2: Balanced Adjustment',
    taglineAr: 'توازن بين حماية المزارعين والإبقاء على كفاءة التدريب والمتابعة مع تقليص زمن التأخير',
    taglineEn: 'Balances farmer reach with healthier Training, M&E, and Admin capacity plus faster schedule recovery',
    summaryAr: `يقيّد خفض البنود المرنة والإدارية عند ${balancedCapPct}% للحفاظ على جودة الإرشاد الزراعي والمتابعة، ويغطي ${s2Beneficiaries} مزارع (${s2CoveragePct}%) مع تقليص التأخير الزمني بمقدار ${s2DelayMitigated} يوماً (نسبة المصاريف الإدارية بعد التعديل: ${s2AdminCompliance.adminShareAfterPct}%).`,
    summaryEn: `Moderates non-critical trims to ${balancedCapPct}% to preserve Training and M&E quality, reaching ${s2Beneficiaries} farmers (${s2CoveragePct}%) while cutting schedule delay by ${s2DelayMitigated} days (post-reallocation admin share: ${s2AdminCompliance.adminShareAfterPct}%).`,
    totalBaselineBudget: originalBudget,
    availableCeiling,
    shockedCriticalCost,
    fundedCriticalCost: s2FundedCritical,
    nonCriticalSavings: s2NonCriticalSavings,
    totalRevisedCost: s2TotalRevised,
    uncoveredDeficit: s2Balance.uncoveredDeficit,
    surplusAmount: s2Balance.surplusAmount,
    balanceStatus: s2Balance.status,
    withinBudgetCeiling: s2Balance.uncoveredDeficit === 0,
    maxReductionAppliedPct: s2MaxCutPct,
    beneficiariesTarget: targetBeneficiaries,
    beneficiariesReached: s2Beneficiaries,
    beneficiaryCoveragePct: s2CoveragePct,
    effectiveQualityFactorPct: 100,
    effectiveDelayDays: s2Delay,
    delayMitigatedDays: s2DelayMitigated,
    riskLevelAfter: shockActive
      ? classifyRiskLevel(
          availableCeiling > 0 ? (s2Balance.uncoveredDeficit / availableCeiling) * 100 : 0,
          s2Delay,
          s2CoveragePct
        )
      : 'low',
    lines: s2FinalLines,
    tradeOffsAr: [
      s2Beneficiaries < targetBeneficiaries
        ? `ترحيل محدود لـ ${targetBeneficiaries - s2Beneficiaries} مزارع إلى دفعة تكميلية مقابل عدم استنزاف التدريب والمتابعة.`
        : 'يحافظ على كامل المستفيدين مع توازن تشغيلي في جميع البنود.',
      `يبقى تأخير فعلي بنحو +${s2Delay} يوماً لحين وصول شحنات المدخلات المستوردة.`,
    ],
    tradeOffsEn: [
      s2Beneficiaries < targetBeneficiaries
        ? `Phases ${targetBeneficiaries - s2Beneficiaries} farmers to a follow-up tranche to avoid hollowing out Training & M&E.`
        : 'Retains full beneficiary reach with balanced operational capacity across categories.',
      `Still carries a net +${s2Delay}-day delay pending import delivery.`,
    ],
    assumptionsAr: [
      `سقف خفض متوازن للبنود غير الحرجة = ${balancedCapPct}% (65% من السقف الأقصى ${reductionCapPct}%).`,
      'تنفيذ تسجيل المزارعين وتجهيز الأراضي بالتوازي يقلص أثر التأخير اللوجستي بنحو 35% (تقدير تشغيلي).',
    ],
    assumptionsEn: [
      `Moderated non-critical cap = ${balancedCapPct}% (65% of the ${reductionCapPct}% ceiling).`,
      'Parallel farmer onboarding and land preparation compress logistics delay by ~35% (operational estimate).',
    ],
    adminCapCompliance: s2AdminCompliance,
  };

  // =========================================================================
  // SCENARIO 3: Local Alternatives (البدائل المحلية) — Realistic Supply & Range Model
  // Bounded by availability, confirmed stock quantity, supplier capacity, local lead time,
  // and QA certification lead days. Emits optimistic / base / pessimistic uncertainty bands.
  // =========================================================================
  const evalLocalBand = (
    band: 'optimistic' | 'base' | 'pessimistic',
    bandLocalSharePct: number,
    bandCostDeltaPct: number,
    bandLocalLeadDays: number,
    bandQualityPct: number
  ): {
    metrics: LocalAlternativeRangeBand;
    lines: ShockLineItemComparison[];
    nonCriticalSavings: number;
    balance: ReturnType<typeof computeBudgetBalanceCheck>;
    fundedCritical: number;
    adminCompliance: AdminCapComplianceSummary;
    unfulfilledImportSharePct: number;
  } => {
    const clampedLocalPct = Math.max(0, Math.min(100, Math.round(bandLocalSharePct * 10) / 10));
    const lShare = clampedLocalPct / 100;
    const iShare = 1 - lShare;
    const unfulfilledImportSharePct =
      importCutoff && shockActive ? Math.round(iShare * 1000) / 10 : 0;

    // Under total import cutoff, only the local share can be procured; import share cannot be delivered
    const blendedFactor = !shockActive
      ? 1
      : importCutoff
      ? lShare * (1 + bandCostDeltaPct / 100) + iShare * (1 + effectiveInflationPct / 100)
      : lShare * (1 + bandCostDeltaPct / 100) + iShare * (1 + effectiveInflationPct / 100);

    const blendedCriticalCost = Math.round(criticalBase * blendedFactor);
    const grossTotal = blendedCriticalCost + flexibleBase + adminBase;
    const grossGap = Math.max(0, grossTotal - availableCeiling);
    const cutMap = allocateBoundedReductions(baseLines, grossGap, reductionCapPct, 'proportional');

    const rawLines: ShockLineItemComparison[] = baseLines.map((l) => {
      if (l.priorityClass === 'critical') {
        const shockedAmount = Math.round(l.baselineAmount * blendedFactor);
        return {
          id: l.id,
          key: l.key,
          labelAr: l.labelAr,
          labelEn: l.labelEn,
          priorityClass: l.priorityClass,
          baselineAmount: l.baselineAmount,
          shockedAmount,
          revisedAmount: shockedAmount,
          reductionAmount: 0,
          reductionPct: 0,
          varianceFromBaseline: shockedAmount - l.baselineAmount,
          cappedAtLimit: false,
        };
      }
      const cutInfo = cutMap.get(l.id) || { reduction: 0, capped: false };
      const revisedAmount = Math.max(0, l.baselineAmount - cutInfo.reduction);
      return {
        id: l.id,
        key: l.key,
        labelAr: l.labelAr,
        labelEn: l.labelEn,
        priorityClass: l.priorityClass,
        baselineAmount: l.baselineAmount,
        shockedAmount: l.baselineAmount,
        revisedAmount,
        reductionAmount: cutInfo.reduction,
        reductionPct:
          l.baselineAmount > 0 ? Math.round((cutInfo.reduction / l.baselineAmount) * 1000) / 10 : 0,
        varianceFromBaseline: revisedAmount - l.baselineAmount,
        cappedAtLimit: cutInfo.capped,
      };
    });

    const capped = applyScenarioAdminShareCap(rawLines);
    const lines = capped.lines;
    const nonCritRevised = lines
      .filter((l) => l.priorityClass !== 'critical')
      .reduce((s, l) => s + l.revisedAmount, 0);
    const nonCriticalSavings = reallocatablePool - nonCritRevised;
    const totalRevised = lines.reduce((s, l) => s + l.revisedAmount, 0);
    const balance = computeBudgetBalanceCheck(totalRevised, availableCeiling);
    const budgetFundedCritical = Math.min(
      blendedCriticalCost,
      Math.max(0, availableCeiling - nonCritRevised)
    );
    // Physical availability cap when total import cutoff is active
    const physicalFulfillmentRatio = importCutoff && shockActive ? lShare : 1;
    const fundedCritical = Math.round(budgetFundedCritical * physicalFulfillmentRatio);
    const beneficiariesReached =
      blendedCriticalCost > 0
        ? Math.min(
            targetBeneficiaries,
            Math.round(targetBeneficiaries * (fundedCritical / blendedCriticalCost))
          )
        : targetBeneficiaries;

    const effectiveQualityFactorPct = shockActive
      ? Math.round((lShare * bandQualityPct + iShare * 100) * 10) / 10
      : 100;

    // Realistic lead time: weighted blend of actual local lead + QA certification vs import delay
    const bandDelay = !shockActive
      ? 0
      : importCutoff
      ? lShare > 0
        ? Math.max(0, Math.round(bandLocalLeadDays))
        : effectiveDelayDays
      : Math.round(iShare * effectiveDelayDays + lShare * Math.max(0, bandLocalLeadDays));

    return {
      metrics: {
        band,
        effectiveLocalSharePct: clampedLocalPct,
        localCostDeltaPct: Math.round(bandCostDeltaPct * 10) / 10,
        effectiveDelayDays: bandDelay,
        shockedCriticalCost: blendedCriticalCost,
        totalRevisedCost: totalRevised,
        uncoveredDeficit: balance.uncoveredDeficit,
        beneficiariesReached,
        effectiveQualityFactorPct,
      },
      lines,
      nonCriticalSavings,
      balance,
      fundedCritical,
      adminCompliance: capped.compliance,
      unfulfilledImportSharePct,
    };
  };

  // Effective local share is constrained by availability, available stock quantity, and supplier capacity
  const effectiveLocalSharePct = Math.min(
    localAlt.localAvailabilityPct,
    localAlt.localAvailableQuantityPct,
    localAlt.supplierCapacityPct
  );
  const localTotalLeadTimeDays =
    localAlt.localLeadTimeDays +
    (localAlt.qualityCertificationRequired ? localAlt.certificationLeadDays : 0);

  const isConfirmedLocal = localAlt.availabilityBasis === 'confirmed';
  const baseBand = evalLocalBand(
    'base',
    effectiveLocalSharePct,
    localAlt.localCostDeltaPct,
    localTotalLeadTimeDays,
    localAlt.localQualityFactorPct
  );
  const optimisticBand = evalLocalBand(
    'optimistic',
    Math.min(
      localAlt.supplierCapacityPct,
      effectiveLocalSharePct + (isConfirmedLocal ? 3 : 10)
    ),
    localAlt.localCostDeltaPct - (isConfirmedLocal ? 1 : 4),
    Math.max(
      localAlt.qualityCertificationRequired ? Math.max(1, localAlt.certificationLeadDays) : 0,
      Math.round(localTotalLeadTimeDays * (isConfirmedLocal ? 0.9 : 0.75))
    ),
    Math.min(100, localAlt.localQualityFactorPct + (isConfirmedLocal ? 1 : 3))
  );
  const pessimisticBand = evalLocalBand(
    'pessimistic',
    Math.max(0, effectiveLocalSharePct - (isConfirmedLocal ? 5 : 25)),
    localAlt.localCostDeltaPct + (isConfirmedLocal ? 3 : 10),
    Math.round(localTotalLeadTimeDays * (isConfirmedLocal ? 1.15 : 1.5)) +
      (localAlt.qualityCertificationRequired && !isConfirmedLocal ? 3 : 0),
    Math.max(40, localAlt.localQualityFactorPct - (isConfirmedLocal ? 3 : 10))
  );

  const s3Lines = baseBand.lines;
  const s3AdminCompliance = baseBand.adminCompliance;
  const s3NonCriticalSavings = baseBand.nonCriticalSavings;
  const s3TotalRevised = baseBand.metrics.totalRevisedCost;
  const s3Balance = baseBand.balance;
  const s3BlendedCriticalCost = baseBand.metrics.shockedCriticalCost;
  const s3FundedCritical = baseBand.fundedCritical;
  const s3Beneficiaries = baseBand.metrics.beneficiariesReached;
  const s3CoveragePct =
    targetBeneficiaries > 0 ? Math.round((s3Beneficiaries / targetBeneficiaries) * 1000) / 10 : 100;
  const s3EffectiveQualityPct = baseBand.metrics.effectiveQualityFactorPct;
  const s3Delay = baseBand.metrics.effectiveDelayDays;
  const s3DelayMitigated = Math.max(0, effectiveDelayDays - s3Delay);
  const s3MaxCutPct = Math.max(
    0,
    ...s3Lines.filter((l) => l.priorityClass !== 'critical').map((l) => l.reductionPct)
  );

  const localAssumptionsDisclosedAr = [
    isConfirmedLocal
      ? `بيانات التوريد المحلي مصنّفة كـ «مؤكدة ميدانياً» (حصة محلية فعلية ${effectiveLocalSharePct}% = الحد الأدنى بين التوفر ${localAlt.localAvailabilityPct}%، الكمية المتاحة ${localAlt.localAvailableQuantityPct}%، وقدرة الموردين ${localAlt.supplierCapacityPct}%).`
      : `تحذير شفافية: بيانات التوريد المحلي «افتراضات نظرية غير مؤكدة ميدانياً بعد» — تم احتساب نطاق ثلاثي (متفائل ${optimisticBand.metrics.effectiveLocalSharePct}% / متوسط ${baseBand.metrics.effectiveLocalSharePct}% / متشائم ${pessimisticBand.metrics.effectiveLocalSharePct}%).`,
    `زمن التوريد المحلي لا يُفترض فورياً: ${localAlt.localLeadTimeDays} يوماً للتجهيز والنقل المحلي${
      localAlt.qualityCertificationRequired
        ? ` + ${localAlt.certificationLeadDays} أيام لفحص الجودة وشهادات المطابقة = ${localTotalLeadTimeDays} يوماً.`
        : ' (دون أيام فحص جودة إضافية).'
    }`,
    ...(importCutoff && shockActive
      ? [
          `توقف الاستيراد الكامل مفعّل: الحصة غير المغطاة محلياً (${baseBand.unfulfilledImportSharePct}%) تمثل فجوة إمداد فعلية تقلص التغطية المباشرة للمستفيدين.`,
        ]
      : []),
  ];

  const localAssumptionsDisclosedEn = [
    isConfirmedLocal
      ? `Local supply data is marked "field-confirmed" (effective local share ${effectiveLocalSharePct}% = min of availability ${localAlt.localAvailabilityPct}%, stock quantity ${localAlt.localAvailableQuantityPct}%, supplier capacity ${localAlt.supplierCapacityPct}%).`
      : `Transparency disclosure: local supply inputs are "theoretical planning assumptions (unconfirmed in field)" — 3-band uncertainty range computed (Optimistic ${optimisticBand.metrics.effectiveLocalSharePct}% / Base ${baseBand.metrics.effectiveLocalSharePct}% / Pessimistic ${pessimisticBand.metrics.effectiveLocalSharePct}%).`,
    `Local arrival is never assumed instantaneous: ${localAlt.localLeadTimeDays}d supplier lead time${
      localAlt.qualityCertificationRequired
        ? ` + ${localAlt.certificationLeadDays}d quality/certification testing = ${localTotalLeadTimeDays}d total local lead time.`
        : ' (no extra QA certification days).'
    }`,
    ...(importCutoff && shockActive
      ? [
          `Total import cutoff active: unfulfilled import share (${baseBand.unfulfilledImportSharePct}%) directly constrains physical beneficiary coverage.`,
        ]
      : []),
  ];

  const localRangeProjection: LocalAlternativeRangeProjection = {
    basis: localAlt.availabilityBasis,
    effectiveLocalSharePct,
    localTotalLeadTimeDays,
    qualityCertificationRequired: localAlt.qualityCertificationRequired,
    certificationLeadDays: localAlt.certificationLeadDays,
    importCutoffActive: importCutoff && shockActive,
    unfulfilledImportSharePct: baseBand.unfulfilledImportSharePct,
    bands: {
      optimistic: optimisticBand.metrics,
      base: baseBand.metrics,
      pessimistic: pessimisticBand.metrics,
    },
    assumptionsDisclosedAr: localAssumptionsDisclosedAr,
    assumptionsDisclosedEn: localAssumptionsDisclosedEn,
  };

  const scenario3: CrisisShockScenarioResult = {
    id: 'local_alternatives',
    mappedRecoveryType: 'emergency',
    titleAr: 'السيناريو 3: البدائل المحلية',
    titleEn: 'Scenario 3: Local Alternatives',
    taglineAr: `توريد محلي فعلي ${effectiveLocalSharePct}% (${isConfirmedLocal ? 'مؤكد' : 'افتراضي'}) · زمن تجهيز ${localTotalLeadTimeDays} يوماً · جودة ${localAlt.localQualityFactorPct}%`,
    taglineEn: `${effectiveLocalSharePct}% effective local share (${isConfirmedLocal ? 'confirmed' : 'theoretical'}) · ${localTotalLeadTimeDays}d local lead · ${localAlt.localQualityFactorPct}% quality`,
    summaryAr:
      s3Balance.uncoveredDeficit > 0
        ? `يعتمد على حصة توريد محلي فعلية ${effectiveLocalSharePct}% بفرق تكلفة ${localAlt.localCostDeltaPct >= 0 ? '+' : ''}${localAlt.localCostDeltaPct}% وزمن محلي ${localTotalLeadTimeDays} يوماً لتصل تكلفة المدخلات إلى ${s3BlendedCriticalCost.toLocaleString()} ${project.currency} مع بقاء عجز غير مغطى قدره ${s3Balance.uncoveredDeficit.toLocaleString()} ${project.currency}.`
        : `يخفض صدمة تكلفة المدخلات الحرجة إلى ${s3BlendedCriticalCost.toLocaleString()} ${project.currency} عبر التوريد المحلي الفعلي (${effectiveLocalSharePct}%، زمن توريد وفحص ${localTotalLeadTimeDays} يوماً)، مما يقلص خفض البنود غير الحرجة إلى ${s3NonCriticalSavings.toLocaleString()} ${project.currency} ويصل صافي التأخير إلى +${s3Delay} يوماً (نطاق التأخير المتفائل–المتشائم: ${optimisticBand.metrics.effectiveDelayDays}–${pessimisticBand.metrics.effectiveDelayDays} يوماً).`,
    summaryEn:
      s3Balance.uncoveredDeficit > 0
        ? `Applies ${effectiveLocalSharePct}% effective local sourcing at ${localAlt.localCostDeltaPct >= 0 ? '+' : ''}${localAlt.localCostDeltaPct}% cost delta and ${localTotalLeadTimeDays}d local lead time (blended critical cost ${s3BlendedCriticalCost.toLocaleString()} ${project.currency}), leaving an honest uncovered deficit of ${s3Balance.uncoveredDeficit.toLocaleString()} ${project.currency}.`
        : `Brings blended critical input cost to ${s3BlendedCriticalCost.toLocaleString()} ${project.currency} via ${effectiveLocalSharePct}% effective local sourcing (${localTotalLeadTimeDays}d lead+QA), cutting non-critical trims to ${s3NonCriticalSavings.toLocaleString()} ${project.currency} with +${s3Delay}d net delay (optimistic–pessimistic range: ${optimisticBand.metrics.effectiveDelayDays}–${pessimisticBand.metrics.effectiveDelayDays}d).`,
    totalBaselineBudget: originalBudget,
    availableCeiling,
    shockedCriticalCost: s3BlendedCriticalCost,
    fundedCriticalCost: s3FundedCritical,
    nonCriticalSavings: s3NonCriticalSavings,
    totalRevisedCost: s3TotalRevised,
    uncoveredDeficit: s3Balance.uncoveredDeficit,
    surplusAmount: s3Balance.surplusAmount,
    balanceStatus: s3Balance.status,
    withinBudgetCeiling: s3Balance.uncoveredDeficit === 0,
    maxReductionAppliedPct: s3MaxCutPct,
    beneficiariesTarget: targetBeneficiaries,
    beneficiariesReached: s3Beneficiaries,
    beneficiaryCoveragePct: s3CoveragePct,
    effectiveQualityFactorPct: s3EffectiveQualityPct,
    effectiveDelayDays: s3Delay,
    delayMitigatedDays: s3DelayMitigated,
    riskLevelAfter: shockActive
      ? classifyRiskLevel(
          availableCeiling > 0 ? (s3Balance.uncoveredDeficit / availableCeiling) * 100 : 0,
          s3Delay,
          s3CoveragePct
        )
      : 'low',
    lines: s3Lines,
    tradeOffsAr: [
      `معامل الجودة المركب للمدخلات يبلغ ${s3EffectiveQualityPct}% ويتطلب فحص إنبات ومطابقة (${localAlt.certificationLeadDays} أيام) قبل التوزيع.`,
      `القدرة الإنتاجية للموردين (${localAlt.supplierCapacityPct}%) والكمية المتاحة (${localAlt.localAvailableQuantityPct}%) تحصران الحصة المحلية الفعلية عند ${effectiveLocalSharePct}%.`,
    ],
    tradeOffsEn: [
      `Blended quality factor is ${s3EffectiveQualityPct}%, requiring lab/germination QA (${localAlt.certificationLeadDays}d) before distribution.`,
      `Supplier capacity (${localAlt.supplierCapacityPct}%) and stock quantity (${localAlt.localAvailableQuantityPct}%) bound effective local share at ${effectiveLocalSharePct}%.`,
    ],
    assumptionsAr: [
      ...localAssumptionsDisclosedAr,
      `التكلفة المحلية مدخل صريح قابل للتعديل (${localAlt.localCostDeltaPct >= 0 ? '+' : ''}${localAlt.localCostDeltaPct}% عن الأساس)، والحصة المتبقية (${100 - effectiveLocalSharePct}%) معرضة لتضخم الاستيراد (+${effectiveInflationPct}%).`,
    ],
    assumptionsEn: [
      ...localAssumptionsDisclosedEn,
      `Local price delta is an explicit editable input (${localAlt.localCostDeltaPct >= 0 ? '+' : ''}${localAlt.localCostDeltaPct}% vs baseline); the remaining ${100 - effectiveLocalSharePct}% remains exposed to +${effectiveInflationPct}% import inflation.`,
    ],
    adminCapCompliance: s3AdminCompliance,
    localRangeProjection,
  };

  const scenarios: CrisisShockScenarioResult[] = [scenario1, scenario2, scenario3];

  // Deterministic recommendation score (prefers balanced budget, high beneficiaries, lower delay, reasonable quality)
  const scoreScenario = (sc: CrisisShockScenarioResult): number => {
    let score = 100;
    score -= sc.uncoveredDeficit > 0 ? Math.min(45, (sc.uncoveredDeficit / Math.max(1, availableCeiling)) * 180) : 0;
    score -= (100 - sc.beneficiaryCoveragePct) * 1.1;
    score -= sc.effectiveDelayDays * 0.55;
    score -= (100 - sc.effectiveQualityFactorPct) * 0.7;
    score -= sc.maxReductionAppliedPct > 40 ? (sc.maxReductionAppliedPct - 40) * 0.45 : 0;
    return score;
  };
  const recommendedScenario = [...scenarios].sort((a, b) => scoreScenario(b) - scoreScenario(a))[0];

  // 4-Dimensional Impact Analysis (Explicitly distinguishing Model-Calculated vs Qualitative Estimates)
  const multiDimensionalImpact: ImpactDimensionEntry[] = [
    {
      dimension: 'financial',
      titleAr: 'الأثر المالي والميزانية',
      titleEn: 'Financial & Budget Impact',
      basis: 'calculated',
      severity: grossFundingGap > maxAllowableSavings ? 'critical' : grossFundingGap > 0 ? 'high' : 'low',
      metricLabelAr: 'فجوة التمويل الأولية',
      metricLabelEn: 'Initial Funding Gap',
      metricValueText: `${grossFundingGap > 0 ? '+' : ''}${grossFundingGap.toLocaleString()} ${project.currency}`,
      summaryAr: `يرتفع بند شراء البذور والأسمدة من ${criticalBase.toLocaleString()} إلى ${shockedCriticalCost.toLocaleString()} ${project.currency} (+${effectiveInflationPct}%)، مما يرفع إجمالي المشروع قبل التدخل إلى ${grossShockedTotal.toLocaleString()} ${project.currency} مقابل سقف ${availableCeiling.toLocaleString()} ${project.currency}.`,
      summaryEn: `Seeds & Fertilizers surges from ${criticalBase.toLocaleString()} to ${shockedCriticalCost.toLocaleString()} ${project.currency} (+${effectiveInflationPct}%), lifting unmitigated total to ${grossShockedTotal.toLocaleString()} ${project.currency} against a ${availableCeiling.toLocaleString()} ${project.currency} ceiling.`,
      detailsAr: [
        `الحد الأقصى للوفورات المتاحة من البنود المرنة والإدارية (${reallocatablePool.toLocaleString()} × ${reductionCapPct}%) = ${maxAllowableSavings.toLocaleString()} ${project.currency}.`,
        minUncoveredDeficitIfProtected > 0
          ? `عجز غير مغطى حتى بعد استنفاد سقف الخفض = ${minUncoveredDeficitIfProtected.toLocaleString()} ${project.currency}.`
          : `فجوة الصدمة (${grossFundingGap.toLocaleString()}) قابلة للاستيعاب حسابياً ضمن سقف الخفض المسموح (${maxAllowableSavings.toLocaleString()}).`,
      ],
      detailsEn: [
        `Maximum allowable non-critical savings (${reallocatablePool.toLocaleString()} × ${reductionCapPct}%) = ${maxAllowableSavings.toLocaleString()} ${project.currency}.`,
        minUncoveredDeficitIfProtected > 0
          ? `Uncovered deficit even after hitting cap = ${minUncoveredDeficitIfProtected.toLocaleString()} ${project.currency}.`
          : `Shock gap (${grossFundingGap.toLocaleString()}) is arithmetically absorbable within the allowable cap (${maxAllowableSavings.toLocaleString()}).`,
      ],
    },
    {
      dimension: 'operational',
      titleAr: 'الأثر التشغيلي وسلسلة الإمداد',
      titleEn: 'Operational & Supply Chain Impact',
      basis: 'calculated',
      severity: effectiveDelayDays >= 45 ? 'critical' : effectiveDelayDays >= 20 ? 'high' : 'low',
      metricLabelAr: 'التأخير اللوجستي المباشر',
      metricLabelEn: 'Direct Logistics Delay',
      metricValueText: `+${effectiveDelayDays} ${effectiveDelayDays === 1 ? 'day' : 'days'}`,
      summaryAr: `تأخير التوريد بمقدار +${effectiveDelayDays} يوماً يهدد نافذة الزراعة الموسمية في تعز، ويضغط على أنشطة التدريب والنقل والمتابعة الميدانية ما لم يتم تفعيل التوازي التشغيلي أو التوريد المحلي.`,
      summaryEn: `A +${effectiveDelayDays}-day supply delay directly threatens Taiz seasonal planting windows and compresses field extension and M&E schedules unless parallelization or local sourcing is activated.`,
      detailsAr: [
        `سيناريو التعديل المتوازن يقلص التأخير الفعلي إلى +${scenario2.effectiveDelayDays} يوماً (وفر ${scenario2.delayMitigatedDays} يوماً).`,
        `سيناريو البدائل المحلية يقلص التأخير إلى +${scenario3.effectiveDelayDays} يوماً (وفر ${scenario3.delayMitigatedDays} يوماً) بشرط الجاهزية المحلية.`,
      ],
      detailsEn: [
        `Balanced Adjustment trims net delay to +${scenario2.effectiveDelayDays} days (${scenario2.delayMitigatedDays} days saved).`,
        `Local Alternatives trims net delay to +${scenario3.effectiveDelayDays} days (${scenario3.delayMitigatedDays} days saved) subject to local stock readiness.`,
      ],
    },
    {
      dimension: 'beneficiaries',
      titleAr: 'الأثر على المستفيدين (المزارعين)',
      titleEn: 'Beneficiary Impact (Farmers)',
      basis: 'calculated',
      severity: beneficiariesAtRiskIfUnmitigated >= 80 ? 'critical' : beneficiariesAtRiskIfUnmitigated > 0 ? 'high' : 'low',
      metricLabelAr: 'مزارعون معرضون للاستبعاد دون تدخل',
      metricLabelEn: 'Farmers at Risk Without Action',
      metricValueText: `${beneficiariesAtRiskIfUnmitigated} / ${targetBeneficiaries}`,
      summaryAr: `دون إعادة توزيع الميزانية، لا تكفي المخصصات الأصلية (${criticalBase.toLocaleString()} ${project.currency}) بعد تضخم +${effectiveInflationPct}% إلا لخدمة ${beneficiariesIfUnmitigated} مزارعاً من أصل ${targetBeneficiaries}، مما يعرض ${beneficiariesAtRiskIfUnmitigated} مزارعاً لخطر فقدان الحزمة الزراعية.`,
      summaryEn: `Without budget reallocation, the original ${criticalBase.toLocaleString()} ${project.currency} input line at +${effectiveInflationPct}% inflation only covers ${beneficiariesIfUnmitigated} of ${targetBeneficiaries} farmers, placing ${beneficiariesAtRiskIfUnmitigated} farmers at exclusion risk.`,
      detailsAr: [
        `السيناريو 1 (حماية الأثر): ${scenario1.beneficiariesReached} مزارعاً (${scenario1.beneficiaryCoveragePct}%).`,
        `السيناريو 2 (التعديل المتوازن): ${scenario2.beneficiariesReached} مزارعاً (${scenario2.beneficiaryCoveragePct}%).`,
        `السيناريو 3 (البدائل المحلية): ${scenario3.beneficiariesReached} مزارعاً (${scenario3.beneficiaryCoveragePct}%) بمعامل جودة ${scenario3.effectiveQualityFactorPct}%.`,
      ],
      detailsEn: [
        `Scenario 1 (Impact Protection): ${scenario1.beneficiariesReached} farmers (${scenario1.beneficiaryCoveragePct}%).`,
        `Scenario 2 (Balanced Adjustment): ${scenario2.beneficiariesReached} farmers (${scenario2.beneficiaryCoveragePct}%).`,
        `Scenario 3 (Local Alternatives): ${scenario3.beneficiariesReached} farmers (${scenario3.beneficiaryCoveragePct}%) at ${scenario3.effectiveQualityFactorPct}% quality factor.`,
      ],
    },
    {
      dimension: 'food_security',
      titleAr: 'الأثر على الأمن الغذائي الريفي (تقدير ميداني نوعي)',
      titleEn: 'Rural Food Security Impact (Qualitative Field Estimate)',
      basis: 'qualitative_estimate',
      severity: effectiveDelayDays >= 35 || beneficiariesAtRiskIfUnmitigated >= 60 ? 'high' : 'medium',
      metricLabelAr: 'حساسية نافذة الحصاد',
      metricLabelEn: 'Harvest Window Sensitivity',
      metricValueText: effectiveDelayDays >= 35 ? 'High Risk / مرتفع' : effectiveDelayDays >= 15 ? 'Moderate / متوسط' : 'Stable / مستقر',
      summaryAr: 'تقدير نوعي (غير مستخرج رقمياً من ملف Excel): تجاوز تأخير وصول البذور والأسمدة نافذة الزراعة الموسمية في ريف تعز قد يخفض إنتاجية محصول القمح ويزيد اعتماد الأسر الريفية على السوق المفتوح في موسم الحصاد.',
      summaryEn: 'Qualitative field estimate (not numerically computed in Excel): delaying seeds & fertilizers past Taiz planting windows risks lower wheat yields and higher rural household market dependency at harvest.',
      detailsAr: [
        'يجب تأكيد التواريخ الدقيقة لنافذة الزراعة المطرية/المروية ومعدل استهلاك الأسرة الميداني مع الفريق الزراعي قبل اعتماد أي تقدير كمي للإنتاجية بالطن.',
        'يوصى بتوثيق بيانات الإنتاج المتوقع بالطن وعدد أفراد الأسرة كمؤشرات ميدانية تكميلية في التحديث القادم.',
      ],
      detailsEn: [
        'Exact rain-fed/irrigated planting cutoffs and household grain tonnage must be confirmed with field agronomists before publishing tonnage forecasts.',
        'Add household size and expected metric-ton yield data in the next field verification cycle.',
      ],
    },
  ];

  // Early Warning Indicators
  const earlyWarningIndicators: ShockEarlyWarningIndicator[] = [
    {
      id: 'ew_input_price',
      indicatorAr: 'مؤشر تضخم أسعار البذور والأسمدة',
      indicatorEn: 'Seeds & Fertilizers Price Escalation',
      metricBasis: 'calculated',
      currentValueText: `+${effectiveInflationPct}%`,
      thresholdText: '≥ +15% Warning | ≥ +25% Critical',
      status: effectiveInflationPct >= 25 ? 'critical' : effectiveInflationPct >= 15 ? 'warning' : 'normal',
      frequencyAr: 'أسبوعي',
      frequencyEn: 'Weekly',
      suggestedOwnerAr: 'مسؤول المشتريات وسلسلة الإمداد (مقترح)',
      suggestedOwnerEn: 'Procurement & Supply Lead (Suggested)',
    },
    {
      id: 'ew_delay_days',
      indicatorAr: 'مدة التأخير اللوجستي أمام نافذة الزراعة',
      indicatorEn: 'Logistics Delay vs Planting Window',
      metricBasis: 'calculated',
      currentValueText: `+${effectiveDelayDays} d`,
      thresholdText: '≥ 15d Warning | ≥ 30d Critical',
      status: effectiveDelayDays >= 30 ? 'critical' : effectiveDelayDays >= 15 ? 'warning' : 'normal',
      frequencyAr: 'كل 72 ساعة',
      frequencyEn: 'Every 72 Hours',
      suggestedOwnerAr: 'منسق اللوجستيات الميدانية (مقترح)',
      suggestedOwnerEn: 'Field Logistics Coordinator (Suggested)',
    },
    {
      id: 'ew_cap_utilization',
      indicatorAr: 'نسبة استنفاد سقف الخفض للبنود المرنة والإدارية',
      indicatorEn: 'Non-Critical Reduction Cap Utilization',
      metricBasis: 'calculated',
      currentValueText: `${maxAllowableSavings > 0 ? Math.min(100, Math.round((grossFundingGap / maxAllowableSavings) * 100)) : 0}%`,
      thresholdText: '≥ 70% Warning | ≥ 90% Critical',
      status:
        maxAllowableSavings > 0 && grossFundingGap / maxAllowableSavings >= 0.9
          ? 'critical'
          : maxAllowableSavings > 0 && grossFundingGap / maxAllowableSavings >= 0.7
          ? 'warning'
          : 'normal',
      frequencyAr: 'نصف شهري',
      frequencyEn: 'Bi-Weekly',
      suggestedOwnerAr: 'المراقب المالي للمشروع (مقترح)',
      suggestedOwnerEn: 'Project Finance Controller (Suggested)',
    },
    {
      id: 'ew_local_seed_qa',
      indicatorAr: 'جاهزية ومطابقة فحص الإنبات للبذور المحلية',
      indicatorEn: 'Local Seed Germination & Stock Readiness',
      metricBasis: 'field_monitor',
      currentValueText: `${localAlt.localAvailabilityPct}% avail / ${localAlt.localQualityFactorPct}% QA`,
      thresholdText: '< 75% Availability or < 85% Quality',
      status:
        localAlt.localAvailabilityPct < 60 || localAlt.localQualityFactorPct < 80
          ? 'critical'
          : localAlt.localAvailabilityPct < 75 || localAlt.localQualityFactorPct < 85
          ? 'warning'
          : 'normal',
      frequencyAr: 'قبل التعاقد ثم أسبوعياً',
      frequencyEn: 'Pre-Award & Weekly',
      suggestedOwnerAr: 'المهندس الزراعي / ضمان الجودة (مقترح)',
      suggestedOwnerEn: 'Agronomy & QA Officer (Suggested)',
    },
  ];

  // 4-Phase Response & Recovery Plan (72h / Week 1 / 30d / 60-90d) — strictly 7 columns, internal suggested roles only
  const phasedRecoveryPlan: PhasedRecoveryActionRow[] = [
    {
      phase: '72h',
      phaseLabelAr: 'خلال 72 ساعة (احتواء فوري)',
      phaseLabelEn: 'Within 72 Hours (Immediate Containment)',
      actionAr: 'تجميد الالتزامات غير الحرجة مؤقتاً وتثبيت عروض أسعار محدثة للبذور والأسمدة ومقارنة التوريد المستورد بالبدائل المحلية.',
      actionEn: 'Temporarily freeze non-critical spend, lock updated seed/fertilizer quotes, and benchmark import vs local stock availability.',
      suggestedOwnerAr: 'مدير المشروع + مسؤول المشتريات (مقترح)',
      suggestedOwnerEn: 'Project Manager + Procurement Lead (Suggested)',
      priority: 'critical',
      durationAr: '72 ساعة',
      durationEn: '72 Hours',
      resourcesAr: 'سجل الميزانية المعتمد + نماذج استدراج العروض السريعة',
      resourcesEn: 'Approved budget ledger + rapid RFQ sheets',
      kpiAr: 'الحصول على 3 عروض أسعار موثقة وتحديد الفجوة الفعلية بالدولار',
      kpiEn: '3 verified supplier quotes & confirmed USD funding gap',
      residualRiskAr: 'تذبذب يومي إضافي في أسعار الصرف والنقل قبل توقيع العقد.',
      residualRiskEn: 'Daily FX/freight swings before contract execution.',
    },
    {
      phase: 'week_1',
      phaseLabelAr: 'خلال أسبوع واحد (قرار السيناريو والحوكمة)',
      phaseLabelEn: 'Within 1 Week (Scenario Approval & Governance)',
      actionAr: `اعتماد السيناريو الأنسب رسمياً (الموصى به حالياً: ${recommendedScenario.titleAr})، وإجراء فحص جودة وإنبات سريع لأي دفعة بذور محلية، وتحديث قوائم المزارعين (${targetBeneficiaries} مزارعاً).`,
      actionEn: `Formally approve the chosen scenario (currently recommended: ${recommendedScenario.titleEn}), complete germination QA on local seed lots, and finalize the ${targetBeneficiaries}-farmer registry.`,
      suggestedOwnerAr: 'الإدارة التنفيذية + المراقب المالي + المهندس الزراعي (مقترح)',
      suggestedOwnerEn: 'Executive Lead + Finance Controller + Agronomist (Suggested)',
      priority: 'critical',
      durationAr: '5 – 7 أيام',
      durationEn: '5–7 Days',
      resourcesAr: 'موافقة تعديل بنود الميزانية الداخلية + مختبر فحص البذور',
      resourcesEn: 'Internal budget reallocation sign-off + seed germination testing',
      kpiAr: 'اعتماد خطة إعادة التوزيع بنسبة التزام 100% بسقف 100,000 USD',
      kpiEn: 'Signed reallocation plan at 100% compliance with budget ceiling',
      residualRiskAr: 'تأخر المصادقة الداخلية على تعديل نسب البنود المرنة والإدارية.',
      residualRiskEn: 'Internal approval lag on flexible/admin reallocation ratios.',
    },
    {
      phase: 'days_30',
      phaseLabelAr: 'خلال 30 يوماً (تنفيذ التوريد والتوزيع الميداني)',
      phaseLabelEn: 'Within 30 Days (Procurement & Field Distribution)',
      actionAr: 'تنفيذ التوريد على دفعات مرتبطة بمواعيد الزراعة، وتوزيع البذور والأسمدة على المزارعين بالتوازي مع جلسات إرشاد زراعي مضغوطة ومنخفضة التكلفة.',
      actionEn: 'Execute staged procurement aligned to planting dates and distribute seeds/fertilizers alongside streamlined low-cost agricultural extension sessions.',
      suggestedOwnerAr: 'منسق اللوجستيات + فريق الإرشاد الزراعي (مقترح)',
      suggestedOwnerEn: 'Logistics Coordinator + Field Extension Team (Suggested)',
      priority: 'high',
      durationAr: '30 يوماً',
      durationEn: '30 Days',
      resourcesAr: `مخصص البند الحرج المعتمد + مسارات نقل مدمجة مع المتابعة`,
      resourcesEn: 'Approved critical line allocation + combined M&E transport routes',
      kpiAr: `وصول المدخلات إلى ≥ ${Math.round(recommendedScenario.beneficiaryCoveragePct)}% من المزارعين قبل إغلاق نافذة الزراعة`,
      kpiEn: `Inputs delivered to ≥ ${Math.round(recommendedScenario.beneficiaryCoveragePct)}% of farmers before planting cutoff`,
      residualRiskAr: 'اختناقات الطرق الفرعية أو نقص مؤقت في الأسمدة التكميلية.',
      residualRiskEn: 'Feeder-road bottlenecks or temporary fertilizer shortages.',
    },
    {
      phase: 'days_60_90',
      phaseLabelAr: 'خلال 60 – 90 يوماً (التعافي والتقييم)',
      phaseLabelEn: 'Within 60–90 Days (Recovery & Evaluation)',
      actionAr: 'تنفيذ تقييم ميداني لنسب الإنبات وتغطية المزارعين، ومراجعة الانحراف المالي الفعلي مقابل الميزانية المعدلة، وتوثيق الدروس المستفادة لمواسم القمح القادمة.',
      actionEn: 'Conduct field germination & farmer reach audit, reconcile actual spend vs revised budget, and document lessons learned for next wheat season.',
      suggestedOwnerAr: 'مسؤول المتابعة والتقييم + المراقب المالي (مقترح)',
      suggestedOwnerEn: 'M&E Officer + Finance Controller (Suggested)',
      priority: 'medium',
      durationAr: '60 – 90 يوماً',
      durationEn: '60–90 Days',
      resourcesAr: 'استبيانات التحقق الميداني + تقرير الإغلاق المالي المرحلي',
      resourcesEn: 'Field verification surveys + interim financial close report',
      kpiAr: 'نسبة انحراف مالي ≤ 2% وتوثيق معدلات الإنبات الفعلية للحقول المستهدفة',
      kpiEn: 'Financial variance ≤ 2% and verified germination rate across target plots',
      residualRiskAr: 'مخاطر مناخية أو آفات زراعية لاحقة تؤثر على المحصول النهائي.',
      residualRiskEn: 'Late-season climate or pest risks affecting final harvest yield.',
    },
  ];

  return {
    projectId: project.id,
    projectNameAr: project.nameAr || project.name,
    projectNameEn: project.nameEn || project.name,
    currency: project.currency,
    shockActive,
    inputs: {
      shockActive,
      inflationPct: validShock.inflationPct,
      delayDays: validShock.delayDays,
      reductionCapPct,
      maxAdminBudgetSharePct,
      importCutoff,
      donorProfileId: rawInputs.donorProfileId,
      availableCeilingOverride: availableCeiling,
      targetBeneficiaries,
      localAlternatives: localAlt,
    },
    baselineSnapshot,
    unmitigatedShock: {
      shockedCriticalCost,
      criticalCostIncrease,
      grossShockedTotal,
      grossFundingGap,
      maxAllowableSavings,
      minUncoveredDeficitIfProtected,
      beneficiariesIfUnmitigated,
      beneficiariesAtRiskIfUnmitigated,
      delayDays: effectiveDelayDays,
      riskLevelAfterShock: unmitigatedRisk,
      balanceStatus: unmitigatedBalance.status,
    },
    scenarios,
    recommendedScenarioId: recommendedScenario.id,
    multiDimensionalImpact,
    earlyWarningIndicators,
    phasedRecoveryPlan,
    sheetIsolationNoticeAr:
      'تم فصل بيانات ورقة «3_الجدوى_المالية_ولوحة_البيانات» (اقتصاديات منصة سِياج AI) بالكامل عن حسابات ميزانية مشروع القمح – تعز ($100,000).',
    sheetIsolationNoticeEn:
      'Sheet "3_الجدوى_المالية_ولوحة_البيانات" (SIYAJ AI platform economics) is strictly isolated and excluded from the Taiz Wheat project budget ($100,000).',
  };
}

/**
 * Builds a strictly grounded prompt payload for Gemini so AI interprets deterministic
 * simulation outputs without inventing numbers, altering budgets, or naming external donors/vendors.
 */
export function buildCrisisShockAiPrompt(
  simulation: CrisisShockSimulationOutput,
  crisis: CrisisAssessment | null | undefined,
  lang: Language
): string {
  const payload = {
    project: {
      id: simulation.projectId,
      nameAr: simulation.projectNameAr,
      nameEn: simulation.projectNameEn,
      currency: simulation.currency,
      originalBudget: simulation.baselineSnapshot.originalBudget,
      targetBeneficiaries: simulation.baselineSnapshot.targetBeneficiaries,
    },
    crisis: crisis
      ? {
          titleAr: crisis.titleAr || crisis.title,
          titleEn: crisis.titleEn || crisis.title,
          severity: crisis.severity,
          description: lang === 'ar' ? (crisis.descriptionAr || crisis.description) : (crisis.descriptionEn || crisis.description),
        }
      : null,
    shockInputs: simulation.inputs,
    baselineLines: simulation.baselineSnapshot.lines,
    unmitigatedShock: simulation.unmitigatedShock,
    scenarios: simulation.scenarios.map((sc) => ({
      id: sc.id,
      title: lang === 'ar' ? sc.titleAr : sc.titleEn,
      shockedCriticalCost: sc.shockedCriticalCost,
      fundedCriticalCost: sc.fundedCriticalCost,
      totalRevisedCost: sc.totalRevisedCost,
      uncoveredDeficit: sc.uncoveredDeficit,
      balanceStatus: sc.balanceStatus,
      nonCriticalSavings: sc.nonCriticalSavings,
      beneficiariesReached: sc.beneficiariesReached,
      beneficiaryCoveragePct: sc.beneficiaryCoveragePct,
      effectiveQualityFactorPct: sc.effectiveQualityFactorPct,
      effectiveDelayDays: sc.effectiveDelayDays,
      maxReductionAppliedPct: sc.maxReductionAppliedPct,
    })),
    recommendedScenarioId: simulation.recommendedScenarioId,
    sheetIsolationRule: simulation.sheetIsolationNoticeEn,
  };

  const langDirective =
    lang === 'ar'
      ? 'Respond strictly in professional executive Arabic (العربية الفصحى المؤسسية).'
      : 'Respond strictly in concise executive English.';

  return [
    'You are the SIYAJ AI Crisis & Financial Resilience Advisor.',
    langDirective,
    'STRICT GOVERNANCE & ACCURACY RULES:',
    '1. Use ONLY the exact deterministic numbers provided in the JSON below. NEVER invent, alter, or extrapolate financial figures.',
    '2. NEVER mix SIYAJ AI platform SaaS economics (Sheet 3) with the Taiz Wheat project budget ($100,000).',
    '3. NEVER assume zero deficit if uncoveredDeficit > 0; state any deficit transparently.',
    '4. NEVER attribute actions to unmentioned external donors, ministries, or specific vendor names; use suggested internal project roles only.',
    '5. Explicitly distinguish deterministic model outputs from qualitative field estimates (such as harvest tonnage or household food security).',
    '6. Remind the reader that this is an advisory recommendation requiring human approval and does NOT auto-modify the approved project budget.',
    'SIMULATION DATA JSON:',
    JSON.stringify(payload),
  ].join('\n');
}

export function normalizeCrisisShockAiReport(
  raw: Record<string, unknown>,
  simulation: CrisisShockSimulationOutput,
  modelName: string,
  lang: Language
): CrisisShockAiAdvisorReport {
  const validIds: ShockScenarioId[] = [
    'impact_protection',
    'balanced_adjustment',
    'local_alternatives',
  ];
  const recId = validIds.includes(raw.recommendedScenarioId as ShockScenarioId)
    ? (raw.recommendedScenarioId as ShockScenarioId)
    : simulation.recommendedScenarioId;

  const asStringArray = (val: unknown): string[] =>
    Array.isArray(val) ? val.map((x) => String(x || '').trim()).filter(Boolean) : [];

  const insightsRaw = Array.isArray(raw.scenarioComparisonInsights)
    ? raw.scenarioComparisonInsights
    : [];
  const scenarioComparisonInsights = validIds.map((id) => {
    const found = insightsRaw.find(
      (item: unknown) => typeof item === 'object' && item !== null && (item as { scenarioId?: string }).scenarioId === id
    ) as { assessment?: string } | undefined;
    const fallbackSc = simulation.scenarios.find((s) => s.id === id);
    return {
      scenarioId: id,
      assessment:
        (found?.assessment && String(found.assessment).trim()) ||
        (lang === 'ar' ? fallbackSc?.summaryAr || '' : fallbackSc?.summaryEn || ''),
    };
  });

  const planRaw = Array.isArray(raw.prioritizedActionPlan) ? raw.prioritizedActionPlan : [];
  const prioritizedActionPlan = planRaw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const p = String(item.priority || 'high').toLowerCase();
      const priority: 'critical' | 'high' | 'medium' =
        p === 'critical' ? 'critical' : p === 'medium' ? 'medium' : 'high';
      return {
        phase: String(item.phase || '').trim() || (lang === 'ar' ? 'مرحلة فورية' : 'Immediate'),
        action: String(item.action || '').trim(),
        suggestedOwner:
          String(item.suggestedOwner || '').trim() ||
          (lang === 'ar' ? 'فريق إدارة المشروع (مقترح)' : 'Project Management Team (Suggested)'),
        priority,
      };
    })
    .filter((x) => x.action.length > 0);

  return {
    source: 'gemini_ai',
    modelName,
    generatedAt: new Date().toISOString(),
    language: lang,
    readOnly: true,
    executiveSummary: String(raw.executiveSummary || '').trim(),
    crisisCauses: asStringArray(raw.crisisCauses),
    financialAndOperationalImpact: String(raw.financialAndOperationalImpact || '').trim(),
    scenarioComparisonInsights,
    recommendedScenarioId: recId,
    recommendedScenarioRationale: String(raw.recommendedScenarioRationale || '').trim(),
    prioritizedActionPlan,
    risksAndWarnings: asStringArray(raw.risksAndWarnings),
    earlyWarningSignals: asStringArray(raw.earlyWarningSignals),
    governanceAndMissingDataNotes: asStringArray(raw.governanceAndMissingDataNotes),
    advisoryDisclaimer:
      String(raw.advisoryDisclaimer || '').trim() ||
      (lang === 'ar'
        ? 'هذا التحليل استشاري مبني على مخرجات المحرك الحسابي ولا يقوم بتعديل الميزانية المعتمدة تلقائياً دون اعتماد بشري رسمي.'
        : 'This advisory report is strictly grounded in deterministic engine outputs and never auto-modifies approved budgets without human approval.'),
  };
}

/**
 * Generates a comprehensive Markdown analysis report matching the full executive audit structure.
 */
export function generateCrisisShockMarkdownReport(
  simulation: CrisisShockSimulationOutput,
  crisis: CrisisAssessment | null | undefined,
  aiReport: CrisisShockAiAdvisorReport | null,
  lang: Language = 'ar'
): string {
  const isAr = lang === 'ar';
  const cur = simulation.currency;
  const rec = simulation.scenarios.find((s) => s.id === simulation.recommendedScenarioId);

  const lines: string[] = [];
  if (isAr) {
    lines.push(`# تقرير تحليل الأزمة ومحاكاة الصدمة – ${simulation.projectNameAr}`);
    lines.push(`**الاسم الإنجليزي:** ${simulation.projectNameEn}`);
    lines.push(`**حالة الصدمة:** ${simulation.shockActive ? 'مفعّلة (محاكاة نشطة)' : 'غير مفعّلة (خط الأساس)'}`);
    lines.push(`**تنبيه الحوكمة:** ${simulation.sheetIsolationNoticeAr}`);
    lines.push('');
    lines.push('## 1. خط الأساس المالي للمشروع (قبل الصدمة)');
    lines.push(`- **الميزانية المعتمدة (السقف المالي):** ${simulation.baselineSnapshot.originalBudget.toLocaleString()} ${cur}`);
    lines.push(`- **المستفيدون المستهدفون:** ${simulation.baselineSnapshot.targetBeneficiaries} مزارع`);
    lines.push('');
    lines.push('| البند | التصنيف | المبلغ الأساسي | النسبة |');
    lines.push('| --- | --- | ---: | ---: |');
    for (const l of simulation.baselineSnapshot.lines) {
      lines.push(`| ${l.labelAr} | ${l.priorityClass} | ${l.amount.toLocaleString()} ${cur} | ${l.sharePct}% |`);
    }
    lines.push('');
    lines.push('## 2. بيانات الأزمة ومعاملات الصدمة');
    if (crisis) {
      lines.push(`- **عنوان الأزمة:** ${crisis.titleAr || crisis.title}`);
      lines.push(`- **مستوى الشدة:** ${crisis.severity}`);
      lines.push(`- **الوصف:** ${crisis.descriptionAr || crisis.description}`);
    }
    lines.push(`- **نسبة تضخم المدخلات الحرجة:** +${simulation.inputs.inflationPct}%`);
    lines.push(`- **التأخير اللوجستي:** +${simulation.inputs.delayDays} يوماً`);
    lines.push(`- **سقف تقليص البنود المرنة والإدارية:** ${simulation.inputs.reductionCapPct}%`);
    lines.push(`- **مدخلات البدائل المحلية:** فرق السعر ${simulation.inputs.localAlternatives.localCostDeltaPct >= 0 ? '+' : ''}${simulation.inputs.localAlternatives.localCostDeltaPct}% | التوفر ${simulation.inputs.localAlternatives.localAvailabilityPct}% | الجودة ${simulation.inputs.localAlternatives.localQualityFactorPct}%`);
    lines.push('');
    lines.push('## 3. أثر الصدمة قبل التدخل (Unmitigated Shock)');
    lines.push(`- **تكلفة البند الحرج بعد الصدمة:** ${simulation.unmitigatedShock.shockedCriticalCost.toLocaleString()} ${cur} (زيادة +${simulation.unmitigatedShock.criticalCostIncrease.toLocaleString()} ${cur})`);
    lines.push(`- **إجمالي المشروع قبل التدخل:** ${simulation.unmitigatedShock.grossShockedTotal.toLocaleString()} ${cur}`);
    lines.push(`- **فجوة التمويل الأولية:** ${simulation.unmitigatedShock.grossFundingGap.toLocaleString()} ${cur}`);
    lines.push(`- **الحد الأقصى للوفورات المسموح بها:** ${simulation.unmitigatedShock.maxAllowableSavings.toLocaleString()} ${cur}`);
    lines.push(`- **الحد الأدنى للعجز غير المغطى (في حال حماية 100% من الحرج):** ${simulation.unmitigatedShock.minUncoveredDeficitIfProtected.toLocaleString()} ${cur}`);
    lines.push(`- **المزارعون المعرضون للاستبعاد دون تدخل:** ${simulation.unmitigatedShock.beneficiariesAtRiskIfUnmitigated} من أصل ${simulation.baselineSnapshot.targetBeneficiaries}`);
    lines.push('');
    lines.push('## 4. مقارنة السيناريوهات الثلاثة');
    lines.push('| السيناريو | التكلفة المعدلة | وفورات غير حرجة | العجز غير المغطى | المزارعون المخدومون | الجودة المركبة | صافي التأخير | الحالة المالية |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const sc of simulation.scenarios) {
      lines.push(
        `| ${sc.titleAr} | ${sc.totalRevisedCost.toLocaleString()} ${cur} | ${sc.nonCriticalSavings.toLocaleString()} ${cur} | ${sc.uncoveredDeficit.toLocaleString()} ${cur} | ${sc.beneficiariesReached} (${sc.beneficiaryCoveragePct}%) | ${sc.effectiveQualityFactorPct}% | +${sc.effectiveDelayDays} يوماً | ${sc.balanceStatus} |`
      );
    }
    if (rec) {
      lines.push('');
      lines.push(`**السيناريو الموصى به حسابياً:** ${rec.titleAr} — ${rec.summaryAr}`);
    }
    lines.push('');
    lines.push('## 5. التحليل رباعي الأبعاد (مع التمييز بين المحسوب والتقديري)');
    for (const dim of simulation.multiDimensionalImpact) {
      const basisTag = dim.basis === 'calculated' ? 'محسوب من النموذج' : 'تقدير ميداني نوعي';
      lines.push(`### ${dim.titleAr} (${basisTag} — ${dim.metricValueText})`);
      lines.push(dim.summaryAr);
      for (const d of dim.detailsAr) {
        lines.push(`- ${d}`);
      }
      lines.push('');
    }
    lines.push('## 6. خطة الاستجابة والتعافي المرحلية (4 مراحل)');
    lines.push('| المرحلة | الإجراء | الجهة المقترحة | الأولوية | المدة | الموارد المطلوبة | مؤشر النجاح | المخاطر المتبقية |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of simulation.phasedRecoveryPlan) {
      lines.push(
        `| ${row.phaseLabelAr} | ${row.actionAr} | ${row.suggestedOwnerAr} | ${row.priority} | ${row.durationAr} | ${row.resourcesAr} | ${row.kpiAr} | ${row.residualRiskAr} |`
      );
    }
    if (aiReport) {
      lines.push('');
      lines.push(`## 7. ملخص مستشار الذكاء الاصطناعي الحي (${aiReport.modelName})`);
      lines.push(aiReport.executiveSummary);
      lines.push('');
      lines.push(`> ${aiReport.advisoryDisclaimer}`);
    }
  } else {
    lines.push(`# Crisis & Shock Simulation Report — ${simulation.projectNameEn}`);
    lines.push(`**Arabic Name:** ${simulation.projectNameAr}`);
    lines.push(`**Shock State:** ${simulation.shockActive ? 'Active Simulation' : 'Baseline (Inactive)'}`);
    lines.push(`**Governance Isolation:** ${simulation.sheetIsolationNoticeEn}`);
    lines.push('');
    lines.push('## 1. Baseline Budget (Pre-Shock)');
    lines.push(`- **Approved Budget Ceiling:** ${simulation.baselineSnapshot.originalBudget.toLocaleString()} ${cur}`);
    lines.push(`- **Target Beneficiaries:** ${simulation.baselineSnapshot.targetBeneficiaries} farmers`);
    lines.push('');
    lines.push('| Line Item | Priority | Baseline Amount | Share |');
    lines.push('| --- | --- | ---: | ---: |');
    for (const l of simulation.baselineSnapshot.lines) {
      lines.push(`| ${l.labelEn} | ${l.priorityClass} | ${l.amount.toLocaleString()} ${cur} | ${l.sharePct}% |`);
    }
    lines.push('');
    lines.push('## 2. Three-Scenario Comparison');
    lines.push('| Scenario | Revised Total | Non-Critical Savings | Uncovered Deficit | Farmers Reached | Quality Factor | Net Delay | Status |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const sc of simulation.scenarios) {
      lines.push(
        `| ${sc.titleEn} | ${sc.totalRevisedCost.toLocaleString()} ${cur} | ${sc.nonCriticalSavings.toLocaleString()} ${cur} | ${sc.uncoveredDeficit.toLocaleString()} ${cur} | ${sc.beneficiariesReached} (${sc.beneficiaryCoveragePct}%) | ${sc.effectiveQualityFactorPct}% | +${sc.effectiveDelayDays}d | ${sc.balanceStatus} |`
      );
    }
    lines.push('');
    lines.push('## 3. Phased Response & Recovery Plan');
    lines.push('| Phase | Action | Suggested Owner | Priority | Duration | Resources | KPI | Residual Risk |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of simulation.phasedRecoveryPlan) {
      lines.push(
        `| ${row.phaseLabelEn} | ${row.actionEn} | ${row.suggestedOwnerEn} | ${row.priority} | ${row.durationEn} | ${row.resourcesEn} | ${row.kpiEn} | ${row.residualRiskEn} |`
      );
    }
  }
  return lines.join('\n');
}
