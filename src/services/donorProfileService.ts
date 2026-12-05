import type {
  BudgetCategoryItem,
  BudgetRecoveryPlan,
  CrisisShockScenarioResult,
  CurrencyCode,
  DonorComplianceChecklistItem,
  DonorComplianceEvaluation,
  DonorProfile,
  JustificationLetterValidationResult,
  Project,
  ShockSimulationHistoryEntry,
} from '../types/index.ts';
import { classifyCategoryPriority } from './financialEngine.ts';

const DEMO_DONOR_PROFILES_KEY = 'siyaj_demo_donor_profiles_v1';
const DEMO_SHOCK_HISTORY_KEY = 'siyaj_demo_shock_history_v1';

/**
 * Creates a strictly blank, fillable Donor Profile template.
 * NEVER fabricates real donor policies (e.g., USAID, ECHO, UN rules);
 * every unprovided requirement stays explicitly empty/null and is flagged during validation.
 */
export function createBlankDonorProfileTemplate(params: {
  id?: string;
  organizationId: string;
  name?: string;
  code?: string;
  currency?: CurrencyCode;
  actorUid?: string;
}): DonorProfile {
  const now = new Date().toISOString();
  const id =
    params.id ||
    `donor_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const defaultChecklist: DonorComplianceChecklistItem[] = [
    {
      id: 'chk_admin_cap',
      labelAr: 'التحقق من التزام نسبة المصاريف الإدارية بسقف المانح المحدد',
      labelEn: 'Verify administrative expense share complies with donor cap',
      required: true,
      category: 'budget',
    },
    {
      id: 'chk_letter_sections',
      labelAr: 'اكتمال الأقسام الـ 9 الإلزامية في خطاب التبرير دون أرقام مختلقة',
      labelEn: 'All 9 mandatory justification letter sections complete with verified figures',
      required: true,
      category: 'reporting',
    },
    {
      id: 'chk_budget_balance',
      labelAr: 'مطابقة إجمالي الميزانية المعدلة مع السقف المتاح أو الإفصاح الصريح عن العجز',
      labelEn: 'Revised budget reconciled against ceiling or deficit transparently disclosed',
      required: true,
      category: 'governance',
    },
  ];

  return {
    id,
    organizationId: params.organizationId,
    name: params.name?.trim() || 'قالب مانح مخصص (فارغ للتعبئة) | Custom Blank Donor Template',
    code: params.code?.trim() || '',
    isBlankTemplate: true,
    currency: params.currency || 'USD',
    adminBudgetCapPct: null,
    complianceRequirements: [],
    budgetRules: [],
    reportStructure: [
      'Project Overview / ملخص المشروع',
      'Crisis Impact / أثر الأزمة',
      'Revised Budget Ledger / جدول الميزانية المعدلة',
      'Governance & Sign-off / الحوكمة والاعتماد',
    ],
    requiredFields: [],
    justificationLetterTemplateAr: '',
    justificationLetterTemplateEn: '',
    wordLimitMin: null,
    wordLimitMax: null,
    requiredAttachments: [],
    preSubmissionChecklist: defaultChecklist,
    createdByUid: params.actorUid,
    updatedByUid: params.actorUid,
    createdAt: now,
    updatedAt: now,
  };
}

export function getDefaultFillableDonorTemplates(organizationId: string): DonorProfile[] {
  return [
    createBlankDonorProfileTemplate({
      id: 'donor_blank_custom',
      organizationId,
      name: 'قالب مانح عام قابل للتخصيص (فارغ) | Blank Custom Donor Template',
      code: 'CUSTOM-BLANK',
      currency: 'USD',
    }),
  ];
}

export function sanitizeDonorProfileInput(
  raw: Partial<DonorProfile>,
  organizationId: string,
  actorUid?: string
): DonorProfile {
  const base = createBlankDonorProfileTemplate({
    id: raw.id,
    organizationId,
    name: raw.name,
    code: raw.code,
    currency: raw.currency,
    actorUid,
  });

  const cleanList = (arr: unknown, maxItems = 30, maxLen = 240): string[] =>
    Array.isArray(arr)
      ? arr
          .map((item) => String(item || '').trim().slice(0, maxLen))
          .filter(Boolean)
          .slice(0, maxItems)
      : [];

  const capNum =
    raw.adminBudgetCapPct === null || raw.adminBudgetCapPct === undefined
      ? null
      : Number(raw.adminBudgetCapPct);
  const safeCap =
    capNum !== null && Number.isFinite(capNum) && capNum >= 0 && capNum <= 100
      ? Math.round(capNum * 10) / 10
      : null;

  const minW =
    raw.wordLimitMin === null || raw.wordLimitMin === undefined ? null : Number(raw.wordLimitMin);
  const maxW =
    raw.wordLimitMax === null || raw.wordLimitMax === undefined ? null : Number(raw.wordLimitMax);
  const safeMinW =
    minW !== null && Number.isFinite(minW) && minW >= 50 && minW <= 3000 ? Math.round(minW) : null;
  const safeMaxW =
    maxW !== null && Number.isFinite(maxW) && maxW >= 80 && maxW <= 5000 ? Math.round(maxW) : null;

  const checklist: DonorComplianceChecklistItem[] = Array.isArray(raw.preSubmissionChecklist)
    ? raw.preSubmissionChecklist
        .filter((c) => c && typeof c === 'object')
        .map((c, idx) => ({
          id: String(c.id || `chk_${idx + 1}`).slice(0, 64),
          labelAr: String(c.labelAr || c.labelEn || '').trim().slice(0, 220),
          labelEn: String(c.labelEn || c.labelAr || '').trim().slice(0, 220),
          required: Boolean(c.required),
          category:
            c.category === 'budget' ||
            c.category === 'reporting' ||
            c.category === 'governance' ||
            c.category === 'attachment'
              ? c.category
              : 'governance',
        }))
        .filter((c) => c.labelAr.length > 0 || c.labelEn.length > 0)
        .slice(0, 30)
    : base.preSubmissionChecklist;

  const complianceRequirements = cleanList(raw.complianceRequirements);
  const budgetRules = cleanList(raw.budgetRules);
  const reportStructure = cleanList(raw.reportStructure);
  const requiredFields = cleanList(raw.requiredFields);
  const requiredAttachments = cleanList(raw.requiredAttachments);

  const hasSubstantiveConfig =
    safeCap !== null ||
    complianceRequirements.length > 0 ||
    budgetRules.length > 0 ||
    requiredAttachments.length > 0 ||
    safeMaxW !== null;

  return {
    ...base,
    name: String(raw.name || base.name).trim().slice(0, 160),
    code: String(raw.code || '').trim().slice(0, 40),
    isBlankTemplate: raw.isBlankTemplate !== undefined ? Boolean(raw.isBlankTemplate) : !hasSubstantiveConfig,
    currency: raw.currency || base.currency,
    adminBudgetCapPct: safeCap,
    complianceRequirements,
    budgetRules,
    reportStructure: reportStructure.length > 0 ? reportStructure : base.reportStructure,
    requiredFields,
    justificationLetterTemplateAr: String(raw.justificationLetterTemplateAr || '').trim().slice(0, 4000),
    justificationLetterTemplateEn: String(raw.justificationLetterTemplateEn || '').trim().slice(0, 4000),
    wordLimitMin: safeMinW,
    wordLimitMax:
      safeMaxW !== null && safeMinW !== null && safeMaxW < safeMinW ? safeMinW + 100 : safeMaxW,
    requiredAttachments,
    preSubmissionChecklist: checklist.length > 0 ? checklist : base.preSubmissionChecklist,
    createdByUid: raw.createdByUid || actorUid,
    updatedByUid: actorUid || raw.updatedByUid,
    createdAt: raw.createdAt || base.createdAt,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Evaluates a project/budget/letter against a customizable DonorProfile.
 * Explicitly lists every unprovided requirement in the donor template instead of inventing rules.
 */
export function evaluateDonorCompliance(params: {
  donorProfile: DonorProfile;
  project: Project;
  budgetPlan?: BudgetRecoveryPlan | null;
  categories?: BudgetCategoryItem[];
  shockScenario?: CrisisShockScenarioResult | null;
  letterValidation?: JustificationLetterValidationResult | null;
  providedAttachments?: string[];
}): DonorComplianceEvaluation {
  const { donorProfile, project, budgetPlan, shockScenario, letterValidation } = params;
  const missingAr: string[] = [];
  const missingEn: string[] = [];
  const violationsAr: string[] = [];
  const violationsEn: string[] = [];

  // 1. Flag every unprovided requirement in the donor template transparently
  if (donorProfile.adminBudgetCapPct === null) {
    missingAr.push('لم يتم إدخال سقف المصاريف الإدارية (%) في قالب المانح بعد — لا يتم افتراض نسبة جاهزة.');
    missingEn.push('Donor administrative budget share cap (%) is not yet configured in this template — no default assumed.');
  }
  if (donorProfile.complianceRequirements.length === 0) {
    missingAr.push('لم تُضف متطلبات الامتثال التعاقدية الخاصة بهذا المانح بعد.');
    missingEn.push('No donor-specific compliance requirements have been entered yet.');
  }
  if (donorProfile.budgetRules.length === 0) {
    missingAr.push('لم تُحدد قواعد تعديل الميزانية الخاصة بالمانح بعد.');
    missingEn.push('No donor-specific budget reallocation rules have been entered yet.');
  }
  if (donorProfile.requiredAttachments.length === 0) {
    missingAr.push('لم تُحدد المرفقات الإلزامية المطلوبة من المانح بعد.');
    missingEn.push('No required donor submission attachments have been specified yet.');
  }
  if (donorProfile.wordLimitMin === null && donorProfile.wordLimitMax === null) {
    missingAr.push('لم يتم تحديد حد أدنى/أقصى لعدد كلمات خطاب التبرير في قالب المانح.');
    missingEn.push('No minimum/maximum word-count limit is configured for this donor template.');
  }

  // 2. Compute actual administrative share %
  let actualAdminSharePct: number | null = null;
  if (shockScenario?.adminCapCompliance) {
    actualAdminSharePct = shockScenario.adminCapCompliance.adminShareAfterPct;
  } else {
    const cats = params.categories || budgetPlan?.categories || [];
    const total = cats.reduce((s, c) => s + Math.max(0, c.revisedAmount), 0);
    const admin = cats
      .filter((c) => classifyCategoryPriority(c) === 'admin')
      .reduce((s, c) => s + Math.max(0, c.revisedAmount), 0);
    actualAdminSharePct = total > 0 ? Math.round((admin / total) * 1000) / 10 : null;
  }

  const adminCapChecked =
    donorProfile.adminBudgetCapPct !== null && actualAdminSharePct !== null;
  const adminCapPassed =
    !adminCapChecked ||
    (actualAdminSharePct as number) <= (donorProfile.adminBudgetCapPct as number) + 1e-6;

  if (adminCapChecked && !adminCapPassed) {
    violationsAr.push(
      `نسبة المصاريف الإدارية (${actualAdminSharePct}%) تتجاوز سقف المانح المحدد (${donorProfile.adminBudgetCapPct}%).`
    );
    violationsEn.push(
      `Administrative expense share (${actualAdminSharePct}%) exceeds the configured donor cap (${donorProfile.adminBudgetCapPct}%).`
    );
  }

  // 3. Currency check
  const currencyMatches = project.currency === donorProfile.currency;
  if (!currencyMatches) {
    violationsAr.push(
      `عملة المشروع (${project.currency}) تختلف عن عملة قالب المانح (${donorProfile.currency}).`
    );
    violationsEn.push(
      `Project currency (${project.currency}) differs from donor profile currency (${donorProfile.currency}).`
    );
  }

  // 4. Letter validation check
  if (letterValidation && !letterValidation.valid) {
    if (letterValidation.missingSectionIds.length > 0) {
      violationsAr.push(
        `خطاب التبرير يفتقد أقساماً إلزامية: ${letterValidation.missingSectionIds.join('، ')}.`
      );
      violationsEn.push(
        `Justification letter is missing mandatory sections: ${letterValidation.missingSectionIds.join(', ')}.`
      );
    }
    if (!letterValidation.withinWordBounds) {
      violationsAr.push(
        `طول خطاب التبرير (${letterValidation.wordCount} كلمة) خارج النطاق المحدد (${letterValidation.minWords}–${letterValidation.maxWords} كلمة).`
      );
      violationsEn.push(
        `Justification letter length (${letterValidation.wordCount} words) is outside configured bounds (${letterValidation.minWords}–${letterValidation.maxWords} words).`
      );
    }
    if (letterValidation.unverifiedNumbers.length > 0) {
      violationsAr.push(
        `أرقام غير موثقة في خطاب التبرير: ${letterValidation.unverifiedNumbers.join('، ')}.`
      );
      violationsEn.push(
        `Unverified numbers detected in justification letter: ${letterValidation.unverifiedNumbers.join(', ')}.`
      );
    }
  }

  // 5. Required attachments check
  const providedSet = new Set(
    (params.providedAttachments || []).map((a) => a.trim().toLowerCase())
  );
  const missingAttachments = donorProfile.requiredAttachments.filter(
    (req) => !providedSet.has(req.trim().toLowerCase())
  );
  if (donorProfile.requiredAttachments.length > 0 && missingAttachments.length > 0) {
    violationsAr.push(`مرفقات إلزامية غير مكتملة: ${missingAttachments.join('، ')}.`);
    violationsEn.push(`Required attachments not yet attached: ${missingAttachments.join(', ')}.`);
  }

  // 6. Evaluate pre-submission checklist
  const checklistStatus = donorProfile.preSubmissionChecklist.map((item) => {
    if (item.category === 'budget') {
      const ok = donorProfile.adminBudgetCapPct !== null ? adminCapPassed : false;
      return {
        id: item.id,
        labelAr: item.labelAr,
        labelEn: item.labelEn,
        required: item.required,
        satisfied: ok,
        reasonAr:
          donorProfile.adminBudgetCapPct === null
            ? 'يتطلب إدخال سقف المصاريف الإدارية في قالب المانح أولاً.'
            : ok
            ? `متوافق (${actualAdminSharePct ?? 0}% ≤ ${donorProfile.adminBudgetCapPct}%).`
            : `تجاوز السقف (${actualAdminSharePct}% > ${donorProfile.adminBudgetCapPct}%).`,
        reasonEn:
          donorProfile.adminBudgetCapPct === null
            ? 'Requires configuring donor admin budget cap (%) first.'
            : ok
            ? `Compliant (${actualAdminSharePct ?? 0}% <= ${donorProfile.adminBudgetCapPct}%).`
            : `Cap breached (${actualAdminSharePct}% > ${donorProfile.adminBudgetCapPct}%).`,
      };
    }
    if (item.category === 'reporting') {
      const ok = Boolean(letterValidation?.valid);
      return {
        id: item.id,
        labelAr: item.labelAr,
        labelEn: item.labelEn,
        required: item.required,
        satisfied: ok,
        reasonAr: ok
          ? 'تم التحقق من اكتمال الأقسام الـ 9 ونطاق الكلمات والأرقام الموثقة.'
          : 'يرجى مراجعة خطاب التبرير والتحقق من الأقسام الـ 9 ونطاق الكلمات.',
        reasonEn: ok
          ? 'All 9 sections, word bounds, and source figures validated.'
          : 'Review justification letter for all 9 sections and word bounds.',
      };
    }
    if (item.category === 'attachment') {
      const ok =
        donorProfile.requiredAttachments.length > 0 && missingAttachments.length === 0;
      return {
        id: item.id,
        labelAr: item.labelAr,
        labelEn: item.labelEn,
        required: item.required,
        satisfied: ok,
        reasonAr:
          donorProfile.requiredAttachments.length === 0
            ? 'لم تُعرّف المرفقات الإلزامية في القالب بعد.'
            : ok
            ? 'جميع المرفقات الإلزامية موثقة.'
            : `مرفقات ناقصة: ${missingAttachments.join('، ')}.`,
        reasonEn:
          donorProfile.requiredAttachments.length === 0
            ? 'No required attachments defined in template yet.'
            : ok
            ? 'All required attachments verified.'
            : `Missing attachments: ${missingAttachments.join(', ')}.`,
      };
    }
    const hasLedger = Boolean(budgetPlan || shockScenario);
    return {
      id: item.id,
      labelAr: item.labelAr,
      labelEn: item.labelEn,
      required: item.required,
      satisfied: hasLedger,
      reasonAr: hasLedger
        ? 'سجل الميزانية ومؤشر التوازن/العجز موثقان.'
        : 'يتطلب حفظ خطة الميزانية أو محاكاة الصدمة.',
      reasonEn: hasLedger
        ? 'Budget ledger and balance/deficit disclosure verified.'
        : 'Requires saved budget plan or shock simulation.',
    };
  });

  return {
    donorProfileId: donorProfile.id,
    donorName: donorProfile.name,
    compliant: violationsEn.length === 0 && missingEn.length === 0,
    adminCapChecked,
    adminCapPassed,
    actualAdminSharePct,
    donorAdminCapPct: donorProfile.adminBudgetCapPct,
    currencyMatches,
    missingTemplateRequirementsAr: missingAr,
    missingTemplateRequirementsEn: missingEn,
    violationsAr,
    violationsEn,
    checklistStatus,
  };
}

// ============================================================================
// Demo Local Storage Fallbacks (Zero Server / Billing Dependency)
// ============================================================================

export function loadDemoDonorProfiles(organizationId = 'demo_org'): DonorProfile[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return getDefaultFillableDonorTemplates(organizationId);
    }
    const raw = window.localStorage.getItem(DEMO_DONOR_PROFILES_KEY);
    if (!raw) return getDefaultFillableDonorTemplates(organizationId);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return getDefaultFillableDonorTemplates(organizationId);
    }
    return parsed as DonorProfile[];
  } catch {
    return getDefaultFillableDonorTemplates(organizationId);
  }
}

export function saveDemoDonorProfile(profile: DonorProfile): DonorProfile[] {
  const existing = loadDemoDonorProfiles(profile.organizationId);
  const idx = existing.findIndex((p) => p.id === profile.id);
  const next =
    idx >= 0
      ? existing.map((p, i) => (i === idx ? profile : p))
      : [profile, ...existing];
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DEMO_DONOR_PROFILES_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function deleteDemoDonorProfile(profileId: string, organizationId = 'demo_org'): DonorProfile[] {
  const existing = loadDemoDonorProfiles(organizationId);
  const next = existing.filter((p) => p.id !== profileId);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DEMO_DONOR_PROFILES_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore
  }
  return next;
}

export function loadDemoShockHistory(projectId?: string): ShockSimulationHistoryEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(DEMO_SHOCK_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list = parsed as ShockSimulationHistoryEntry[];
    return projectId ? list.filter((e) => e.projectId === projectId) : list;
  } catch {
    return [];
  }
}

export function appendDemoShockHistory(
  entry: ShockSimulationHistoryEntry
): ShockSimulationHistoryEntry[] {
  const existing = loadDemoShockHistory();
  const next = [entry, ...existing].slice(0, 50);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DEMO_SHOCK_HISTORY_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore
  }
  return next;
}
