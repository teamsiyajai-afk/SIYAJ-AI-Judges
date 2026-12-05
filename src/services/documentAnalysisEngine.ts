import type {
  BudgetRecoveryPlan,
  CurrencyCode,
  DocumentAnalysisResult,
  DocumentConflictItem,
  DocumentDuplicateItem,
  DocumentFinancialIndicators,
  ExpensePriorityClass,
  ExtractedCandidateKind,
  ExtractedDocumentCandidate,
  ExtractedTablePreview,
  Language,
  Project,
} from '../types/index.ts';
import { classifyCategoryPriority } from './financialEngine.ts';

export interface DocumentStructuredInput {
  docId: string;
  organizationId: string;
  projectId?: string;
  fileName: string;
  extension: string;
  parserUsed: DocumentAnalysisResult['parserUsed'];
  pageOrSheetCount: number;
  sheetNames?: string[];
  extractionWarningsEn?: string[];
  extractionWarningsAr?: string[];
  textBlocks: Array<{ location: string; text: string }>;
  tables: ExtractedTablePreview[];
}

export interface CrossFileReconciliation {
  conflicts: DocumentConflictItem[];
  duplicates: DocumentDuplicateItem[];
  currenciesDetected: CurrencyCode[];
  hasMixedCurrencies: boolean;
  baselineAlertsEn: string[];
  baselineAlertsAr: string[];
}

const VALID_CURRENCIES: CurrencyCode[] = [
  'USD',
  'YER',
  'EUR',
  'JOD',
  'SAR',
  'AED',
  'EGP',
  'LBP',
  'TRY',
];

function sanitizeSnippet(raw: string, maxLen = 180): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeArabicDigits(input: string): string {
  const map: Record<string, string> = {
    '٠': '0',
    '١': '1',
    '٢': '2',
    '٣': '3',
    '٤': '4',
    '٥': '5',
    '٦': '6',
    '٧': '7',
    '٨': '8',
    '٩': '9',
    '۰': '0',
    '۱': '1',
    '۲': '2',
    '۳': '3',
    '۴': '4',
    '۵': '5',
    '۶': '6',
    '۷': '7',
    '۸': '8',
    '۹': '9',
    '٫': '.',
    '٬': ',',
  };
  return input.replace(/[٠-٩۰-۹٫٬]/g, (ch) => map[ch] ?? ch);
}

export function detectCurrencyInText(text: string): CurrencyCode | null {
  const norm = text.toUpperCase();
  for (const code of VALID_CURRENCIES) {
    const regex = new RegExp(`(^|[^A-Z])${code}([^A-Z]|$)`);
    if (regex.test(norm)) return code;
  }
  if (text.includes('$')) return 'USD';
  if (text.includes('€')) return 'EUR';
  if (text.includes('ريال يمني') || text.includes('ر.ي')) return 'YER';
  if (text.includes('ريال سعودي') || text.includes('ر.س')) return 'SAR';
  if (text.includes('دينار أردني')) return 'JOD';
  if (text.includes('درهم إماراتي')) return 'AED';
  if (text.includes('جنيه مصري')) return 'EGP';
  if (text.includes('دولار')) return 'USD';
  return null;
}

export function detectLanguageHint(text: string): Language | 'mixed' {
  const arabicMatches = text.match(/[\u0600-\u06FF]/g)?.length ?? 0;
  const latinMatches = text.match(/[A-Za-z]/g)?.length ?? 0;
  if (arabicMatches > 12 && latinMatches > 20) return 'mixed';
  if (arabicMatches >= latinMatches) return 'ar';
  return 'en';
}

export function parseNumericValue(raw: string): number | null {
  const normalized = normalizeArabicDigits(String(raw || ''));
  // Match comma-grouped numbers (1,250,000.50) OR full unformatted integers/decimals (620000, 18.5)
  const match = normalized.match(/-?(?:\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d+(?:\.\d+)?)/);
  if (!match) return null;
  const cleaned = match[0].replace(/,/g, '');
  const val = Number(cleaned);
  if (!Number.isFinite(val)) return null;
  return val;
}

function classifyTextPriority(text: string): ExpensePriorityClass {
  const low = text.toLowerCase();
  if (
    low.includes('critical') ||
    low.includes('procurement') ||
    low.includes('wheat') ||
    low.includes('grain') ||
    low.includes('flour') ||
    low.includes('medical') ||
    low.includes('vaccine') ||
    low.includes('water') ||
    low.includes('solar') ||
    low.includes('equipment') ||
    low.includes('fuel') ||
    low.includes('حرج') ||
    low.includes('أساس') ||
    low.includes('قمح') ||
    low.includes('غذاء') ||
    low.includes('طبي') ||
    low.includes('مياه') ||
    low.includes('مشتريات') ||
    low.includes('معدات')
  ) {
    return 'critical';
  }
  if (
    low.includes('admin') ||
    low.includes('overhead') ||
    low.includes('contingency') ||
    low.includes('reserve') ||
    low.includes('audit') ||
    low.includes('rent') ||
    low.includes('إداري') ||
    low.includes('احتياط') ||
    low.includes('تشغيلي عام') ||
    low.includes('رقابة') ||
    low.includes('مكتبية')
  ) {
    return 'admin';
  }
  return classifyCategoryPriority({ key: low });
}

function classifyMetricKind(label: string): ExtractedCandidateKind | null {
  const low = label.toLowerCase();

  if (
    low.includes('available budget') ||
    low.includes('available ceiling') ||
    low.includes('budget ceiling') ||
    low.includes('approved ceiling') ||
    low.includes('funding cap') ||
    low.includes('السقف المتاح') ||
    low.includes('السقف المالي') ||
    low.includes('الميزانية المتاحة') ||
    low.includes('التمويل المتاح')
  ) {
    return 'available_ceiling';
  }

  if (
    low.includes('total budget') ||
    low.includes('original budget') ||
    low.includes('approved budget') ||
    low.includes('project budget') ||
    low.includes('contract value') ||
    low.includes('total grant') ||
    low.includes('grand total') ||
    low.includes('إجمالي الميزانية') ||
    low.includes('الميزانية الأصلية') ||
    low.includes('الميزانية المعتمدة') ||
    low.includes('الموازنة الكلية') ||
    low.includes('قيمة العقد') ||
    low === 'total' ||
    low === 'الإجمالي' ||
    low === 'المجموع'
  ) {
    return 'budget_total';
  }

  if (
    low.includes('spent') ||
    low.includes('disbursed') ||
    low.includes('actual expenditure') ||
    low.includes('burn to date') ||
    low.includes('expenses') ||
    low.includes('expenditure') ||
    low.includes('المنصرف') ||
    low.includes('المصروف الفعلي') ||
    low.includes('الإنفاق الفعلي') ||
    low.includes('المصروفات') ||
    low.includes('إجمالي المصروفات') ||
    low.includes('مصروفات الفترة')
  ) {
    return 'spent_amount';
  }

  if (
    low.includes('cost impact') ||
    low.includes('shock impact') ||
    low.includes('shortfall') ||
    low.includes('deficit') ||
    low.includes('overrun') ||
    low.includes('price surge') ||
    low.includes('الأثر المالي') ||
    low.includes('أثر الأزمة') ||
    low.includes('العجز') ||
    low.includes('زيادة التكلفة')
  ) {
    return 'crisis_cost_impact';
  }

  if (
    low.includes('delay') ||
    low.includes('extension days') ||
    low.includes('slippage') ||
    low.includes('تأخير') ||
    low.includes('أيام التأخير') ||
    low.includes('تمديد زمني')
  ) {
    return 'schedule_delay_days';
  }

  if (
    low.includes('inflation') ||
    low.includes('price escalation') ||
    low.includes('fx loss') ||
    low.includes('تضخم') ||
    low.includes('غلاء') ||
    low.includes('سعر الصرف')
  ) {
    return 'inflation_rate';
  }

  if (
    low.includes('cashflow') ||
    low.includes('cash flow') ||
    low.includes('tranche') ||
    low.includes('installment') ||
    low.includes('تدفق نقدي') ||
    low.includes('دفعة') ||
    low.includes('قسط')
  ) {
    return 'cashflow_item';
  }

  if (
    low.includes('activity') ||
    low.includes('workpackage') ||
    low.includes('milestone') ||
    low.includes('deliverable') ||
    low.includes('task') ||
    low.includes('نشاط') ||
    low.includes('مهمة') ||
    low.includes('حزمة عمل')
  ) {
    return 'activity';
  }

  return null;
}

function isLikelyYear(num: number, textContext: string): boolean {
  if (num >= 1990 && num <= 2040 && Number.isInteger(num)) {
    const low = textContext.toLowerCase();
    if (
      low.includes('year') ||
      low.includes('date') ||
      low.includes('fiscal') ||
      low.includes('202') ||
      low.includes('سنة') ||
      low.includes('تاريخ') ||
      /20[23]\d[-/]/.test(textContext)
    ) {
      return true;
    }
  }
  return false;
}

function buildStableCandidateId(docId: string, idx: number, kind: ExtractedCandidateKind): string {
  return `cand_${docId.slice(-8)}_${kind}_${idx}`;
}

export function analyzeStructuredDocument(
  input: DocumentStructuredInput
): DocumentAnalysisResult {
  const fullText = [
    ...input.textBlocks.map((b) => b.text),
    ...input.tables.flatMap((t) => [t.headers.join(' '), ...t.rows.map((r) => r.join(' '))]),
  ]
    .join('\n')
    .trim();

  const detectedCurrency = detectCurrencyInText(fullText);
  const languageHint = detectLanguageHint(fullText);
  const defaultUnitCurrency = detectedCurrency || 'USD';

  const candidates: ExtractedDocumentCandidate[] = [];
  let candCounter = 0;

  // 1. Inspect extracted tables first (high structural confidence)
  for (const table of input.tables) {
    const headerLowers = table.headers.map((h) => h.toLowerCase().trim());
    const amountColIdx = headerLowers.findIndex(
      (h) =>
        h.includes('amount') ||
        h.includes('budget') ||
        h.includes('cost') ||
        h.includes('total') ||
        h.includes('usd') ||
        h.includes('yer') ||
        h.includes('value') ||
        h.includes('allocated') ||
        h.includes('revised') ||
        h.includes('المبلغ') ||
        h.includes('الميزانية') ||
        h.includes('التكلفة') ||
        h.includes('الإجمالي') ||
        h.includes('القيمة')
    );
    const labelColIdx = headerLowers.findIndex(
      (h) =>
        h.includes('item') ||
        h.includes('category') ||
        h.includes('activity') ||
        h.includes('description') ||
        h.includes('name') ||
        h.includes('line') ||
        h.includes('task') ||
        h.includes('البند') ||
        h.includes('الفئة') ||
        h.includes('النشاط') ||
        h.includes('الوصف') ||
        h.includes('البيان')
    );
    const priorityColIdx = headerLowers.findIndex(
      (h) => h.includes('priority') || h.includes('class') || h.includes('الأولوية') || h.includes('التصنيف')
    );
    const currencyColIdx = headerLowers.findIndex(
      (h) => h.includes('currency') || h.includes('العملة')
    );

    table.rows.forEach((row, rIdx) => {
      if (!row || row.every((cell) => !String(cell || '').trim())) return;

      const rowText = row.join(' | ');
      const labelCell =
        labelColIdx >= 0 && row[labelColIdx]
          ? String(row[labelColIdx]).trim()
          : String(row.find((c) => c && parseNumericValue(c) === null) || row[0] || '').trim();

      if (!labelCell) return;

      // Determine numeric value from explicit amount column or rightmost numeric cell
      let parsedNum: number | null = null;
      if (amountColIdx >= 0 && row[amountColIdx] !== undefined) {
        parsedNum = parseNumericValue(String(row[amountColIdx]));
      }
      if (parsedNum === null) {
        for (let ci = row.length - 1; ci >= 0; ci -= 1) {
          if (ci === labelColIdx) continue;
          const candidateVal = parseNumericValue(String(row[ci] || ''));
          if (candidateVal !== null && !isLikelyYear(candidateVal, rowText)) {
            parsedNum = candidateVal;
            break;
          }
        }
      }

      if (parsedNum === null || parsedNum < 0) return;

      const explicitKind = classifyMetricKind(labelCell);
      const isActivityTable =
        table.title.toLowerCase().includes('activit') ||
        table.title.includes('أنشطة') ||
        headerLowers.some((h) => h.includes('activity') || h.includes('task') || h.includes('نشاط'));
      const kind: ExtractedCandidateKind =
        explicitKind || (isActivityTable ? 'activity' : 'budget_line_item');

      const rowCurrency =
        (currencyColIdx >= 0 ? detectCurrencyInText(String(row[currencyColIdx] || '')) : null) ||
        detectCurrencyInText(rowText) ||
        defaultUnitCurrency;

      const unitOrCurrency =
        kind === 'schedule_delay_days'
          ? 'DAYS'
          : kind === 'inflation_rate'
          ? 'PCT'
          : rowCurrency;

      const priorityHint =
        priorityColIdx >= 0 ? String(row[priorityColIdx] || '').toLowerCase() : '';
      const priorityClass: ExpensePriorityClass = priorityHint.includes('crit') || priorityHint.includes('حرج')
        ? 'critical'
        : priorityHint.includes('admin') || priorityHint.includes('إدار')
        ? 'admin'
        : priorityHint.includes('flex') || priorityHint.includes('مرن')
        ? 'flexible'
        : classifyTextPriority(labelCell);

      const uncertain =
        rowText.toLowerCase().includes('est') ||
        rowText.toLowerCase().includes('approx') ||
        rowText.toLowerCase().includes('tbd') ||
        rowText.includes('تقدير') ||
        rowText.includes('تقريب') ||
        rowText.includes('غير مؤكد') ||
        rowText.includes('?');

      candCounter += 1;
      candidates.push({
        candidateId: buildStableCandidateId(input.docId, candCounter, kind),
        kind,
        label: labelCell.slice(0, 120),
        numericValue: kind === 'inflation_rate' || kind === 'schedule_delay_days'
          ? Math.round(parsedNum * 100) / 100
          : Math.round(parsedNum),
        unitOrCurrency,
        priorityClass,
        confidence: uncertain ? 'low' : 'high',
        provenance: {
          docId: input.docId,
          fileName: input.fileName,
          location: `${table.location}, Row ${rIdx + 2}`,
          evidenceSnippet: sanitizeSnippet(rowText),
        },
        uncertain,
      });
    });
  }

  // 2. Scan narrative / key-value text blocks for summary totals, shocks, delays, and bullet line items
  for (const block of input.textBlocks) {
    const lines = block.text.split(/\r?\n/);
    lines.forEach((rawLine, lineIdx) => {
      const line = rawLine.trim();
      if (line.length < 4) return;
      const normLine = normalizeArabicDigits(line);

      // Look for key: value or key — value or sentence with explicit metric cue + number
      const kvMatch = normLine.match(/^(.{3,90}?)\s*[:=\-–—|]\s*(.+)$/);
      const labelPart = kvMatch ? kvMatch[1].trim() : line;
      const valuePart = kvMatch ? kvMatch[2].trim() : line;

      const explicitKind = classifyMetricKind(labelPart) || classifyMetricKind(line);
      const val = parseNumericValue(valuePart);
      if (val === null || val < 0 || isLikelyYear(val, normLine)) return;

      // Avoid double-extracting if identical line already came from table
      if (
        !explicitKind &&
        (!kvMatch || val === 0 || normLine.length > 140)
      ) {
        return;
      }

      const kind: ExtractedCandidateKind = explicitKind || 'budget_line_item';
      const lineCurrency = detectCurrencyInText(normLine) || defaultUnitCurrency;
      const unitOrCurrency =
        kind === 'schedule_delay_days'
          ? 'DAYS'
          : kind === 'inflation_rate'
          ? 'PCT'
          : lineCurrency;

      // Prevent adding duplicate candidate from exact same value+kind inside the same file
      const alreadySame = candidates.some(
        (c) =>
          c.kind === kind &&
          Math.abs(c.numericValue - Math.round(val)) <= 1 &&
          c.label.toLowerCase() === labelPart.slice(0, 120).toLowerCase()
      );
      if (alreadySame) return;

      const uncertain =
        normLine.toLowerCase().includes('approx') ||
        normLine.toLowerCase().includes('est.') ||
        normLine.toLowerCase().includes('draft') ||
        normLine.includes('تقدير') ||
        normLine.includes('مسودة') ||
        normLine.includes('؟') ||
        normLine.includes('?');

      candCounter += 1;
      candidates.push({
        candidateId: buildStableCandidateId(input.docId, candCounter, kind),
        kind,
        label: sanitizeSnippet(labelPart, 110),
        numericValue:
          kind === 'inflation_rate' || kind === 'schedule_delay_days'
            ? Math.round(val * 100) / 100
            : Math.round(val),
        unitOrCurrency,
        priorityClass: classifyTextPriority(labelPart),
        confidence: kvMatch && !uncertain ? 'medium' : 'low',
        provenance: {
          docId: input.docId,
          fileName: input.fileName,
          location: `${block.location}, Line ${lineIdx + 1}`,
          evidenceSnippet: sanitizeSnippet(line),
        },
        uncertain,
      });
    });
  }

  // 3. Aggregate Indicators
  const findBest = (kind: ExtractedCandidateKind) =>
    candidates.find((c) => c.kind === kind);

  const budgetTotalCand = findBest('budget_total');
  const ceilingCand = findBest('available_ceiling');
  const spentCand = findBest('spent_amount');
  const impactCand = findBest('crisis_cost_impact');
  const delayCand = findBest('schedule_delay_days');
  const inflationCand = findBest('inflation_rate');

  const lineItems = candidates.filter((c) => c.kind === 'budget_line_item' || c.kind === 'cashflow_item');
  const activityItems = candidates.filter((c) => c.kind === 'activity');
  const lineItemsSum = lineItems.reduce((s, c) => s + c.numericValue, 0);

  const indicators: DocumentFinancialIndicators = {
    detectedCurrency,
    estimatedOriginalBudget:
      budgetTotalCand?.numericValue ?? (lineItemsSum > 0 ? lineItemsSum : undefined),
    estimatedAvailableCeiling: ceilingCand?.numericValue,
    estimatedSpentAmount: spentCand?.numericValue,
    estimatedCostImpact: impactCand?.numericValue,
    estimatedDelayDays: delayCand?.numericValue,
    estimatedInflationPct: inflationCand?.numericValue,
    extractedLineItemsCount: lineItems.length,
    extractedActivitiesCount: activityItems.length,
  };

  // 4. Identify risks, weaknesses, uncertain assumptions, missing items, recommendations
  const risksEn: string[] = [];
  const risksAr: string[] = [];
  const weaknessesEn: string[] = [];
  const weaknessesAr: string[] = [];
  const uncertainAssumptionsEn: string[] = [];
  const uncertainAssumptionsAr: string[] = [];
  const missingItemsEn: string[] = [];
  const missingItemsAr: string[] = [];
  const recommendationsEn: string[] = [];
  const recommendationsAr: string[] = [];

  if (
    indicators.estimatedOriginalBudget &&
    indicators.estimatedAvailableCeiling &&
    indicators.estimatedAvailableCeiling < indicators.estimatedOriginalBudget
  ) {
    const gap = indicators.estimatedOriginalBudget - indicators.estimatedAvailableCeiling;
    risksEn.push(
      `Funding shortfall detected in file: ceiling (${indicators.estimatedAvailableCeiling.toLocaleString()} ${defaultUnitCurrency}) is ${gap.toLocaleString()} below planned budget (${indicators.estimatedOriginalBudget.toLocaleString()}).`
    );
    risksAr.push(
      `تم رصد فجوة تمويلية في المستند: السقف المتاح (${indicators.estimatedAvailableCeiling.toLocaleString()} ${defaultUnitCurrency}) يقل بمقدار ${gap.toLocaleString()} عن الميزانية الأصلية.`
    );
  }

  if (indicators.estimatedCostImpact && indicators.estimatedCostImpact > 0) {
    risksEn.push(
      `Document reports cost shock / overrun pressure of ${indicators.estimatedCostImpact.toLocaleString()} ${defaultUnitCurrency}.`
    );
    risksAr.push(
      `المستند يشير إلى ضغط مالي / أثر أزمة بمقدار ${indicators.estimatedCostImpact.toLocaleString()} ${defaultUnitCurrency}.`
    );
  }

  if (indicators.estimatedDelayDays && indicators.estimatedDelayDays > 0) {
    risksEn.push(
      `Schedule slippage risk extracted: ${indicators.estimatedDelayDays} delay days.`
    );
    risksAr.push(
      `مخاطر تأخير زمني مستخرجة بمقدار ${indicators.estimatedDelayDays} يوماً.`
    );
  }

  if (
    budgetTotalCand &&
    lineItems.length > 0 &&
    Math.abs(budgetTotalCand.numericValue - lineItemsSum) >
      Math.max(10, budgetTotalCand.numericValue * 0.02)
  ) {
    weaknessesEn.push(
      `Line-item sum (${lineItemsSum.toLocaleString()} ${defaultUnitCurrency}) differs from stated budget total (${budgetTotalCand.numericValue.toLocaleString()} ${defaultUnitCurrency}).`
    );
    weaknessesAr.push(
      `مجموع بنود التفصيل (${lineItemsSum.toLocaleString()} ${defaultUnitCurrency}) لا يطابق الإجمالي المذكور (${budgetTotalCand.numericValue.toLocaleString()} ${defaultUnitCurrency}).`
    );
  }

  if (input.tables.length === 0 && lineItems.length === 0) {
    weaknessesEn.push('Document contains narrative text without structured financial ledger tables.');
    weaknessesAr.push('المستند نصي بالكامل ولا يحتوي على جداول بنود مالية مهيكلة.');
  }

  const uncertainCands = candidates.filter((c) => c.uncertain);
  for (const uc of uncertainCands.slice(0, 5)) {
    uncertainAssumptionsEn.push(
      `Unconfirmed estimate "${uc.label}" = ${uc.numericValue.toLocaleString()} ${uc.unitOrCurrency} (${uc.provenance.location}).`
    );
    uncertainAssumptionsAr.push(
      `تقدير غير مؤكد للبند "${uc.label}" بقيمة ${uc.numericValue.toLocaleString()} ${uc.unitOrCurrency} (${uc.provenance.location}).`
    );
  }

  if (!detectedCurrency) {
    missingItemsEn.push('Currency code (e.g., USD, YER, EUR) was not explicitly detected; verify before applying.');
    missingItemsAr.push('رمز العملة لم يُذكر بوضوح في النص؛ يرجى التأكد من العملة قبل الاعتماد.');
  }
  if (!indicators.estimatedOriginalBudget) {
    missingItemsEn.push('No explicit total baseline budget figure extracted.');
    missingItemsAr.push('لم يتم العثور على رقم صريح لإجمالي الميزانية الأصلية.');
  }
  if (!indicators.estimatedAvailableCeiling) {
    missingItemsEn.push('No explicit available funding ceiling found; project baseline ceiling may be needed.');
    missingItemsAr.push('لم يُرصد سقف تمويل متاح صريح في المستند.');
  }
  if (activityItems.length === 0) {
    missingItemsEn.push('No discrete milestone / workpackage activities table found in this file.');
    missingItemsAr.push('لا يوجد جدول أنشطة أو حزم عمل تفصيلية في هذا الملف.');
  }

  if (candidates.length > 0) {
    recommendationsEn.push(
      'Review extracted line items and provenance citations in the Approval Gate below before updating Project or Financial Engine.'
    );
    recommendationsAr.push(
      'راجع البنود المستخرجة ومصادرها في بوابة الاعتماد البشري أدناه قبل تحديث المشروع أو محرك الميزانية.'
    );
  } else {
    recommendationsEn.push(
      'No structured numeric figures were detected automatically; inspect the extracted excerpt or attach a ledger sheet.'
    );
    recommendationsAr.push(
      'لم يتم التقاط أرقام مالية مهيكلة تلقائياً؛ افحص المقتطف النصي أو أرفق جدولاً مالياً.'
    );
  }

  const executiveSummaryEn = `Parsed "${input.fileName}" (${input.pageOrSheetCount} ${
    input.extension === '.xlsx' || input.extension === '.csv' ? 'sheet(s)' : 'section(s)/page(s)'
  }, ${fullText.length.toLocaleString()} chars, ${input.tables.length} table(s)). Extracted ${
    candidates.length
  } structured figure(s) ready for human verification.`;

  const executiveSummaryAr = `تم تحليل الملف "${input.fileName}" (${input.pageOrSheetCount} صفحة/ورقة، ${fullText.length.toLocaleString()} حرفاً، ${input.tables.length} جدول). تم استخراج ${candidates.length} قيمة ومؤشراً جاهزاً للمراجعة والاعتماد البشري.`;

  return {
    docId: input.docId,
    organizationId: input.organizationId,
    projectId: input.projectId,
    fileName: input.fileName,
    extension: input.extension,
    parserUsed: input.parserUsed,
    analyzedAt: new Date().toISOString(),
    languageHint,
    pageOrSheetCount: input.pageOrSheetCount,
    extractedCharCount: fullText.length,
    executiveSummaryEn,
    executiveSummaryAr,
    rawTextExcerpt: fullText.slice(0, 1800),
    tables: input.tables.slice(0, 6),
    indicators,
    candidates: candidates.slice(0, 60),
    risksEn,
    risksAr,
    weaknessesEn,
    weaknessesAr,
    uncertainAssumptionsEn,
    uncertainAssumptionsAr,
    missingItemsEn,
    missingItemsAr,
    recommendationsEn,
    recommendationsAr,
    sheetNames:
      input.sheetNames && input.sheetNames.length > 0
        ? input.sheetNames
        : input.tables
            .map((t) => t.title)
            .filter((name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx),
    extractionWarningsEn: input.extractionWarningsEn || [],
    extractionWarningsAr: input.extractionWarningsAr || [],
  };
}

/**
 * Reconciles multiple analyzed documents together and against the target Project/Budget baseline
 * to surface conflicts, duplicates, mixed currencies, and baseline drift BEFORE human approval.
 */
export function reconcileCrossDocumentAnalyses(params: {
  analyses: DocumentAnalysisResult[];
  project?: Project | null;
  budgetPlan?: BudgetRecoveryPlan | null;
}): CrossFileReconciliation {
  const { analyses, project, budgetPlan } = params;
  const conflicts: DocumentConflictItem[] = [];
  const duplicates: DocumentDuplicateItem[] = [];
  const currencySet = new Set<CurrencyCode>();

  const coreMetricLabels: Record<
    string,
    { en: string; ar: string }
  > = {
    budget_total: { en: 'Total / Original Budget', ar: 'الميزانية الأصلية / الإجمالية' },
    available_ceiling: { en: 'Available Funding Ceiling', ar: 'السقف المالي المتاح' },
    spent_amount: { en: 'Actual Spent / Disbursed', ar: 'المنصرف الفعلي' },
    crisis_cost_impact: { en: 'Crisis Cost Shock Impact', ar: 'الأثر المالي للأزمة' },
    schedule_delay_days: { en: 'Schedule Delay Days', ar: 'أيام التأخير الزمني' },
    inflation_rate: { en: 'Inflation / Escalation Rate (%)', ar: 'نسبة التضخم (%)' },
  };

  const allCandidates: ExtractedDocumentCandidate[] = [];
  for (const a of analyses) {
    if (a.indicators.detectedCurrency) currencySet.add(a.indicators.detectedCurrency);
    for (const c of a.candidates) {
      allCandidates.push(c);
      if (VALID_CURRENCIES.includes(c.unitOrCurrency as CurrencyCode)) {
        currencySet.add(c.unitOrCurrency as CurrencyCode);
      }
    }
  }

  // 1. Cross-document conflicts on core metrics
  for (const metricKey of Object.keys(coreMetricLabels)) {
    const matching = allCandidates.filter((c) => c.kind === metricKey);
    const distinctDocs = new Set(matching.map((m) => m.provenance.docId));
    const distinctValues = new Set(matching.map((m) => `${m.numericValue}:${m.unitOrCurrency}`));
    if (matching.length >= 2 && distinctValues.size > 1 && distinctDocs.size >= 1) {
      conflicts.push({
        conflictId: `conf_${metricKey}`,
        metricKey,
        metricLabelEn: coreMetricLabels[metricKey].en,
        metricLabelAr: coreMetricLabels[metricKey].ar,
        unitOrCurrency: matching[0].unitOrCurrency,
        severity: distinctDocs.size > 1 ? 'high' : 'medium',
        entries: matching.map((m) => ({
          candidateId: m.candidateId,
          docId: m.provenance.docId,
          fileName: m.provenance.fileName,
          location: m.provenance.location,
          value: m.numericValue,
          evidenceSnippet: m.provenance.evidenceSnippet,
        })),
        selectedCandidateId: matching[0].candidateId,
      });
    }
  }

  // 2. Line-item conflicts & duplicates across different files
  const byNormalizedLabel = new Map<string, ExtractedDocumentCandidate[]>();
  for (const c of allCandidates) {
    if (c.kind in coreMetricLabels) continue;
    const norm = c.label.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ').trim();
    if (!norm) continue;
    const list = byNormalizedLabel.get(norm) || [];
    list.push(c);
    byNormalizedLabel.set(norm, list);
  }

  let customConflictIdx = 0;
  let dupIdx = 0;
  for (const [normLabel, items] of byNormalizedLabel.entries()) {
    if (items.length < 2) continue;
    const distinctValues = new Set(items.map((x) => `${x.numericValue}:${x.unitOrCurrency}`));
    const distinctDocs = new Set(items.map((x) => x.provenance.docId));

    if (distinctValues.size > 1) {
      customConflictIdx += 1;
      conflicts.push({
        conflictId: `conf_item_${customConflictIdx}`,
        metricKey: `line_${normLabel.slice(0, 24)}`,
        metricLabelEn: `Conflicting figure for "${items[0].label}"`,
        metricLabelAr: `تعارض في قيمة البند "${items[0].label}"`,
        unitOrCurrency: items[0].unitOrCurrency,
        severity: distinctDocs.size > 1 ? 'high' : 'medium',
        entries: items.map((m) => ({
          candidateId: m.candidateId,
          docId: m.provenance.docId,
          fileName: m.provenance.fileName,
          location: m.provenance.location,
          value: m.numericValue,
          evidenceSnippet: m.provenance.evidenceSnippet,
        })),
        selectedCandidateId: items[0].candidateId,
      });
    } else if (distinctDocs.size > 1) {
      dupIdx += 1;
      duplicates.push({
        duplicateId: `dup_${dupIdx}`,
        normalizedLabel: items[0].label,
        numericValue: items[0].numericValue,
        unitOrCurrency: items[0].unitOrCurrency,
        occurrences: items.map((m) => ({
          candidateId: m.candidateId,
          docId: m.provenance.docId,
          fileName: m.provenance.fileName,
          location: m.provenance.location,
        })),
      });
    }
  }

  // 3. Baseline comparison alerts vs current Project / BudgetPlan
  const baselineAlertsEn: string[] = [];
  const baselineAlertsAr: string[] = [];
  const currenciesDetected = Array.from(currencySet);
  const hasMixedCurrencies = currenciesDetected.length > 1;

  if (project) {
    if (currenciesDetected.some((cur) => cur !== project.currency)) {
      baselineAlertsEn.push(
        `Uploaded documents mention currency (${currenciesDetected.join(', ')}) differing from project currency (${project.currency}).`
      );
      baselineAlertsAr.push(
        `تتضمن المستندات عملات (${currenciesDetected.join('، ')}) تختلف عن عملة المشروع المعتمدة (${project.currency}).`
      );
    }

    const docTotals = allCandidates.filter((c) => c.kind === 'budget_total');
    for (const dt of docTotals) {
      if (
        dt.unitOrCurrency === project.currency &&
        Math.abs(dt.numericValue - project.originalBudget) >
          Math.max(10, project.originalBudget * 0.01)
      ) {
        baselineAlertsEn.push(
          `"${dt.provenance.fileName}" states budget total ${dt.numericValue.toLocaleString()} ${project.currency} vs current baseline ${project.originalBudget.toLocaleString()} ${project.currency}.`
        );
        baselineAlertsAr.push(
          `الملف "${dt.provenance.fileName}" يذكر إجمالي ميزانية ${dt.numericValue.toLocaleString()} ${project.currency} مقابل القيمة الحالية ${project.originalBudget.toLocaleString()} ${project.currency}.`
        );
      }
    }

    if (budgetPlan) {
      const docCeilings = allCandidates.filter((c) => c.kind === 'available_ceiling');
      for (const dc of docCeilings) {
        if (
          dc.unitOrCurrency === project.currency &&
          Math.abs(dc.numericValue - budgetPlan.availableBudget) >
            Math.max(10, budgetPlan.availableBudget * 0.01)
        ) {
          baselineAlertsEn.push(
            `"${dc.provenance.fileName}" states available ceiling ${dc.numericValue.toLocaleString()} ${project.currency} vs saved budget plan ceiling ${budgetPlan.availableBudget.toLocaleString()} ${project.currency}.`
          );
          baselineAlertsAr.push(
            `الملف "${dc.provenance.fileName}" يذكر سقفاً متاحاً ${dc.numericValue.toLocaleString()} ${project.currency} مقابل سقف خطة الميزانية المحفوظة ${budgetPlan.availableBudget.toLocaleString()} ${project.currency}.`
          );
        }
      }
    }
  }

  return {
    conflicts,
    duplicates,
    currenciesDetected,
    hasMixedCurrencies,
    baselineAlertsEn,
    baselineAlertsAr,
  };
}
