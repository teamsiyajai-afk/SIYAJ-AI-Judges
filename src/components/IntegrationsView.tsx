import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderKanban,
  Kanban,
  Layers,
  Link2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Unplug,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { Translations } from '../i18n/translations';
import { SiyajLogo } from './SiyajLogo';
import {
  disconnectProvider,
  fetchExternalProjects,
  fetchFieldMappings,
  fetchIntegrationLogs,
  fetchIntegrationsReadiness,
  requestProviderAuthUrl,
  runIntegrationImport,
  saveFieldMappings,
  testProviderConnection,
} from '../services/integrationsService';
import type {
  CrisisAssessment,
  ExternalProjectOption,
  FieldMappingRule,
  IntegrationProvider,
  IntegrationsReadinessResponse,
  Language,
  OrgRole,
  Project,
  RecoveryPlan,
  SyncConflictItem,
  SyncPreviewItem,
  SyncRunLog,
  SyncRunSummaryCounts,
} from '../types';

interface IntegrationsViewProps {
  lang: Language;
  t: Translations;
  projects: Project[];
  crises: CrisisAssessment[];
  recoveryPlans: RecoveryPlan[];
  workspaceMode?: 'demo' | 'organization';
  organizationId?: string;
  orgRole?: OrgRole;
  onApplySyncedActivities?: (projectId: string, activities: Project['activities']) => void;
}

type ImportWorkflowState =
  | 'idle'
  | 'import_preview'
  | 'importing'
  | 'import_completed'
  | 'import_failed';

interface MappedDemoWorkItem {
  id: string;
  trelloList: string;
  asanaSection: string;
  title: string;
  priority: string;
  owner: string;
  cost: number;
  priorityClass: string;
}

const PROTECTED_FINANCIAL_FIELDS = new Set([
  'budget_cost',
  'priority_class',
  'currency',
  'inflation_pct',
  'funding_status',
]);

export const IntegrationsView: React.FC<IntegrationsViewProps> = ({
  lang,
  t,
  projects,
  crises,
  recoveryPlans,
  workspaceMode = 'demo',
  organizationId,
  orgRole = 'viewer',
  onApplySyncedActivities,
}) => {
  const { getFreshIdToken } = useAuth();
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projects[0]?.id || '');
  const [trelloDemoPushed, setTrelloDemoPushed] = useState(false);
  const [asanaDemoPushed, setAsanaDemoPushed] = useState(false);

  // Live Organization Integration States
  const [readiness, setReadiness] = useState<IntegrationsReadinessResponse | null>(null);
  const [mappings, setMappings] = useState<FieldMappingRule[]>([]);
  const [logs, setLogs] = useState<SyncRunLog[]>([]);
  const [loadingOrgData, setLoadingOrgData] = useState(false);
  const [apiBanner, setApiBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  // IMPORT ONLY Workflow States
  const [activeProvider, setActiveProvider] = useState<IntegrationProvider>('asana');
  const [externalProjects, setExternalProjects] = useState<ExternalProjectOption[]>([]);
  const [loadingExternalProjects, setLoadingExternalProjects] = useState(false);
  const [externalProjectId, setExternalProjectId] = useState('');
  const [useManualExternalId, setUseManualExternalId] = useState(false);

  const [importState, setImportState] = useState<ImportWorkflowState>('idle');
  const [previewItems, setPreviewItems] = useState<SyncPreviewItem[] | null>(null);
  const [pendingConflicts, setPendingConflicts] = useState<SyncConflictItem[]>([]);
  const [conflictResolutions, setConflictResolutions] = useState<
    Record<string, 'keep_siyaj' | 'keep_external' | 'skip'>
  >({});
  const [confirmDisconnectProvider, setConfirmDisconnectProvider] =
    useState<IntegrationProvider | null>(null);
  const [manualRevokeNotice, setManualRevokeNotice] = useState<{
    provider: IntegrationProvider;
    url: string;
  } | null>(null);
  const [lastSummary, setLastSummary] = useState<SyncRunSummaryCounts | null>(null);
  const [lastRunAt, setLastRunAt] = useState<string | null>(null);
  const [importErrorText, setImportErrorText] = useState<string | null>(null);
  const [savingMappings, setSavingMappings] = useState(false);

  const isOrgMode = workspaceMode === 'organization' && Boolean(organizationId);
  const canConfigure = !isOrgMode || orgRole === 'owner' || orgRole === 'project_manager';
  const canReadMappingsAndLogs =
    !isOrgMode ||
    orgRole === 'owner' ||
    orgRole === 'project_manager' ||
    orgRole === 'financial_analyst' ||
    orgRole === 'reviewer';

  useEffect(() => {
    if (projects.length === 0) {
      setSelectedProjectId('');
      return;
    }
    if (!projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0].id);
      setTrelloDemoPushed(false);
      setAsanaDemoPushed(false);
      setPreviewItems(null);
      setImportState('idle');
    }
  }, [projects, selectedProjectId]);

  const project = projects.find((p) => p.id === selectedProjectId) || projects[0] || null;
  const projectCrises = project ? crises.filter((c) => c.projectId === project.id) : [];
  const latestCrisis = projectCrises[0] || null;
  const recoveryPlan = project ? recoveryPlans.find((r) => r.projectId === project.id) || null : null;
  const adoptedScenario = recoveryPlan
    ? recoveryPlan.scenarios.find((s) => s.type === recoveryPlan.selectedScenarioType) ||
      recoveryPlan.scenarios[0]
    : null;

  const isVerifiedConnected = (provider: IntegrationProvider): boolean => {
    const st = readiness?.providers[provider];
    return Boolean(st?.connected && (st.accountName || st.workspaceName));
  };

  const loadOrganizationIntegrations = useCallback(async () => {
    if (!isOrgMode || !organizationId) return;
    setLoadingOrgData(true);
    setApiBanner(null);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      const statusRes = await fetchIntegrationsReadiness(organizationId, idToken, lang);
      setReadiness(statusRes);

      if (canReadMappingsAndLogs) {
        const [mapRes, logsRes] = await Promise.all([
          fetchFieldMappings(organizationId, idToken, lang),
          fetchIntegrationLogs(organizationId, idToken, lang),
        ]);
        setMappings(mapRes.mappings);
        setLogs(logsRes.logs);
      } else {
        setMappings([]);
        setLogs([]);
      }
    } catch (err) {
      setApiBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load integration settings.',
      });
    } finally {
      setLoadingOrgData(false);
    }
  }, [isOrgMode, organizationId, getFreshIdToken, lang, canReadMappingsAndLogs]);

  useEffect(() => {
    if (isOrgMode) {
      void loadOrganizationIntegrations();
    } else {
      setReadiness(null);
      setLogs([]);
      setExternalProjects([]);
    }
  }, [isOrgMode, loadOrganizationIntegrations]);

  const handleLoadExternalProjects = useCallback(
    async (provider: IntegrationProvider) => {
      if (!isOrgMode || !organizationId || !canConfigure) return;
      setLoadingExternalProjects(true);
      setApiBanner(null);
      try {
        const idToken = await getFreshIdToken();
        if (!idToken) return;
        const res = await fetchExternalProjects(provider, organizationId, idToken, lang);
        setExternalProjects(res.projects);
        if (res.projects.length > 0 && !res.projects.some((p) => p.id === externalProjectId)) {
          setExternalProjectId(res.projects[0].id);
        }
      } catch (err) {
        setExternalProjects([]);
        setApiBanner({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : lang === 'ar'
              ? 'تعذّر جلب قائمة المشاريع/اللوحات الخارجية.'
              : 'Unable to fetch external boards/projects.',
        });
      } finally {
        setLoadingExternalProjects(false);
      }
    },
    [isOrgMode, organizationId, canConfigure, getFreshIdToken, lang, externalProjectId]
  );

  // Auto-load boards/projects when switching to a verified connected provider (only for roles permitted to import)
  useEffect(() => {
    if (!isOrgMode || !canConfigure) {
      setExternalProjects([]);
      return;
    }
    const st = readiness?.providers[activeProvider];
    if (st?.connected && (st.accountName || st.workspaceName)) {
      const boundForProject = st.linkedProjects?.find((b) => b.siyajProjectId === project?.id);
      if (boundForProject?.externalProjectId && !externalProjectId) {
        setExternalProjectId(boundForProject.externalProjectId);
      }
      void handleLoadExternalProjects(activeProvider);
    } else {
      setExternalProjects([]);
    }
  }, [
    isOrgMode,
    canConfigure,
    activeProvider,
    readiness,
    project?.id,
    externalProjectId,
    handleLoadExternalProjects,
  ]);

  // Listen for OAuth popup completion postMessage (origin-verified)
  useEffect(() => {
    const allowedPopupOrigins = new Set<string>([window.location.origin]);
    const addAllowed = (rawUrl?: string) => {
      if (!rawUrl) return;
      try {
        allowedPopupOrigins.add(new URL(rawUrl).origin);
      } catch {
        // Ignore invalid URL
      }
    };
    addAllowed(readiness?.activePublicBaseUrl);
    addAllowed(import.meta.env.VITE_API_BASE_URL);

    const onMessage = (event: MessageEvent) => {
      if (!allowedPopupOrigins.has(event.origin)) return;
      const data = event.data as
        | {
            type?: string;
            provider?: IntegrationProvider;
            status?: string;
            messageEn?: string;
            messageAr?: string;
          }
        | undefined;
      if (!data || data.type !== 'SIYAJ_OAUTH_COMPLETE') return;
      if (data.status === 'ok') {
        setApiBanner({
          type: 'ok',
          text: lang === 'ar' ? data.messageAr || 'تم الربط بنجاح.' : data.messageEn || 'Connected.',
        });
        void loadOrganizationIntegrations();
      } else {
        setApiBanner({
          type: 'err',
          text: lang === 'ar' ? data.messageAr || 'فشل التفويض.' : data.messageEn || 'OAuth failed.',
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [lang, loadOrganizationIntegrations, readiness?.activePublicBaseUrl]);

  const demoWorkItems: MappedDemoWorkItem[] = useMemo(() => {
    if (!project) return [];
    const items: MappedDemoWorkItem[] = [];

    if (adoptedScenario) {
      adoptedScenario.recommendedActions.forEach((act, idx) => {
        items.push({
          id: `act_rec_${idx}`,
          trelloList: lang === 'ar' ? 'خطة التعافي المعتمدة' : 'Adopted Recovery Actions',
          asanaSection: t.scenarioTypes[adoptedScenario.type],
          title: act.action,
          priority: t.recovery.priorities[act.priority] || act.priority,
          owner: act.owner,
          cost: 0,
          priorityClass: t.priorityClasses.flexible,
        });
      });
    }

    if (latestCrisis) {
      items.push({
        id: `crisis_${latestCrisis.id}`,
        trelloList: lang === 'ar' ? 'تنبيهات الأزمات' : 'Crisis Containment',
        asanaSection: lang === 'ar' ? 'إدارة المخاطر' : 'Risk & Mitigation',
        title: latestCrisis.title,
        priority: t.severities[latestCrisis.severity],
        owner: lang === 'ar' ? 'مدير البرنامج' : 'Program Director',
        cost: latestCrisis.costImpact,
        priorityClass: t.priorityClasses.critical,
      });
    }

    project.activities.forEach((act) => {
      const clsKey = act.priorityClass || 'flexible';
      items.push({
        id: act.id,
        trelloList:
          act.status === 'delayed'
            ? lang === 'ar'
              ? 'أنشطة متأخرة (أولوية)'
              : 'Delayed Workpackages'
            : lang === 'ar'
            ? 'حزم المشروع الجارية'
            : 'Active Deliverables',
        asanaSection: act.section || (lang === 'ar' ? 'المخرجات الميدانية' : 'Field Deliverables'),
        title: act.title,
        priority:
          act.status === 'delayed'
            ? lang === 'ar'
              ? 'عالية'
              : 'High'
            : lang === 'ar'
            ? 'متوسطة'
            : 'Medium',
        owner: act.assignee || (lang === 'ar' ? 'فريق التنفيذ' : 'Field Engineering'),
        cost: act.allocatedBudget,
        priorityClass: t.priorityClasses[clsKey],
      });
    });

    return items;
  }, [project, adoptedScenario, latestCrisis, lang, t]);

  const exportOfflineSnapshot = (platform: IntegrationProvider) => {
    if (!project) return;
    const payload =
      platform === 'trello'
        ? {
            exportType: isOrgMode ? 'OFFLINE_SNAPSHOT_READONLY' : 'DEMO_TASKS_PREVIEW_ONLY',
            externalAccountConnected: isOrgMode ? isVerifiedConnected(platform) : false,
            projectId: project.id,
            boardName: `SIYAJ AI — ${project.name}`,
            currency: project.currency,
            lists: Array.from(new Set(demoWorkItems.map((i) => i.trelloList))).map((listName) => ({
              name: listName,
              cards: demoWorkItems
                .filter((i) => i.trelloList === listName)
                .map((i) => ({
                  name: i.title,
                  labels: [i.priority, i.priorityClass],
                  assigneeHint: i.owner,
                  allocatedBudget: i.cost,
                })),
            })),
          }
        : {
            exportType: isOrgMode ? 'OFFLINE_SNAPSHOT_READONLY' : 'DEMO_TASKS_PREVIEW_ONLY',
            externalAccountConnected: isOrgMode ? isVerifiedConnected(platform) : false,
            projectId: project.id,
            projectName: `SIYAJ AI — ${project.name}`,
            currency: project.currency,
            sections: Array.from(new Set(demoWorkItems.map((i) => i.asanaSection))).map((secName) => ({
              name: secName,
              tasks: demoWorkItems
                .filter((i) => i.asanaSection === secName)
                .map((i) => ({
                  name: i.title,
                  priority: i.priority,
                  priorityClass: i.priorityClass,
                  assigneeHint: i.owner,
                  allocatedBudget: i.cost,
                })),
            })),
          };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `siyaj-ai-${platform}-${isOrgMode ? 'snapshot' : 'demo'}-${project.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUrl(value);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleConnectOAuth = async (provider: IntegrationProvider) => {
    if (!organizationId || !canConfigure) return;
    setApiBanner(null);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) throw new Error('Authentication required.');
      const res = await requestProviderAuthUrl(provider, organizationId, idToken, lang);
      window.open(res.authUrl, `siyaj_oauth_${provider}`, 'width=600,height=720,noopener');
    } catch (err) {
      setApiBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to start OAuth flow.',
      });
    }
  };

  const handleTestProvider = async (provider: IntegrationProvider) => {
    if (!organizationId || !canConfigure) return;
    setApiBanner(null);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      const res = await testProviderConnection(provider, organizationId, idToken, lang);
      setApiBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `اتصال ${provider.toUpperCase()} سليم${res.tokenRefreshed ? ' (تم تجديد التوكن تلقائياً)' : ''}.`
            : `${provider.toUpperCase()} connection verified${res.tokenRefreshed ? ' (token auto-refreshed)' : ''}.`,
      });
      await loadOrganizationIntegrations();
    } catch (err) {
      setApiBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Connection test failed.',
      });
    }
  };

  const handleDisconnectProvider = async (provider: IntegrationProvider) => {
    if (!organizationId || !canConfigure) return;
    setApiBanner(null);
    setConfirmDisconnectProvider(null);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      const res = await disconnectProvider(provider, organizationId, idToken, lang);
      if (provider === activeProvider) {
        setExternalProjects([]);
        setExternalProjectId('');
        setPreviewItems(null);
        setPendingConflicts([]);
        setConflictResolutions({});
        setImportState('idle');
      }
      if (res.manualRevokeUrl) {
        setManualRevokeNotice({ provider, url: res.manualRevokeUrl });
      } else {
        setManualRevokeNotice(null);
      }
      setApiBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? res.revokedUpstream
              ? `تم فصل حساب ${provider.toUpperCase()} وإلغاء التوكن على الخادم والمزود الخارجي بأمان.`
              : `تم مسح توكن ${provider.toUpperCase()} المشفّر من خادم سِياج AI فوراً. يمكنك أيضاً إلغاء تصريح التطبيق من إعدادات حساب ${provider.toUpperCase()}.`
            : res.revokedUpstream
              ? `${provider.toUpperCase()} disconnected and token revoked both locally and upstream.`
              : `${provider.toUpperCase()} encrypted token deleted from SIYAJ AI immediately. You may also revoke app access in your ${provider.toUpperCase()} account settings.`,
      });
      await loadOrganizationIntegrations();
    } catch (err) {
      setApiBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Disconnect failed.',
      });
    }
  };

  const handleSaveMappings = async () => {
    if (!organizationId || !canConfigure) return;
    setSavingMappings(true);
    setApiBanner(null);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      const res = await saveFieldMappings(organizationId, mappings, idToken, lang);
      setMappings(res.mappings);
      setApiBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? 'تم حفظ خريطة ربط الحقول وحماية الحقول المالية المحلية بنجاح.'
            : 'Field mappings & local financial field protections saved.',
      });
    } catch (err) {
      setApiBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save mappings.',
      });
    } finally {
      setSavingMappings(false);
    }
  };

  const handleRunImport = async (dryRun: boolean) => {
    if (!organizationId || !project || !canConfigure) return;
    setImportState(dryRun ? 'idle' : 'importing');
    setImportErrorText(null);
    setApiBanner(null);

    try {
      const idToken = await getFreshIdToken();
      if (!idToken) throw new Error('Authentication required.');
      const selectedExtProject = externalProjects.find((ep) => ep.id === externalProjectId.trim());
      const res = await runIntegrationImport({
        dryRun,
        organizationId,
        provider: activeProvider,
        project,
        externalProjectId: externalProjectId.trim() || undefined,
        externalProjectName: selectedExtProject?.name,
        externalProjectUrl: selectedExtProject?.url,
        externalWorkspaceName: selectedExtProject?.workspaceName,
        detectImportConflicts: true,
        conflictResolutions,
        idToken,
        lang,
      });

      setPreviewItems(res.plan.previewItems);
      setPendingConflicts(res.plan.conflicts || []);
      const summaryCounts: SyncRunSummaryCounts = {
        importedCount: res.plan.importedCount,
        updatedCount: res.plan.updatedCount,
        skippedCount: res.plan.skippedCount,
        failedCount: res.log.failedCount,
      };
      setLastSummary(summaryCounts);
      setLastRunAt(res.log.finishedAt);

      if (dryRun) {
        setImportState('import_preview');
        const conflictNoteAr =
          res.plan.conflicts.length > 0
            ? ` · ${res.plan.conflicts.length} تعارض يحتاج قرارك قبل التنفيذ`
            : '';
        const conflictNoteEn =
          res.plan.conflicts.length > 0
            ? ` · ${res.plan.conflicts.length} conflict(s) require your choice before applying`
            : '';
        setApiBanner({
          type: 'ok',
          text:
            lang === 'ar'
              ? `معاينة الاستيراد جاهزة: ${res.plan.importedCount} جديد · ${res.plan.updatedCount} تحديث · ${res.plan.skippedCount} متخطى${conflictNoteAr} (الحقول المالية محمية).`
              : `Import Preview Ready: ${res.plan.importedCount} new · ${res.plan.updatedCount} update · ${res.plan.skippedCount} skipped${conflictNoteEn} (local financial fields protected).`,
        });
      } else {
        if (onApplySyncedActivities && res.plan.nextActivities) {
          onApplySyncedActivities(project.id, res.plan.nextActivities);
        }
        setImportState('import_completed');
        if (res.plan.conflicts.length === 0) {
          setConflictResolutions({});
        }
        setApiBanner({
          type: 'ok',
          text:
            lang === 'ar'
              ? `اكتمل الاستيراد بنجاح: ${res.log.importedCount} مستوردة · ${res.log.updatedCount} محدثة · ${res.log.skippedCount} متخطاة · ${res.log.conflictCount} تعارضات معلّقة · ${res.log.failedCount} أخطاء.`
              : `Import Completed: ${res.log.importedCount} imported · ${res.log.updatedCount} updated · ${res.log.skippedCount} skipped · ${res.log.conflictCount} pending conflicts · ${res.log.failedCount} errors.`,
        });
      }
      await loadOrganizationIntegrations();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Import failed.';
      setImportState('import_failed');
      setImportErrorText(msg);
      setApiBanner({
        type: 'err',
        text: msg,
      });
    }
  };

  if (!project) {
    return (
      <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-12 text-center">
        <p className="text-sm text-[var(--siyaj-muted)]">{t.budget.noProjectsDesc}</p>
      </div>
    );
  }

  const importStateMeta: Record<
    ImportWorkflowState,
    { labelEn: string; labelAr: string; cls: string }
  > = {
    idle: {
      labelEn: 'Ready to Preview',
      labelAr: 'جاهز للمعاينة',
      cls: 'text-[var(--siyaj-muted)] bg-[var(--siyaj-elevated)] border-[var(--siyaj-border)]',
    },
    import_preview: {
      labelEn: 'Import Preview',
      labelAr: 'معاينة الاستيراد',
      cls: 'text-[var(--siyaj-warning)] bg-[var(--siyaj-warning-soft)] border-[var(--siyaj-warning-border)]',
    },
    importing: {
      labelEn: 'Importing...',
      labelAr: 'جاري الاستيراد...',
      cls: 'text-[var(--siyaj-info)] bg-[var(--siyaj-info-soft)] border-[var(--siyaj-info-border)]',
    },
    import_completed: {
      labelEn: 'Import Completed',
      labelAr: 'اكتمل الاستيراد',
      cls: 'text-[var(--siyaj-success)] bg-[var(--siyaj-success-soft)] border-[var(--siyaj-success-border)]',
    },
    import_failed: {
      labelEn: 'Import Failed',
      labelAr: 'فشل الاستيراد',
      cls: 'text-[var(--siyaj-danger)] bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)]',
    },
  };

  const activeProviderConnected = isVerifiedConnected(activeProvider);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-[var(--siyaj-ink)] tracking-tight">{t.integrations.title}</h1>
            <span className="px-2.5 py-1 text-[11px] font-mono-nums font-semibold rounded border border-[var(--siyaj-brand-border)] bg-[var(--siyaj-brand-soft)] text-[var(--siyaj-brand-text)]">
              {lang === 'ar' ? 'IMPORT ONLY · قراءة واستيراد آمن فقط' : 'IMPORT ONLY · READ-ONLY SYNC'}
            </span>
          </div>
          <p className="text-sm text-[var(--siyaj-muted)] mt-1">
            {lang === 'ar'
              ? 'استيراد وتحديث المهام من Trello وAsana إلى سِياج AI (SIYAJ AI) مع حماية البيانات المالية المحلية، ودون أي تعديل أو حذف خارجي.'
              : 'Manual, read-only OAuth 2.0 + PKCE task import from Trello and Asana into SIYAJ AI. External mutations, exports, two-way writes, and webhooks remain disabled.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <SiyajLogo size="xs" lang={lang} hideTextMeta />
          {isOrgMode && (
            <button
              type="button"
              onClick={() => void loadOrganizationIntegrations()}
              disabled={loadingOrgData}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] hover:opacity-90 border border-[var(--siyaj-border)] rounded-lg cursor-pointer transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[var(--siyaj-brand-text)] ${loadingOrgData ? 'animate-spin' : ''}`} />
              <span>{lang === 'ar' ? 'تحديث حالة التكاملات' : 'Refresh Status'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Mode Isolation Notice */}
      {!isOrgMode ? (
        <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-xl p-5 flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-[var(--siyaj-warning)] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[var(--siyaj-warning)]">
              {t.integrations.demoBannerTitle}
            </div>
            <p className="text-xs text-[var(--siyaj-ink)] leading-relaxed">
              {t.integrations.demoBannerDesc}
            </p>
          </div>
        </div>
      ) : readiness && !readiness.vaultPersistent ? (
        <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-xl p-5 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-[var(--siyaj-warning)] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[var(--siyaj-warning)]">
              {lang === 'ar'
                ? 'بوابة الأمان: الربط الحي بانتظار مفاتيح OAuth والمخزن الخادمي المشفر المستمر'
                : 'Security Gate: Live OAuth Awaits Provider Credentials & Persistent Server-Only Vault'}
            </div>
            <p className="text-xs text-[var(--siyaj-ink)] leading-relaxed">
              {lang === 'ar' ? readiness.vaultWarningAr : readiness.vaultWarningEn}
            </p>
          </div>
        </div>
      ) : null}

      {isOrgMode && !canConfigure && (
        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl px-4 py-3 text-xs text-[var(--siyaj-muted)] flex items-center gap-2.5">
          <Lock className="w-4 h-4 text-[var(--siyaj-brand-text)] shrink-0" aria-hidden="true" />
          <span>
            {lang === 'ar'
              ? 'وضع القراءة فقط: يمكنك الاطلاع على حالة الربط والمهام المستوردة فقط. يتطلب الاتصال أو الفصل أو الفحص أو الاستيراد أو تعديل الإعدادات صلاحية مالك المؤسسة أو مدير المشاريع.'
              : 'Read-Only Access: You can view integration connection status and imported project tasks only. Connecting, disconnecting, testing, configuring mappings, and importing require Owner or Project Manager permissions.'}
          </span>
        </div>
      )}

      {apiBanner && (
        <div
          className={`rounded-xl p-4 text-xs flex items-start gap-2.5 border ${
            apiBanner.type === 'ok'
              ? 'bg-[var(--siyaj-success-soft)] border-[var(--siyaj-success-border)] text-[var(--siyaj-ink)]'
              : 'bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)] text-[var(--siyaj-danger)]'
          }`}
        >
          {apiBanner.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-[var(--siyaj-success)] shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-[var(--siyaj-danger)] shrink-0 mt-0.5" />
          )}
          <div className="space-y-1">
            <span>{apiBanner.text}</span>
            {manualRevokeNotice && (
              <div>
                <a
                  href={manualRevokeNotice.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--siyaj-brand-text)] underline font-medium"
                >
                  <span>
                    {lang === 'ar'
                      ? `فتح إعدادات حساب ${manualRevokeNotice.provider.toUpperCase()} لإلغاء التصريح نهائياً`
                      : `Open ${manualRevokeNotice.provider.toUpperCase()} account settings to revoke grant`}
                  </span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Target SIYAJ AI Project Scope Picker */}
      <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 flex flex-wrap items-end justify-between gap-4">
        <div className="w-full max-w-lg">
          <label className="block text-xs font-medium text-[var(--siyaj-muted)] mb-1.5">
            {lang === 'ar'
              ? 'مشروع SIYAJ AI المستهدف للاستيراد'
              : 'Target SIYAJ AI Project'}
          </label>
          <select
            value={project.id}
            onChange={(e) => {
              setSelectedProjectId(e.target.value);
              setTrelloDemoPushed(false);
              setAsanaDemoPushed(false);
              setPreviewItems(null);
              setImportState('idle');
            }}
            className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="text-xs text-[var(--siyaj-muted)] font-mono-nums">
          {project.activities.length} {lang === 'ar' ? 'نشاط في المشروع' : 'project tasks'} · {project.currency}
        </div>
      </div>

      {/* Trello & Asana Connector Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {(['trello', 'asana'] as const).map((provider) => {
          const isTrello = provider === 'trello';
          const status = readiness?.providers[provider];
          const verifiedConnected = isOrgMode && isVerifiedConnected(provider);
          const hasErrorState = isOrgMode && status?.connectionState === 'error';
          const demoToast = isTrello ? trelloDemoPushed : asanaDemoPushed;
          const activeCallback = status?.callbackUrls.active || status?.callbackUrls.development;
          const isConfirmingDisconnect = confirmDisconnectProvider === provider;

          return (
            <section
              key={provider}
              className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] flex items-center justify-center shrink-0">
                    {isTrello ? (
                      <Kanban className="w-5 h-5 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
                    ) : (
                      <Layers className="w-5 h-5 text-[var(--siyaj-warning)]" aria-hidden="true" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-[var(--siyaj-ink)]">
                      {isTrello ? t.integrations.trelloTitle : t.integrations.asanaTitle}
                    </h2>
                    <p className="text-xs text-[var(--siyaj-muted)] mt-0.5">
                      {isTrello ? t.integrations.trelloSubtitle : t.integrations.asanaSubtitle}
                    </p>
                  </div>
                </div>
                <span
                  className={`text-[11px] font-mono-nums font-semibold shrink-0 px-2 py-0.5 rounded border ${
                    !isOrgMode
                      ? 'text-[var(--siyaj-warning)] bg-[var(--siyaj-warning-soft)] border-[var(--siyaj-warning-border)]'
                      : hasErrorState
                      ? 'text-[var(--siyaj-danger)] bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)]'
                      : verifiedConnected
                      ? 'text-[var(--siyaj-success)] bg-[var(--siyaj-success-soft)] border-[var(--siyaj-success-border)]'
                      : 'text-[var(--siyaj-muted)] bg-[var(--siyaj-elevated)] border-[var(--siyaj-border)]'
                  }`}
                >
                  {!isOrgMode
                    ? lang === 'ar'
                      ? 'وضع تجريبي · معاينة محلية'
                      : 'DEMO PREVIEW'
                    : hasErrorState
                    ? lang === 'ar'
                      ? 'خطأ في الاتصال · ERROR'
                      : 'ERROR'
                    : verifiedConnected
                    ? lang === 'ar'
                      ? 'متصل · CONNECTED'
                      : 'CONNECTED'
                    : lang === 'ar'
                    ? 'غير متصل · NOT CONNECTED'
                    : 'NOT CONNECTED'}
                </span>
              </div>

              {isOrgMode && status ? (
                <div className="space-y-3 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--siyaj-muted)]">
                      {lang === 'ar' ? 'جاهزية الخادم والمخزن المشفّر:' : 'Server & Encrypted Vault:'}
                    </span>
                    <span
                      className={
                        status.envConfigured && status.persistentVaultReady
                          ? 'text-[var(--siyaj-success)] font-semibold'
                          : 'text-[var(--siyaj-warning)] font-semibold'
                      }
                    >
                      {status.envConfigured && status.persistentVaultReady
                        ? lang === 'ar'
                          ? readiness?.vaultBackend === 'firestore_encrypted'
                            ? 'جاهز · Firestore AES-256-GCM (مجاني)'
                            : 'جاهز للربط والاستيراد الحقيقي'
                          : readiness?.vaultBackend === 'firestore_encrypted'
                            ? 'Ready · Free Firestore AES-256-GCM Vault'
                            : 'Ready for Live OAuth Import'
                        : lang === 'ar'
                        ? 'بانتظار مفاتيح OAuth ومفتاح التشفير'
                        : 'Awaiting OAuth Credentials & Encryption Key'}
                    </span>
                  </div>

                  {status.missingEnvKeys.length > 0 && (
                    <div className="text-[11px] text-[var(--siyaj-warning)] font-mono-nums break-all">
                      {lang === 'ar' ? 'المتغيرات المطلوبة على الخادم:' : 'Missing Server Env:'}{' '}
                      {status.missingEnvKeys.join(', ')}
                    </div>
                  )}

                  {status.lastError && (
                    <div className="text-[11px] text-[var(--siyaj-danger)] bg-[var(--siyaj-danger-soft)] border border-[var(--siyaj-danger-border)] rounded px-2.5 py-1.5">
                      {lang === 'ar' ? 'آخر خطأ مسجّل:' : 'Last Recorded Error:'} {status.lastError}
                    </div>
                  )}

                  {activeCallback && (
                    <div className="space-y-1.5 pt-2 border-t border-[var(--siyaj-border)]">
                      <div className="text-[11px] text-[var(--siyaj-muted)]">
                        {lang === 'ar' ? 'عنوان Callback النشط للربط:' : 'Active OAuth Redirect URI:'}
                      </div>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 text-[11px] bg-[var(--siyaj-surface)] px-2.5 py-1.5 rounded border border-[var(--siyaj-border)] text-[var(--siyaj-ink)] truncate">
                          {activeCallback}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(activeCallback)}
                          className="px-2.5 py-1.5 bg-[var(--siyaj-elevated)] hover:opacity-90 border border-[var(--siyaj-border)] rounded text-[11px] text-[var(--siyaj-ink)] cursor-pointer inline-flex items-center gap-1 shrink-0"
                        >
                          <Copy className="w-3 h-3" />
                          <span>
                            {copiedUrl === activeCallback
                              ? t.reports.copiedToast
                              : lang === 'ar'
                              ? 'نسخ'
                              : 'Copy'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {verifiedConnected && (
                    <div className="pt-2 border-t border-[var(--siyaj-border)] space-y-1.5">
                      <div className="text-[var(--siyaj-ink)] font-medium">
                        {status.accountName} {status.workspaceName ? `· ${status.workspaceName}` : ''}
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-[11px] font-mono-nums">
                        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded px-2 py-1">
                          <div className="text-[var(--siyaj-muted)]">
                            {lang === 'ar' ? 'مشاريع مربوطة' : 'Linked Projects'}
                          </div>
                          <div className="text-[var(--siyaj-ink)] font-semibold">
                            {status.linkedProjectsCount ?? 0}
                          </div>
                        </div>
                        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded px-2 py-1">
                          <div className="text-[var(--siyaj-muted)]">
                            {lang === 'ar' ? 'مهام مستوردة' : 'Imported Tasks'}
                          </div>
                          <div className="text-[var(--siyaj-brand-text)] font-semibold">
                            {status.importedTasksCount ?? 0}
                          </div>
                        </div>
                        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded px-2 py-1">
                          <div className="text-[var(--siyaj-muted)]">
                            {lang === 'ar' ? 'المؤسسة' : 'Org Scope'}
                          </div>
                          <div className="text-[var(--siyaj-ink)] font-semibold truncate">
                            {organizationId?.slice(0, 12)}
                          </div>
                        </div>
                      </div>
                      <div className="text-[11px] text-[var(--siyaj-muted)] break-all">
                        {lang === 'ar' ? 'صلاحيات OAuth:' : 'OAuth Scopes:'}{' '}
                        {status.scopes.join(', ') || 'default'}
                      </div>
                      {status.lastSyncAt && (
                        <div className="text-[11px] text-[var(--siyaj-brand-text)] font-mono-nums">
                          {lang === 'ar' ? 'آخر مزامنة:' : 'Last Sync:'} {status.lastSyncAt}
                          {status.lastSyncSummary && (
                            <span className="text-[var(--siyaj-muted)]">
                              {' '}
                              ({status.lastSyncSummary.importedCount} new /{' '}
                              {status.lastSyncSummary.updatedCount} upd /{' '}
                              {status.lastSyncSummary.skippedCount} skip)
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5 text-xs text-[var(--siyaj-muted)] flex items-center justify-between gap-2">
                  <span>{t.integrations.demoStatusLabel}</span>
                  <span className="font-mono-nums text-[var(--siyaj-brand-text)] font-semibold">
                    {demoWorkItems.length}{' '}
                    {isTrello
                      ? lang === 'ar'
                        ? 'بطاقة تجريبية'
                        : 'demo cards'
                      : lang === 'ar'
                      ? 'مهمة تجريبية'
                      : 'demo tasks'}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                {isOrgMode ? (
                  <>
                    {!verifiedConnected ? (
                      <button
                        type="button"
                        disabled={!canConfigure}
                        onClick={() => void handleConnectOAuth(provider)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] disabled:opacity-50 rounded-lg cursor-pointer transition-colors"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>
                          {lang === 'ar'
                            ? `ربط ${provider.toUpperCase()} (OAuth 2.0 قراءة فقط)`
                            : `Connect ${provider.toUpperCase()} (Read-Only OAuth)`}
                        </span>
                      </button>
                    ) : isConfirmingDisconnect ? (
                      <div className="flex flex-wrap items-center gap-2 bg-[var(--siyaj-danger-soft)] border border-[var(--siyaj-danger-border)] rounded-lg px-3 py-1.5">
                        <span className="text-[11px] text-[var(--siyaj-danger)] font-medium">
                          {lang === 'ar'
                            ? `تأكيد فصل ${provider.toUpperCase()} وحذف التوكن المشفّر؟`
                            : `Confirm disconnecting ${provider.toUpperCase()} and deleting tokens?`}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleDisconnectProvider(provider)}
                          className="px-2.5 py-1 text-[11px] font-semibold bg-[var(--siyaj-danger)] text-white rounded cursor-pointer"
                        >
                          {lang === 'ar' ? 'نعم، افصل الآن' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnectProvider(null)}
                          className="px-2.5 py-1 text-[11px] font-medium bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] text-[var(--siyaj-ink)] rounded cursor-pointer"
                        >
                          {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={!canConfigure}
                          onClick={() => void handleTestProvider(provider)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer transition-colors"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>{lang === 'ar' ? 'اختبار الاتصال' : 'Test Connection'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canConfigure}
                          onClick={() => setConfirmDisconnectProvider(provider)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--siyaj-danger)] bg-[var(--siyaj-danger-soft)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed border border-[var(--siyaj-danger-border)] rounded-lg cursor-pointer transition-colors"
                        >
                          <Unplug className="w-3.5 h-3.5" />
                          <span>{lang === 'ar' ? 'فصل وإلغاء' : 'Disconnect'}</span>
                        </button>
                      </>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (isTrello) {
                        setTrelloDemoPushed(true);
                        setTimeout(() => setTrelloDemoPushed(false), 4000);
                      } else {
                        setAsanaDemoPushed(true);
                        setTimeout(() => setAsanaDemoPushed(false), 4000);
                      }
                    }}
                    className="px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] rounded-lg cursor-pointer transition-colors"
                  >
                    {t.integrations.pushDemoBtn}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => exportOfflineSnapshot(provider)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] hover:opacity-90 border border-[var(--siyaj-border)] rounded-lg cursor-pointer transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" aria-hidden="true" />
                  <span>
                    {lang === 'ar'
                      ? 'تنزيل لقطة JSON محلية'
                      : 'Download Offline JSON'}
                  </span>
                </button>
              </div>

              {demoToast && !isOrgMode && (
                <div className="flex items-center gap-2 text-xs text-[var(--siyaj-success)]">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{t.integrations.demoPushedToast}</span>
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* SIYAJ AI Internal Ecosystem Linkage Overview */}
      <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--siyaj-ink)]">
            {lang === 'ar'
              ? 'الربط الفعلي للمهام المستوردة داخل منظومة سِياج AI'
              : 'Live SIYAJ AI Internal Module Linkage'}
          </h2>
          <span className="text-[11px] font-mono-nums text-[var(--siyaj-brand-text)]">
            {project.activities.filter((a) => Boolean(a.externalId)).length}{' '}
            {lang === 'ar' ? 'نشاط مرتبط خارجياً' : 'externally linked activities'}
          </span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3">
            <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'المشاريع والأنشطة' : 'Projects & Tasks'}</div>
            <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-ink)] mt-1">
              {project.activities.length}
            </div>
          </div>
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3">
            <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'الميزانية المحمية' : 'Protected Budget'}</div>
            <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-success)] mt-1">
              {project.activities
                .reduce((sum, a) => sum + (a.allocatedBudget || 0), 0)
                .toLocaleString()}{' '}
              {project.currency}
            </div>
          </div>
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3">
            <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'الأزمات والمحاكاة' : 'Crises & Shocks'}</div>
            <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-warning)] mt-1">
              {projectCrises.length}
            </div>
          </div>
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3">
            <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'خطط التعافي' : 'Recovery Plans'}</div>
            <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-brand-text)] mt-1">
              {adoptedScenario ? 1 : 0}
            </div>
          </div>
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3">
            <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'التقارير التنفيذية' : 'Executive Reports'}</div>
            <div className="text-sm font-bold text-[var(--siyaj-ink)] mt-1">
              {lang === 'ar' ? 'متكاملة' : 'Integrated'}
            </div>
          </div>
        </div>
      </section>

      {/* Organization Mode: IMPORT ONLY Task Importer & Preview (Restricted to Owner / PM) */}
      {isOrgMode && canConfigure && (
        <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ArrowDownToLine className="w-4 h-4 text-[var(--siyaj-brand-text)]" />
              <h2 className="text-base font-semibold text-[var(--siyaj-ink)]">
                {lang === 'ar'
                  ? 'استيراد المهام من Trello وAsana (IMPORT ONLY)'
                  : 'Task Import Workflow (IMPORT ONLY)'}
              </h2>
            </div>
            <span
              className={`px-2.5 py-1 text-[11px] font-mono-nums font-semibold rounded border ${importStateMeta[importState].cls}`}
            >
              {lang === 'ar'
                ? importStateMeta[importState].labelAr
                : importStateMeta[importState].labelEn}
            </span>
          </div>

          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-4 py-3 text-xs text-[var(--siyaj-muted)] flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-[var(--siyaj-brand-text)] shrink-0" />
            <span>
              {lang === 'ar'
                ? 'حماية البيانات المالية: يُستورد عنوان المهمة ووصفها وحالتها ومسؤولها وتواريخها دون استبدال أو مسح حقول الميزانية وتصنيف البنود والتضخم المعدّلة داخل SIYAJ AI.'
                : 'Financial Protection Active: Operational task fields are imported and updated safely without overwriting SIYAJ AI local budget cost, priority class, inflation, or funding status.'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[var(--siyaj-muted)] mb-1.5">
                {lang === 'ar' ? 'المصدر الخارجي (للقراءة فقط)' : 'External Source (Read-Only)'}
              </label>
              <select
                value={activeProvider}
                onChange={(e) => {
                  setActiveProvider(e.target.value as IntegrationProvider);
                  setExternalProjectId('');
                  setPreviewItems(null);
                  setImportState('idle');
                }}
                className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)]"
              >
                <option value="asana">Asana (Read-Only)</option>
                <option value="trello">Trello (Read-Only)</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-[var(--siyaj-muted)]">
                  {activeProvider === 'asana'
                    ? lang === 'ar'
                      ? 'اختر مشروع Asana المستورد منه'
                      : 'Select Source Asana Project'
                    : lang === 'ar'
                    ? 'اختر لوحة Trello المستورد منها'
                    : 'Select Source Trello Board'}
                </label>
                <div className="flex items-center gap-3">
                  {activeProviderConnected && (
                    <button
                      type="button"
                      onClick={() => void handleLoadExternalProjects(activeProvider)}
                      disabled={loadingExternalProjects}
                      className="text-[11px] text-[var(--siyaj-brand-text)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <FolderKanban className="w-3 h-3" />
                      <span>
                        {loadingExternalProjects
                          ? lang === 'ar'
                            ? 'جاري الجلب...'
                            : 'Loading...'
                          : lang === 'ar'
                          ? 'تحديث القائمة'
                          : 'Refresh List'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setUseManualExternalId((v) => !v)}
                    className="text-[11px] text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)] cursor-pointer"
                  >
                    {useManualExternalId
                      ? lang === 'ar'
                        ? 'اختيار من القائمة'
                        : 'Use Dropdown'
                      : lang === 'ar'
                      ? 'إدخال المعرّف يدوياً'
                      : 'Enter ID Manually'}
                  </button>
                </div>
              </div>

              {useManualExternalId || externalProjects.length === 0 ? (
                <input
                  type="text"
                  value={externalProjectId}
                  onChange={(e) => setExternalProjectId(e.target.value)}
                  placeholder={
                    activeProviderConnected
                      ? activeProvider === 'asana'
                        ? 'Asana Project GID (e.g. 1205548921...)'
                        : 'Trello Board ID (e.g. 65a8f...)'
                      : lang === 'ar'
                      ? `اربط حساب ${activeProvider.toUpperCase()} أولاً لتحميل المشاريع`
                      : `Connect ${activeProvider.toUpperCase()} first to browse projects`
                  }
                  className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)] font-mono-nums"
                />
              ) : (
                <select
                  value={externalProjectId}
                  onChange={(e) => setExternalProjectId(e.target.value)}
                  className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-sm text-[var(--siyaj-ink)]"
                >
                  {externalProjects.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.name} {ep.workspaceName ? `(${ep.workspaceName})` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={importState === 'importing' || !canConfigure}
              onClick={() => void handleRunImport(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] hover:opacity-90 disabled:opacity-50 border border-[var(--siyaj-border)] rounded-lg cursor-pointer transition-colors"
            >
              <Sliders className="w-3.5 h-3.5 text-[var(--siyaj-warning)]" />
              <span>
                {lang === 'ar'
                  ? 'معاينة المهام قبل الاستيراد (Dry-Run)'
                  : 'Preview Tasks (Dry-Run)'}
              </span>
            </button>

            <button
              type="button"
              disabled={importState === 'importing' || !canConfigure}
              onClick={() => void handleRunImport(false)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] disabled:opacity-50 rounded-lg cursor-pointer transition-colors"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
              <span>
                {importState === 'importing'
                  ? lang === 'ar'
                    ? 'جاري استيراد المهام...'
                    : 'Importing Tasks...'
                  : lang === 'ar'
                  ? 'تأكيد استيراد المهام إلى المشروع'
                  : 'Confirm & Import Tasks'}
              </span>
            </button>

            {importState === 'import_failed' && (
              <button
                type="button"
                disabled={!canConfigure}
                onClick={() => void handleRunImport(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[var(--siyaj-warning)] bg-[var(--siyaj-warning-soft)] hover:opacity-90 border border-[var(--siyaj-warning-border)] rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{lang === 'ar' ? 'إعادة المحاولة' : 'Retry Import'}</span>
              </button>
            )}
          </div>

          {importErrorText && importState === 'import_failed' && (
            <div className="bg-[var(--siyaj-danger-soft)] border border-[var(--siyaj-danger-border)] rounded-lg px-4 py-3 text-xs text-[var(--siyaj-danger)]">
              {importErrorText}
            </div>
          )}

          {lastSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5 text-xs">
              <div>
                <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'مهام جديدة' : 'Imported'}</div>
                <div className="text-base font-bold font-mono-nums text-[var(--siyaj-success)]">
                  {lastSummary.importedCount}
                </div>
              </div>
              <div>
                <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'مهام محدّثة' : 'Updated'}</div>
                <div className="text-base font-bold font-mono-nums text-[var(--siyaj-info)]">
                  {lastSummary.updatedCount}
                </div>
              </div>
              <div>
                <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'مهام متخطاة' : 'Skipped'}</div>
                <div className="text-base font-bold font-mono-nums text-[var(--siyaj-ink)]">
                  {lastSummary.skippedCount}
                </div>
              </div>
              <div>
                <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'أخطاء' : 'Errors'}</div>
                <div className="text-base font-bold font-mono-nums text-[var(--siyaj-danger)]">
                  {lastSummary.failedCount}
                </div>
              </div>
              <div>
                <div className="text-[var(--siyaj-muted)]">{lang === 'ar' ? 'آخر توقيت' : 'Timestamp'}</div>
                <div className="text-[11px] font-mono-nums text-[var(--siyaj-muted)] truncate">
                  {lastRunAt || '—'}
                </div>
              </div>
            </div>
          )}

          {pendingConflicts.length > 0 && (
            <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--siyaj-warning)]">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {lang === 'ar'
                    ? `تم رصد ${pendingConflicts.length} تعارض مع تعديلات محلية في سِياج AI — اختر القرار المناسب لكل مهمة قبل التأكيد:`
                    : `${pendingConflicts.length} conflict(s) detected with local SIYAJ AI edits — select resolution before confirming:`}
                </span>
              </div>
              <div className="space-y-2">
                {pendingConflicts.map((c) => {
                  const chosen = conflictResolutions[c.conflictId] || '';
                  return (
                    <div
                      key={c.conflictId}
                      className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-lg p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-semibold text-[var(--siyaj-ink)]">{c.taskTitle}</div>
                        <div className="text-[11px] text-[var(--siyaj-muted)]">
                          SIYAJ AI: <span className="text-[var(--siyaj-ink)]">{c.siyajValue}</span> ·{' '}
                          {activeProvider.toUpperCase()}:{' '}
                          <span className="text-[var(--siyaj-brand-text)]">{c.externalValue}</span>
                        </div>
                      </div>
                      <select
                        value={chosen}
                        onChange={(e) => {
                          const val = e.target.value as 'keep_siyaj' | 'keep_external' | 'skip' | '';
                          setConflictResolutions((prev) => {
                            const next = { ...prev };
                            if (!val) {
                              delete next[c.conflictId];
                            } else {
                              next[c.conflictId] = val;
                            }
                            return next;
                          });
                        }}
                        className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded px-2.5 py-1.5 text-xs text-[var(--siyaj-ink)]"
                      >
                        <option value="">
                          {lang === 'ar' ? '-- اختر قرار التعارض --' : '-- Choose Resolution --'}
                        </option>
                        <option value="keep_siyaj">
                          {lang === 'ar' ? 'الإبقاء على تعديل سِياج AI' : 'Keep SIYAJ AI Value'}
                        </option>
                        <option value="keep_external">
                          {lang === 'ar'
                            ? `اعتماد قيمة ${activeProvider.toUpperCase()} (مع حماية الميزانية)`
                            : `Apply ${activeProvider.toUpperCase()} Value (Budget Protected)`}
                        </option>
                        <option value="skip">{lang === 'ar' ? 'تخطي المهمة' : 'Skip Task'}</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {previewItems && previewItems.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                    <th className="py-2 text-start">{lang === 'ar' ? 'الإجراء' : 'Action'}</th>
                    <th className="py-2 text-start">{lang === 'ar' ? 'عنوان المهمة' : 'Task Title'}</th>
                    <th className="py-2 text-start">{lang === 'ar' ? 'التفاصيل' : 'Detail'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--siyaj-border)]/70">
                  {previewItems.map((item, i) => (
                    <tr key={`${item.title}_${i}`}>
                      <td className="py-2 font-mono-nums text-[var(--siyaj-brand-text)] uppercase">{item.action}</td>
                      <td className="py-2 text-[var(--siyaj-ink)]">{item.title}</td>
                      <td className="py-2 text-[var(--siyaj-muted)]">{item.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Organization Mode: Unified 17-Field Mapping Configuration */}
      {isOrgMode && canReadMappingsAndLogs && mappings.length > 0 && (
        <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--siyaj-ink)]">
                {lang === 'ar'
                  ? 'خريطة ربط الحقول الموحدة (17 حقلاً · IMPORT ONLY)'
                  : 'Unified 17-Field Mapping Layer (IMPORT ONLY)'}
              </h2>
              <p className="text-xs text-[var(--siyaj-muted)] mt-0.5">
                {lang === 'ar'
                  ? 'الحقول المالية المحلية محمية من الاستبدال عند إعادة الاستيراد، ولا يتم اختلاق تكلفة أو مدة أو تضخم غير موجودة.'
                  : 'Protected financial fields are never overwritten on re-import, and missing costs, durations, or inflation rates are never fabricated.'}
              </p>
            </div>
            {canConfigure && (
              <button
                type="button"
                disabled={savingMappings}
                onClick={() => void handleSaveMappings()}
                className="px-4 py-2 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] rounded-lg cursor-pointer transition-colors"
              >
                {savingMappings
                  ? lang === 'ar'
                    ? 'جاري الحفظ...'
                    : 'Saving...'
                  : lang === 'ar'
                  ? 'حفظ خريطة الربط'
                  : 'Save Field Mappings'}
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                  <th className="py-2 text-start">{lang === 'ar' ? 'تفعيل' : 'Active'}</th>
                  <th className="py-2 text-start">{lang === 'ar' ? 'حقل SIYAJ AI' : 'SIYAJ AI Field'}</th>
                  <th className="py-2 text-start">Trello Source</th>
                  <th className="py-2 text-start">Asana Source</th>
                  <th className="py-2 text-end">{lang === 'ar' ? 'سياسة الحماية' : 'Protection Policy'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--siyaj-border)]/70">
                {mappings.map((rule, idx) => {
                  const isFinancialProtected = PROTECTED_FINANCIAL_FIELDS.has(rule.siyajField);
                  return (
                    <tr key={rule.siyajField}>
                      <td className="py-2">
                        <input
                          type="checkbox"
                          disabled={!canConfigure}
                          checked={rule.enabled}
                          onChange={(e) =>
                            setMappings((prev) =>
                              prev.map((m, i) =>
                                i === idx ? { ...m, enabled: e.target.checked } : m
                              )
                            )
                          }
                          className="accent-[var(--siyaj-brand)]"
                        />
                      </td>
                      <td className="py-2 text-[var(--siyaj-ink)] font-medium">
                        {lang === 'ar' ? rule.labelAr : rule.labelEn}
                      </td>
                      <td className="py-2 font-mono-nums text-[var(--siyaj-muted)]">{rule.trelloField}</td>
                      <td className="py-2 font-mono-nums text-[var(--siyaj-muted)]">{rule.asanaField}</td>
                      <td className="py-2 text-end">
                        <span className={isFinancialProtected ? 'text-[var(--siyaj-warning)]' : 'text-[var(--siyaj-brand-text)]'}>
                          {isFinancialProtected
                            ? lang === 'ar'
                              ? 'حقل مالي محمي محلياً'
                              : 'Protected Local Financial'
                            : lang === 'ar'
                            ? 'تحديث تشغيلي عند الاستيراد'
                            : 'Operational Import'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Project Activities / Demo Tasks Mapping Preview Table */}
      <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--siyaj-ink)]">
            {isOrgMode
              ? lang === 'ar'
                ? 'المهام الفعلية داخل المشروع (المستوردة والمحلية)'
                : 'Project Tasks & Imported External Links'
              : t.integrations.previewTasksTitle}
          </h2>
          <span className="text-xs font-mono-nums text-[var(--siyaj-warning)] font-semibold">
            {isOrgMode
              ? `${project.activities.length} ${lang === 'ar' ? 'مهمة فعلية في المشروع' : 'org tasks'}`
              : t.integrations.demoStatusLabel}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--siyaj-border)] text-xs text-[var(--siyaj-muted)]">
                <th className="py-2.5 text-start font-medium">{t.integrations.listOrSectionCol}</th>
                <th className="py-2.5 text-start font-medium">{t.integrations.itemTitleCol}</th>
                <th className="py-2.5 text-start font-medium">{t.budget.priorityClassCol}</th>
                <th className="py-2.5 text-start font-medium">{t.recovery.ownerLabel}</th>
                <th className="py-2.5 text-end font-medium">{t.integrations.priorityCol}</th>
                <th className="py-2.5 text-end font-medium">{t.integrations.statusCol}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--siyaj-border)]/70">
              {demoWorkItems.map((item) => {
                const matchedActivity = project.activities.find((a) => a.id === item.id);
                return (
                  <tr key={item.id}>
                    <td className="py-2.5 text-xs text-[var(--siyaj-brand-text)] font-medium whitespace-nowrap">
                      {item.trelloList} / {item.asanaSection}
                    </td>
                    <td className="py-2.5 text-[var(--siyaj-ink)]">
                      <div className="flex items-center gap-2">
                        <span>{item.title}</span>
                        {matchedActivity?.externalUrl && (
                          <a
                            href={matchedActivity.externalUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[var(--siyaj-brand-text)] hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 text-xs text-[var(--siyaj-muted)]">{item.priorityClass}</td>
                    <td className="py-2.5 text-xs text-[var(--siyaj-muted)]">{item.owner}</td>
                    <td className="py-2.5 text-end text-xs font-medium text-[var(--siyaj-warning)]">
                      {item.priority}
                    </td>
                    <td className="py-2.5 text-end text-xs text-[var(--siyaj-muted)]">
                      {matchedActivity?.externalId
                        ? `${matchedActivity.externalSource?.toUpperCase()} #${matchedActivity.externalId.slice(0, 8)}`
                        : isOrgMode
                        ? lang === 'ar'
                          ? 'مهمة محلية'
                          : 'Local Task'
                        : t.integrations.demoStatusLabel}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Organization Mode: Import History Log */}
      {isOrgMode && canReadMappingsAndLogs && logs.length > 0 && (
        <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-6 space-y-3">
          <h2 className="text-base font-semibold text-[var(--siyaj-ink)]">
            {lang === 'ar' ? 'سجل عمليات المزامنة والاستيراد' : 'Sync & Import Execution Logs'}
          </h2>
          <div className="space-y-2">
            {logs.slice(0, 10).map((log) => (
              <div
                key={log.id}
                className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-4 py-2.5 space-y-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-nums text-[var(--siyaj-brand-text)] uppercase font-semibold">
                      {log.provider}
                    </span>
                    <span className="text-[var(--siyaj-muted)]">· IMPORT ONLY ({log.status})</span>
                    <span className="text-[var(--siyaj-ink)] font-mono-nums">
                      ({log.importedCount} in / {log.updatedCount} upd / {log.skippedCount} skip /{' '}
                      {log.conflictCount} conf / {log.failedCount} err)
                    </span>
                  </div>
                  <span className="font-mono-nums text-[var(--siyaj-muted)]">{log.finishedAt}</span>
                </div>
                {Array.isArray(log.errors) && log.errors.length > 0 && (
                  <div className="text-[11px] text-[var(--siyaj-danger)] space-y-0.5 pt-1 border-t border-[var(--siyaj-border)]">
                    {log.errors.map((e, errIdx) => (
                      <div key={`${log.id}_err_${errIdx}`}>
                        [{e.code}] {lang === 'ar' ? e.messageAr : e.messageEn}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
