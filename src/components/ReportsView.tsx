import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Plus,
  Printer,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  BudgetRecoveryPlan,
  CrisisAssessment,
  CurrencyCode,
  DocumentAnalysisResult,
  DocumentApprovalSnapshot,
  DonorProfile,
  JustificationLetterLengthPreset,
  JustificationLetterValidationResult,
  Language,
  OrgRole,
  Project,
  RecoveryPlan,
  WorkspaceSettings,
} from '../types';
import type { Translations } from '../i18n/translations';
import { saasTranslations } from '../i18n/saasTranslations';
import { buildDefaultBudgetCategories } from '../data/demoData';
import { polishLetterWithGemini } from '../services/aiService';
import { reconcileCrossDocumentAnalyses } from '../services/documentAnalysisEngine';
import {
  listDemoDocumentAnalyses,
  listDemoDocumentApprovals,
  listOrgDocumentAnalyses,
  listOrgDocumentApprovals,
} from '../services/documentsService';
import {
  createBlankDonorProfileTemplate,
  deleteDemoDonorProfile,
  evaluateDonorCompliance,
  loadDemoDonorProfiles,
  sanitizeDonorProfileInput,
  saveDemoDonorProfile,
} from '../services/donorProfileService';
import {
  deleteOrgDonorProfile,
  listOrgDonorProfiles,
  saveOrgDonorProfile,
} from '../services/firestoreService';
import {
  buildAllowedSourceNumbers,
  generateUnifiedJustificationLetter,
  resolveLetterWordBounds,
  validateJustificationLetter,
} from '../services/justificationLetterEngine';
import {
  buildCategoriesFromProjectActivities,
  classifyCategoryPriority,
  computeBudgetBalanceCheck,
} from '../services/financialEngine';
import { formatMoney, formatShortDate } from '../services/storage';
import { SiyajLogo } from './SiyajLogo';
import { BalanceStatusLabel, PriorityClassLabel } from './StatusIndicator';

const DEFAULT_RECIPIENT_AR = 'السادة مجلس الإدارة ولجنة التمويل المشتركة';
const DEFAULT_RECIPIENT_EN = 'Board of Directors & Institutional Donor Steering Committee';

interface ReportsViewProps {
  lang: Language;
  t: Translations;
  projects: Project[];
  crises: CrisisAssessment[];
  recoveryPlans: RecoveryPlan[];
  budgetPlans: BudgetRecoveryPlan[];
  settings: WorkspaceSettings;
  workspaceMode?: 'demo' | 'organization';
  organizationId?: string | null;
  currentUser?: User | null;
  orgRole?: OrgRole;
  canRunAi?: boolean;
  getFreshIdToken?: () => Promise<string | null>;
  docApprovalsVersion?: number;
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  lang,
  t,
  projects,
  crises,
  recoveryPlans,
  budgetPlans,
  settings,
  workspaceMode = 'demo',
  organizationId = null,
  currentUser = null,
  orgRole = 'viewer',
  canRunAi = false,
  getFreshIdToken,
  docApprovalsVersion = 0,
}) => {
  const st = saasTranslations[lang];
  const canManageDonors =
    workspaceMode !== 'organization' ||
    orgRole === 'owner' ||
    orgRole === 'project_manager' ||
    orgRole === 'financial_analyst';
  const canDeleteDonors =
    workspaceMode !== 'organization' || orgRole === 'owner' || orgRole === 'project_manager';
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id || '');
  const [activeTab, setActiveTab] = useState<'report' | 'letter' | 'documents'>('report');
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  const [recipient, setRecipient] = useState(
    lang === 'ar' ? DEFAULT_RECIPIENT_AR : DEFAULT_RECIPIENT_EN
  );
  const [customSubject, setCustomSubject] = useState('');
  const [aiPolishedBody, setAiPolishedBody] = useState<string | null>(null);
  const [aiPolishedValidation, setAiPolishedValidation] =
    useState<JustificationLetterValidationResult | null>(null);
  const [isPolishing, setIsPolishing] = useState(false);
  const [polishNotice, setPolishNotice] = useState<string | null>(null);

  // Phase 6: Configurable letter word-length preset & custom bounds
  const [lengthPreset, setLengthPreset] = useState<JustificationLetterLengthPreset>('standard');
  const [customMinWords, setCustomMinWords] = useState<number>(200);
  const [customMaxWords, setCustomMaxWords] = useState<number>(450);

  // Phase 3: Extensible Donor Profiles & Compliance Templates
  const [donorProfiles, setDonorProfiles] = useState<DonorProfile[]>([]);
  const [selectedDonorId, setSelectedDonorId] = useState<string>('');
  const [showDonorManager, setShowDonorManager] = useState(false);
  const [editingDonor, setEditingDonor] = useState<DonorProfile | null>(null);
  const [donorSaving, setDonorSaving] = useState(false);
  const [donorNotice, setDonorNotice] = useState<string | null>(null);

  const [docAnalyses, setDocAnalyses] = useState<DocumentAnalysisResult[]>([]);
  const [docApprovals, setDocApprovals] = useState<DocumentApprovalSnapshot[]>([]);
  const [loadingDocReport, setLoadingDocReport] = useState(false);
  const [docReportError, setDocReportError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const loadDonors = async () => {
      try {
        if (workspaceMode === 'organization' && organizationId) {
          const list = await listOrgDonorProfiles(organizationId);
          if (!cancelled) {
            setDonorProfiles(list);
          }
        } else {
          if (!cancelled) {
            setDonorProfiles(loadDemoDonorProfiles());
          }
        }
      } catch {
        // Non-fatal fallback
      }
    };
    void loadDonors();
    return () => {
      cancelled = true;
    };
  }, [workspaceMode, organizationId]);

  useEffect(() => {
    setRecipient((prev) => {
      if (lang === 'ar' && prev === DEFAULT_RECIPIENT_EN) return DEFAULT_RECIPIENT_AR;
      if (lang === 'en' && prev === DEFAULT_RECIPIENT_AR) return DEFAULT_RECIPIENT_EN;
      return prev;
    });
  }, [lang]);

  const project = projects.find((p) => p.id === selectedProjectId) || projects[0] || null;
  const projectCrises = project ? crises.filter((c) => c.projectId === project.id) : [];
  const latestCrisis = projectCrises[0] || null;
  const latestRecovery = latestCrisis
    ? recoveryPlans.find((r) => r.crisisId === latestCrisis.id) ||
      recoveryPlans.find((r) => r.projectId === project?.id) ||
      null
    : project
    ? recoveryPlans.find((r) => r.projectId === project.id) || null
    : null;
  const adoptedScenario = latestRecovery
    ? latestRecovery.scenarios.find((s) => s.type === latestRecovery.selectedScenarioType) ||
      latestRecovery.scenarios[0]
    : null;
  const budgetPlan = project
    ? budgetPlans.find((b) => b.projectId === project.id) || null
    : null;

  useEffect(() => {
    if (!project) {
      setDocAnalyses([]);
      setDocApprovals([]);
      return;
    }
    let cancelled = false;
    const loadDocData = async () => {
      setLoadingDocReport(true);
      setDocReportError(null);
      try {
        if (workspaceMode === 'organization' && organizationId && getFreshIdToken) {
          const idToken = await getFreshIdToken();
          if (!idToken) {
            if (!cancelled) {
              setDocAnalyses([]);
              setDocApprovals([]);
            }
            return;
          }
          const [analysesList, approvalsList] = await Promise.all([
            listOrgDocumentAnalyses({
              idToken,
              organizationId,
              projectId: project.id,
              lang,
            }),
            listOrgDocumentApprovals({
              idToken,
              organizationId,
              projectId: project.id,
              lang,
            }),
          ]);
          if (!cancelled) {
            setDocAnalyses(analysesList);
            setDocApprovals(approvalsList);
          }
        } else {
          if (!cancelled) {
            setDocAnalyses(listDemoDocumentAnalyses(project.id));
            setDocApprovals(listDemoDocumentApprovals(project.id));
          }
        }
      } catch (err) {
        if (!cancelled) {
          setDocReportError(
            err instanceof Error
              ? err.message
              : lang === 'ar'
              ? 'تعذّر تحميل بيانات تقارير المستندات.'
              : 'Failed to load document analysis report data.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingDocReport(false);
        }
      }
    };
    void loadDocData();
    return () => {
      cancelled = true;
    };
  }, [project?.id, workspaceMode, organizationId, getFreshIdToken, lang, docApprovalsVersion]);

  const effectiveCategories = useMemo(() => {
    if (budgetPlan) return budgetPlan.categories;
    if (!project) return [];
    const fromTasks = buildCategoriesFromProjectActivities(
      project.activities,
      project.originalBudget,
      lang
    );
    return fromTasks.length > 0
      ? fromTasks
      : buildDefaultBudgetCategories(project.originalBudget, lang);
  }, [budgetPlan, project, lang]);

  const docReconciliation = useMemo(
    () =>
      reconcileCrossDocumentAnalyses({
        analyses: docAnalyses,
        project,
        budgetPlan,
      }),
    [docAnalyses, project, budgetPlan]
  );

  const totalOriginal =
    effectiveCategories.length > 0
      ? effectiveCategories.reduce((acc, c) => acc + c.originalAmount, 0)
      : project?.originalBudget || 0;
  const totalRevised =
    effectiveCategories.length > 0
      ? effectiveCategories.reduce((acc, c) => acc + c.revisedAmount, 0)
      : project?.originalBudget || 0;
  const ceiling = budgetPlan ? budgetPlan.availableBudget : project?.originalBudget || 0;
  const balanceCheck = computeBudgetBalanceCheck(totalRevised, ceiling);
  const isArithmeticValid = totalRevised <= ceiling;

  const selectedDonorProfile = useMemo(
    () =>
      donorProfiles.find((d) => d.id === selectedDonorId) ||
      (project?.donorProfileId
        ? donorProfiles.find((d) => d.id === project.donorProfileId) || null
        : null),
    [donorProfiles, selectedDonorId, project?.donorProfileId]
  );

  const effectiveLetterBounds = useMemo(
    () =>
      resolveLetterWordBounds(
        lengthPreset,
        selectedDonorProfile,
        lengthPreset === 'custom' ? customMinWords : undefined,
        lengthPreset === 'custom' ? customMaxWords : undefined
      ),
    [lengthPreset, customMinWords, customMaxWords, selectedDonorProfile]
  );

  const letterSourceParams = useMemo(() => {
    if (!project) return null;
    return {
      project,
      crisis: latestCrisis,
      adoptedScenario,
      budgetPlan,
      categories: effectiveCategories,
      organizationName: settings.organizationName,
      directorName: settings.directorName,
      directorTitle: settings.directorTitle,
      dateFormatted: formatShortDate(new Date().toISOString(), lang),
      config: {
        language: lang,
        recipient,
        customSubject: customSubject.trim() || undefined,
        lengthPreset,
        minWords: effectiveLetterBounds.minWords,
        maxWords: effectiveLetterBounds.maxWords,
        donorProfile: selectedDonorProfile,
      },
    };
  }, [
    project,
    latestCrisis,
    adoptedScenario,
    budgetPlan,
    effectiveCategories,
    settings.organizationName,
    settings.directorName,
    settings.directorTitle,
    lang,
    recipient,
    customSubject,
    lengthPreset,
    effectiveLetterBounds.minWords,
    effectiveLetterBounds.maxWords,
    selectedDonorProfile,
  ]);

  const unifiedLetter = useMemo(() => {
    if (!letterSourceParams) return null;
    return generateUnifiedJustificationLetter(letterSourceParams);
  }, [letterSourceParams]);

  const defaultLetterText = unifiedLetter?.fullText || '';
  const activeLetterText = aiPolishedBody || defaultLetterText;
  const activeLetterValidation = useMemo(() => {
    if (aiPolishedBody && aiPolishedValidation) return aiPolishedValidation;
    if (aiPolishedBody && letterSourceParams) {
      return validateJustificationLetter({
        text: aiPolishedBody,
        language: lang,
        minWords: effectiveLetterBounds.minWords,
        maxWords: effectiveLetterBounds.maxWords,
        allowedSourceNumbers: buildAllowedSourceNumbers(letterSourceParams),
        donorProfile: selectedDonorProfile,
      });
    }
    return unifiedLetter?.validation || null;
  }, [
    aiPolishedBody,
    aiPolishedValidation,
    letterSourceParams,
    unifiedLetter,
    lang,
    effectiveLetterBounds.minWords,
    effectiveLetterBounds.maxWords,
    selectedDonorProfile,
  ]);

  const donorCompliance = useMemo(() => {
    if (!selectedDonorProfile || !project) return null;
    return evaluateDonorCompliance({
      donorProfile: selectedDonorProfile,
      project,
      budgetPlan,
      categories: effectiveCategories,
      letterValidation: activeLetterValidation,
      providedAttachments: docAnalyses.map((d) => d.fileName),
    });
  }, [selectedDonorProfile, project, budgetPlan, effectiveCategories, activeLetterValidation, docAnalyses]);

  const handleSaveDonorProfile = async () => {
    if (!editingDonor || !canManageDonors) return;
    setDonorSaving(true);
    setDonorNotice(null);
    try {
      const sanitized = sanitizeDonorProfileInput(
        editingDonor,
        organizationId || 'demo',
        currentUser?.uid || 'demo_user'
      );
      const isNew = !donorProfiles.some((d) => d.id === sanitized.id);
      if (workspaceMode === 'organization' && organizationId && currentUser) {
        await saveOrgDonorProfile(organizationId, currentUser, sanitized, isNew);
        const refreshed = await listOrgDonorProfiles(organizationId);
        setDonorProfiles(refreshed);
      } else {
        const nextList = saveDemoDonorProfile(sanitized);
        setDonorProfiles(nextList);
      }
      setSelectedDonorId(sanitized.id);
      setEditingDonor(null);
      setDonorNotice(
        lang === 'ar'
          ? `تم حفظ ملف المانح "${sanitized.name}" بنجاح.`
          : `Saved donor profile "${sanitized.name}".`
      );
    } catch (err) {
      setDonorNotice(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'تعذّر حفظ ملف المانح.'
          : 'Failed to save donor profile.'
      );
    } finally {
      setDonorSaving(false);
    }
  };

  const handleDeleteDonorProfile = async (donorId: string) => {
    if (!canDeleteDonors) return;
    try {
      if (workspaceMode === 'organization' && organizationId) {
        await deleteOrgDonorProfile(organizationId, donorId);
        const refreshed = await listOrgDonorProfiles(organizationId);
        setDonorProfiles(refreshed);
      } else {
        const nextList = deleteDemoDonorProfile(donorId, organizationId || 'demo');
        setDonorProfiles(nextList);
      }
      if (selectedDonorId === donorId) setSelectedDonorId('');
      if (editingDonor?.id === donorId) setEditingDonor(null);
    } catch (err) {
      setDonorNotice(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'تعذّر حذف ملف المانح.'
          : 'Failed to delete donor profile.'
      );
    }
  };

  const buildPlainReportText = () => {
    if (!project) return '';
    if (activeTab === 'letter') {
      return aiPolishedBody || defaultLetterText;
    }
    if (activeTab === 'documents') {
      const header = `${lang === 'ar' ? 'سِياج AI — تقرير تحليل المستندات والاعتماد البشري' : 'SIYAJ AI — DOCUMENT ANALYSIS & APPROVAL AUDIT REPORT'}
${t.brandTagline}
${t.reports.generatedOn}: ${new Date().toISOString().slice(0, 10)}
${settings.organizationName}
Project: ${project.name} (${project.currency})
Analyzed Files: ${docAnalyses.length} | Conflicts: ${docReconciliation.conflicts.length} | Approvals Logged: ${docApprovals.length}
`;
      const docSections =
        docAnalyses.length > 0
          ? docAnalyses
              .map((a) => {
                const summary = lang === 'ar' ? a.executiveSummaryAr : a.executiveSummaryEn;
                const candLines = a.candidates
                  .slice(0, 20)
                  .map(
                    (c) =>
                      `  * [${c.kind}] ${c.label}: ${c.numericValue.toLocaleString()} ${c.unitOrCurrency} (${c.provenance.location})`
                  )
                  .join('\n');
                return `--- ${a.fileName} (${a.parserUsed}) ---\n${summary}\n${candLines || '  (No structured figures)'}`;
              })
              .join('\n\n')
          : lang === 'ar'
          ? 'لا توجد تحليلات مستندات مسجلة لهذا المشروع بعد.'
          : 'No analyzed documents recorded for this project yet.';

      const approvalLines =
        docApprovals.length > 0
          ? docApprovals
              .map(
                (ap) =>
                  `- ${ap.approvedAt.slice(0, 10)} | ${ap.approvedByEmail} | Files: ${ap.sourceFileNames.join(', ')} | Applied: ${ap.appliedItems.length} | Original: ${ap.impactSummary.previousOriginalBudget.toLocaleString()} -> ${ap.impactSummary.newOriginalBudget.toLocaleString()} | Ceiling: ${ap.impactSummary.previousAvailableCeiling.toLocaleString()} -> ${ap.impactSummary.newAvailableCeiling.toLocaleString()}`
              )
              .join('\n')
          : lang === 'ar'
          ? 'لا توجد اعتمادات بشرية مسجلة لهذا المشروع بعد.'
          : 'No human approval snapshots recorded yet.';

      return `${header}\n${docSections}\n\nApproval Audit Trail:\n${approvalLines}\n`;
    }

    const categoryLines = effectiveCategories
      .map(
        (c) =>
          `- ${c.label} [${t.priorityClasses[classifyCategoryPriority(c)]}]: Before ${formatMoney(
            c.originalAmount,
            project.currency,
            lang
          )} -> After ${formatMoney(c.revisedAmount, project.currency, lang)} (${c.notes || '—'})`
      )
      .join('\n');

    return `${t.reports.reportHeaderTitle}
${t.brandTagline}
${t.reports.generatedOn}: ${new Date().toISOString().slice(0, 10)}
${settings.organizationName}

Project: ${project.name}
Sector: ${t.sectors[project.sector]}
Before Shock (Original): ${formatMoney(totalOriginal, project.currency, lang)}
Available Ceiling: ${formatMoney(ceiling, project.currency, lang)}
After Shock (Revised): ${formatMoney(totalRevised, project.currency, lang)}
${t.reports.balanceStatusLabel}: ${t.balanceStatuses[balanceCheck.status]}
${adoptedScenario ? `Selected Scenario: ${t.scenarioTypes[adoptedScenario.type]} — ${adoptedScenario.title}` : ''}

${latestCrisis ? `Crisis: ${latestCrisis.title}\n${latestCrisis.description}` : t.reports.noCrisisWarning}

Budget Ledger:
${categoryLines}
`;
  };

  const handleCopyToClipboard = async () => {
    const text = buildPlainReportText();
    if (!text) return;
    setCopyNotice(null);

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        setCopiedFlag(true);
        setTimeout(() => setCopiedFlag(false), 2500);
        return;
      }
      throw new Error('Clipboard API unavailable');
    } catch {
      // Explicit textarea fallback for sandboxed iframes / restricted permissions
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) {
          setCopiedFlag(true);
          setTimeout(() => setCopiedFlag(false), 2500);
          return;
        }
      } catch {
        // Fall through to explicit user feedback
      }
      setCopyNotice(
        lang === 'ar'
          ? 'تعذّر النسخ التلقائي إلى الحافظة في هذا المتصفح؛ استخدم زر «تنزيل .txt» بدلاً من ذلك.'
          : 'Automatic clipboard copy is blocked in this browser frame; use "Download .txt" instead.'
      );
    }
  };

  const handlePolishWithAi = async () => {
    if (!project) return;
    if (workspaceMode !== 'organization') {
      setPolishNotice(st.rbac.demoAiBlockedDesc);
      return;
    }
    if (!canRunAi) {
      setPolishNotice(st.rbac.roleNoAiDesc);
      return;
    }
    setIsPolishing(true);
    setPolishNotice(null);
    try {
      const idToken = await getFreshIdToken?.();
      if (!idToken || !organizationId) {
        throw new Error('Missing authenticated organization session.');
      }
      const allowedSourceNumbers = letterSourceParams
        ? buildAllowedSourceNumbers(letterSourceParams)
        : [];
      const res = await polishLetterWithGemini({
        idToken,
        organizationId,
        projectId: project.id,
        crisisId: latestCrisis?.id,
        language: lang,
        recipient,
        organizationName: settings.organizationName,
        directorName: settings.directorName,
        directorTitle: settings.directorTitle,
        projectSummary: `${project.name} (${t.sectors[project.sector]}), Original Budget: ${formatMoney(totalOriginal, project.currency, lang)}, Progress: ${project.progress}%`,
        crisisSummary: latestCrisis
          ? `${latestCrisis.title} (${t.crisisTypes[latestCrisis.crisisType]}), Cost Impact: ${formatMoney(latestCrisis.costImpact, project.currency, lang)}, Delay: ${latestCrisis.scheduleDelayDays} days. ${latestCrisis.description}`
          : 'Routine preventive realignment.',
        scenarioSummary: adoptedScenario
          ? `${adoptedScenario.title}: ${adoptedScenario.summary}`
          : 'Budget containment and milestone protection.',
        budgetSummary: `Available Ceiling: ${formatMoney(ceiling, project.currency, lang)}, Total Revised: ${formatMoney(totalRevised, project.currency, lang)}.`,
        minWords: effectiveLetterBounds.minWords,
        maxWords: effectiveLetterBounds.maxWords,
        donorProfileName: selectedDonorProfile?.name,
        donorAdminCapPct: selectedDonorProfile?.adminBudgetCapPct ?? null,
        donorTemplateNote: selectedDonorProfile?.isBlankTemplate
          ? lang === 'ar'
            ? 'قالب قابل للتعبئة — لم تُستكمل جميع شروط المانح بعد.'
            : 'Fillable template — verify unprovided donor requirements prior to submission.'
          : undefined,
        allowedSourceNumbers,
      });
      setAiPolishedBody(res.letterText);
      setAiPolishedValidation(res.validation || null);
    } catch (err) {
      setPolishNotice(err instanceof Error ? err.message : t.reports.aiPolishUnavailable);
    } finally {
      setIsPolishing(false);
    }
  };

  const handleDownloadText = () => {
    if (!project) return;
    const content = buildPlainReportText();
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `siyaj-ai-${activeTab}-${project.id}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!project) {
    return (
      <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-12 text-center space-y-4">
        <SiyajLogo size="sm" lang={lang} hideTextMeta className="justify-center" />
        <p className="text-sm text-[var(--siyaj-muted)]">{t.budget.noProjectsDesc}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Screen-only Controls */}
      <div className="no-print space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-[var(--siyaj-ink)] tracking-tight">
              {t.reports.title}
            </h1>
            <p className="text-sm text-[var(--siyaj-muted)] mt-1">{t.reports.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleCopyToClipboard()}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] hover:border-[var(--siyaj-brand-border)] border border-[var(--siyaj-border)] rounded-lg cursor-pointer whitespace-nowrap"
            >
              {copiedFlag ? (
                <Check className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
              )}
              <span>{copiedFlag ? t.reports.copiedToast : t.reports.copyTextBtn}</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadText}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] hover:border-[var(--siyaj-brand-border)] border border-[var(--siyaj-border)] rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
              <span>{t.reports.downloadTxtBtn}</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t.reports.printPdfBtn}</span>
            </button>
          </div>
        </div>

        {copyNotice && (
          <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-xl px-4 py-2.5 text-xs text-[var(--siyaj-warning)]">
            {copyNotice}
          </div>
        )}

        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 shadow-xs">
          <div className="min-w-[260px] flex-1">
            <label className="block text-xs font-medium text-[var(--siyaj-muted)] mb-1.5">
              {t.reports.selectProjectLabel}
            </label>
            <select
              value={project.id}
              onChange={(e) => {
                setSelectedProjectId(e.target.value);
                setAiPolishedBody(null);
                setPolishNotice(null);
              }}
              className="w-full max-w-md bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('report')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'report'
                  ? 'bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] font-semibold'
                  : 'text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)]'
              }`}
            >
              {t.reports.tabRecoveryReport}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('letter')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'letter'
                  ? 'bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] font-semibold'
                  : 'text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)]'
              }`}
            >
              {t.reports.tabJustificationLetter}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('documents')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'documents'
                  ? 'bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] font-semibold'
                  : 'text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)]'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {lang === 'ar' ? 'تقرير تحليل المستندات' : 'Document Analysis Report'}
                {docAnalyses.length > 0 ? ` (${docAnalyses.length})` : ''}
              </span>
            </button>
          </div>
        </div>

        {/* Phase 3: Extensible Donor Profiles & Fillable Compliance Templates */}
        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[240px]">
              <label className="text-xs font-semibold text-[var(--siyaj-ink)] whitespace-nowrap">
                {lang === 'ar' ? 'ملف الجهة المانحة وقواعد الامتثال:' : 'Donor Profile & Compliance:'}
              </label>
              <select
                value={selectedDonorProfile?.id || ''}
                onChange={(e) => {
                  setSelectedDonorId(e.target.value);
                  setAiPolishedBody(null);
                  setAiPolishedValidation(null);
                }}
                className="flex-1 max-w-sm bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-1.5 text-xs text-[var(--siyaj-ink)]"
              >
                <option value="">
                  {lang === 'ar' ? 'بدون ملف مانح محدد (قالب عام)' : 'No Specific Donor (Generic Template)'}
                </option>
                {donorProfiles.map((dp) => (
                  <option key={dp.id} value={dp.id}>
                    {dp.name}
                    {dp.isBlankTemplate ? (lang === 'ar' ? ' [قالب قابل للتعبئة]' : ' [Fillable Template]') : ''}
                    {typeof dp.adminBudgetCapPct === 'number'
                      ? ` · ${lang === 'ar' ? 'سقف إداري' : 'Admin Cap'} ${dp.adminBudgetCapPct}%`
                      : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              {canManageDonors && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingDonor(
                      createBlankDonorProfileTemplate({
                        organizationId: organizationId || 'demo',
                        actorUid: currentUser?.uid || 'demo_user',
                        currency: project.currency,
                      })
                    );
                    setShowDonorManager(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[var(--siyaj-brand-soft)] text-[var(--siyaj-brand-text)] border border-[var(--siyaj-brand-border)] rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{lang === 'ar' ? 'قالب مانح جديد' : 'New Donor Template'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowDonorManager((v) => !v)}
                className="px-3 py-1.5 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-lg cursor-pointer"
              >
                {showDonorManager
                  ? lang === 'ar'
                    ? 'إخفاء الإدارة'
                    : 'Hide Manager'
                  : lang === 'ar'
                  ? `إدارة المانحين (${donorProfiles.length})`
                  : `Manage Donors (${donorProfiles.length})`}
              </button>
            </div>
          </div>

          {donorNotice && (
            <div className="text-xs text-[var(--siyaj-brand-text)] bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2">
              {donorNotice}
            </div>
          )}

          {donorCompliance && (
            <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-[var(--siyaj-ink)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--siyaj-brand-text)] shrink-0" />
                  <span>
                    {donorCompliance.donorName} —{' '}
                    {donorCompliance.compliant
                      ? lang === 'ar'
                        ? 'متوافق بالكامل'
                        : 'Compliant'
                      : donorCompliance.violationsEn.length > 0
                      ? lang === 'ar'
                        ? 'غير متوافق مع شروط المانح'
                        : 'Non-Compliant'
                      : lang === 'ar'
                      ? 'قالب غير مكتمل (شروط ناقصة)'
                      : 'Incomplete Template (Unprovided Rules)'}
                  </span>
                </div>
                <span className="font-mono-nums text-[11px] text-[var(--siyaj-muted)]">
                  {lang === 'ar' ? 'المصروفات الإدارية:' : 'Admin Share:'}{' '}
                  {donorCompliance.actualAdminSharePct ?? 0}%
                  {donorCompliance.donorAdminCapPct !== null
                    ? ` / ${donorCompliance.donorAdminCapPct}%`
                    : ''}
                </span>
              </div>

              {(lang === 'ar'
                ? donorCompliance.missingTemplateRequirementsAr
                : donorCompliance.missingTemplateRequirementsEn
              ).length > 0 && (
                <div className="text-[11px] text-[var(--siyaj-warning)] space-y-0.5">
                  <div className="font-semibold">
                    {lang === 'ar'
                      ? 'متطلبات غير مملوءة في ملف المانح (لا تُفترض تلقائياً):'
                      : 'Unprovided donor requirements (never invented automatically):'}
                  </div>
                  <ul className="list-disc ps-4">
                    {(lang === 'ar'
                      ? donorCompliance.missingTemplateRequirementsAr
                      : donorCompliance.missingTemplateRequirementsEn
                    ).map((m, idx) => (
                      <li key={idx}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              {(lang === 'ar' ? donorCompliance.violationsAr : donorCompliance.violationsEn)
                .length > 0 && (
                <div className="text-[11px] text-[var(--siyaj-danger)] space-y-0.5">
                  <ul className="list-disc ps-4">
                    {(lang === 'ar'
                      ? donorCompliance.violationsAr
                      : donorCompliance.violationsEn
                    ).map((v, idx) => (
                      <li key={idx}>{v}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {showDonorManager && (
            <div className="pt-3 border-t border-[var(--siyaj-border)] space-y-3 text-xs">
              <p className="text-[11px] text-[var(--siyaj-muted)]">
                {lang === 'ar'
                  ? 'جميع القوالب قابلة للتخصيص بالكامل لكل مؤسسة دون افتراض أو اختلاق شروط جهات مانحة خارجية غير مزودة.'
                  : 'All donor profiles are customizable per organization; blank templates never invent external donor rules.'}
              </p>

              {donorProfiles.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {donorProfiles.map((dp) => (
                    <div
                      key={dp.id}
                      className="flex items-center gap-2 px-2.5 py-1.5 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg"
                    >
                      <button
                        type="button"
                        onClick={() => setEditingDonor({ ...dp })}
                        className="font-medium text-[var(--siyaj-ink)] hover:text-[var(--siyaj-brand-text)] cursor-pointer"
                      >
                        {dp.name}
                      </button>
                      {canDeleteDonors && (
                        <button
                          type="button"
                          aria-label="Delete donor profile"
                          onClick={() => void handleDeleteDonorProfile(dp.id)}
                          className="text-[var(--siyaj-danger)] hover:opacity-80 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {editingDonor && canManageDonors && (
                <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-brand-border)] rounded-lg p-4 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'اسم الجهة المانحة' : 'Donor Name'}
                      </label>
                      <input
                        type="text"
                        value={editingDonor.name}
                        onChange={(e) =>
                          setEditingDonor({ ...editingDonor, name: e.target.value })
                        }
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'الرمز المختصر (اختياري)' : 'Short Code (optional)'}
                      </label>
                      <input
                        type="text"
                        value={editingDonor.code || ''}
                        onChange={(e) =>
                          setEditingDonor({ ...editingDonor, code: e.target.value })
                        }
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'سقف المصروفات الإدارية (%)' : 'Max Admin Expense Share (%)'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        placeholder={lang === 'ar' ? 'غير محدد' : 'Unset'}
                        value={editingDonor.adminBudgetCapPct ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          setEditingDonor({
                            ...editingDonor,
                            adminBudgetCapPct: raw === '' ? null : Number(raw),
                          });
                        }}
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs font-mono-nums text-[var(--siyaj-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'العملة المعتمدة للمانح' : 'Preferred Currency'}
                      </label>
                      <select
                        value={editingDonor.currency}
                        onChange={(e) =>
                          setEditingDonor({
                            ...editingDonor,
                            currency: e.target.value as CurrencyCode,
                          })
                        }
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      >
                        {(['USD', 'EUR', 'JOD', 'SAR', 'AED', 'EGP', 'LBP', 'TRY', 'YER'] as CurrencyCode[]).map(
                          (c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          )
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'الحد الأدنى لكلمات الخطاب' : 'Letter Min Words'}
                      </label>
                      <input
                        type="number"
                        min={80}
                        max={2000}
                        value={editingDonor.wordLimitMin ?? ''}
                        placeholder="200"
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          setEditingDonor({
                            ...editingDonor,
                            wordLimitMin: raw === '' ? null : Number(raw),
                          });
                        }}
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs font-mono-nums text-[var(--siyaj-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar' ? 'الحد الأقصى لكلمات الخطاب' : 'Letter Max Words'}
                      </label>
                      <input
                        type="number"
                        min={120}
                        max={2500}
                        value={editingDonor.wordLimitMax ?? ''}
                        placeholder="450"
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          setEditingDonor({
                            ...editingDonor,
                            wordLimitMax: raw === '' ? null : Number(raw),
                          });
                        }}
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs font-mono-nums text-[var(--siyaj-ink)]"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar'
                          ? 'متطلبات الامتثال والتقارير (سطر لكل قاعدة)'
                          : 'Compliance & Reporting Rules (one per line)'}
                      </label>
                      <textarea
                        rows={3}
                        value={editingDonor.complianceRequirements.join('\n')}
                        onChange={(e) =>
                          setEditingDonor({
                            ...editingDonor,
                            complianceRequirements: e.target.value
                              .split('\n')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[var(--siyaj-muted)] mb-1">
                        {lang === 'ar'
                          ? 'المرفقات المطلوبة (سطر لكل مرفق)'
                          : 'Required Attachments (one per line)'}
                      </label>
                      <textarea
                        rows={3}
                        value={editingDonor.requiredAttachments.join('\n')}
                        onChange={(e) =>
                          setEditingDonor({
                            ...editingDonor,
                            requiredAttachments: e.target.value
                              .split('\n')
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        className="w-full bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-md px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-[var(--siyaj-ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!editingDonor.isBlankTemplate}
                        onChange={(e) =>
                          setEditingDonor({ ...editingDonor, isBlankTemplate: !e.target.checked })
                        }
                      />
                      <span>
                        {lang === 'ar'
                          ? 'تأكيد اكتمال تعبئة شروط هذا المانح من وثائقه الرسمية'
                          : 'Mark donor rules as verified from official donor guidelines'}
                      </span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingDonor(null)}
                        className="px-3 py-1.5 text-xs bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-md cursor-pointer"
                      >
                        {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                      </button>
                      <button
                        type="button"
                        disabled={donorSaving}
                        onClick={() => void handleSaveDonorProfile()}
                        className="px-3.5 py-1.5 text-xs font-semibold bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] rounded-md cursor-pointer disabled:opacity-50"
                      >
                        {donorSaving
                          ? lang === 'ar'
                            ? 'جارٍ الحفظ...'
                            : 'Saving...'
                          : lang === 'ar'
                          ? 'حفظ ملف المانح'
                          : 'Save Donor Profile'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {activeTab === 'letter' && (
          <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 space-y-4 shadow-xs">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-5">
                <label className="block text-xs font-medium text-[var(--siyaj-muted)] mb-1.5">
                  {t.reports.recipientLabel}
                </label>
                <input
                  type="text"
                  value={recipient}
                  onChange={(e) => {
                    setRecipient(e.target.value);
                    setAiPolishedBody(null);
                    setAiPolishedValidation(null);
                  }}
                  className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
                />
              </div>
              <div className="md:col-span-4">
                <label className="block text-xs font-medium text-[var(--siyaj-muted)] mb-1.5">
                  {t.reports.subjectLabel}
                </label>
                <input
                  type="text"
                  value={customSubject}
                  onChange={(e) => {
                    setCustomSubject(e.target.value);
                    setAiPolishedBody(null);
                    setAiPolishedValidation(null);
                  }}
                  placeholder={project.name}
                  className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)] placeholder:text-[var(--siyaj-muted)] focus:outline-none focus:border-[var(--siyaj-brand)]"
                />
              </div>
              <div className="md:col-span-3">
                <button
                  type="button"
                  disabled={isPolishing || workspaceMode !== 'organization' || !canRunAi}
                  onClick={() => void handlePolishWithAi()}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-text)] bg-[var(--siyaj-brand-soft)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed border border-[var(--siyaj-brand-border)] rounded-lg transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isPolishing ? t.reports.polishingLoading : t.reports.polishWithAiBtn}</span>
                </button>
              </div>
            </div>

            {/* Phase 6: Word Length Preset & Custom Bounds + Live 9-Section Validation */}
            <div className="pt-3 border-t border-[var(--siyaj-border)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-medium text-[var(--siyaj-muted)]">
                  {lang === 'ar' ? 'طول الخطاب الموحد:' : 'Unified Letter Length:'}
                </span>
                <select
                  value={lengthPreset}
                  onChange={(e) => {
                    setLengthPreset(e.target.value as JustificationLetterLengthPreset);
                    setAiPolishedBody(null);
                    setAiPolishedValidation(null);
                  }}
                  className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                >
                  <option value="concise">
                    {lang === 'ar' ? 'موجز (120–260 كلمة)' : 'Concise (120–260 words)'}
                  </option>
                  <option value="standard">
                    {lang === 'ar' ? 'قياسي (200–450 كلمة)' : 'Standard (200–450 words)'}
                  </option>
                  <option value="detailed">
                    {lang === 'ar' ? 'مفصل (300–700 كلمة)' : 'Detailed (300–700 words)'}
                  </option>
                  <option value="custom">
                    {lang === 'ar' ? 'مخصص...' : 'Custom Bounds...'}
                  </option>
                </select>
                {lengthPreset === 'custom' && (
                  <div className="flex items-center gap-1.5 font-mono-nums">
                    <input
                      type="number"
                      min={80}
                      max={1500}
                      value={customMinWords}
                      onChange={(e) => setCustomMinWords(Math.max(80, Number(e.target.value) || 80))}
                      className="w-20 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-md px-2 py-1 text-xs"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      min={120}
                      max={2000}
                      value={customMaxWords}
                      onChange={(e) =>
                        setCustomMaxWords(Math.max(customMinWords + 40, Number(e.target.value) || 450))
                      }
                      className="w-20 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-md px-2 py-1 text-xs"
                    />
                  </div>
                )}
              </div>

              {activeLetterValidation && (
                <div className="flex flex-wrap items-center gap-3 font-mono-nums text-[11px]">
                  <span
                    className={
                      activeLetterValidation.missingSectionIds.length === 0
                        ? 'text-[var(--siyaj-success)] font-semibold'
                        : 'text-[var(--siyaj-danger)] font-semibold'
                    }
                  >
                    {lang === 'ar' ? 'الأقسام الإلزامية:' : 'Mandatory Sections:'}{' '}
                    {9 - activeLetterValidation.missingSectionIds.length}/9
                  </span>
                  <span
                    className={
                      activeLetterValidation.withinWordBounds
                        ? 'text-[var(--siyaj-success)] font-semibold'
                        : 'text-[var(--siyaj-warning)] font-semibold'
                    }
                  >
                    {lang === 'ar' ? 'الكلمات:' : 'Words:'} {activeLetterValidation.wordCount} (
                    {activeLetterValidation.minWords}–{activeLetterValidation.maxWords})
                  </span>
                  <span
                    className={
                      activeLetterValidation.unverifiedNumbers.length === 0
                        ? 'text-[var(--siyaj-success)] font-semibold'
                        : 'text-[var(--siyaj-warning)] font-semibold'
                    }
                  >
                    {activeLetterValidation.unverifiedNumbers.length === 0
                      ? lang === 'ar'
                        ? 'الأرقام مطابقة للمصدر'
                        : 'Numbers Source-Verified'
                      : lang === 'ar'
                      ? `أرقام للمراجعة: ${activeLetterValidation.unverifiedNumbers.length}`
                      : `Numbers to verify: ${activeLetterValidation.unverifiedNumbers.length}`}
                  </span>
                </div>
              )}
            </div>

            {activeLetterValidation &&
              ((lang === 'ar' ? activeLetterValidation.warningsAr : activeLetterValidation.warningsEn)
                .length > 0) && (
                <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-lg px-3 py-2 text-[11px] text-[var(--siyaj-warning)] flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <ul className="list-disc ps-4 space-y-0.5">
                    {(lang === 'ar'
                      ? activeLetterValidation.warningsAr
                      : activeLetterValidation.warningsEn
                    ).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

            {workspaceMode === 'demo' && (
              <div className="text-xs text-[var(--siyaj-warning)]">
                {st.rbac.demoAiBlockedTitle}: {st.rbac.demoAiBlockedDesc}
              </div>
            )}
            {workspaceMode === 'organization' && !canRunAi && (
              <div className="text-xs text-[var(--siyaj-muted)]">{st.rbac.roleNoAiDesc}</div>
            )}
            {polishNotice && (
              <div className="text-xs text-[var(--siyaj-warning)]">{polishNotice}</div>
            )}
          </div>
        )}
      </div>

      {/* Printable Document Area */}
      <article className="print-document bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-8 space-y-6 shadow-xs">
        {/* Document Letterhead with SIYAJ AI Brand */}
        <header className="border-b border-[var(--siyaj-border)] pb-5 flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-3">
            <SiyajLogo size="sm" lang={lang} showArabicName showTagline />
            <div>
              <div className="text-xs font-semibold text-[var(--siyaj-brand-text)] tracking-wide">
                {settings.organizationName}
              </div>
              <h2 className="text-xl font-bold text-[var(--siyaj-ink)] mt-1">
                {activeTab === 'report'
                  ? t.reports.reportHeaderTitle
                  : activeTab === 'letter'
                  ? t.reports.tabJustificationLetter
                  : lang === 'ar'
                  ? 'سِياج AI — تقرير تحليل المستندات والاعتماد البشري'
                  : 'SIYAJ AI — DOCUMENT ANALYSIS & APPROVAL REPORT'}
              </h2>
            </div>
          </div>
          <div className="text-xs font-mono-nums text-[var(--siyaj-muted)] print-muted text-end space-y-1">
            <div>
              {t.reports.generatedOn}: {formatShortDate(new Date().toISOString(), lang)}
            </div>
            <div>
              {project.currency} ·{' '}
              {workspaceMode === 'organization' ? st.auth.liveOrgBadge : t.demoBadge}
            </div>
            <div className="pt-1">
              <BalanceStatusLabel
                status={balanceCheck.status}
                label={`${t.reports.balanceStatusLabel}: ${t.balanceStatuses[balanceCheck.status]}`}
              />
            </div>
          </div>
        </header>

        {activeTab === 'report' ? (
          <div className="space-y-6">
            {/* 1. Project Overview */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                {t.reports.projectOverviewSection}
              </h3>
              <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <div className="text-[var(--siyaj-muted)] print-muted">{t.projects.nameLabel}</div>
                  <div className="font-semibold text-[var(--siyaj-ink)] mt-0.5 flex items-center gap-2 flex-wrap">
                    <span>{lang === 'ar' ? (project.nameAr || project.name) : (project.nameEn || project.name)}</span>
                    {project.isDemo && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--siyaj-warning-soft)] text-[var(--siyaj-warning)] border border-[var(--siyaj-warning-border)]">
                        {lang === 'ar' ? 'مشروع تجريبي · Demo' : 'Demo Project'}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--siyaj-muted)] print-muted">{t.projects.sectorLabel}</div>
                  <div className="font-semibold text-[var(--siyaj-ink)] mt-0.5">
                    {t.sectors[project.sector]}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--siyaj-muted)] print-muted">{t.budget.originalCol}</div>
                  <div className="font-mono-nums font-semibold text-[var(--siyaj-ink)] mt-0.5">
                    {formatMoney(project.originalBudget, project.currency, lang)}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--siyaj-muted)] print-muted">
                    {t.projects.progressLabel}
                  </div>
                  <div className="font-mono-nums font-semibold text-[var(--siyaj-ink)] mt-0.5">
                    {project.progress}% ({t.projectStatuses[project.status]})
                  </div>
                </div>
              </div>
              <p className="text-sm text-[var(--siyaj-muted)] leading-relaxed">
                {project.description}
              </p>
            </section>

            {/* 2. Crisis Summary */}
            <section className="space-y-2.5">
              <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                {t.reports.crisisSummarySection}
              </h3>
              {latestCrisis ? (
                <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 space-y-2 text-sm">
                  <div className="font-semibold text-[var(--siyaj-ink)]">
                    {latestCrisis.title} ({t.crisisTypes[latestCrisis.crisisType]})
                  </div>
                  <p className="text-xs text-[var(--siyaj-muted)] leading-relaxed">
                    {latestCrisis.description}
                  </p>
                  <div className="text-xs font-mono-nums text-[var(--siyaj-warning)] pt-1">
                    {t.crisis.costImpactLabel}:{' '}
                    {formatMoney(latestCrisis.costImpact, project.currency, lang)} ·{' '}
                    {t.crisis.scheduleDelayLabel}: +{latestCrisis.scheduleDelayDays}{' '}
                    {t.crisis.daysUnit}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[var(--siyaj-muted)] print-muted">
                  {t.reports.noCrisisWarning}
                </p>
              )}
            </section>

            {/* 3. Adopted Scenario */}
            {adoptedScenario && (
              <section className="space-y-2.5">
                <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                  {t.reports.adoptedScenarioSection}
                </h3>
                <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 space-y-3">
                  <div className="text-sm font-semibold text-[var(--siyaj-ink)]">
                    {t.scenarioTypes[adoptedScenario.type]} — {adoptedScenario.title}
                  </div>
                  <p className="text-xs text-[var(--siyaj-muted)] leading-relaxed">
                    {adoptedScenario.summary}
                  </p>
                  <ul className="space-y-1 text-xs text-[var(--siyaj-muted)] list-disc ps-4">
                    {adoptedScenario.recommendedActions.map((a, i) => (
                      <li key={i}>
                        {a.action} ({a.owner} · {a.timeframe})
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}

            {/* 4. Before Shock vs After Shock Budget Ledger */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                  {t.reports.budgetComparisonSection}
                </h3>
                <span
                  className={`text-xs font-mono-nums ${
                    isArithmeticValid
                      ? 'text-[var(--siyaj-success)]'
                      : 'text-[var(--siyaj-danger)]'
                  }`}
                >
                  {isArithmeticValid
                    ? t.reports.arithmeticVerified
                    : t.reports.arithmeticOverrun}
                </span>
              </div>

              {effectiveCategories.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)] print-muted">
                        <th className="py-2 text-start font-medium">{t.budget.categoryCol}</th>
                        <th className="py-2 text-start font-medium">{t.budget.priorityClassCol}</th>
                        <th className="py-2 text-end font-medium">{t.budget.originalCol}</th>
                        <th className="py-2 text-end font-medium">{t.budget.revisedCol}</th>
                        <th className="py-2 text-end font-medium">{t.budget.varianceCol}</th>
                        <th className="py-2 text-start font-medium ps-4">{t.budget.notesCol}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--siyaj-border)]">
                      {effectiveCategories.map((cat) => {
                        const priorityClass = classifyCategoryPriority(cat);
                        const diff = cat.revisedAmount - cat.originalAmount;
                        return (
                          <tr key={cat.id}>
                            <td className="py-2 font-medium text-[var(--siyaj-ink)]">
                              {cat.label}
                            </td>
                            <td className="py-2">
                              <PriorityClassLabel
                                priorityClass={priorityClass}
                                label={t.priorityClasses[priorityClass]}
                              />
                            </td>
                            <td className="py-2 text-end font-mono-nums text-[var(--siyaj-muted)]">
                              {formatMoney(cat.originalAmount, project.currency, lang)}
                            </td>
                            <td className="py-2 text-end font-mono-nums text-[var(--siyaj-ink)]">
                              {formatMoney(cat.revisedAmount, project.currency, lang)}
                            </td>
                            <td className="py-2 text-end font-mono-nums text-[var(--siyaj-muted)]">
                              {diff >= 0 ? '+' : ''}
                              {formatMoney(diff, project.currency, lang)}
                            </td>
                            <td className="py-2 ps-4 text-[var(--siyaj-muted)] print-muted">
                              {cat.notes || '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-[var(--siyaj-border)] font-bold text-[var(--siyaj-ink)]">
                        <td className="py-2.5" colSpan={2}>
                          {t.budget.totalRowLabel}
                        </td>
                        <td className="py-2.5 text-end font-mono-nums">
                          {formatMoney(totalOriginal, project.currency, lang)}
                        </td>
                        <td className="py-2.5 text-end font-mono-nums">
                          {formatMoney(totalRevised, project.currency, lang)}
                        </td>
                        <td className="py-2.5 text-end font-mono-nums">
                          {totalRevised - totalOriginal >= 0 ? '+' : ''}
                          {formatMoney(totalRevised - totalOriginal, project.currency, lang)}
                        </td>
                        <td className="py-2.5 ps-4 font-mono-nums">
                          {t.budget.availableCeiling}:{' '}
                          {formatMoney(ceiling, project.currency, lang)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </section>

            {/* 5. Assumptions */}
            {budgetPlan && budgetPlan.assumptions.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                  {t.reports.assumptionsSection}
                </h3>
                <ul className="space-y-1 text-xs text-[var(--siyaj-muted)] list-disc ps-4">
                  {budgetPlan.assumptions.map((a, idx) => (
                    <li key={idx}>{a}</li>
                  ))}
                </ul>
              </section>
            )}

            <footer className="pt-6 border-t border-[var(--siyaj-border)] text-xs text-[var(--siyaj-muted)] print-muted">
              <div>{t.reports.signatoryBlock}:</div>
              <div className="font-semibold text-[var(--siyaj-ink)] mt-1">
                {settings.directorName} · {settings.directorTitle}
              </div>
              <div>{settings.organizationName}</div>
            </footer>
          </div>
        ) : activeTab === 'letter' ? (
          <div className="space-y-6">
            <pre className="whitespace-pre-wrap font-sans text-sm leading-7 text-[var(--siyaj-ink)]">
              {activeLetterText}
            </pre>
          </div>
        ) : (
          <div className="space-y-6">
            {docReportError && (
              <div className="bg-[var(--siyaj-danger-soft)] border border-[var(--siyaj-danger-border)] rounded-lg px-4 py-3 text-xs text-[var(--siyaj-danger)]">
                {docReportError}
              </div>
            )}

            {/* Document Intelligence KPI Summary */}
            <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5">
                <div className="text-[var(--siyaj-muted)] print-muted">
                  {lang === 'ar' ? 'المستندات المحللة' : 'Analyzed Documents'}
                </div>
                <div className="font-mono-nums text-lg font-bold text-[var(--siyaj-ink)] mt-1">
                  {docAnalyses.length}
                </div>
              </div>
              <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5">
                <div className="text-[var(--siyaj-muted)] print-muted">
                  {lang === 'ar' ? 'البنود الرقمية المستخرجة' : 'Extracted Figures'}
                </div>
                <div className="font-mono-nums text-lg font-bold text-[var(--siyaj-ink)] mt-1">
                  {docAnalyses.reduce((sum, a) => sum + a.candidates.length, 0)}
                </div>
              </div>
              <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5">
                <div className="text-[var(--siyaj-muted)] print-muted">
                  {lang === 'ar' ? 'التعارضات المرصودة' : 'Conflicts Detected'}
                </div>
                <div className="font-mono-nums text-lg font-bold text-[var(--siyaj-warning)] mt-1">
                  {docReconciliation.conflicts.length}
                </div>
              </div>
              <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5">
                <div className="text-[var(--siyaj-muted)] print-muted">
                  {lang === 'ar' ? 'الاعتمادات البشرية الموثقة' : 'Human Approvals'}
                </div>
                <div className="font-mono-nums text-lg font-bold text-[var(--siyaj-brand-text)] mt-1">
                  {docApprovals.length}
                </div>
              </div>
            </section>

            {/* Cross-File Conflicts & Baseline Discrepancies */}
            {(docReconciliation.conflicts.length > 0 ||
              docReconciliation.baselineAlertsEn.length > 0) && (
              <section className="space-y-2.5">
                <h3 className="text-sm font-bold text-[var(--siyaj-warning)]">
                  {lang === 'ar'
                    ? 'التعارضات وتنبيهات المطابقة مع خط الأساس'
                    : 'Cross-File Conflicts & Baseline Drift Alerts'}
                </h3>
                <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-warning-border)] rounded-lg p-4 space-y-2 text-xs">
                  {(lang === 'ar'
                    ? docReconciliation.baselineAlertsAr
                    : docReconciliation.baselineAlertsEn
                  ).map((alert, idx) => (
                    <div key={`ba-${idx}`} className="text-[var(--siyaj-ink)]">
                      • {alert}
                    </div>
                  ))}
                  {docReconciliation.conflicts.map((conf) => (
                    <div key={conf.conflictId} className="pt-1 border-t border-[var(--siyaj-border)]">
                      <span className="font-semibold text-[var(--siyaj-ink)]">
                        {lang === 'ar' ? conf.metricLabelAr : conf.metricLabelEn}:{' '}
                      </span>
                      <span className="text-[var(--siyaj-muted)]">
                        {conf.entries
                          .map((e) => `${e.fileName} (${e.location}) = ${e.value.toLocaleString()}`)
                          .join(' | ')}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Analyzed Documents Detail */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)]">
                {lang === 'ar'
                  ? '1. تفاصيل المستندات المستخرجة ومصادر الإسناد'
                  : '1. Parsed Document Summaries & Provenance Citations'}
              </h3>

              {loadingDocReport ? (
                <p className="text-xs text-[var(--siyaj-muted)]">
                  {lang === 'ar' ? 'جاري تحميل تحليلات المستندات...' : 'Loading document analyses...'}
                </p>
              ) : docAnalyses.length === 0 ? (
                <div className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-5 text-xs text-[var(--siyaj-muted)]">
                  {lang === 'ar'
                    ? 'لا توجد مستندات محللة لهذا المشروع بعد. ارفع ملفات المشروع من تبويب «الذكاء المستندي والاعتماد» في صفحة المشاريع.'
                    : 'No analyzed documents recorded for this project yet. Upload and analyze files from the Document Intelligence tab under Projects.'}
                </div>
              ) : (
                <div className="space-y-4">
                  {docAnalyses.map((analysis) => (
                    <div
                      key={analysis.docId}
                      className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--siyaj-border)] pb-2">
                        <div>
                          <div className="text-sm font-semibold text-[var(--siyaj-ink)]">
                            {analysis.fileName}
                          </div>
                          <div className="text-[11px] font-mono-nums text-[var(--siyaj-muted)]">
                            {analysis.parserUsed} · {analysis.pageOrSheetCount}{' '}
                            {analysis.extension === '.xlsx' || analysis.extension === '.csv'
                              ? lang === 'ar'
                                ? 'ورقة'
                                : 'sheet(s)'
                              : lang === 'ar'
                              ? 'صفحة/قسم'
                              : 'page(s)'}{' '}
                            · {analysis.extractedCharCount.toLocaleString()}{' '}
                            {lang === 'ar' ? 'حرفاً' : 'chars'}
                          </div>
                        </div>
                        <div className="text-[11px] font-mono-nums text-[var(--siyaj-brand-text)]">
                          {formatShortDate(analysis.analyzedAt, lang)}
                        </div>
                      </div>

                      <p className="text-xs text-[var(--siyaj-ink)] leading-relaxed">
                        {lang === 'ar' ? analysis.executiveSummaryAr : analysis.executiveSummaryEn}
                      </p>

                      {analysis.candidates.length > 0 && (
                        <div className="overflow-x-auto">
                          <table className="w-full text-[11px]">
                            <thead>
                              <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                                <th className="py-1.5 text-start font-medium">
                                  {lang === 'ar' ? 'البند' : 'Item'}
                                </th>
                                <th className="py-1.5 text-start font-medium">
                                  {lang === 'ar' ? 'النوع' : 'Kind'}
                                </th>
                                <th className="py-1.5 text-end font-medium">
                                  {lang === 'ar' ? 'القيمة' : 'Value'}
                                </th>
                                <th className="py-1.5 text-start font-medium ps-3">
                                  {lang === 'ar' ? 'الموقع المصدري' : 'Provenance'}
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--siyaj-border)]">
                              {analysis.candidates.slice(0, 15).map((cand) => (
                                <tr key={cand.candidateId}>
                                  <td className="py-1.5 font-medium text-[var(--siyaj-ink)]">
                                    {cand.label}
                                  </td>
                                  <td className="py-1.5 font-mono-nums text-[var(--siyaj-muted)]">
                                    {cand.kind}
                                  </td>
                                  <td className="py-1.5 text-end font-mono-nums text-[var(--siyaj-ink)]">
                                    {cand.numericValue.toLocaleString()} {cand.unitOrCurrency}
                                  </td>
                                  <td className="py-1.5 ps-3 text-[var(--siyaj-muted)]">
                                    {cand.provenance.location}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {(lang === 'ar' ? analysis.risksAr : analysis.risksEn).length > 0 && (
                        <div className="text-[11px] text-[var(--siyaj-warning)] space-y-0.5">
                          {(lang === 'ar' ? analysis.risksAr : analysis.risksEn).map((r, i) => (
                            <div key={i}>• {r}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Approval Audit Trail */}
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-[var(--siyaj-brand-text)] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>
                  {lang === 'ar'
                    ? '2. سجل الاعتماد البشري وتحديثات المحرك المالي'
                    : '2. Human Approval Audit Trail & Financial Engine Impact'}
                </span>
              </h3>

              {docApprovals.length === 0 ? (
                <p className="text-xs text-[var(--siyaj-muted)]">
                  {lang === 'ar'
                    ? 'لم يتم اعتماد تطبيق أي بيانات مستخرجة على المحرك المالي بعد (جميع الأرقام المستخرجة معزولة في مرحلة المعاينة حتى الاعتماد اليدوي).'
                    : 'No extracted document figures have been human-approved onto the Financial Engine yet (extracted values stay isolated in staging until human sign-off).'}
                </p>
              ) : (
                <div className="space-y-3">
                  {docApprovals.map((snap) => (
                    <div
                      key={snap.id}
                      className="print-surface bg-[var(--siyaj-canvas)] border border-[var(--siyaj-brand-border)] rounded-lg p-4 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--siyaj-ink)]">
                          {snap.approvedByEmail} · {formatShortDate(snap.approvedAt, lang)}
                        </span>
                        <span className="font-mono-nums text-[var(--siyaj-brand-text)]">
                          {snap.appliedItems.length}{' '}
                          {lang === 'ar' ? 'بنداً معتمداً' : 'approved item(s)'}
                        </span>
                      </div>
                      <div className="text-[var(--siyaj-muted)]">
                        {lang === 'ar' ? 'المصادر:' : 'Sources:'} {snap.sourceFileNames.join(', ')}
                      </div>
                      <div className="font-mono-nums text-[var(--siyaj-ink)]">
                        {lang === 'ar' ? 'الميزانية:' : 'Budget:'}{' '}
                        {snap.impactSummary.previousOriginalBudget.toLocaleString()} →{' '}
                        {snap.impactSummary.newOriginalBudget.toLocaleString()} {project.currency} ·{' '}
                        {lang === 'ar' ? 'السقف المتاح:' : 'Ceiling:'}{' '}
                        {snap.impactSummary.previousAvailableCeiling.toLocaleString()} →{' '}
                        {snap.impactSummary.newAvailableCeiling.toLocaleString()} {project.currency}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <footer className="pt-6 border-t border-[var(--siyaj-border)] text-xs text-[var(--siyaj-muted)] print-muted">
              <div>{t.reports.signatoryBlock}:</div>
              <div className="font-semibold text-[var(--siyaj-ink)] mt-1">
                {settings.directorName} · {settings.directorTitle}
              </div>
              <div>{settings.organizationName}</div>
            </footer>
          </div>
        )}
      </article>
    </div>
  );
};

