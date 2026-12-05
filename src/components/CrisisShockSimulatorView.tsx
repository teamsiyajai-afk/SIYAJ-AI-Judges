import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  BookmarkCheck,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Printer,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
  Zap,
} from 'lucide-react';
import type {
  BudgetRecoveryPlan,
  CrisisAssessment,
  CrisisShockAiAdvisorReport,
  CrisisShockInputs,
  DonorProfile,
  Language,
  OrgRole,
  Project,
  ShockScenarioId,
  ShockSimulationHistoryEntry,
  WorkspaceMode,
} from '../types';
import {
  TAIZ_WHEAT_MODEL_XLSX_URL,
  TAIZ_WHEAT_PROJECT_ID,
  createDefaultShockInputsForProject,
  generateCrisisShockMarkdownReport,
  runCrisisShockSimulation,
} from '../services/crisisShockEngine';
import { runCrisisShockAiAdvisor } from '../services/aiService';
import {
  appendDemoShockHistory,
  loadDemoDonorProfiles,
  loadDemoShockHistory,
} from '../services/donorProfileService';
import {
  appendOrgShockRun,
  listOrgDonorProfiles,
  listOrgShockRuns,
} from '../services/firestoreService';
import { formatMoney, formatShortDate } from '../services/storage';
import { SeverityLabel } from './StatusIndicator';

interface CrisisShockSimulatorViewProps {
  lang: Language;
  projects: Project[];
  crises: CrisisAssessment[];
  budgetPlans: BudgetRecoveryPlan[];
  workspaceMode: WorkspaceMode;
  activeOrgId?: string | null;
  currentUser?: User | null;
  orgRole?: OrgRole;
  getIdToken?: () => Promise<string | null>;
  initialProjectId?: string | null;
  onConsumeInitialProject?: () => void;
  onOpenBudgetForProject?: (projectId: string) => void;
}

export const CrisisShockSimulatorView: React.FC<CrisisShockSimulatorViewProps> = ({
  lang,
  projects,
  crises,
  budgetPlans,
  workspaceMode,
  activeOrgId,
  currentUser,
  orgRole = 'viewer',
  getIdToken,
  initialProjectId,
  onConsumeInitialProject,
  onOpenBudgetForProject,
}) => {
  const isAr = lang === 'ar';
  const canPersistHistory =
    workspaceMode !== 'organization' ||
    orgRole === 'owner' ||
    orgRole === 'project_manager' ||
    orgRole === 'financial_analyst';

  const defaultProjectId = useMemo(() => {
    if (initialProjectId && projects.some((p) => p.id === initialProjectId)) {
      return initialProjectId;
    }
    const taiz = projects.find((p) => p.id === TAIZ_WHEAT_PROJECT_ID);
    return taiz ? taiz.id : projects[0]?.id || '';
  }, [initialProjectId, projects]);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(defaultProjectId);

  useEffect(() => {
    if (initialProjectId && projects.some((p) => p.id === initialProjectId)) {
      setSelectedProjectId(initialProjectId);
      onConsumeInitialProject?.();
    }
  }, [initialProjectId, projects, onConsumeInitialProject]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || projects[0] || null,
    [projects, selectedProjectId]
  );

  const linkedCrisis = useMemo(
    () => crises.find((c) => c.projectId === selectedProject?.id) || null,
    [crises, selectedProject]
  );

  const linkedBudgetPlan = useMemo(
    () => budgetPlans.find((b) => b.projectId === selectedProject?.id) || null,
    [budgetPlans, selectedProject]
  );

  const [inputs, setInputs] = useState<CrisisShockInputs>(() =>
    selectedProject
      ? createDefaultShockInputsForProject(selectedProject, linkedCrisis)
      : {
          shockActive: true,
          inflationPct: 30,
          delayDays: 45,
          reductionCapPct: 50,
          targetBeneficiaries: 400,
          localAlternatives: {
            localCostDeltaPct: 12,
            localAvailabilityPct: 80,
            localQualityFactorPct: 90,
          },
        }
  );

  const [selectedScenarioId, setSelectedScenarioId] = useState<ShockScenarioId>('impact_protection');
  const [aiReport, setAiReport] = useState<CrisisShockAiAdvisorReport | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [donorProfiles, setDonorProfiles] = useState<DonorProfile[]>([]);
  const [historyRuns, setHistoryRuns] = useState<ShockSimulationHistoryEntry[]>([]);
  const [savingHistory, setSavingHistory] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadAuxiliary = async () => {
      try {
        if (workspaceMode === 'organization' && activeOrgId) {
          const [profiles, runs] = await Promise.all([
            listOrgDonorProfiles(activeOrgId),
            listOrgShockRuns(activeOrgId, selectedProject?.id),
          ]);
          if (!cancelled) {
            setDonorProfiles(profiles);
            setHistoryRuns(runs);
          }
        } else {
          if (!cancelled) {
            setDonorProfiles(loadDemoDonorProfiles());
            setHistoryRuns(loadDemoShockHistory(selectedProject?.id));
          }
        }
      } catch {
        // Non-fatal fallback
      }
    };
    void loadAuxiliary();
    return () => {
      cancelled = true;
    };
  }, [workspaceMode, activeOrgId, selectedProject?.id]);

  useEffect(() => {
    if (!selectedProject) return;
    setInputs(createDefaultShockInputsForProject(selectedProject, linkedCrisis));
    setSelectedScenarioId('impact_protection');
    setAiReport(null);
    setAiError(null);
  }, [selectedProject?.id]);

  const simulation = useMemo(() => {
    if (!selectedProject) return null;
    return runCrisisShockSimulation(selectedProject, linkedBudgetPlan, inputs);
  }, [selectedProject, linkedBudgetPlan, inputs]);

  const activeScenario = useMemo(() => {
    if (!simulation) return null;
    return (
      simulation.scenarios.find((s) => s.id === selectedScenarioId) || simulation.scenarios[0]
    );
  }, [simulation, selectedScenarioId]);

  const handleToggleShock = () => {
    setInputs((prev) => {
      const nextActive = !prev.shockActive;
      setStatusNotice(
        nextActive
          ? isAr
            ? 'تم تفعيل محاكاة الصدمة وإعادة حساب السيناريوهات الثلاثة فورياً.'
            : 'Shock simulation activated — all 3 scenarios recalculated live.'
          : isAr
          ? 'تم إلغاء الصدمة واستعادة خط الأساس المعتمد دون تعديل بيانات المشروع الأصلية.'
          : 'Shock deactivated — restored immutable pre-shock baseline without altering original project data.'
      );
      return { ...prev, shockActive: nextActive };
    });
  };

  const handleResetDefaults = () => {
    if (!selectedProject) return;
    setInputs(createDefaultShockInputsForProject(selectedProject, linkedCrisis));
    setAiReport(null);
    setAiError(null);
    setStatusNotice(
      isAr
        ? 'تمت استعادة معاملات النموذج الافتراضية (+30% تضخم، +45 يوماً تأخير، سقف خفض 50%).'
        : 'Restored reference model defaults (+30% inflation, +45d delay, 50% reduction cap).'
    );
  };

  const handleSaveSimulationSnapshot = async () => {
    if (!selectedProject || !simulation || !activeScenario || !canPersistHistory) return;
    setSavingHistory(true);
    try {
      const runId = `srun_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const entry: ShockSimulationHistoryEntry = {
        id: runId,
        organizationId: activeOrgId || 'demo',
        projectId: selectedProject.id,
        projectName: isAr ? simulation.projectNameAr : simulation.projectNameEn,
        donorProfileId: inputs.donorProfileId,
        createdByUid: currentUser?.uid || 'demo_user',
        createdByEmail: currentUser?.email || 'demo@siyaj.local',
        createdAt: new Date().toISOString(),
        inputs: {
          ...inputs,
          localAlternatives: { ...inputs.localAlternatives },
        },
        selectedScenarioId: activeScenario.id,
        recommendedScenarioId: simulation.recommendedScenarioId,
        summary: {
          originalBudget: simulation.baselineSnapshot.originalBudget,
          availableCeiling: activeScenario.availableCeiling,
          grossFundingGap: simulation.unmitigatedShock.grossFundingGap,
          uncoveredDeficit: activeScenario.uncoveredDeficit,
          beneficiariesReached: activeScenario.beneficiariesReached,
          beneficiariesTarget: activeScenario.beneficiariesTarget,
          effectiveDelayDays: activeScenario.effectiveDelayDays,
          adminShareAfterPct: activeScenario.adminCapCompliance?.adminShareAfterPct ?? 0,
          maxAdminBudgetSharePct: activeScenario.adminCapCompliance?.maxAdminBudgetSharePct ?? null,
          adminCapViolated: Boolean(activeScenario.adminCapCompliance?.exceededAfter),
        },
        notes: isAr
          ? `تضخم ${inputs.inflationPct}% · تأخير ${inputs.delayDays}ي${inputs.maxAdminBudgetSharePct !== undefined ? ` · سقف إداري ${inputs.maxAdminBudgetSharePct}%` : ''}`
          : `Inflation ${inputs.inflationPct}% · Delay ${inputs.delayDays}d${inputs.maxAdminBudgetSharePct !== undefined ? ` · Admin Cap ${inputs.maxAdminBudgetSharePct}%` : ''}`,
      };

      if (workspaceMode === 'organization' && activeOrgId && currentUser) {
        await appendOrgShockRun(activeOrgId, currentUser, entry);
        const refreshed = await listOrgShockRuns(activeOrgId, selectedProject.id);
        setHistoryRuns(refreshed);
      } else {
        const updated = appendDemoShockHistory(entry);
        setHistoryRuns(updated.filter((r) => r.projectId === selectedProject.id));
      }
      setShowHistory(true);
      setStatusNotice(
        isAr
          ? 'تم حفظ لقطة المحاكاة في السجل التاريخي الدائم دون استبدال أو حذف المحاكاة السابقة.'
          : 'Simulation snapshot appended to persistent history without overwriting prior runs.'
      );
    } catch (err) {
      setStatusNotice(
        err instanceof Error
          ? err.message
          : isAr
          ? 'تعذّر حفظ سجل المحاكاة.'
          : 'Failed to save simulation snapshot.'
      );
    } finally {
      setSavingHistory(false);
    }
  };

  const handleExportMarkdown = () => {
    if (!simulation) return;
    const md = generateCrisisShockMarkdownReport(simulation, linkedCrisis, aiReport, lang);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      selectedProject?.id === TAIZ_WHEAT_PROJECT_ID
        ? 'TAIZ_WHEAT_PROJECT_CRISIS_AND_SHOCK_ANALYSIS.md'
        : `SIYAJ_SHOCK_ANALYSIS_${selectedProject?.id || 'project'}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleRunLiveAiAdvisor = async () => {
    if (!selectedProject || !simulation) return;
    setAiError(null);

    if (workspaceMode !== 'organization' || !activeOrgId || !getIdToken) {
      setAiError(
        isAr
          ? 'يتطلب تشغيل مستشار الذكاء الاصطناعي الحي (Gemini) تسجيل الدخول بحساب مؤسسة موثّق. جميع حسابات المحاكاة والسيناريوهات الثلاثة والرسوم والتقرير تعمل بالكامل في الوضع التجريبي.'
          : 'Live Gemini Crisis Advisor requires an authenticated Organization session. All deterministic calculations, 3 scenarios, charts, and Markdown exports run fully in Demo Mode.'
      );
      return;
    }

    setAiLoading(true);
    try {
      const token = await getIdToken();
      if (!token) {
        throw new Error(
          isAr ? 'انتهت صلاحية جلسة المصادقة؛ يرجى تسجيل الدخول مجدداً.' : 'Authentication session expired.'
        );
      }
      const report = await runCrisisShockAiAdvisor({
        idToken: token,
        organizationId: activeOrgId,
        project: selectedProject,
        budgetPlan: linkedBudgetPlan,
        crisis: linkedCrisis,
        inputs,
        language: lang,
      });
      setAiReport(report);
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : isAr
          ? 'تعذّر الاتصال بمستشار الذكاء الاصطناعي على الخادم.'
          : 'Unable to reach server Crisis AI Advisor.'
      );
    } finally {
      setAiLoading(false);
    }
  };

  if (!selectedProject || !simulation || !activeScenario) {
    return (
      <div className="p-6 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl text-sm text-[var(--siyaj-muted)]">
        {isAr ? 'لا توجد مشاريع متاحة للمحاكاة حالياً.' : 'No projects available for shock simulation.'}
      </div>
    );
  }

  const maxBarValue = Math.max(
    1,
    ...activeScenario.lines.map((l) => Math.max(l.baselineAmount, l.shockedAmount, l.revisedAmount))
  );

  return (
    <div className="space-y-5">
      {/* Header & Command Bar */}
      <section className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-3xl">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--siyaj-brand-text)]">
              <SlidersHorizontal className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {isAr
                  ? 'مختبر الأزمات والصدمات | Crisis & Shock Simulator'
                  : 'Crisis & Shock Simulator | مختبر الأزمات والصدمات'}
              </span>
            </div>
            <h2 className="text-xl font-bold text-[var(--siyaj-ink)] tracking-tight">
              {isAr ? simulation.projectNameAr : simulation.projectNameEn}
            </h2>
            <p className="text-xs text-[var(--siyaj-muted)] leading-relaxed">
              {isAr
                ? 'محرك محاكاة حتمي لاختبار صمود المشروع أمام تضخم المدخلات وتأخر سلاسل الإمداد وسقوف إعادة التوزيع، مع مقارنة 3 سيناريوهات وحماية خط الأساس المعتمد دون تعديل تلقائي.'
                : 'Deterministic resilience engine stress-testing input inflation, supply delays, and bounded reallocation caps across 3 scenarios while preserving an immutable baseline.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleShock}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                inputs.shockActive
                  ? 'bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)]'
                  : 'bg-[var(--siyaj-danger)] text-white hover:opacity-90'
              }`}
            >
              {inputs.shockActive ? (
                <>
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {isAr ? 'إلغاء الصدمة والعودة لخط الأساس' : 'Deactivate Shock & Reset Baseline'}
                  </span>
                </>
              ) : (
                <>
                  <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isAr ? 'تفعيل الصدمة' : 'Activate Shock'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-lg transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isAr ? 'إعادة ضبط النموذج' : 'Reset Defaults'}</span>
            </button>

            {canPersistHistory && (
              <button
                type="button"
                disabled={savingHistory}
                onClick={() => void handleSaveSimulationSnapshot()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-brand-text)] border border-[var(--siyaj-brand-border)] hover:opacity-90 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <BookmarkCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {savingHistory
                    ? isAr
                      ? 'جارٍ الحفظ...'
                      : 'Saving...'
                    : isAr
                    ? 'حفظ في سجل المحاكاة'
                    : 'Save to History'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-lg transition-colors cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {isAr
                  ? `سجل المحاكاة (${historyRuns.length})`
                  : `History (${historyRuns.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={handleExportMarkdown}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] hover:bg-[var(--siyaj-brand-hover)] rounded-lg transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isAr ? 'تصدير تقرير .md' : 'Export .md Report'}</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-lg transition-colors cursor-pointer print:hidden"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isAr ? 'طباعة' : 'Print'}</span>
            </button>
          </div>
        </div>

        {/* Project Selector + Reference Excel Workbook + Sheet 3 Governance Notice */}
        <div className="pt-3 border-t border-[var(--siyaj-border)] grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
          <div className="lg:col-span-5 flex items-center gap-2">
            <label
              htmlFor="shock-project-select"
              className="text-xs font-semibold text-[var(--siyaj-muted)] whitespace-nowrap"
            >
              {isAr ? 'المشروع المختار:' : 'Active Project:'}
            </label>
            <select
              id="shock-project-select"
              value={selectedProject.id}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-lg focus:outline-none focus:border-[var(--siyaj-brand)]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {isAr ? p.nameAr || p.name : p.nameEn || p.name} ({formatMoney(p.originalBudget, p.currency, lang)})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-4 flex items-center gap-2 text-xs text-[var(--siyaj-muted)]">
            <ShieldCheck className="w-4 h-4 text-[var(--siyaj-brand-text)] shrink-0" aria-hidden="true" />
            <span className="truncate" title={isAr ? simulation.sheetIsolationNoticeAr : simulation.sheetIsolationNoticeEn}>
              {isAr ? simulation.sheetIsolationNoticeAr : simulation.sheetIsolationNoticeEn}
            </span>
          </div>

          <div className="lg:col-span-3 flex flex-wrap items-center justify-end gap-2">
            <a
              href={TAIZ_WHEAT_MODEL_XLSX_URL}
              download="Siyaj_AI_Financial_Model_and_Simulator.xlsx"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-brand-text)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-lg transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isAr ? 'ملف Excel المرجعي' : 'Reference Excel Model'}</span>
            </a>
            {onOpenBudgetForProject && (
              <button
                type="button"
                onClick={() => onOpenBudgetForProject(selectedProject.id)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-lg transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isAr ? 'سجل الميزانية' : 'Budget Ledger'}</span>
              </button>
            )}
          </div>
        </div>

        {statusNotice && (
          <div className="px-3 py-2 text-xs bg-[var(--siyaj-elevated)] border-s-2 border-[var(--siyaj-brand)] text-[var(--siyaj-ink)] flex items-center justify-between gap-2">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)] text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {showHistory && (
          <div className="pt-3 border-t border-[var(--siyaj-border)] space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-[var(--siyaj-ink)]">
                {isAr
                  ? 'السجل التاريخي الدائم لمحاكاة الصدمات (إلحاق فقط — لا حذف ولا استبدال)'
                  : 'Persistent Append-Only Shock Simulation History'}
              </span>
              <span className="text-[11px] font-mono-nums text-[var(--siyaj-muted)]">
                {workspaceMode === 'organization'
                  ? isAr
                    ? 'مخزن في Firestore'
                    : 'Firestore Persisted'
                  : isAr
                  ? 'وضع تجريبي محلي'
                  : 'Demo Local Storage'}
              </span>
            </div>
            {historyRuns.length === 0 ? (
              <p className="text-xs text-[var(--siyaj-muted)]">
                {isAr
                  ? 'لم يتم حفظ أي محاكاة لهذا المشروع بعد. اضغط «حفظ في سجل المحاكاة» لتسجيل لقطة.'
                  : 'No simulation snapshots saved for this project yet. Click "Save to History" to record a run.'}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {historyRuns.slice(0, 12).map((run) => (
                  <div
                    key={run.id}
                    className="px-3 py-2 bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[var(--siyaj-ink)]">
                        {run.notes || run.selectedScenarioId}
                      </div>
                      <div className="text-[var(--siyaj-muted)] font-mono-nums">
                        {formatShortDate(run.createdAt, lang)} · {run.createdByEmail} ·{' '}
                        {isAr ? 'عجز:' : 'Deficit:'}{' '}
                        {formatMoney(run.summary.uncoveredDeficit, simulation.currency, lang)} ·{' '}
                        {isAr ? 'مستفيدون:' : 'Reached:'} {run.summary.beneficiariesReached}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setInputs({
                          ...run.inputs,
                          localAlternatives: { ...run.inputs.localAlternatives },
                        });
                        setSelectedScenarioId(run.selectedScenarioId);
                        setStatusNotice(
                          isAr
                            ? 'تم تحميل معاملات المحاكاة التاريخية للمراجعة (دون تعديل السجل التاريخي).'
                            : 'Loaded historical simulation parameters for inspection (history remains immutable).'
                        );
                      }}
                      className="px-2.5 py-1 text-[11px] font-medium bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)] rounded-md cursor-pointer text-[var(--siyaj-ink)]"
                    >
                      {isAr ? 'استعراض' : 'Load'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Crisis Narrative Banner (when crisis exists) */}
      {linkedCrisis && (
        <section className="p-4 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] border-s-4 border-s-[var(--siyaj-danger)] rounded-xl flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-4xl">
            <div className="flex flex-wrap items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--siyaj-danger)] shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
                {isAr ? linkedCrisis.titleAr || linkedCrisis.title : linkedCrisis.titleEn || linkedCrisis.title}
              </h3>
              <SeverityLabel
                severity={inputs.shockActive ? simulation.unmitigatedShock.riskLevelAfterShock : 'low'}
                label={
                  inputs.shockActive
                    ? isAr
                      ? 'صدمة نشطة'
                      : 'Shock Active'
                    : isAr
                    ? 'خط الأساس (مستقر)'
                    : 'Baseline Stable'
                }
              />
            </div>
            <p className="text-xs text-[var(--siyaj-muted)] leading-relaxed">
              {isAr
                ? linkedCrisis.descriptionAr || linkedCrisis.description
                : linkedCrisis.descriptionEn || linkedCrisis.description}
            </p>
          </div>
          <div className="text-xs font-mono-nums text-[var(--siyaj-muted)] flex items-center gap-4">
            <div>
              <div className="text-[10px] uppercase tracking-wider">{isAr ? 'الخطر قبل الصدمة' : 'Risk Pre-Shock'}</div>
              <div className="font-bold text-[var(--siyaj-success)]">{isAr ? 'منخفض' : 'Low'}</div>
            </div>
            <div className="h-6 w-px bg-[var(--siyaj-border)]" />
            <div>
              <div className="text-[10px] uppercase tracking-wider">{isAr ? 'الخطر بعد الصدمة' : 'Risk Post-Shock'}</div>
              <div
                className={`font-bold ${
                  inputs.shockActive ? 'text-[var(--siyaj-danger)]' : 'text-[var(--siyaj-success)]'
                }`}
              >
                {inputs.shockActive
                  ? isAr
                    ? simulation.unmitigatedShock.riskLevelAfterShock === 'critical'
                      ? 'حرج'
                      : 'مرتفع'
                    : simulation.unmitigatedShock.riskLevelAfterShock.toUpperCase()
                  : isAr
                  ? 'منخفض'
                  : 'LOW'}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Top 4 KPI Summary Cards (Before vs After) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-1">
          <div className="flex items-center justify-between text-xs text-[var(--siyaj-muted)]">
            <span>{isAr ? 'الميزانية المعتمدة (خط الأساس)' : 'Approved Baseline Ceiling'}</span>
            <ShieldCheck className="w-4 h-4 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold font-mono-nums text-[var(--siyaj-ink)]">
            {formatMoney(simulation.baselineSnapshot.originalBudget, simulation.currency, lang)}
          </div>
          <div className="text-[11px] text-[var(--siyaj-muted)] font-mono-nums">
            {isAr
              ? `حرج: ${formatMoney(simulation.baselineSnapshot.criticalTotal, simulation.currency, lang)} · مرن+إداري: ${formatMoney(simulation.baselineSnapshot.reallocatablePool, simulation.currency, lang)}`
              : `Critical: ${formatMoney(simulation.baselineSnapshot.criticalTotal, simulation.currency, lang)} · Flex+Admin: ${formatMoney(simulation.baselineSnapshot.reallocatablePool, simulation.currency, lang)}`}
          </div>
        </div>

        <div className="p-4 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-1">
          <div className="flex items-center justify-between text-xs text-[var(--siyaj-muted)]">
            <span>{isAr ? 'التكلفة بعد الصدمة (قبل التدخل)' : 'Unmitigated Shocked Total'}</span>
            <TrendingUp className="w-4 h-4 text-[var(--siyaj-danger)]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold font-mono-nums text-[var(--siyaj-ink)]">
            {formatMoney(simulation.unmitigatedShock.grossShockedTotal, simulation.currency, lang)}
          </div>
          <div
            className={`text-[11px] font-semibold font-mono-nums ${
              simulation.unmitigatedShock.grossFundingGap > 0
                ? 'text-[var(--siyaj-danger)]'
                : 'text-[var(--siyaj-success)]'
            }`}
          >
            {isAr ? 'فجوة التمويل الأولية: ' : 'Initial Funding Gap: '}
            +{formatMoney(simulation.unmitigatedShock.grossFundingGap, simulation.currency, lang)}
          </div>
        </div>

        <div className="p-4 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-1">
          <div className="flex items-center justify-between text-xs text-[var(--siyaj-muted)]">
            <span>{isAr ? 'سقف الوفورات المسموح / العجز المتبقي' : 'Max Savings Cap / Uncovered Deficit'}</span>
            <TrendingDown className="w-4 h-4 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold font-mono-nums text-[var(--siyaj-ink)]">
            {formatMoney(simulation.unmitigatedShock.maxAllowableSavings, simulation.currency, lang)}
          </div>
          <div
            className={`text-[11px] font-semibold font-mono-nums ${
              activeScenario.uncoveredDeficit > 0
                ? 'text-[var(--siyaj-danger)]'
                : 'text-[var(--siyaj-success)]'
            }`}
          >
            {activeScenario.uncoveredDeficit > 0
              ? isAr
                ? `عجز غير مغطى في السيناريو المختار: ${formatMoney(activeScenario.uncoveredDeficit, simulation.currency, lang)}`
                : `Uncovered Deficit (Active): ${formatMoney(activeScenario.uncoveredDeficit, simulation.currency, lang)}`
              : isAr
              ? 'العجز غير المغطى في السيناريو المختار: 0 (متوازن)'
              : 'Uncovered Deficit (Active): 0 (Balanced)'}
          </div>
        </div>

        <div className="p-4 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-1">
          <div className="flex items-center justify-between text-xs text-[var(--siyaj-muted)]">
            <span>{isAr ? 'تغطية المزارعين (السيناريو المختار)' : 'Farmers Reached (Active Scenario)'}</span>
            <Users className="w-4 h-4 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold font-mono-nums text-[var(--siyaj-ink)]">
            {activeScenario.beneficiariesReached}{' '}
            <span className="text-sm font-normal text-[var(--siyaj-muted)]">
              / {simulation.baselineSnapshot.targetBeneficiaries}
            </span>
          </div>
          <div className="text-[11px] text-[var(--siyaj-muted)] font-mono-nums">
            {isAr
              ? `دون تدخل: ${simulation.unmitigatedShock.beneficiariesIfUnmitigated} (${simulation.unmitigatedShock.beneficiariesAtRiskIfUnmitigated} معرضون للاستبعاد)`
              : `Unmitigated: ${simulation.unmitigatedShock.beneficiariesIfUnmitigated} (${simulation.unmitigatedShock.beneficiariesAtRiskIfUnmitigated} at risk)`}
          </div>
        </div>
      </section>

      {/* Main Split: Interactive Shock Sliders (Left) + Visual Bar Chart & 3 Scenarios (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Interactive Shock Parameters & Local Alternatives Assumptions */}
        <section className="xl:col-span-4 p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-5">
          <div className="flex items-center justify-between border-b border-[var(--siyaj-border)] pb-3">
            <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
              {isAr ? 'معاملات محاكاة الصدمة (تفاعل مباشر)' : 'Interactive Shock Parameters'}
            </h3>
            <span className="text-[11px] font-mono-nums text-[var(--siyaj-brand-text)] font-semibold">
              {inputs.shockActive ? (isAr ? 'نشط' : 'LIVE') : isAr ? 'خط الأساس' : 'BASELINE'}
            </span>
          </div>

          <div className="space-y-4">
            {/* Inflation Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-inflation" className="font-medium text-[var(--siyaj-ink)]">
                  {isAr ? 'نسبة تضخم المدخلات الحرجة' : 'Critical Input Inflation'}
                </label>
                <span className="font-mono-nums font-bold text-[var(--siyaj-danger)]">
                  +{inputs.inflationPct}%
                </span>
              </div>
              <input
                id="slider-inflation"
                type="range"
                min={0}
                max={80}
                step={1}
                value={inputs.inflationPct}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    shockActive: true,
                    inflationPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] font-mono-nums text-[var(--siyaj-muted)]">
                <span>0%</span>
                <span>30% (Excel)</span>
                <span>80%</span>
              </div>
            </div>

            {/* Logistics Delay Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-delay" className="font-medium text-[var(--siyaj-ink)]">
                  {isAr ? 'مدة التأخير اللوجستي (أيام)' : 'Logistics & Supply Delay (Days)'}
                </label>
                <span className="font-mono-nums font-bold text-[var(--siyaj-warning)]">
                  +{inputs.delayDays} {isAr ? 'يوم' : 'd'}
                </span>
              </div>
              <input
                id="slider-delay"
                type="range"
                min={0}
                max={120}
                step={1}
                value={inputs.delayDays}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    shockActive: true,
                    delayDays: Number(e.target.value),
                  }))
                }
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] font-mono-nums text-[var(--siyaj-muted)]">
                <span>0d</span>
                <span>45d (Excel)</span>
                <span>120d</span>
              </div>
            </div>

            {/* Reduction Cap Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-cap" className="font-medium text-[var(--siyaj-ink)]">
                  {isAr ? 'سقف خفض البنود المرنة والإدارية' : 'Flexible & Admin Reduction Cap'}
                </label>
                <span className="font-mono-nums font-bold text-[var(--siyaj-brand-text)]">
                  {inputs.reductionCapPct}%
                </span>
              </div>
              <input
                id="slider-cap"
                type="range"
                min={0}
                max={60}
                step={1}
                value={inputs.reductionCapPct}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    reductionCapPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] font-mono-nums text-[var(--siyaj-muted)]">
                <span>0%</span>
                <span>50% (Excel)</span>
                <span>60%</span>
              </div>
            </div>

            {/* Independent Administrative Expense Share Cap (% of Total Budget) */}
            <div className="pt-3 border-t border-[var(--siyaj-border)] space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="input-admin-share-cap" className="font-medium text-[var(--siyaj-ink)]">
                  {isAr
                    ? 'سقف المصروفات الإدارية من إجمالي الميزانية (مستقل)'
                    : 'Independent Admin Share Cap (% of Total Budget)'}
                </label>
                <span className="font-mono-nums font-bold text-[var(--siyaj-brand-text)]">
                  {inputs.maxAdminBudgetSharePct !== undefined
                    ? `${inputs.maxAdminBudgetSharePct}%`
                    : isAr
                    ? 'غير مفعل'
                    : 'Unset'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="input-admin-share-cap"
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  placeholder={isAr ? 'مثال: 7 أو 10' : 'e.g. 7 or 10'}
                  value={inputs.maxAdminBudgetSharePct ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setInputs((prev) => ({
                      ...prev,
                      maxAdminBudgetSharePct:
                        raw === '' ? undefined : Math.min(100, Math.max(0, Number(raw) || 0)),
                    }));
                  }}
                  className="w-24 px-2.5 py-1.5 text-xs font-mono-nums bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-lg"
                />
                {donorProfiles.length > 0 && (
                  <select
                    aria-label={isAr ? 'تطبيق سقف ملف مانح' : 'Apply Donor Profile Cap'}
                    value={inputs.donorProfileId || ''}
                    onChange={(e) => {
                      const dp = donorProfiles.find((d) => d.id === e.target.value);
                      setInputs((prev) => ({
                        ...prev,
                        donorProfileId: dp?.id,
                        maxAdminBudgetSharePct:
                          dp && typeof dp.adminBudgetCapPct === 'number'
                            ? dp.adminBudgetCapPct
                            : prev.maxAdminBudgetSharePct,
                      }));
                    }}
                    className="flex-1 px-2.5 py-1.5 text-xs bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-lg"
                  >
                    <option value="">
                      {isAr ? 'ربط بملف مانح (اختياري)...' : 'Link Donor Profile (optional)...'}
                    </option>
                    {donorProfiles.map((dp) => (
                      <option key={dp.id} value={dp.id}>
                        {dp.name}
                        {typeof dp.adminBudgetCapPct === 'number'
                          ? ` (${dp.adminBudgetCapPct}%)`
                          : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <p className="text-[10px] text-[var(--siyaj-muted)]">
                {isAr
                  ? 'قيد منفصل عن سقف الخفض أعلاه؛ يضمن عدم تجاوز البنود الإدارية للنسبة المحددة من إجمالي الميزانية بعد إعادة التوزيع.'
                  : 'Strictly separate from the reduction cap above; enforces maximum admin share of total revised budget after reallocation.'}
              </p>
            </div>
          </div>

          {/* Local Alternatives Explicit Editable Inputs */}
          <div className="pt-4 border-t border-[var(--siyaj-border)] space-y-3">
            <div className="space-y-0.5">
              <h4 className="text-xs font-bold text-[var(--siyaj-ink)]">
                {isAr
                  ? 'مدخلات سيناريو البدائل المحلية (واقعية وقابلة للتعديل)'
                  : 'Realistic Local Alternatives Assumptions'}
              </h4>
              <p className="text-[11px] text-[var(--siyaj-muted)]">
                {isAr
                  ? 'لا يُفترض وصول فوري أو توفر كامل؛ حدد زمن التوريد والكمية والقدرة التوريدية وفحص الجودة.'
                  : 'Never assumes instant arrival or 100% stock; specify lead time, stock, supplier capacity, and QA certification.'}
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs text-[var(--siyaj-ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(inputs.importCutoff)}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    shockActive: true,
                    importCutoff: e.target.checked,
                  }))
                }
              />
              <span className="font-medium text-[var(--siyaj-danger)]">
                {isAr
                  ? 'توقف كامل للاستيراد (0% مدخلات مستوردة)'
                  : 'Total Import Cutoff (0% Imported Inputs)'}
              </span>
            </label>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <label htmlFor="slider-local-delta" className="text-[var(--siyaj-muted)]">
                  {isAr ? 'فرق سعر المحلي مقابل الأساس' : 'Local Cost Delta vs Baseline'}
                </label>
                <span className="font-mono-nums font-semibold text-[var(--siyaj-ink)]">
                  {inputs.localAlternatives.localCostDeltaPct >= 0 ? '+' : ''}
                  {inputs.localAlternatives.localCostDeltaPct}%
                </span>
              </div>
              <input
                id="slider-local-delta"
                type="range"
                min={-20}
                max={50}
                step={1}
                value={inputs.localAlternatives.localCostDeltaPct}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    localAlternatives: {
                      ...prev.localAlternatives,
                      localCostDeltaPct: Number(e.target.value),
                    },
                  }))
                }
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <label htmlFor="slider-local-avail" className="text-[var(--siyaj-muted)]">
                  {isAr ? 'الكمية المحلية المتوفرة (%)' : 'Local Stock Availability (%)'}
                </label>
                <span className="font-mono-nums font-semibold text-[var(--siyaj-ink)]">
                  {inputs.localAlternatives.localAvailableQuantityPct ??
                    inputs.localAlternatives.localAvailabilityPct}
                  %
                </span>
              </div>
              <input
                id="slider-local-avail"
                type="range"
                min={0}
                max={100}
                step={5}
                value={
                  inputs.localAlternatives.localAvailableQuantityPct ??
                  inputs.localAlternatives.localAvailabilityPct
                }
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setInputs((prev) => ({
                    ...prev,
                    localAlternatives: {
                      ...prev.localAlternatives,
                      localAvailabilityPct: val,
                      localAvailableQuantityPct: val,
                    },
                  }));
                }}
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="space-y-1">
                <label htmlFor="input-local-lead" className="block text-[11px] text-[var(--siyaj-muted)]">
                  {isAr ? 'زمن التوريد المحلي (أيام)' : 'Local Lead Time (days)'}
                </label>
                <input
                  id="input-local-lead"
                  type="number"
                  min={0}
                  max={180}
                  value={inputs.localAlternatives.localLeadTimeDays ?? 12}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      localAlternatives: {
                        ...prev.localAlternatives,
                        localLeadTimeDays: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1 text-xs font-mono-nums bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="input-supplier-cap" className="block text-[11px] text-[var(--siyaj-muted)]">
                  {isAr ? 'القدرة التوريدية (%)' : 'Supplier Capacity (%)'}
                </label>
                <input
                  id="input-supplier-cap"
                  type="number"
                  min={0}
                  max={100}
                  value={inputs.localAlternatives.supplierCapacityPct ?? 100}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      localAlternatives: {
                        ...prev.localAlternatives,
                        supplierCapacityPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1 text-xs font-mono-nums bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-md"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 items-center text-xs">
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--siyaj-ink)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={inputs.localAlternatives.qualityCertificationRequired !== false}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      localAlternatives: {
                        ...prev.localAlternatives,
                        qualityCertificationRequired: e.target.checked,
                      },
                    }))
                  }
                />
                <span>{isAr ? 'فحص/شهادة جودة' : 'QA Cert Required'}</span>
              </label>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--siyaj-muted)] whitespace-nowrap">
                  {isAr ? 'أيام الفحص:' : 'QA days:'}
                </span>
                <input
                  type="number"
                  min={0}
                  max={60}
                  disabled={inputs.localAlternatives.qualityCertificationRequired === false}
                  value={inputs.localAlternatives.certificationLeadDays ?? 4}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      localAlternatives: {
                        ...prev.localAlternatives,
                        certificationLeadDays: Math.max(0, Number(e.target.value) || 0),
                      },
                    }))
                  }
                  className="w-16 px-2 py-1 text-xs font-mono-nums bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-md disabled:opacity-50"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--siyaj-muted)]">
                {isAr ? 'أساس التوفر المحلي:' : 'Availability Basis:'}
              </span>
              <select
                value={inputs.localAlternatives.availabilityBasis || 'theoretical'}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    localAlternatives: {
                      ...prev.localAlternatives,
                      availabilityBasis: e.target.value as 'confirmed' | 'theoretical',
                    },
                  }))
                }
                className="px-2 py-1 text-[11px] bg-[var(--siyaj-elevated)] text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-md"
              >
                <option value="theoretical">
                  {isAr ? 'تقدير نظري (غير مؤكد ميدانياً)' : 'Theoretical Estimate'}
                </option>
                <option value="confirmed">
                  {isAr ? 'مؤكد بعروض موردين' : 'Confirmed by Suppliers'}
                </option>
              </select>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <label htmlFor="slider-local-quality" className="text-[var(--siyaj-muted)]">
                  {isAr ? 'معامل الجودة للمحلي' : 'Local Quality Factor'}
                </label>
                <span className="font-mono-nums font-semibold text-[var(--siyaj-ink)]">
                  {inputs.localAlternatives.localQualityFactorPct}%
                </span>
              </div>
              <input
                id="slider-local-quality"
                type="range"
                min={50}
                max={100}
                step={5}
                value={inputs.localAlternatives.localQualityFactorPct}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    localAlternatives: {
                      ...prev.localAlternatives,
                      localQualityFactorPct: Number(e.target.value),
                    },
                  }))
                }
                className="w-full accent-[var(--siyaj-brand)] cursor-pointer"
              />
            </div>
          </div>

          <div className="p-3 bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg text-[11px] text-[var(--siyaj-muted)] flex items-start gap-2">
            <Info className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)] shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {isAr
                ? 'المحاكاة آمنة للقراءة فقط ولا تعدّل ميزانية المشروع المعتمدة تلقائياً دون قرار واعتماد بشري.'
                : 'Simulations are non-destructive and never overwrite the approved project budget without explicit human sign-off.'}
            </span>
          </div>
        </section>

        {/* Right: 3 Scenarios Cards + Line-by-Line Comparison Chart & Table */}
        <section className="xl:col-span-8 space-y-5">
          {/* 3 Scenario Selector Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {simulation.scenarios.map((sc) => {
              const isSelected = sc.id === activeScenario.id;
              const isRecommended = sc.id === simulation.recommendedScenarioId;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setSelectedScenarioId(sc.id)}
                  className={`text-start p-4 rounded-xl border transition-colors cursor-pointer space-y-2.5 ${
                    isSelected
                      ? 'bg-[var(--siyaj-elevated)] border-[var(--siyaj-brand)]'
                      : 'bg-[var(--siyaj-surface)] border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-xs font-bold text-[var(--siyaj-ink)] leading-snug">
                      {isAr ? sc.titleAr : sc.titleEn}
                    </h4>
                    {isRecommended && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] shrink-0">
                        {isAr ? 'موصى به' : 'Recommended'}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono-nums">
                    <div>
                      <div className="text-[10px] text-[var(--siyaj-muted)]">
                        {isAr ? 'التكلفة المعدلة' : 'Revised Total'}
                      </div>
                      <div className="font-bold text-[var(--siyaj-ink)]">
                        {formatMoney(sc.totalRevisedCost, simulation.currency, lang)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--siyaj-muted)]">
                        {isAr ? 'العجز غير المغطى' : 'Uncovered Deficit'}
                      </div>
                      <div
                        className={`font-bold ${
                          sc.uncoveredDeficit > 0
                            ? 'text-[var(--siyaj-danger)]'
                            : 'text-[var(--siyaj-success)]'
                        }`}
                      >
                        {formatMoney(sc.uncoveredDeficit, simulation.currency, lang)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--siyaj-muted)]">
                        {isAr ? 'المزارعون' : 'Farmers'}
                      </div>
                      <div className="font-bold text-[var(--siyaj-ink)]">
                        {sc.beneficiariesReached} ({sc.beneficiaryCoveragePct}%)
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--siyaj-muted)]">
                        {isAr ? 'صافي التأخير' : 'Net Delay'}
                      </div>
                      <div className="font-bold text-[var(--siyaj-warning)]">
                        +{sc.effectiveDelayDays} {isAr ? 'يوم' : 'd'}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Before vs After Bar Chart + Active Scenario Line-Item Table */}
          <div className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--siyaj-border)] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
                  {isAr ? activeScenario.titleAr : activeScenario.titleEn}
                </h3>
                <p className="text-xs text-[var(--siyaj-muted)] mt-0.5">
                  {isAr ? activeScenario.summaryAr : activeScenario.summaryEn}
                </p>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-mono-nums">
                <span className="flex items-center gap-1 text-[var(--siyaj-muted)]">
                  <span className="w-2.5 h-2.5 bg-[var(--siyaj-muted)] opacity-40 inline-block rounded-sm" />
                  {isAr ? 'الأساس' : 'Baseline'}
                </span>
                <span className="flex items-center gap-1 text-[var(--siyaj-danger)]">
                  <span className="w-2.5 h-2.5 bg-[var(--siyaj-danger)] inline-block rounded-sm" />
                  {isAr ? 'بعد الصدمة' : 'Shocked'}
                </span>
                <span className="flex items-center gap-1 text-[var(--siyaj-brand-text)]">
                  <span className="w-2.5 h-2.5 bg-[var(--siyaj-brand)] inline-block rounded-sm" />
                  {isAr ? 'السيناريو المختار' : 'Scenario'}
                </span>
              </div>
            </div>

            {/* Clean Responsive Bar Comparison Visual */}
            <div className="space-y-3" role="img" aria-label={isAr ? 'مقارنة بنود الميزانية قبل وبعد الصدمة' : 'Budget line comparison before and after shock'}>
              {activeScenario.lines.map((line) => {
                const baseW = Math.round((line.baselineAmount / maxBarValue) * 100);
                const shockW = Math.round((line.shockedAmount / maxBarValue) * 100);
                const revW = Math.round((line.revisedAmount / maxBarValue) * 100);
                return (
                  <div key={line.id} className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--siyaj-ink)]">
                        {isAr ? line.labelAr : line.labelEn}{' '}
                        <span className="text-[10px] font-mono-nums uppercase text-[var(--siyaj-muted)]">
                          [{line.priorityClass}]
                        </span>
                      </span>
                      <span className="font-mono-nums text-[11px] text-[var(--siyaj-muted)]">
                        {formatMoney(line.baselineAmount, simulation.currency, lang)} →{' '}
                        <strong className="text-[var(--siyaj-ink)]">
                          {formatMoney(line.revisedAmount, simulation.currency, lang)}
                        </strong>
                        {line.reductionPct > 0 && (
                          <span className="text-[var(--siyaj-warning)] ms-1.5">
                            (-{line.reductionPct}%)
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="h-2 bg-[var(--siyaj-elevated)] rounded overflow-hidden">
                        <div
                          className="h-full bg-[var(--siyaj-muted)] opacity-45"
                          style={{ width: `${baseW}%` }}
                        />
                      </div>
                      {line.shockedAmount !== line.baselineAmount && (
                        <div className="h-2 bg-[var(--siyaj-elevated)] rounded overflow-hidden">
                          <div
                            className="h-full bg-[var(--siyaj-danger)]"
                            style={{ width: `${shockW}%` }}
                          />
                        </div>
                      )}
                      <div className="h-2 bg-[var(--siyaj-elevated)] rounded overflow-hidden">
                        <div
                          className="h-full bg-[var(--siyaj-brand)]"
                          style={{ width: `${revW}%` }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Detailed Line-Item Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                    <th className="py-2 text-start font-semibold">{isAr ? 'البند المالي' : 'Budget Line'}</th>
                    <th className="py-2 text-start font-semibold">{isAr ? 'التصنيف' : 'Class'}</th>
                    <th className="py-2 text-end font-semibold">{isAr ? 'الأساس' : 'Baseline'}</th>
                    <th className="py-2 text-end font-semibold">{isAr ? 'بعد الصدمة' : 'Shocked'}</th>
                    <th className="py-2 text-end font-semibold">{isAr ? 'المعدل' : 'Revised'}</th>
                    <th className="py-2 text-end font-semibold">{isAr ? 'نسبة الخفض' : 'Cut %'}</th>
                    <th className="py-2 text-end font-semibold">{isAr ? 'الفرق عن الأساس' : 'Variance'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--siyaj-border)] font-mono-nums">
                  {activeScenario.lines.map((line) => (
                    <tr key={line.id} className="hover:bg-[var(--siyaj-elevated)]">
                      <td className="py-2 font-sans font-medium text-[var(--siyaj-ink)]">
                        {isAr ? line.labelAr : line.labelEn}
                      </td>
                      <td className="py-2 uppercase text-[10px] text-[var(--siyaj-muted)]">
                        {line.priorityClass}
                      </td>
                      <td className="py-2 text-end text-[var(--siyaj-ink)]">
                        {formatMoney(line.baselineAmount, simulation.currency, lang)}
                      </td>
                      <td className="py-2 text-end text-[var(--siyaj-muted)]">
                        {formatMoney(line.shockedAmount, simulation.currency, lang)}
                      </td>
                      <td className="py-2 text-end font-bold text-[var(--siyaj-ink)]">
                        {formatMoney(line.revisedAmount, simulation.currency, lang)}
                      </td>
                      <td className="py-2 text-end text-[var(--siyaj-warning)]">
                        {line.reductionPct > 0 ? `-${line.reductionPct}%` : '0%'}
                        {line.cappedAtLimit ? ' (CAP)' : ''}
                      </td>
                      <td
                        className={`py-2 text-end font-semibold ${
                          line.varianceFromBaseline > 0
                            ? 'text-[var(--siyaj-danger)]'
                            : line.varianceFromBaseline < 0
                            ? 'text-[var(--siyaj-brand-text)]'
                            : 'text-[var(--siyaj-muted)]'
                        }`}
                      >
                        {line.varianceFromBaseline > 0 ? '+' : ''}
                        {formatMoney(line.varianceFromBaseline, simulation.currency, lang)}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-[var(--siyaj-elevated)] font-bold">
                    <td className="py-2.5 px-1 font-sans text-[var(--siyaj-ink)]" colSpan={2}>
                      {isAr ? 'الإجمالي الكلي مقابل السقف المعتمد' : 'Total vs Approved Ceiling'}
                    </td>
                    <td className="py-2.5 text-end text-[var(--siyaj-ink)]">
                      {formatMoney(simulation.baselineSnapshot.originalBudget, simulation.currency, lang)}
                    </td>
                    <td className="py-2.5 text-end text-[var(--siyaj-danger)]">
                      {formatMoney(simulation.unmitigatedShock.grossShockedTotal, simulation.currency, lang)}
                    </td>
                    <td className="py-2.5 text-end text-[var(--siyaj-ink)]">
                      {formatMoney(activeScenario.totalRevisedCost, simulation.currency, lang)}
                    </td>
                    <td className="py-2.5 text-end text-[var(--siyaj-brand-text)]">
                      -{formatMoney(activeScenario.nonCriticalSavings, simulation.currency, lang)}
                    </td>
                    <td
                      className={`py-2.5 text-end ${
                        activeScenario.uncoveredDeficit > 0
                          ? 'text-[var(--siyaj-danger)]'
                          : 'text-[var(--siyaj-success)]'
                      }`}
                    >
                      {activeScenario.uncoveredDeficit > 0
                        ? `${isAr ? 'عجز' : 'Deficit'} ${formatMoney(activeScenario.uncoveredDeficit, simulation.currency, lang)}`
                        : isAr
                        ? 'متوازن (0 عجز)'
                        : 'Balanced (0)'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Admin Expense Share Cap Compliance Summary */}
            {activeScenario.adminCapCompliance && (
              <div
                className={`p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                  !activeScenario.adminCapCompliance.exceededAfter
                    ? 'bg-[var(--siyaj-elevated)] border-[var(--siyaj-border)] text-[var(--siyaj-ink)]'
                    : 'bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)] text-[var(--siyaj-danger)]'
                }`}
              >
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isAr
                      ? `فحص سقف المصروفات الإدارية: قبل التصحيح ${activeScenario.adminCapCompliance.adminShareBeforePct}% ← بعد التصحيح ${activeScenario.adminCapCompliance.adminShareAfterPct}%`
                      : `Admin Expense Share Check: Before ${activeScenario.adminCapCompliance.adminShareBeforePct}% -> After ${activeScenario.adminCapCompliance.adminShareAfterPct}%`}
                    {activeScenario.adminCapCompliance.capConfigured &&
                      activeScenario.adminCapCompliance.maxAdminBudgetSharePct !== null && (
                        <>
                          {' '}
                          ({isAr ? 'السقف المحدد:' : 'Cap:'}{' '}
                          {activeScenario.adminCapCompliance.maxAdminBudgetSharePct}%)
                        </>
                      )}
                  </span>
                </div>
                <span className="font-mono-nums font-bold">
                  {activeScenario.adminCapCompliance.capConfigured
                    ? !activeScenario.adminCapCompliance.exceededAfter
                      ? isAr
                        ? 'متوافق بعد إعادة التوزيع'
                        : 'COMPLIANT'
                      : isAr
                      ? 'يتطلب مراجعة السقف'
                      : 'NON-COMPLIANT'
                    : isAr
                    ? 'مراقبة فقط (بدون سقف إلزامي)'
                    : 'Advisory (No Cap Set)'}
                </span>
              </div>
            )}

            {/* 3-Band Uncertainty Projection for Local Alternatives Scenario */}
            {activeScenario.localRangeProjection && (
              <div className="p-3.5 bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-[var(--siyaj-ink)]">
                    {isAr
                      ? 'نطاق عدم اليقين للبدائل المحلية (متفائل / أساسي / متشائم)'
                      : 'Local Alternatives Uncertainty Range (Optimistic / Base / Pessimistic)'}
                  </div>
                  <span className="text-[11px] font-mono-nums text-[var(--siyaj-warning)]">
                    {activeScenario.localRangeProjection.basis === 'confirmed'
                      ? isAr
                        ? 'توافر مؤكد ميدانياً'
                        : 'Confirmed Availability'
                      : isAr
                      ? 'تقدير نظري (يتطلب عروض أسعار)'
                      : 'Theoretical Estimate'}
                  </span>
                </div>
                <ul className="text-[11px] text-[var(--siyaj-muted)] list-disc ps-4 space-y-0.5">
                  {(isAr
                    ? activeScenario.localRangeProjection.assumptionsDisclosedAr
                    : activeScenario.localRangeProjection.assumptionsDisclosedEn
                  ).map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse font-mono-nums">
                    <thead>
                      <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                        <th className="py-1.5 text-start font-sans font-semibold">
                          {isAr ? 'النطاق' : 'Band'}
                        </th>
                        <th className="py-1.5 text-end font-semibold">
                          {isAr ? 'التغطية المحلية' : 'Local Share'}
                        </th>
                        <th className="py-1.5 text-end font-semibold">
                          {isAr ? 'التكلفة المعدلة' : 'Revised Cost'}
                        </th>
                        <th className="py-1.5 text-end font-semibold">
                          {isAr ? 'العجز غير المغطى' : 'Uncovered Deficit'}
                        </th>
                        <th className="py-1.5 text-end font-semibold">
                          {isAr ? 'صافي التأخير' : 'Net Delay'}
                        </th>
                        <th className="py-1.5 text-end font-semibold">
                          {isAr ? 'المستفيدون' : 'Reached'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--siyaj-border)]">
                      {[
                        activeScenario.localRangeProjection.bands.optimistic,
                        activeScenario.localRangeProjection.bands.base,
                        activeScenario.localRangeProjection.bands.pessimistic,
                      ].map((band) => {
                        const bandLabel =
                          band.band === 'optimistic'
                            ? isAr
                              ? 'متفائل'
                              : 'Optimistic'
                            : band.band === 'pessimistic'
                            ? isAr
                              ? 'متشائم'
                              : 'Pessimistic'
                            : isAr
                            ? 'أساسي'
                            : 'Base';
                        return (
                          <tr key={band.band}>
                            <td className="py-1.5 font-sans font-semibold text-[var(--siyaj-ink)]">
                              {bandLabel}
                            </td>
                            <td className="py-1.5 text-end text-[var(--siyaj-ink)]">
                              {band.effectiveLocalSharePct}%
                            </td>
                            <td className="py-1.5 text-end text-[var(--siyaj-ink)]">
                              {formatMoney(band.totalRevisedCost, simulation.currency, lang)}
                            </td>
                            <td
                              className={`py-1.5 text-end font-semibold ${
                                band.uncoveredDeficit > 0
                                  ? 'text-[var(--siyaj-danger)]'
                                  : 'text-[var(--siyaj-success)]'
                              }`}
                            >
                              {formatMoney(band.uncoveredDeficit, simulation.currency, lang)}
                            </td>
                            <td className="py-1.5 text-end text-[var(--siyaj-warning)]">
                              +{band.effectiveDelayDays} {isAr ? 'يوم' : 'd'}
                            </td>
                            <td className="py-1.5 text-end text-[var(--siyaj-ink)]">
                              {band.beneficiariesReached}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Scenario Trade-offs & Assumptions */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 text-xs">
              <div className="p-3 bg-[var(--siyaj-elevated)] rounded-lg space-y-1.5">
                <div className="font-bold text-[var(--siyaj-ink)]">
                  {isAr ? 'المفاضلات التشغيلية والمخاطر' : 'Key Trade-offs'}
                </div>
                <ul className="space-y-1 text-[var(--siyaj-muted)] list-disc ps-4">
                  {(isAr ? activeScenario.tradeOffsAr : activeScenario.tradeOffsEn).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3 bg-[var(--siyaj-elevated)] rounded-lg space-y-1.5">
                <div className="font-bold text-[var(--siyaj-ink)]">
                  {isAr ? 'الافتراضات الحسابية المعتمدة' : 'Explicit Model Assumptions'}
                </div>
                <ul className="space-y-1 text-[var(--siyaj-muted)] list-disc ps-4">
                  {(isAr ? activeScenario.assumptionsAr : activeScenario.assumptionsEn).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* 4-Dimensional Impact Analysis (Explicit Calculated vs Qualitative Separation) */}
      <section className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--siyaj-border)] pb-3">
          <div>
            <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
              {isAr ? 'التحليل رباعي الأبعاد لأثر الصدمة' : '4-Dimensional Shock Impact Analysis'}
            </h3>
            <p className="text-xs text-[var(--siyaj-muted)]">
              {isAr
                ? 'تمييز صريح بين الأرقام المحسوبة من النموذج المالي والتقديرات الميدانية النوعية.'
                : 'Explicit separation between deterministic model calculations and qualitative field estimates.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {simulation.multiDimensionalImpact.map((dim) => (
            <div
              key={dim.dimension}
              className="p-4 bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-xl space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-[var(--siyaj-ink)]">
                    {isAr ? dim.titleAr : dim.titleEn}
                  </h4>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--siyaj-brand-text)]">
                    {dim.basis === 'calculated'
                      ? isAr
                        ? 'محسوب من النموذج المالي'
                        : 'Model-Calculated'
                      : isAr
                      ? 'تقدير ميداني نوعي (غير محسوب رقمياً)'
                      : 'Qualitative Field Estimate'}
                  </span>
                </div>
                <span className="text-xs font-mono-nums font-bold text-[var(--siyaj-ink)]">
                  {dim.metricValueText}
                </span>
              </div>
              <p className="text-xs text-[var(--siyaj-muted)] leading-relaxed">
                {isAr ? dim.summaryAr : dim.summaryEn}
              </p>
              <ul className="space-y-1 text-[11px] text-[var(--siyaj-muted)] list-disc ps-4">
                {(isAr ? dim.detailsAr : dim.detailsEn).map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Early Warning Indicators */}
      <section className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-3">
        <div className="flex items-center justify-between border-b border-[var(--siyaj-border)] pb-3">
          <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
            {isAr ? 'مؤشرات الإنذار المبكر والمتابعة الوقائية' : 'Early Warning Indicators'}
          </h3>
          <ShieldAlert className="w-4 h-4 text-[var(--siyaj-warning)]" aria-hidden="true" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                <th className="py-2 text-start font-semibold">{isAr ? 'المؤشر' : 'Indicator'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'القيمة الحالية' : 'Current'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'عتبة الإنذار' : 'Threshold'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الحالة' : 'Status'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الدورية' : 'Cadence'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الجهة المقترحة' : 'Suggested Owner'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--siyaj-border)]">
              {simulation.earlyWarningIndicators.map((ew) => (
                <tr key={ew.id}>
                  <td className="py-2.5 font-medium text-[var(--siyaj-ink)]">
                    {isAr ? ew.indicatorAr : ew.indicatorEn}
                  </td>
                  <td className="py-2.5 font-mono-nums font-bold text-[var(--siyaj-ink)]">
                    {ew.currentValueText}
                  </td>
                  <td className="py-2.5 font-mono-nums text-[var(--siyaj-muted)]">{ew.thresholdText}</td>
                  <td className="py-2.5">
                    <span
                      className={`text-[11px] font-bold uppercase ${
                        ew.status === 'critical'
                          ? 'text-[var(--siyaj-danger)]'
                          : ew.status === 'warning'
                          ? 'text-[var(--siyaj-warning)]'
                          : 'text-[var(--siyaj-success)]'
                      }`}
                    >
                      {ew.status === 'critical'
                        ? isAr
                          ? 'حرج'
                          : 'Critical'
                        : ew.status === 'warning'
                        ? isAr
                          ? 'تحذير'
                          : 'Warning'
                        : isAr
                        ? 'طبيعي'
                        : 'Normal'}
                    </span>
                  </td>
                  <td className="py-2.5 text-[var(--siyaj-muted)]">
                    {isAr ? ew.frequencyAr : ew.frequencyEn}
                  </td>
                  <td className="py-2.5 text-[var(--siyaj-muted)]">
                    {isAr ? ew.suggestedOwnerAr : ew.suggestedOwnerEn}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4-Phase Response & Recovery Plan (7 Mandatory Columns) */}
      <section className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-3">
        <div className="border-b border-[var(--siyaj-border)] pb-3">
          <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
            {isAr
              ? 'خطة الاستجابة والتعافي المرحلية (72 ساعة / أسبوع / 30 يوماً / 60–90 يوماً)'
              : '4-Phase Response & Recovery Plan (72h / Week 1 / 30d / 60–90d)'}
          </h3>
          <p className="text-xs text-[var(--siyaj-muted)] mt-0.5">
            {isAr
              ? 'أدوار داخلية مقترحة فقط دون نسب أي التزام لجهات خارجية أو موردين غير مذكورين.'
              : 'Suggested internal project roles only — no unverified external donors or vendor attributions.'}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse min-w-[820px]">
            <thead>
              <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                <th className="py-2 text-start font-semibold">{isAr ? 'المرحلة والإجراء' : 'Phase & Action'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الجهة المقترحة' : 'Suggested Owner'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الأولوية' : 'Priority'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'المدة' : 'Duration'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'الموارد المطلوبة' : 'Resources'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'مؤشر النجاح (KPI)' : 'Success KPI'}</th>
                <th className="py-2 text-start font-semibold">{isAr ? 'المخاطر المتبقية' : 'Residual Risk'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--siyaj-border)] align-top">
              {simulation.phasedRecoveryPlan.map((row) => (
                <tr key={row.phase}>
                  <td className="py-3 pe-3 max-w-xs">
                    <div className="font-bold text-[var(--siyaj-brand-text)] mb-0.5">
                      {isAr ? row.phaseLabelAr : row.phaseLabelEn}
                    </div>
                    <div className="text-[var(--siyaj-ink)] leading-relaxed">
                      {isAr ? row.actionAr : row.actionEn}
                    </div>
                  </td>
                  <td className="py-3 pe-3 text-[var(--siyaj-muted)]">
                    {isAr ? row.suggestedOwnerAr : row.suggestedOwnerEn}
                  </td>
                  <td className="py-3 pe-3">
                    <span
                      className={`font-bold uppercase text-[11px] ${
                        row.priority === 'critical'
                          ? 'text-[var(--siyaj-danger)]'
                          : row.priority === 'high'
                          ? 'text-[var(--siyaj-warning)]'
                          : 'text-[var(--siyaj-brand-text)]'
                      }`}
                    >
                      {row.priority}
                    </span>
                  </td>
                  <td className="py-3 pe-3 font-mono-nums whitespace-nowrap text-[var(--siyaj-ink)]">
                    {isAr ? row.durationAr : row.durationEn}
                  </td>
                  <td className="py-3 pe-3 text-[var(--siyaj-muted)]">
                    {isAr ? row.resourcesAr : row.resourcesEn}
                  </td>
                  <td className="py-3 pe-3 text-[var(--siyaj-ink)]">
                    {isAr ? row.kpiAr : row.kpiEn}
                  </td>
                  <td className="py-3 text-[var(--siyaj-muted)]">
                    {isAr ? row.residualRiskAr : row.residualRiskEn}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Gemini AI Crisis Advisor Panel */}
      <section className="p-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--siyaj-border)] pb-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
              <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
                {isAr
                  ? 'مستشار الذكاء الاصطناعي الحي لتحليل الأزمة (Gemini AI)'
                  : 'Live Gemini AI Crisis Advisor (Read-Only Advisory)'}
              </h3>
            </div>
            <p className="text-xs text-[var(--siyaj-muted)]">
              {isAr
                ? 'يفسّر مخرجات المحرك الحسابي المعتمد عبر الخادم ويقدّم توصيات تنفيذية دون تعديل الميزانية أو اختلاق أي أرقام.'
                : 'Interprets server-recomputed deterministic outputs into executive recommendations without fabricating numbers or modifying budgets.'}
            </p>
          </div>
          <button
            type="button"
            disabled={aiLoading}
            onClick={handleRunLiveAiAdvisor}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[var(--siyaj-brand)] text-[var(--siyaj-brand-on-primary)] hover:bg-[var(--siyaj-brand-hover)] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              {aiLoading
                ? isAr
                  ? 'جارٍ التحليل عبر الخادم...'
                  : 'Analyzing via Server...'
                : isAr
                ? 'تشغيل مستشار الأزمات الذكي'
                : 'Run Live AI Crisis Advisor'}
            </span>
          </button>
        </div>

        {aiError && (
          <div className="p-3 rounded-lg bg-[var(--siyaj-elevated)] border border-[var(--siyaj-warning)] text-xs text-[var(--siyaj-ink)]">
            {aiError}
          </div>
        )}

        {aiReport && (
          <div className="space-y-4 text-xs">
            <div className="p-4 bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[var(--siyaj-brand-text)]">
                  {isAr ? 'الملخص التنفيذي' : 'Executive Summary'}
                </span>
                <span className="font-mono-nums text-[10px] text-[var(--siyaj-muted)]">
                  {aiReport.modelName}
                </span>
              </div>
              <p className="text-[var(--siyaj-ink)] leading-relaxed">{aiReport.executiveSummary}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-3.5 bg-[var(--siyaj-elevated)] rounded-lg space-y-1.5">
                <h4 className="font-bold text-[var(--siyaj-ink)]">
                  {isAr ? 'مسببات الأزمة والمخاطر الحرجة' : 'Crisis Causes & Warnings'}
                </h4>
                <ul className="list-disc ps-4 space-y-1 text-[var(--siyaj-muted)]">
                  {aiReport.crisisCauses.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                  {aiReport.risksAndWarnings.map((w, idx) => (
                    <li key={`w_${idx}`}>{w}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3.5 bg-[var(--siyaj-elevated)] rounded-lg space-y-1.5">
                <h4 className="font-bold text-[var(--siyaj-ink)]">
                  {isAr ? 'السيناريو الموصى به والمبررات' : 'Recommended Scenario Rationale'}
                </h4>
                <p className="text-[var(--siyaj-muted)] leading-relaxed">
                  {aiReport.recommendedScenarioRationale}
                </p>
              </div>
            </div>

            <div className="p-3 bg-[var(--siyaj-elevated)] border-s-2 border-[var(--siyaj-brand)] text-[11px] text-[var(--siyaj-muted)] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[var(--siyaj-brand-text)] shrink-0" aria-hidden="true" />
              <span>{aiReport.advisoryDisclaimer}</span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
