import type {
  BudgetCategoryItem,
  BudgetRecoveryPlan,
  CrisisAssessment,
  DonorProfile,
  JustificationLetterConfig,
  JustificationLetterLengthPreset,
  JustificationLetterOutput,
  JustificationLetterSection,
  JustificationLetterSectionId,
  JustificationLetterValidationResult,
  Language,
  Project,
  RecoveryScenario,
} from '../types/index.ts';
import { classifyCategoryPriority, computeBudgetBalanceCheck } from './financialEngine.ts';

export const MANDATORY_LETTER_SECTIONS: ReadonlyArray<{
  id: JustificationLetterSectionId;
  order: number;
  headingAr: string;
  headingEn: string;
  matchPatternsAr: RegExp[];
  matchPatternsEn: RegExp[];
}> = [
  {
    id: 'subject',
    order: 1,
    headingAr: '1. الموضوع',
    headingEn: '1. Subject',
    matchPatternsAr: [/الموضوع/i],
    matchPatternsEn: [/\bsubject\b/i],
  },
  {
    id: 'salutation',
    order: 2,
    headingAr: '2. التحية',
    headingEn: '2. Salutation',
    matchPatternsAr: [/التحية|السادة|تحية طيبة/i],
    matchPatternsEn: [/\bsalutation\b|\bdear\b/i],
  },
  {
    id: 'project_background',
    order: 3,
    headingAr: '3. خلفية المشروع',
    headingEn: '3. Project Background',
    matchPatternsAr: [/خلفية المشروع/i],
    matchPatternsEn: [/project background/i],
  },
  {
    id: 'crisis',
    order: 4,
    headingAr: '4. الأزمة والتحديات التشغيلية',
    headingEn: '4. Crisis & Operational Disruption',
    matchPatternsAr: [/الأزمة/i],
    matchPatternsEn: [/\bcrisis\b/i],
  },
  {
    id: 'financial_impact',
    order: 5,
    headingAr: '5. الأثر المالي والميزانية المعدلة',
    headingEn: '5. Financial Impact & Revised Budget',
    matchPatternsAr: [/الأثر المالي/i],
    matchPatternsEn: [/financial impact/i],
  },
  {
    id: 'justification',
    order: 6,
    headingAr: '6. المبررات الفنية والإنسانية',
    headingEn: '6. Technical & Operational Justification',
    matchPatternsAr: [/المبررات/i],
    matchPatternsEn: [/\bjustification\b/i],
  },
  {
    id: 'governance',
    order: 7,
    headingAr: '7. إجراءات الحوكمة والرقابة',
    headingEn: '7. Governance & Control Measures',
    matchPatternsAr: [/إجراءات الحوكمة|الحوكمة/i],
    matchPatternsEn: [/\bgovernance\b/i],
  },
  {
    id: 'approval_request',
    order: 8,
    headingAr: '8. طلب الموافقة',
    headingEn: '8. Approval Request',
    matchPatternsAr: [/طلب الموافقة/i],
    matchPatternsEn: [/approval request/i],
  },
  {
    id: 'signature',
    order: 9,
    headingAr: '9. التوقيع',
    headingEn: '9. Signature',
    matchPatternsAr: [/التوقيع/i],
    matchPatternsEn: [/\bsignature\b/i],
  },
];

export const DEFAULT_LENGTH_BOUNDS: Record<
  Exclude<JustificationLetterLengthPreset, 'custom'>,
  { minWords: number; maxWords: number }
> = {
  concise: { minWords: 120, maxWords: 260 },
  standard: { minWords: 200, maxWords: 450 },
  detailed: { minWords: 300, maxWords: 700 },
};

export function resolveLetterWordBounds(
  preset: JustificationLetterLengthPreset,
  donorProfile?: DonorProfile | null,
  customMin?: number,
  customMax?: number
): { minWords: number; maxWords: number } {
  const base =
    preset === 'custom'
      ? {
          minWords: Math.max(80, Math.round(customMin || 180)),
          maxWords: Math.max(150, Math.round(customMax || 450)),
        }
      : DEFAULT_LENGTH_BOUNDS[preset];

  const minWords =
    donorProfile?.wordLimitMin !== null && donorProfile?.wordLimitMin !== undefined
      ? donorProfile.wordLimitMin
      : base.minWords;
  const maxWords =
    donorProfile?.wordLimitMax !== null && donorProfile?.wordLimitMax !== undefined
      ? donorProfile.wordLimitMax
      : base.maxWords;

  return {
    minWords: Math.min(minWords, maxWords),
    maxWords: Math.max(minWords + 20, maxWords),
  };
}

export function countLetterWords(text: string): number {
  const cleaned = String(text || '')
    .replace(/[^\p{L}\p{N}%+.,\-/]+/gu, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function formatNum(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function normalizeNumberToken(token: string): string {
  return token.replace(/,/g, '').replace(/\.0+$/, '');
}

/**
 * Extracts significant numerical tokens (amounts, percentages, days) while ignoring
 * section numbers (1..9), calendar years (2020..2035), and date day/month digits.
 */
export function extractNumericTokens(text: string): string[] {
  const matches = String(text || '').match(/\b\d[\d,]*(?:\.\d+)?\b/g) || [];
  const out: string[] = [];
  for (const raw of matches) {
    const norm = normalizeNumberToken(raw);
    const val = Number(norm);
    if (!Number.isFinite(val)) continue;
    // Ignore 1..9 section markers and calendar years (e.g. 2025, 2026)
    if (val >= 0 && val <= 9 && !raw.includes('.')) continue;
    if (val >= 2020 && val <= 2039 && Number.isInteger(val)) continue;
    out.push(norm);
  }
  return Array.from(new Set(out));
}

export interface UnifiedLetterSourceParams {
  project: Project;
  crisis?: CrisisAssessment | null;
  adoptedScenario?: RecoveryScenario | null;
  budgetPlan?: BudgetRecoveryPlan | null;
  categories?: BudgetCategoryItem[];
  organizationName: string;
  directorName: string;
  directorTitle: string;
  dateFormatted: string;
  config: JustificationLetterConfig;
}

export function buildAllowedSourceNumbers(params: UnifiedLetterSourceParams): string[] {
  const cats = params.categories || params.budgetPlan?.categories || [];
  const totalOriginal =
    cats.reduce((s, c) => s + Math.round(c.originalAmount), 0) ||
    Math.round(params.project.originalBudget);
  const totalRevised =
    cats.reduce((s, c) => s + Math.round(c.revisedAmount), 0) || totalOriginal;
  const ceiling = Math.round(params.budgetPlan?.availableBudget ?? params.project.originalBudget);
  const balance = computeBudgetBalanceCheck(totalRevised, ceiling);
  const adminRevised = cats
    .filter((c) => classifyCategoryPriority(c) === 'admin')
    .reduce((s, c) => s + Math.round(c.revisedAmount), 0);
  const adminSharePct =
    totalRevised > 0 ? Math.round((adminRevised / totalRevised) * 1000) / 10 : 0;

  const nums = new Set<string>();
  const addNum = (v?: number | null) => {
    if (v === undefined || v === null || !Number.isFinite(v)) return;
    nums.add(normalizeNumberToken(String(v)));
    nums.add(normalizeNumberToken(String(Math.round(v))));
    nums.add(normalizeNumberToken(String(Math.abs(Math.round(v)))));
  };

  addNum(params.project.originalBudget);
  addNum(params.project.progress);
  addNum(params.project.targetBeneficiaries);
  addNum(params.project.maxAdminBudgetSharePct);
  addNum(totalOriginal);
  addNum(totalRevised);
  addNum(ceiling);
  addNum(totalRevised - totalOriginal);
  addNum(balance.uncoveredDeficit);
  addNum(balance.surplusAmount);
  addNum(adminRevised);
  addNum(adminSharePct);
  if (params.crisis) {
    addNum(params.crisis.costImpact);
    addNum(params.crisis.scheduleDelayDays);
  }
  if (params.config.donorProfile) {
    addNum(params.config.donorProfile.adminBudgetCapPct);
    addNum(params.config.donorProfile.wordLimitMin);
    addNum(params.config.donorProfile.wordLimitMax);
  }
  for (const cat of cats) {
    addNum(cat.originalAmount);
    addNum(cat.revisedAmount);
    addNum(cat.revisedAmount - cat.originalAmount);
  }

  // Also allow numbers that explicitly appear inside user-supplied project/crisis text
  for (const t of [
    params.project.name,
    params.project.description,
    params.crisis?.title || '',
    params.crisis?.description || '',
    params.adoptedScenario?.summary || '',
    params.config.donorProfile?.justificationLetterTemplateAr || '',
    params.config.donorProfile?.justificationLetterTemplateEn || '',
  ]) {
    for (const tok of extractNumericTokens(t)) {
      nums.add(tok);
    }
  }

  return Array.from(nums);
}

export function validateJustificationLetter(params: {
  text: string;
  language: Language;
  minWords: number;
  maxWords: number;
  allowedSourceNumbers: string[];
  donorProfile?: DonorProfile | null;
}): JustificationLetterValidationResult {
  const { text, language, minWords, maxWords, donorProfile } = params;
  const wordCount = countLetterWords(text);
  const withinWordBounds = wordCount >= minWords && wordCount <= maxWords;

  const missingSectionIds: JustificationLetterSectionId[] = [];
  for (const sec of MANDATORY_LETTER_SECTIONS) {
    const patterns = language === 'ar' ? sec.matchPatternsAr : sec.matchPatternsEn;
    const matched = patterns.some((re) => re.test(text));
    if (!matched) {
      missingSectionIds.push(sec.id);
    }
  }

  const allowedSet = new Set(params.allowedSourceNumbers.map(normalizeNumberToken));
  // Always permit word bounds & 100% reference if cited
  allowedSet.add('100');
  const foundTokens = extractNumericTokens(text);
  const unverifiedNumbers = foundTokens.filter((tok) => !allowedSet.has(tok));

  const warningsAr: string[] = [];
  const warningsEn: string[] = [];

  if (missingSectionIds.length > 0) {
    warningsAr.push(`أقسام إلزامية مفقودة: ${missingSectionIds.join('، ')}.`);
    warningsEn.push(`Missing mandatory sections: ${missingSectionIds.join(', ')}.`);
  }
  if (!withinWordBounds) {
    warningsAr.push(
      `عدد الكلمات (${wordCount}) خارج النطاق المحدد (${minWords}–${maxWords} كلمة).`
    );
    warningsEn.push(
      `Word count (${wordCount}) is outside the configured range (${minWords}–${maxWords} words).`
    );
  }
  if (unverifiedNumbers.length > 0) {
    warningsAr.push(
      `تم رصد أرقام غير مطابقة للبيانات المصدرية: ${unverifiedNumbers.join('، ')}.`
    );
    warningsEn.push(
      `Unverified numeric figures detected outside source data: ${unverifiedNumbers.join(', ')}.`
    );
  }
  if (donorProfile && donorProfile.adminBudgetCapPct === null) {
    warningsAr.push('ملاحظة قالب المانح: سقف المصاريف الإدارية غير محدد في القالب المختار.');
    warningsEn.push('Donor template notice: administrative budget cap (%) is not yet configured.');
  }

  const valid =
    missingSectionIds.length === 0 && withinWordBounds && unverifiedNumbers.length === 0;

  return {
    valid,
    wordCount,
    minWords,
    maxWords,
    withinWordBounds,
    missingSectionIds,
    unverifiedNumbers,
    warningsAr,
    warningsEn,
  };
}

/**
 * Generates a unified, deterministic 9-section bilingual (Arabic / English) justification letter
 * grounded strictly in verified project, crisis, budget, and donor-profile records.
 * Zero invented figures or commitments.
 */
export function generateUnifiedJustificationLetter(
  params: UnifiedLetterSourceParams
): JustificationLetterOutput {
  const {
    project,
    crisis,
    adoptedScenario,
    budgetPlan,
    organizationName,
    directorName,
    directorTitle,
    dateFormatted,
    config,
  } = params;

  const lang = config.language;
  const isAr = lang === 'ar';
  const donor = config.donorProfile || null;
  const cats = params.categories || budgetPlan?.categories || [];
  const totalOriginal =
    cats.reduce((s, c) => s + Math.round(c.originalAmount), 0) ||
    Math.round(project.originalBudget);
  const totalRevised =
    cats.reduce((s, c) => s + Math.round(c.revisedAmount), 0) || totalOriginal;
  const ceiling = Math.round(budgetPlan?.availableBudget ?? project.originalBudget);
  const balance = computeBudgetBalanceCheck(totalRevised, ceiling);
  const adminRevised = cats
    .filter((c) => classifyCategoryPriority(c) === 'admin')
    .reduce((s, c) => s + Math.round(c.revisedAmount), 0);
  const adminSharePct =
    totalRevised > 0 ? Math.round((adminRevised / totalRevised) * 1000) / 10 : 0;

  const { minWords, maxWords } = resolveLetterWordBounds(
    config.lengthPreset,
    donor,
    config.minWords,
    config.maxWords
  );

  const cur = project.currency;
  const projName = isAr ? project.nameAr || project.name : project.nameEn || project.name;
  const subjectText =
    config.customSubject?.trim() ||
    (isAr
      ? `طلب مراجعة واعتماد إعادة توجيه الميزانية وخطة التعافي — ${projName}`
      : `Formal Request for Budget Realignment & Recovery Plan Approval — ${projName}`);

  const recipientLabel =
    config.recipient.trim() ||
    donor?.name ||
    (isAr ? 'إدارة المنح والتمويل / الجهة المانحة' : 'Grants & Donor Relations Directorate');

  const isDetailed = config.lengthPreset === 'detailed' || minWords >= 280;
  const isConcise = config.lengthPreset === 'concise' || maxWords <= 240;

  const donorRefLineAr = donor
    ? `وفقاً لإطار قالب المانح المختار (${donor.name}${
        donor.adminBudgetCapPct !== null
          ? ` — سقف المصاريف الإدارية المعتمد ${donor.adminBudgetCapPct}%`
          : ' — سقف المصاريف الإدارية بانتظار التحديد في القالب'
      }).`
    : '';
  const donorRefLineEn = donor
    ? `Prepared in alignment with the selected donor profile (${donor.name}${
        donor.adminBudgetCapPct !== null
          ? ` — configured administrative cap ${donor.adminBudgetCapPct}%`
          : ' — donor administrative cap pending configuration'
      }).`
    : '';

  const donorTemplateNote = isAr
    ? donor?.justificationLetterTemplateAr?.trim() || ''
    : donor?.justificationLetterTemplateEn?.trim() || '';

  const buildSections = (density: 'concise' | 'standard' | 'detailed'): JustificationLetterSection[] => {
    if (isAr) {
      const deficitSentence =
        balance.uncoveredDeficit > 0
          ? `يبقى عجز مالي غير مغطى بمقدار ${formatNum(balance.uncoveredDeficit)} ${cur} تم الإفصاح عنه بشفافية دون تقليص وهمي.`
          : `تتوافق الميزانية المعدلة بالكامل مع السقف المتاح (${formatNum(ceiling)} ${cur}) دون تجاوز مالي.`;

      const detailedBgExtra =
        density === 'detailed'
          ? ` وتُدار جميع الأنشطة التشغيلية ضمن خطة عمل موثقة تركز على حماية المخرجات الأساسية للفئات المستهدفة وضمان استمرارية التنفيذ الميداني بكفاءة.`
          : '';
      const detailedGovExtra =
        density === 'detailed'
          ? ` كما يلتزم الفريق بتقديم تقارير متابعة دورية وسجل تدقيق مالي كامل لكافة التعديلات قبل صرف أي مخصصات جديدة، مع حفظ سجل خط الأساس الأصلي دون تعديل تلقائي.`
          : '';

      return [
        {
          id: 'subject',
          headingAr: '1. الموضوع',
          headingEn: '1. Subject',
          body: `${subjectText} (${dateFormatted})`,
        },
        {
          id: 'salutation',
          headingAr: '2. التحية',
          headingEn: '2. Salutation',
          body: `السادة / ${recipientLabel} المحترمون، تحية طيبة وبعد،`,
        },
        {
          id: 'project_background',
          headingAr: '3. خلفية المشروع',
          headingEn: '3. Project Background',
          body: `تنفذ ${organizationName} مشروع «${projName}» بميزانية أصلية معتمدة قدرها ${formatNum(totalOriginal)} ${cur} ونسبة إنجاز حالية ${project.progress}%${
            project.targetBeneficiaries
              ? ` لخدمة ${formatNum(project.targetBeneficiaries)} مستفيد.`
              : '.'
          }${density === 'concise' ? '' : ` ${project.description}`}${detailedBgExtra}`,
        },
        {
          id: 'crisis',
          headingAr: '4. الأزمة والتحديات التشغيلية',
          headingEn: '4. Crisis & Operational Disruption',
          body: crisis
            ? `واجه المشروع أزمة تشغيلية موثقة بعنوان «${crisis.titleAr || crisis.title}» بأثر مالي مقدّر بمبلغ ${formatNum(crisis.costImpact)} ${cur} وتأخير زمني قدره ${crisis.scheduleDelayDays} يوماً.${
                density === 'concise' ? '' : ` ${crisis.descriptionAr || crisis.description}`
              }`
            : `يشهد المشروع ضغوطاً تشغيلية وسعرية تتطلب إجراء مواءمة وقائية محكومة لحماية جدول التنفيذ والأثر الميداني.`,
        },
        {
          id: 'financial_impact',
          headingAr: '5. الأثر المالي والميزانية المعدلة',
          headingEn: '5. Financial Impact & Revised Budget',
          body: `بلغ إجمالي الميزانية الأصلية ${formatNum(totalOriginal)} ${cur} مقابل سقف مالي متاح ${formatNum(ceiling)} ${cur}، وتمت إعادة التوزيع لتصل الميزانية المعدلة إلى ${formatNum(totalRevised)} ${cur} بنسبة مصاريف إدارية ${adminSharePct}% (${formatNum(adminRevised)} ${cur}). ${deficitSentence}`,
        },
        {
          id: 'justification',
          headingAr: '6. المبررات الفنية والإنسانية',
          headingEn: '6. Technical & Operational Justification',
          body: `${
            adoptedScenario
              ? `يستند التعديل المقترح إلى اعتماد «${adoptedScenario.title}» (${adoptedScenario.summary})`
              : 'يركز التعديل المقترح على حماية البنود الحرجة وترشيد البنود المرنة والإدارية ضمن حدود محكومة'
          } لضمان استمرارية الخدمات الأساسية للمستفيدين وتقليص مخاطر توقف المشروع.${
            donorRefLineAr ? ` ${donorRefLineAr}` : ''
          }${donorTemplateNote ? ` ${donorTemplateNote}` : ''}`,
        },
        {
          id: 'governance',
          headingAr: '7. إجراءات الحوكمة والرقابة',
          headingEn: '7. Governance & Control Measures',
          body: `خضعت جميع أرقام الميزانية المعدلة للتحقق الحسابي الآلي، مع الحفاظ على سجل خط الأساس، وفصل صلاحيات المراجعة والاعتماد البشري، وتوثيق المبررات والمستندات الداعمة ضمن سجل التدقيق المؤسسي.${detailedGovExtra}`,
        },
        {
          id: 'approval_request',
          headingAr: '8. طلب الموافقة',
          headingEn: '8. Approval Request',
          body: `نرجو التكرم بمراجعة المرفقات المالية والفنية ومنح موافقتكم الرسمية على خطة إعادة توزيع الميزانية المعدلة (${formatNum(totalRevised)} ${cur})${
            crisis ? ` والتعديل الزمني المرتبط (${crisis.scheduleDelayDays} يوماً)` : ''
          } لتمكين الفريق من استكمال التنفيذ دون انقطاع.`,
        },
        {
          id: 'signature',
          headingAr: '9. التوقيع',
          headingEn: '9. Signature',
          body: `وتفضلوا بقبول فائق الاحترام والتقدير،\n${directorName} — ${directorTitle}\n${organizationName}`,
        },
      ];
    }

    const deficitSentenceEn =
      balance.uncoveredDeficit > 0
        ? `An honest uncovered deficit of ${formatNum(balance.uncoveredDeficit)} ${cur} remains transparently disclosed without artificial balancing.`
        : `The revised total remains reconciled within the approved ceiling of ${formatNum(ceiling)} ${cur}.`;

    const detailedBgExtraEn =
      density === 'detailed'
        ? ` All operational workstreams remain anchored to documented deliverables designed to protect core beneficiary outcomes and preserve field continuity.`
        : '';
    const detailedGovExtraEn =
      density === 'detailed'
        ? ` In addition, the project team commits to periodic financial variance reporting, audit trail preservation, and strict separation between baseline records and approved amendments.`
        : '';

    return [
      {
        id: 'subject',
        headingAr: '1. الموضوع',
        headingEn: '1. Subject',
        body: `${subjectText} (${dateFormatted})`,
      },
      {
        id: 'salutation',
        headingAr: '2. التحية',
        headingEn: '2. Salutation',
        body: `Dear ${recipientLabel},`,
      },
      {
        id: 'project_background',
        headingAr: '3. خلفية المشروع',
        headingEn: '3. Project Background',
        body: `${organizationName} is implementing "${projName}" under an approved original budget of ${formatNum(totalOriginal)} ${cur}, currently at ${project.progress}% progress${
          project.targetBeneficiaries
            ? ` serving ${formatNum(project.targetBeneficiaries)} target beneficiaries.`
            : '.'
        }${density === 'concise' ? '' : ` ${project.description}`}${detailedBgExtraEn}`,
      },
      {
        id: 'crisis',
        headingAr: '4. الأزمة والتحديات التشغيلية',
        headingEn: '4. Crisis & Operational Disruption',
        body: crisis
          ? `The project has experienced a documented operational disruption ("${crisis.titleEn || crisis.title}") creating an estimated cost impact of ${formatNum(crisis.costImpact)} ${cur} and a schedule delay of ${crisis.scheduleDelayDays} days.${
              density === 'concise' ? '' : ` ${crisis.descriptionEn || crisis.description}`
            }`
          : `The project faces market and operational pressures requiring proactive, controlled budget realignment to safeguard delivery schedules and beneficiary outcomes.`,
      },
      {
        id: 'financial_impact',
        headingAr: '5. الأثر المالي والميزانية المعدلة',
        headingEn: '5. Financial Impact & Revised Budget',
        body: `Against the original budget of ${formatNum(totalOriginal)} ${cur} and an available ceiling of ${formatNum(ceiling)} ${cur}, the revised budget totals ${formatNum(totalRevised)} ${cur}, with administrative expenses standing at ${adminSharePct}% (${formatNum(adminRevised)} ${cur}). ${deficitSentenceEn}`,
      },
      {
        id: 'justification',
        headingAr: '6. المبررات الفنية والإنسانية',
        headingEn: '6. Technical & Operational Justification',
        body: `${
          adoptedScenario
            ? `This realignment is grounded in the adopted recovery option "${adoptedScenario.title}" (${adoptedScenario.summary})`
            : 'This realignment shields critical beneficiary deliverables while applying bounded efficiencies to flexible and administrative lines'
        }, ensuring uninterrupted service delivery and minimizing suspension risk.${
          donorRefLineEn ? ` ${donorRefLineEn}` : ''
        }${donorTemplateNote ? ` ${donorTemplateNote}` : ''}`,
      },
      {
        id: 'governance',
        headingAr: '7. إجراءات الحوكمة والرقابة',
        headingEn: '7. Governance & Control Measures',
        body: `All revised figures have passed deterministic arithmetic verification, original baseline records remain immutable, and mandatory human review and approval controls are logged in the institutional audit trail.${detailedGovExtraEn}`,
      },
      {
        id: 'approval_request',
        headingAr: '8. طلب الموافقة',
        headingEn: '8. Approval Request',
        body: `We respectfully request your formal review and approval of the revised budget allocation (${formatNum(totalRevised)} ${cur})${
          crisis ? ` and associated schedule adjustment (${crisis.scheduleDelayDays} days)` : ''
        } so implementation may proceed without disruption.`,
      },
      {
        id: 'signature',
        headingAr: '9. التوقيع',
        headingEn: '9. Signature',
        body: `Respectfully submitted,\n${directorName} — ${directorTitle}\n${organizationName}`,
      },
    ];
  };

  const renderSections = (secs: JustificationLetterSection[]): string =>
    secs
      .map((s) => `${isAr ? s.headingAr : s.headingEn}\n${s.body}`)
      .join('\n\n');

  let chosenDensity: 'concise' | 'standard' | 'detailed' = isConcise
    ? 'concise'
    : isDetailed
    ? 'detailed'
    : 'standard';

  let sections = buildSections(chosenDensity);
  let fullText = renderSections(sections);
  let wc = countLetterWords(fullText);

  // Auto-adapt density once if user custom bounds prefer tighter or fuller text
  if (wc > maxWords && chosenDensity !== 'concise') {
    chosenDensity = 'concise';
    sections = buildSections('concise');
    fullText = renderSections(sections);
    wc = countLetterWords(fullText);
  } else if (wc < minWords && chosenDensity !== 'detailed') {
    chosenDensity = 'detailed';
    sections = buildSections('detailed');
    fullText = renderSections(sections);
    wc = countLetterWords(fullText);
  }

  const allowedSourceNumbers = buildAllowedSourceNumbers(params);
  const validation = validateJustificationLetter({
    text: fullText,
    language: lang,
    minWords,
    maxWords,
    allowedSourceNumbers,
    donorProfile: donor,
  });

  return {
    language: lang,
    sections,
    fullText,
    validation,
    donorProfileId: donor?.id,
    donorProfileName: donor?.name,
    allowedSourceNumbers,
  };
}
