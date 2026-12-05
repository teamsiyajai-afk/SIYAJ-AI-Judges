import type {
  CurrencyCode,
  ExpensePriorityClass,
  FieldMappingRule,
  IntegrationProvider,
  Project,
  ProjectActivity,
} from '../src/types/index.ts';

export interface ExternalTaskRecord {
  externalId: string;
  provider: IntegrationProvider;
  title: string;
  description?: string;
  statusRaw?: string;
  completed?: boolean;
  assignee?: string;
  priorityRaw?: string;
  startDate?: string;
  dueDate?: string;
  section?: string;
  projectName?: string;
  externalUrl?: string;
  updatedAt: string;
  tags?: string[];
  customFields?: Record<string, string | number | boolean | null | undefined>;
}

export function getDefaultFieldMappings(): FieldMappingRule[] {
  return [
    {
      siyajField: 'task_name',
      labelEn: 'Task Name',
      labelAr: 'اسم المهمة',
      trelloField: 'card.name',
      asanaField: 'task.name',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'description',
      labelEn: 'Description & Notes',
      labelAr: 'الوصف والملاحظات',
      trelloField: 'card.desc',
      asanaField: 'task.notes',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'status',
      labelEn: 'Task Status',
      labelAr: 'الحالة التنفيذية',
      trelloField: 'list.name',
      asanaField: 'task.completed / section.name',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'assignee',
      labelEn: 'Assignee',
      labelAr: 'المسؤول عن التنفيذ',
      trelloField: 'card.members[0]',
      asanaField: 'task.assignee',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'priority',
      labelEn: 'Operational Priority',
      labelAr: 'الأولوية التشغيلية',
      trelloField: 'card.labels / customField(priority)',
      asanaField: 'custom_field(Priority)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'priority_class',
      labelEn: 'Budget Priority Class (Critical / Flexible / Admin)',
      labelAr: 'تصنيف البند المالي (حرج / مرن / إداري)',
      trelloField: 'customField(siyaj_priority_class)',
      asanaField: 'custom_field(SIYAJ Priority Class)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'start_date',
      labelEn: 'Start Date',
      labelAr: 'تاريخ البداية',
      trelloField: 'card.start',
      asanaField: 'task.start_on',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'due_date',
      labelEn: 'Due Date',
      labelAr: 'تاريخ الاستحقاق',
      trelloField: 'card.due',
      asanaField: 'task.due_on',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'section',
      labelEn: 'Section / List',
      labelAr: 'القسم / القائمة',
      trelloField: 'list.name',
      asanaField: 'memberships[0].section.name',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'project',
      labelEn: 'Project',
      labelAr: 'المشروع',
      trelloField: 'board.name',
      asanaField: 'projects[0].name',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'external_id',
      labelEn: 'External Task ID',
      labelAr: 'المعرّف الخارجي للمهمة',
      trelloField: 'card.id',
      asanaField: 'task.gid',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'task_url',
      labelEn: 'External Task URL',
      labelAr: 'رابط المهمة الخارجي',
      trelloField: 'card.shortUrl',
      asanaField: 'task.permalink_url',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'budget_cost',
      labelEn: 'Allocated Cost / Budget Line',
      labelAr: 'التكلفة المخصصة للمهمة',
      trelloField: 'customField(siyaj_budget_cost)',
      asanaField: 'custom_field(SIYAJ Budget Cost)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'currency',
      labelEn: 'Currency',
      labelAr: 'العملة',
      trelloField: 'customField(siyaj_currency)',
      asanaField: 'custom_field(SIYAJ Currency)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'duration_days',
      labelEn: 'Duration (Days)',
      labelAr: 'المدة الزمنية (أيام)',
      trelloField: 'start -> due diff',
      asanaField: 'start_on -> due_on diff',
      usesCustomField: false,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'inflation_pct',
      labelEn: 'Inflation Sensitivity %',
      labelAr: 'نسبة التضخم التقديرية %',
      trelloField: 'customField(siyaj_inflation_pct)',
      asanaField: 'custom_field(SIYAJ Inflation %)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
    {
      siyajField: 'funding_status',
      labelEn: 'Funding Status',
      labelAr: 'حالة التمويل',
      trelloField: 'customField(siyaj_funding_status)',
      asanaField: 'custom_field(SIYAJ Funding Status)',
      usesCustomField: true,
      enabled: true,
      preserveNonEmptyExternal: true,
    },
  ];
}

export function normalizeExternalStatus(
  rawStatus?: string,
  completed?: boolean
): ProjectActivity['status'] {
  if (completed === true) return 'completed';
  const s = (rawStatus || '').toLowerCase();
  if (s.includes('done') || s.includes('complete') || s.includes('مكتمل') || s.includes('منجز')) {
    return 'completed';
  }
  if (s.includes('delay') || s.includes('block') || s.includes('risk') || s.includes('متأخر') || s.includes('معلق')) {
    return 'delayed';
  }
  if (s.includes('doing') || s.includes('progress') || s.includes('active') || s.includes('قيد')) {
    return 'in_progress';
  }
  return 'pending';
}

export function normalizePriorityClass(raw?: string | null): ExpensePriorityClass | undefined {
  if (!raw) return undefined;
  const v = String(raw).toLowerCase();
  if (v.includes('critical') || v.includes('حرج')) return 'critical';
  if (v.includes('admin') || v.includes('إداري') || v.includes('overhead')) return 'admin';
  if (v.includes('flexible') || v.includes('مرن')) return 'flexible';
  return undefined;
}

export function normalizeFundingStatus(
  raw?: string | null
): ProjectActivity['fundingStatus'] | undefined {
  if (!raw) return undefined;
  const v = String(raw).toLowerCase();
  if (v.includes('defer') || v.includes('مؤجل')) return 'deferred';
  if (v.includes('unfund') || v.includes('غير ممول')) return 'unfunded';
  if (v.includes('risk') || v.includes('خطر')) return 'at_risk';
  if (v.includes('fund') || v.includes('ممول')) return 'funded';
  return undefined;
}

export function normalizeOperationalPriority(
  raw?: string | null
): ProjectActivity['priority'] | undefined {
  if (!raw) return undefined;
  const v = String(raw).toLowerCase();
  if (v.includes('critical') || v.includes('urgent') || v.includes('حرج') || v.includes('عاجل')) {
    return 'critical';
  }
  if (v.includes('high') || v.includes('عالية') || v.includes('مرتفع') || v.includes('p1')) {
    return 'high';
  }
  if (v.includes('low') || v.includes('منخفض') || v.includes('p3')) {
    return 'low';
  }
  if (v.includes('medium') || v.includes('normal') || v.includes('متوسط') || v.includes('p2')) {
    return 'medium';
  }
  return undefined;
}

export function computeDurationDays(startDate?: string, dueDate?: string): number | undefined {
  if (!startDate || !dueDate) return undefined;
  const startMs = Date.parse(startDate.slice(0, 10));
  const dueMs = Date.parse(dueDate.slice(0, 10));
  if (Number.isNaN(startMs) || Number.isNaN(dueMs) || dueMs < startMs) {
    return undefined;
  }
  return Math.max(1, Math.round((dueMs - startMs) / (1000 * 60 * 60 * 24)));
}

function stripUndefinedFields<T extends object>(obj: T): T {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      clean[k] = v;
    }
  }
  return clean as T;
}

/**
 * Converts an external Trello/Asana task into a SIYAJ AI ProjectActivity while:
 * 1. Never fabricating cost, duration, or inflation values from task titles.
 * 2. Protecting user-entered SIYAJ financial fields (`allocatedBudget`, `priorityClass`,
 *    `currency`, `inflationPct`, `fundingStatus`) on re-import so external updates never overwrite them.
 * 3. Stripping `undefined` keys for safe Firestore array persistence.
 */
export function mapExternalTaskToSiyajActivity(
  external: ExternalTaskRecord,
  existingActivity: ProjectActivity | undefined,
  projectCurrency: CurrencyCode,
  mappings: FieldMappingRule[]
): ProjectActivity {
  const isEnabled = (key: FieldMappingRule['siyajField']) => {
    const rule = mappings.find((m) => m.siyajField === key);
    return rule ? rule.enabled : true;
  };

  const cf = external.customFields || {};
  const rawBudget = cf['budget_cost'] ?? cf['siyaj_budget_cost'] ?? cf['SIYAJ Budget Cost'];
  const parsedBudget =
    rawBudget !== undefined && rawBudget !== null && Number.isFinite(Number(rawBudget))
      ? Math.max(0, Number(rawBudget))
      : undefined;

  const rawInf = cf['inflation_pct'] ?? cf['siyaj_inflation_pct'] ?? cf['SIYAJ Inflation %'];
  const parsedInf =
    rawInf !== undefined && rawInf !== null && Number.isFinite(Number(rawInf))
      ? Math.max(0, Math.min(200, Number(rawInf)))
      : undefined;

  const mappedStatus = isEnabled('status')
    ? normalizeExternalStatus(external.statusRaw || external.section, external.completed)
    : existingActivity?.status || 'pending';

  const externalPriorityClass = isEnabled('priority_class')
    ? normalizePriorityClass(
        String(cf['priority_class'] ?? cf['siyaj_priority_class'] ?? cf['SIYAJ Priority Class'] ?? '')
      )
    : undefined;

  const externalFunding = isEnabled('funding_status')
    ? normalizeFundingStatus(
        String(cf['funding_status'] ?? cf['siyaj_funding_status'] ?? cf['SIYAJ Funding Status'] ?? '')
      )
    : undefined;

  const rawCurrency = String(
    cf['currency'] ?? cf['siyaj_currency'] ?? cf['SIYAJ Currency'] ?? ''
  ).toUpperCase();
  const validCurrencies = new Set(['USD', 'EUR', 'JOD', 'SAR', 'AED', 'EGP', 'LBP', 'TRY', 'YER']);
  const externalCurrency =
    isEnabled('currency') && validCurrencies.has(rawCurrency)
      ? (rawCurrency as CurrencyCode)
      : undefined;

  const mappedPriority = isEnabled('priority')
    ? normalizeOperationalPriority(external.priorityRaw || String(cf['priority'] ?? cf['Priority'] ?? ''))
    : undefined;

  const nextStartDate =
    isEnabled('start_date') && external.startDate
      ? external.startDate
      : existingActivity?.startDate;
  const nextDueDate =
    isEnabled('due_date') && external.dueDate ? external.dueDate : existingActivity?.dueDate;
  const computedDuration = isEnabled('duration_days')
    ? computeDurationDays(nextStartDate, nextDueDate)
    : undefined;

  // Protected local SIYAJ financial fields: keep existing local values when present
  const protectedBudget =
    existingActivity !== undefined
      ? existingActivity.allocatedBudget
      : isEnabled('budget_cost') && parsedBudget !== undefined
      ? parsedBudget
      : 0;
  const protectedPriorityClass =
    existingActivity?.priorityClass !== undefined
      ? existingActivity.priorityClass
      : externalPriorityClass;
  const protectedCurrency =
    existingActivity?.currency !== undefined
      ? existingActivity.currency
      : externalCurrency || projectCurrency;
  const protectedInflation =
    existingActivity?.inflationPct !== undefined
      ? existingActivity.inflationPct
      : isEnabled('inflation_pct')
      ? parsedInf
      : undefined;
  const protectedFundingStatus =
    existingActivity?.fundingStatus !== undefined
      ? existingActivity.fundingStatus
      : externalFunding;

  return stripUndefinedFields<ProjectActivity>({
    id:
      existingActivity?.id ||
      `act_${external.provider}_${external.externalId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`,
    title:
      isEnabled('task_name') && external.title.trim()
        ? external.title.trim()
        : existingActivity?.title || 'Untitled Task',
    description:
      isEnabled('description') && external.description?.trim()
        ? external.description.trim()
        : existingActivity?.description,
    allocatedBudget: protectedBudget,
    progress: mappedStatus === 'completed' ? 100 : existingActivity?.progress ?? 0,
    status: mappedStatus,
    assignee:
      isEnabled('assignee') && external.assignee?.trim()
        ? external.assignee.trim()
        : existingActivity?.assignee,
    priority: mappedPriority || existingActivity?.priority || 'medium',
    priorityClass: protectedPriorityClass,
    startDate: nextStartDate,
    dueDate: nextDueDate,
    durationDays: computedDuration ?? existingActivity?.durationDays,
    section:
      isEnabled('section') && external.section?.trim()
        ? external.section.trim()
        : existingActivity?.section,
    currency: protectedCurrency,
    inflationPct: protectedInflation,
    fundingStatus: protectedFundingStatus,
    externalSource: external.provider,
    externalId: external.externalId,
    externalUrl: external.externalUrl || existingActivity?.externalUrl,
    externalUpdatedAt: external.updatedAt,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Builds a minimal, safe update payload for Trello/Asana.
 * Strictly enforces:
 * 1. Custom fields are included ONLY if confirmed in verifiedCustomFieldKeys.
 * 2. Local financial fields (budget_cost, currency, priority_class, inflation_pct, funding_status)
 *    are NEVER exported unless allowFinancialFieldExport === true.
 * 3. Non-empty external financial fields are NEVER overwritten unless allowFinancialFieldOverwrite === true.
 * 4. Empty or undefined SIYAJ fields NEVER overwrite non-empty existing external values.
 */
export const PROTECTED_FINANCIAL_EXPORT_FIELDS = new Set<FieldMappingRule['siyajField']>([
  'budget_cost',
  'currency',
  'priority_class',
  'inflation_pct',
  'funding_status',
]);

export function buildSafeExternalExportPayload(params: {
  provider: IntegrationProvider;
  activity: ProjectActivity;
  project: Project;
  mappings: FieldMappingRule[];
  existingExternal?: ExternalTaskRecord;
  verifiedCustomFieldKeys: string[];
  allowFinancialFieldExport?: boolean;
  allowFinancialFieldOverwrite?: boolean;
}): {
  coreFields: Record<string, unknown>;
  customFields: Record<string, unknown>;
  blockedFinancialFields: string[];
} {
  const {
    activity,
    project,
    mappings,
    existingExternal,
    verifiedCustomFieldKeys,
    allowFinancialFieldExport = false,
    allowFinancialFieldOverwrite = false,
  } = params;
  const verifiedSet = new Set(verifiedCustomFieldKeys);
  const coreFields: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  const blockedFinancialFields: string[] = [];

  const ruleMap = new Map<string, FieldMappingRule>();
  for (const r of mappings) {
    ruleMap.set(r.siyajField, r);
  }

  const canWrite = (fieldKey: FieldMappingRule['siyajField'], nextVal: unknown, existingVal: unknown) => {
    const rule = ruleMap.get(fieldKey);
    if (rule && !rule.enabled) return false;
    const isEmpty = nextVal === undefined || nextVal === null || String(nextVal).trim() === '';
    if (isEmpty && (!rule || rule.preserveNonEmptyExternal) && existingVal !== undefined && String(existingVal).trim() !== '') {
      return false;
    }
    return !isEmpty;
  };

  if (canWrite('task_name', activity.title, existingExternal?.title)) {
    coreFields.name = activity.title.trim();
  }
  if (canWrite('description', activity.description, existingExternal?.description)) {
    coreFields.description = activity.description;
  }
  if (canWrite('status', activity.status, existingExternal?.statusRaw)) {
    coreFields.completed = activity.status === 'completed';
    coreFields.status = activity.status;
  }
  if (canWrite('start_date', activity.startDate, existingExternal?.startDate)) {
    coreFields.startDate = activity.startDate;
  }
  if (canWrite('due_date', activity.dueDate, existingExternal?.dueDate)) {
    coreFields.dueDate = activity.dueDate;
  }
  if (canWrite('section', activity.section, existingExternal?.section)) {
    coreFields.section = activity.section;
  }

  const tryEmitFinancialCustomField = (
    fieldKey: 'budget_cost' | 'currency' | 'priority_class' | 'inflation_pct' | 'funding_status',
    nextVal: unknown
  ) => {
    if (!verifiedSet.has(fieldKey)) return;
    const existingVal = existingExternal?.customFields?.[fieldKey];
    if (!canWrite(fieldKey, nextVal, existingVal)) return;

    if (!allowFinancialFieldExport) {
      blockedFinancialFields.push(fieldKey);
      return;
    }

    const hasExistingExternalValue =
      existingVal !== undefined && existingVal !== null && String(existingVal).trim() !== '';
    const valueDiffers =
      hasExistingExternalValue && String(existingVal).trim() !== String(nextVal).trim();
    if (valueDiffers && !allowFinancialFieldOverwrite) {
      blockedFinancialFields.push(fieldKey);
      return;
    }

    customFields[fieldKey] = nextVal;
  };

  // Verified Financial Custom Fields ONLY with explicit financial export/overwrite approval
  tryEmitFinancialCustomField('budget_cost', activity.allocatedBudget);
  tryEmitFinancialCustomField('currency', activity.currency || project.currency);
  tryEmitFinancialCustomField('priority_class', activity.priorityClass);
  tryEmitFinancialCustomField('inflation_pct', activity.inflationPct);
  tryEmitFinancialCustomField('funding_status', activity.fundingStatus);

  return { coreFields, customFields, blockedFinancialFields };
}
