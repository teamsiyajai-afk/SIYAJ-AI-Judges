import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './contexts/AuthContext';
import { buildDefaultBudgetCategories } from './data/demoData';
import { saasTranslations } from './i18n/saasTranslations';
import { translations } from './i18n/translations';
import { computeBudgetBalanceCheck, applyScenarioToBudgetCategories, buildCategoriesFromProjectActivities, calculateDefaultShockFromCrisis } from './services/financialEngine';
import { validateBudgetPlanNumbers } from './lib/budgetValidation';
import { saveDemoDocumentApproval, saveOrgDocumentApproval } from './services/documentsService';
import type { DocumentApprovalPayload } from './components/DocumentIntelligencePanel';
import {
  appendOrgAuditLog,
  deleteOrgProject,
  getOrganization,
  getOrganizationMember,
  listUserMemberships,
  saveOrgBudgetPlan,
  saveOrgCrisis,
  saveOrgProject,
  saveOrgRecoveryPlan,
  subscribeOrgWorkspace,
  updateActiveUserOrg,
  updateOrganizationProfile,
  updateUserPreferredLanguage,
} from './services/firestoreService';
import {
  generateId,
  loadWorkspaceState,
  resetWorkspaceState,
  saveWorkspaceState,
} from './services/storage';
import type {
  ActivityLogItem,
  AppRoutePath,
  BudgetCategoryItem,
  BudgetRecoveryPlan,
  CrisisAssessment,
  DocumentApprovalSnapshot,
  Language,
  NavSection,
  Organization,
  OrganizationMember,
  PermissionKey,
  Project,
  ProjectActivity,
  RecoveryPlan,
  ScenarioType,
  UserMembershipIndex,
  WorkspaceMode,
  WorkspaceSettings,
  WorkspaceState,
} from './types';
import {
  getCurrentRoutePath,
  navigateToPath,
  resolveAuthGateDecision,
} from './lib/router';
import { AuthPages } from './components/AuthPages';
import { LandingScreen } from './components/LandingScreen';
import { ProfileView } from './components/ProfileView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { DashboardView } from './components/DashboardView';
import { ProjectsView } from './components/ProjectsView';
import { CrisisAnalysisView } from './components/CrisisAnalysisView';
import { RecoveryPlansView } from './components/RecoveryPlansView';
import { BudgetRecoveryView } from './components/BudgetRecoveryView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { OrgOnboardingView } from './components/OrgOnboardingView';
import { TeamManagementView } from './components/TeamManagementView';
import { BillingView } from './components/BillingView';
import { SuperAdminView } from './components/SuperAdminView';
import { IntegrationsView } from './components/IntegrationsView';
import { PrototypeLabView } from './components/PrototypeLabView';
import { CrisisShockSimulatorView } from './components/CrisisShockSimulatorView';
import { SiyajLogo } from './components/SiyajLogo';

export default function App() {
  const {
    user,
    profile,
    authReady,
    canAccessWorkspace,
    isTesterAccount,
    isSuperAdmin,
    isPlatformAdmin,
    accountStatus,
    getFreshIdToken,
    signOutUser,
  } = useAuth();

  // Offline Demo State (localStorage-backed ONLY for demo mode)
  const [demoWorkspace, setDemoWorkspace] = useState<WorkspaceState>(() => loadWorkspaceState());
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('demo');
  const [hasEnteredWorkspace, setHasEnteredWorkspace] = useState(false);
  const [routePath, setRoutePath] = useState<AppRoutePath>(() => getCurrentRoutePath());
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [navHistory, setNavHistory] = useState<NavSection[]>(['dashboard']);
  const [navHistoryIndex, setNavHistoryIndex] = useState<number>(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [uiLang, setUiLang] = useState<Language>(() => loadWorkspaceState().settings.language || 'en');

  const navigateRoute = useCallback((nextPath: AppRoutePath, replace = false) => {
    navigateToPath(nextPath, replace);
    setRoutePath(nextPath);
  }, []);

  // Support direct public judge/reviewer deep links (?demo=1|taiz|lab|al-noor&lang=ar|en)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search);
      const langParam = params.get('lang');
      if (langParam === 'ar' || langParam === 'en') {
        setUiLang(langParam);
        setDemoWorkspace((prev) =>
          prev.settings.language === langParam
            ? prev
            : { ...prev, settings: { ...prev.settings, language: langParam } }
        );
      }

      const demoParam = (params.get('demo') || '').trim().toLowerCase();
      if (demoParam && demoParam !== '0' && demoParam !== 'false') {
        setWorkspaceMode('demo');
        setHasEnteredWorkspace(true);
        let initialSection: NavSection = 'dashboard';
        if (demoParam === 'taiz' || demoParam === 'shock' || demoParam === 'simulator') {
          initialSection = 'shock_simulator';
          setShockSimulatorProjectId('proj_wheat_taiz_05');
        } else if (demoParam === 'lab' || demoParam === 'prototype') {
          initialSection = 'prototype_lab';
        } else if (demoParam === 'al-noor' || demoParam === 'alnoor') {
          initialSection = 'projects';
          setInspectProjectId('proj_al_noor_demo_06');
        }
        setActiveSection(initialSection);
        setNavHistory([initialSection]);
        setNavHistoryIndex(0);
        navigateRoute('/workspace', true);
      }
    } catch {
      // Ignore malformed query string
    }
  }, [navigateRoute]);

  useEffect(() => {
    const handlePopState = () => {
      const next = getCurrentRoutePath();
      setRoutePath(next);
      if (next !== '/workspace') {
        setHasEnteredWorkspace(false);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateToSection = useCallback(
    (nextSection: NavSection) => {
      setActiveSection(nextSection);
      setNavHistory((prev) => {
        const sliced = prev.slice(0, navHistoryIndex + 1);
        if (sliced[sliced.length - 1] === nextSection) {
          return sliced;
        }
        const updated = [...sliced, nextSection].slice(-25);
        setNavHistoryIndex(updated.length - 1);
        return updated;
      });
    },
    [navHistoryIndex]
  );

  const canGoBack = navHistoryIndex > 0;
  const canGoForward = navHistoryIndex < navHistory.length - 1;

  const handleGoBack = useCallback(() => {
    if (navHistoryIndex <= 0) return;
    const prevIdx = navHistoryIndex - 1;
    setNavHistoryIndex(prevIdx);
    setActiveSection(navHistory[prevIdx]);
  }, [navHistory, navHistoryIndex]);

  const handleGoForward = useCallback(() => {
    if (navHistoryIndex >= navHistory.length - 1) return;
    const nextIdx = navHistoryIndex + 1;
    setNavHistoryIndex(nextIdx);
    setActiveSection(navHistory[nextIdx]);
  }, [navHistory, navHistoryIndex]);

  // Organization Cloud State (strictly Firestore-backed, never mixed with localStorage)
  const [memberships, setMemberships] = useState<UserMembershipIndex[]>([]);
  const [loadingOrgs, setLoadingOrgs] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [activeOrg, setActiveOrg] = useState<Organization | null>(null);
  const [currentMember, setCurrentMember] = useState<OrganizationMember | null>(null);
  const [orgProjects, setOrgProjects] = useState<Project[]>([]);
  const [orgCrises, setOrgCrises] = useState<CrisisAssessment[]>([]);
  const [orgRecoveryPlans, setOrgRecoveryPlans] = useState<RecoveryPlan[]>([]);
  const [orgBudgetPlans, setOrgBudgetPlans] = useState<BudgetRecoveryPlan[]>([]);
  const [orgMembers, setOrgMembers] = useState<OrganizationMember[]>([]);
  const [orgAuditLogs, setOrgAuditLogs] = useState<ActivityLogItem[]>([]);

  // Cross-module navigation triggers & workspace feedback
  const [inspectProjectId, setInspectProjectId] = useState<string | null>(null);
  const [openCreateProject, setOpenCreateProject] = useState(false);
  const [preselectCrisisProjectId, setPreselectCrisisProjectId] = useState<string | null>(null);
  const [activeRecoveryCrisisId, setActiveRecoveryCrisisId] = useState<string | null>(null);
  const [activeShockProjectId, setActiveShockProjectId] = useState<string | null>(null);
  const [activeBudgetProjectId, setActiveBudgetProjectId] = useState<string | null>(null);
  const [prototypeLabPreloadProject, setPrototypeLabPreloadProject] = useState<Project | null>(null);
  const [shockSimulatorProjectId, setShockSimulatorProjectId] = useState<string | null>(null);
  const [workspaceBanner, setWorkspaceBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [docApprovalsVersion, setDocApprovalsVersion] = useState(0);

  const lang: Language = workspaceMode === 'organization' ? uiLang : demoWorkspace.settings.language || uiLang;
  const t = translations[lang];
  const st = saasTranslations[lang];

  // Sync HTML lang and dir for clean RTL/LTR
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  // Persist local Demo workspace ONLY (never Organization cloud data)
  useEffect(() => {
    if (workspaceMode === 'demo') {
      saveWorkspaceState(demoWorkspace);
    }
  }, [demoWorkspace, workspaceMode]);

  // Sync user's preferred language from profile once loaded
  useEffect(() => {
    if (profile?.preferredLanguage) {
      setUiLang(profile.preferredLanguage);
    }
  }, [profile?.preferredLanguage]);

  const loadMembershipsAndSelect = useCallback(
    async (preferredOrgId?: string) => {
      if (!user || !canAccessWorkspace) return;
      setLoadingOrgs(true);
      try {
        const list = await Promise.race<UserMembershipIndex[]>([
          listUserMemberships(user.uid),
          new Promise<UserMembershipIndex[]>((_, reject) =>
            setTimeout(() => reject(new Error('MEMBERSHIP_LOAD_TIMEOUT')), 8000)
          ),
        ]);
        const activeList = list.filter((m) => m.status === 'active');
        setMemberships(activeList);

        if (activeList.length === 0) {
          setActiveOrgId(null);
          setActiveOrg(null);
          setCurrentMember(null);
          setShowOnboarding(true);
          return;
        }

        const candidateId =
          (preferredOrgId && activeList.some((m) => m.organizationId === preferredOrgId)
            ? preferredOrgId
            : null) ||
          (profile?.activeOrgId && activeList.some((m) => m.organizationId === profile.activeOrgId)
            ? profile.activeOrgId
            : null) ||
          activeList[0].organizationId;

        setActiveOrgId(candidateId);
        setShowOnboarding(false);
      } catch (err) {
        console.error('Failed to load organization memberships:', err);
        setShowOnboarding(true);
      } finally {
        setLoadingOrgs(false);
      }
    },
    [user, canAccessWorkspace, profile?.activeOrgId]
  );

  // Load verified/tester user's organization memberships eagerly on login (never re-trigger on activeOrgId selection)
  useEffect(() => {
    if (user && canAccessWorkspace) {
      void loadMembershipsAndSelect();
    }
  }, [user, canAccessWorkspace, loadMembershipsAndSelect]);

  // Load organization metadata & subscribe cleanly to real-time subcollections
  useEffect(() => {
    if (
      !hasEnteredWorkspace ||
      workspaceMode !== 'organization' ||
      !user ||
      !canAccessWorkspace ||
      !activeOrgId ||
      showOnboarding
    ) {
      return;
    }

    let cancelled = false;
    let unsub: (() => void) | null = null;

    const initOrgStream = async () => {
      try {
        const [orgDoc, memberDoc] = await Promise.all([
          getOrganization(activeOrgId),
          getOrganizationMember(activeOrgId, user.uid),
        ]);
        if (cancelled) return;

        setActiveOrg(orgDoc);
        setCurrentMember(memberDoc);

        if (!orgDoc || !memberDoc || memberDoc.status !== 'active') {
          return;
        }

        unsub = subscribeOrgWorkspace(activeOrgId, memberDoc.role === 'owner', {
          onProjects: setOrgProjects,
          onCrises: setOrgCrises,
          onRecoveryPlans: setOrgRecoveryPlans,
          onBudgetPlans: setOrgBudgetPlans,
          onMembers: setOrgMembers,
          onAuditLogs: setOrgAuditLogs,
        });
      } catch (err) {
        console.error('Failed to initialize organization stream:', err);
      }
    };

    void initOrgStream();

    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, [hasEnteredWorkspace, workspaceMode, user, canAccessWorkspace, activeOrgId, showOnboarding]);

  // If signed out externally while in organization mode, return safely to Landing
  useEffect(() => {
    if (authReady && workspaceMode === 'organization' && (!user || !canAccessWorkspace)) {
      setWorkspaceMode('demo');
      setHasEnteredWorkspace(false);
      setActiveOrgId(null);
      setActiveOrg(null);
      setCurrentMember(null);
    }
  }, [authReady, workspaceMode, user, canAccessWorkspace]);

  const appendDemoLog = (
    prev: WorkspaceState,
    entry: Omit<ActivityLogItem, 'id' | 'timestamp'>
  ): ActivityLogItem[] => {
    const newItem: ActivityLogItem = {
      id: generateId('log'),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    return [newItem, ...prev.activityLog].slice(0, 30);
  };

  const changeLanguage = useCallback(
    (nextLang: Language) => {
      setUiLang(nextLang);
      setDemoWorkspace((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          language: nextLang,
        },
      }));
      if (user) {
        void updateUserPreferredLanguage(user.uid, nextLang).catch(() => {});
      }
    },
    [user]
  );

  const toggleLanguage = () => {
    const nextLang: Language = lang === 'ar' ? 'en' : 'ar';
    changeLanguage(nextLang);
  };

  // Derive active data source & RBAC permissions
  const isOrgMode = workspaceMode === 'organization';
  const isOwner = Boolean(isOrgMode && currentMember?.role === 'owner' && currentMember?.status === 'active');

  const hasOrgPerm = (perm: PermissionKey): boolean => {
    if (!isOrgMode) return true;
    if (!currentMember || currentMember.status !== 'active') return false;
    if (currentMember.role === 'owner') return true;
    return currentMember.permissions.includes(perm);
  };

  const canManageProjects = hasOrgPerm('manage_projects');
  const canDeleteProjects = hasOrgPerm('delete_projects');
  const canAnalyzeCrises = hasOrgPerm('analyze_crises');
  const canRunAi = isOrgMode && hasOrgPerm('run_ai');
  const canManageBudgets = hasOrgPerm('manage_budgets');

  const activeProjects = isOrgMode ? orgProjects : demoWorkspace.projects;
  const activeCrises = isOrgMode ? orgCrises : demoWorkspace.crises;
  const activeRecoveryPlans = isOrgMode ? orgRecoveryPlans : demoWorkspace.recoveryPlans;
  const activeBudgetPlans = isOrgMode ? orgBudgetPlans : demoWorkspace.budgetPlans;
  const activeActivityLog = isOrgMode ? orgAuditLogs : demoWorkspace.activityLog;

  const activeSettings: WorkspaceSettings = isOrgMode
    ? {
        organizationName: activeOrg?.name || 'Organization',
        directorName: activeOrg?.directorName || user?.displayName || user?.email || 'Director',
        directorTitle: activeOrg?.directorTitle || (currentMember ? st.roles[currentMember.role] : ''),
        defaultCurrency: activeOrg?.defaultCurrency || 'USD',
        language: uiLang,
        fiscalYear: activeOrg?.fiscalYear || '2026',
      }
    : demoWorkspace.settings;

  const activeWorkspaceSnapshot: WorkspaceState = {
    projects: activeProjects,
    crises: activeCrises,
    recoveryPlans: activeRecoveryPlans,
    budgetPlans: activeBudgetPlans,
    activityLog: activeActivityLog,
    settings: activeSettings,
  };

  const reportAsyncActionError = (err: unknown, fallbackEn: string, fallbackAr: string): never => {
    const msg =
      err instanceof Error && err.message.trim()
        ? err.message
        : lang === 'ar'
        ? fallbackAr
        : fallbackEn;
    setWorkspaceBanner({ type: 'err', text: msg });
    throw err instanceof Error ? err : new Error(msg);
  };

  const handleCreateProject = async (project: Project): Promise<void> => {
    setWorkspaceBanner(null);
    if (isOrgMode) {
      if (!user || !activeOrg || !canManageProjects) {
        throw new Error(
          lang === 'ar'
            ? 'لا تملك صلاحية إنشاء المشاريع في هذه المؤسسة.'
            : 'Insufficient permissions to create projects in this organization.'
        );
      }
      const defaultBudgetPlan: BudgetRecoveryPlan = {
        id: generateId('bplan'),
        projectId: project.id,
        currency: project.currency,
        availableBudget: project.originalBudget,
        categories: buildDefaultBudgetCategories(project.originalBudget, lang),
        assumptions: [],
        updatedAt: new Date().toISOString(),
      };
      try {
        await saveOrgProject(activeOrg.id, user, project, true);
        if (canManageBudgets) {
          await saveOrgBudgetPlan(activeOrg.id, user, defaultBudgetPlan, true);
        }
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'project',
            titleEn: `Created project: ${project.name}`,
            titleAr: `تم إنشاء مشروع: ${project.name}`,
            detailEn: `Baseline budget set to ${project.originalBudget.toLocaleString()} ${project.currency}.`,
            detailAr: `تم ضبط الميزانية الأصلية عند ${project.originalBudget.toLocaleString()} ${project.currency}.`,
          });
        } catch {
          // Non-fatal audit log warning
        }
      } catch (err) {
        reportAsyncActionError(err, 'Unable to save new project to Firestore.', 'تعذّر حفظ المشروع الجديد في قاعدة البيانات.');
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const defaultBudgetPlan: BudgetRecoveryPlan = {
        id: generateId('bplan'),
        projectId: project.id,
        currency: project.currency,
        availableBudget: project.originalBudget,
        categories: buildDefaultBudgetCategories(project.originalBudget, prev.settings.language),
        assumptions: [],
        updatedAt: new Date().toISOString(),
      };

      return {
        ...prev,
        projects: [project, ...prev.projects],
        budgetPlans: [defaultBudgetPlan, ...prev.budgetPlans],
        activityLog: appendDemoLog(prev, {
          type: 'project',
          titleEn: `Created project: ${project.name}`,
          titleAr: `تم إنشاء مشروع: ${project.name}`,
          detailEn: `Baseline budget set to ${project.originalBudget.toLocaleString()} ${project.currency}.`,
          detailAr: `تم ضبط الميزانية الأصلية عند ${project.originalBudget.toLocaleString()} ${project.currency}.`,
        }),
      };
    });
  };

  const handleUpdateProject = async (updated: Project): Promise<void> => {
    setWorkspaceBanner(null);
    if (isOrgMode) {
      if (!user || !activeOrg || !canManageProjects) {
        throw new Error(
          lang === 'ar'
            ? 'لا تملك صلاحية تعديل المشاريع في هذه المؤسسة.'
            : 'Insufficient permissions to update projects.'
        );
      }
      try {
        await saveOrgProject(activeOrg.id, user, updated, false);
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'project',
            titleEn: `Updated project: ${updated.name}`,
            titleAr: `تم تحديث مشروع: ${updated.name}`,
            detailEn: `Progress ${updated.progress}% · Status: ${updated.status}.`,
            detailAr: `نسبة الإنجاز ${updated.progress}% · الحالة: ${updated.status}.`,
          });
        } catch {
          // Non-fatal
        }
      } catch (err) {
        reportAsyncActionError(err, 'Unable to update project in Firestore.', 'تعذّر حفظ تعديلات المشروع.');
      }
      return;
    }

    setDemoWorkspace((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === updated.id ? updated : p)),
      activityLog: appendDemoLog(prev, {
        type: 'project',
        titleEn: `Updated project: ${updated.name}`,
        titleAr: `تم تحديث مشروع: ${updated.name}`,
        detailEn: `Progress ${updated.progress}% · Status: ${updated.status}.`,
        detailAr: `نسبة الإنجاز ${updated.progress}% · الحالة: ${updated.status}.`,
      }),
    }));
  };

  const handleDeleteProject = async (projectId: string): Promise<void> => {
    setWorkspaceBanner(null);
    if (isOrgMode) {
      if (!user || !activeOrg || !canDeleteProjects) {
        throw new Error(
          lang === 'ar'
            ? 'لا تملك صلاحية حذف المشاريع (متاحة لمالك المؤسسة فقط).'
            : 'Only Organization Owner can delete projects.'
        );
      }
      const target = orgProjects.find((p) => p.id === projectId);
      try {
        await deleteOrgProject(activeOrg.id, projectId);
        if (target) {
          try {
            await appendOrgAuditLog(activeOrg.id, user, {
              type: 'project',
              titleEn: `Removed project: ${target.name}`,
              titleAr: `تم حذف المشروع: ${target.name}`,
              detailEn: 'Project removed from organization Firestore workspace.',
              detailAr: 'تمت إزالة المشروع من مساحة المؤسسة السحابية.',
            });
          } catch {
            // Non-fatal
          }
        }
      } catch (err) {
        reportAsyncActionError(err, 'Unable to delete project.', 'تعذّر حذف المشروع.');
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const target = prev.projects.find((p) => p.id === projectId);
      return {
        ...prev,
        projects: prev.projects.filter((p) => p.id !== projectId),
        crises: prev.crises.filter((c) => c.projectId !== projectId),
        recoveryPlans: prev.recoveryPlans.filter((r) => r.projectId !== projectId),
        budgetPlans: prev.budgetPlans.filter((b) => b.projectId !== projectId),
        activityLog: target
          ? appendDemoLog(prev, {
              type: 'project',
              titleEn: `Removed project: ${target.name}`,
              titleAr: `تم حذف المشروع: ${target.name}`,
              detailEn: 'Project and linked records removed from local workspace.',
              detailAr: 'تمت إزالة المشروع والسجلات المرتبطة به من التخزين المحلي.',
            })
          : prev.activityLog,
      };
    });
  };

  const handleSubmitCrisis = async (crisis: CrisisAssessment): Promise<void> => {
    setWorkspaceBanner(null);
    if (isOrgMode) {
      if (!user || !activeOrg || !canAnalyzeCrises) {
        throw new Error(
          lang === 'ar' ? 'لا تملك صلاحية تسجيل الأزمات.' : 'Insufficient permissions to log crises.'
        );
      }
      const proj = orgProjects.find((p) => p.id === crisis.projectId);
      try {
        await saveOrgCrisis(activeOrg.id, user, crisis, true);
        if (proj && canManageProjects) {
          const nextStatus =
            crisis.severity === 'critical'
              ? 'critical'
              : crisis.severity === 'high' && proj.status === 'active'
              ? 'at_risk'
              : proj.status;
          if (nextStatus !== proj.status) {
            await saveOrgProject(
              activeOrg.id,
              user,
              { ...proj, status: nextStatus, updatedAt: new Date().toISOString() },
              false
            );
          }
        }
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'crisis',
            titleEn: `Logged crisis: ${crisis.title}`,
            titleAr: `تم تسجيل أزمة: ${crisis.title}`,
            detailEn: `${proj?.name || ''} · Severity: ${crisis.severity}.`,
            detailAr: `${proj?.name || ''} · الخطورة: ${crisis.severity}.`,
          });
        } catch {
          // Non-fatal
        }
      } catch (err) {
        reportAsyncActionError(err, 'Unable to record crisis assessment.', 'تعذّر حفظ تقييم الأزمة.');
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const proj = prev.projects.find((p) => p.id === crisis.projectId);
      const updatedProjects = prev.projects.map((p) => {
        if (p.id !== crisis.projectId) return p;
        const nextStatus =
          crisis.severity === 'critical'
            ? 'critical'
            : crisis.severity === 'high' && p.status === 'active'
            ? 'at_risk'
            : p.status;
        return { ...p, status: nextStatus, updatedAt: new Date().toISOString() };
      });

      return {
        ...prev,
        projects: updatedProjects,
        crises: [crisis, ...prev.crises],
        activityLog: appendDemoLog(prev, {
          type: 'crisis',
          titleEn: `Logged crisis: ${crisis.title}`,
          titleAr: `تم تسجيل أزمة: ${crisis.title}`,
          detailEn: `${proj?.name || ''} · Severity: ${crisis.severity}.`,
          detailAr: `${proj?.name || ''} · الخطورة: ${crisis.severity}.`,
        }),
      };
    });
  };

  const handleSaveRecoveryPlan = async (plan: RecoveryPlan): Promise<void> => {
    setWorkspaceBanner(null);
    if (isOrgMode) {
      if (!user || !activeOrg || !canRunAi) return;
      const existing = orgRecoveryPlans.find((rp) => rp.crisisId === plan.crisisId);
      const targetCrisis = orgCrises.find((c) => c.id === plan.crisisId);
      const proj = orgProjects.find((p) => p.id === plan.projectId);
      const planToSave: RecoveryPlan = existing ? { ...plan, id: existing.id } : plan;

      try {
        await saveOrgRecoveryPlan(activeOrg.id, user, planToSave, !existing);
        if (targetCrisis && targetCrisis.status === 'open') {
          await saveOrgCrisis(
            activeOrg.id,
            user,
            { ...targetCrisis, status: 'analyzing' },
            false
          );
        }
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'recovery',
            titleEn: `Generated 3 recovery scenarios for ${proj?.name || 'project'}`,
            titleAr: `تم توليد 3 سيناريوهات تعافٍ لمشروع ${proj?.name || ''}`,
            detailEn: `Live Gemini analysis (${planToSave.modelName || 'Gemini AI'}).`,
            detailAr: `تحليل حي عبر Gemini (${planToSave.modelName || 'Gemini AI'}).`,
          });
        } catch {
          // Non-fatal
        }
      } catch (err) {
        setWorkspaceBanner({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : lang === 'ar'
              ? 'تعذّر حفظ خطة التعافي في قاعدة البيانات.'
              : 'Failed to persist recovery plan to Firestore.',
        });
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const filtered = prev.recoveryPlans.filter((rp) => rp.crisisId !== plan.crisisId);
      const proj = prev.projects.find((p) => p.id === plan.projectId);
      return {
        ...prev,
        recoveryPlans: [plan, ...filtered],
        crises: prev.crises.map((c) =>
          c.id === plan.crisisId && c.status === 'open' ? { ...c, status: 'analyzing' } : c
        ),
        activityLog: appendDemoLog(prev, {
          type: 'recovery',
          titleEn: `Loaded Demo Simulation scenarios for ${proj?.name || 'project'}`,
          titleAr: `تم تحميل محاكاة تجريبية لمشروع ${proj?.name || ''}`,
          detailEn: 'Local non-AI Demo Simulation loaded.',
          detailAr: 'تم تحميل محاكاة تجريبية محلية.',
        }),
      };
    });
  };

  const handleAdoptScenario = async (planId: string, scenarioType: ScenarioType): Promise<void> => {
    setWorkspaceBanner(null);
    const sourcePlans = isOrgMode ? orgRecoveryPlans : demoWorkspace.recoveryPlans;
    const sourceProjects = isOrgMode ? orgProjects : demoWorkspace.projects;
    const sourceBudgets = isOrgMode ? orgBudgetPlans : demoWorkspace.budgetPlans;
    const sourceCrises = isOrgMode ? orgCrises : demoWorkspace.crises;

    const plan = sourcePlans.find((rp) => rp.id === planId);
    if (!plan) return;
    const scenario = plan.scenarios.find((s) => s.type === scenarioType);
    const proj = sourceProjects.find((p) => p.id === plan.projectId);
    if (!scenario || !proj) return;

    const targetCrisis = sourceCrises.find((c) => c.id === plan.crisisId);
    const defaultShock = calculateDefaultShockFromCrisis(proj, targetCrisis);
    const existingBudgetPlan = sourceBudgets.find((b) => b.projectId === proj.id);
    const taskLinkedCategories = buildCategoriesFromProjectActivities(
      proj.activities,
      proj.originalBudget,
      lang
    );
    const baseCategories =
      existingBudgetPlan?.categories ||
      (taskLinkedCategories.length > 0
        ? taskLinkedCategories
        : buildDefaultBudgetCategories(proj.originalBudget, lang));

    const engineApplied = applyScenarioToBudgetCategories(
      proj,
      baseCategories,
      scenario,
      existingBudgetPlan?.shockParams || defaultShock,
      lang
    );
    const targetCeiling = engineApplied.availableBudget;

    const nextBudgetPlan: BudgetRecoveryPlan = {
      id: existingBudgetPlan?.id || generateId('bplan'),
      projectId: proj.id,
      crisisId: plan.crisisId,
      recoveryPlanId: plan.id,
      currency: proj.currency,
      availableBudget: targetCeiling,
      categories: engineApplied.categories,
      assumptions: [...scenario.assumptions],
      shockParams: existingBudgetPlan?.shockParams || defaultShock,
      updatedAt: new Date().toISOString(),
    };

    if (isOrgMode) {
      if (!user || !activeOrg) return;
      try {
        await saveOrgRecoveryPlan(
          activeOrg.id,
          user,
          { ...plan, selectedScenarioType: scenarioType },
          false
        );
        if (targetCrisis) {
          await saveOrgCrisis(activeOrg.id, user, { ...targetCrisis, status: 'plan_adopted' }, false);
        }
        if (canManageProjects) {
          await saveOrgProject(
            activeOrg.id,
            user,
            { ...proj, status: 'recovering', updatedAt: new Date().toISOString() },
            false
          );
        }
        if (canManageBudgets) {
          await saveOrgBudgetPlan(activeOrg.id, user, nextBudgetPlan, !existingBudgetPlan);
        }
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'recovery',
            titleEn: `Adopted ${scenarioType} scenario for ${proj.name}`,
            titleAr: `تم اعتماد سيناريو (${scenarioType}) لمشروع ${proj.name}`,
            detailEn: `Budget ceiling aligned to ${targetCeiling.toLocaleString()} ${proj.currency}.`,
            detailAr: `تمت مواءمة سقف الميزانية إلى ${targetCeiling.toLocaleString()} ${proj.currency}.`,
          });
        } catch {
          // Non-fatal
        }
        setWorkspaceBanner({
          type: 'ok',
          text:
            lang === 'ar'
              ? `تم اعتماد سيناريو التعافي وتحديث سجل الميزانية لمشروع "${proj.name}".`
              : `Adopted recovery scenario and updated budget ceiling for "${proj.name}".`,
        });
      } catch (err) {
        setWorkspaceBanner({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : lang === 'ar'
              ? 'تعذّر اعتماد سيناريو التعافي بالكامل.'
              : 'Failed to adopt recovery scenario.',
        });
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const otherBudgets = prev.budgetPlans.filter((b) => b.projectId !== proj.id);
      return {
        ...prev,
        recoveryPlans: prev.recoveryPlans.map((rp) =>
          rp.id === planId ? { ...rp, selectedScenarioType: scenarioType } : rp
        ),
        crises: prev.crises.map((c) =>
          c.id === plan.crisisId ? { ...c, status: 'plan_adopted' } : c
        ),
        projects: prev.projects.map((p) =>
          p.id === proj.id ? { ...p, status: 'recovering', updatedAt: new Date().toISOString() } : p
        ),
        budgetPlans: [nextBudgetPlan, ...otherBudgets],
        activityLog: appendDemoLog(prev, {
          type: 'recovery',
          titleEn: `Adopted ${scenarioType} scenario for ${proj.name}`,
          titleAr: `تم اعتماد سيناريو (${scenarioType}) لمشروع ${proj.name}`,
          detailEn: `Budget ceiling aligned to ${targetCeiling.toLocaleString()} ${proj.currency}.`,
          detailAr: `تمت مواءمة سقف الميزانية إلى ${targetCeiling.toLocaleString()} ${proj.currency}.`,
        }),
      };
    });
  };

  const handleApplySyncedActivities = async (
    projectId: string,
    activities: Project['activities']
  ): Promise<void> => {
    setWorkspaceBanner(null);
    const sourceProjects = isOrgMode ? orgProjects : demoWorkspace.projects;
    const targetProj = sourceProjects.find((p) => p.id === projectId);
    if (!targetProj) return;
    const updatedProj: Project = {
      ...targetProj,
      activities,
      updatedAt: new Date().toISOString(),
    };

    if (isOrgMode) {
      if (!user || !activeOrg || !canManageProjects) return;
      try {
        await saveOrgProject(activeOrg.id, user, updatedProj, false);
        try {
          await appendOrgAuditLog(activeOrg.id, user, {
            type: 'project',
            titleEn: `Imported external tasks into ${updatedProj.name}`,
            titleAr: `استيراد مهام خارجية إلى مشروع ${updatedProj.name}`,
            detailEn: `${activities.length} total tasks synced (IMPORT ONLY, financial fields preserved).`,
            detailAr: `تم تحديث ${activities.length} نشاطاً عبر الاستيراد فقط مع حماية الحقول المالية.`,
          });
        } catch {
          // Non-fatal
        }
      } catch (err) {
        setWorkspaceBanner({
          type: 'err',
          text:
            err instanceof Error
              ? err.message
              : lang === 'ar'
              ? 'تعذّر حفظ الأنشطة المستوردة.'
              : 'Failed to save synced activities.',
        });
      }
      return;
    }

    setDemoWorkspace((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === projectId ? updatedProj : p)),
    }));
  };

  const handleSaveBudgetPlan = async (plan: BudgetRecoveryPlan): Promise<void> => {
    if (isOrgMode) {
      if (!user || !activeOrg || !canManageBudgets) {
        throw new Error('PERMISSION_DENIED: missing manage_budgets permission');
      }
      const exists = orgBudgetPlans.some((b) => b.id === plan.id);
      const proj = orgProjects.find((p) => p.id === plan.projectId);
      await saveOrgBudgetPlan(activeOrg.id, user, plan, !exists);
      try {
        await appendOrgAuditLog(activeOrg.id, user, {
          type: 'budget',
          titleEn: `Saved verified budget plan for ${proj?.name || 'project'}`,
          titleAr: `تم حفظ خطة الميزانية المعتمدة لمشروع ${proj?.name || ''}`,
          detailEn: `Ceiling: ${plan.availableBudget.toLocaleString()} ${plan.currency}.`,
          detailAr: `السقف المعتمد: ${plan.availableBudget.toLocaleString()} ${plan.currency}.`,
        });
      } catch {
        // Non-fatal: primary budget plan document already persisted
      }
      return;
    }

    setDemoWorkspace((prev) => {
      const proj = prev.projects.find((p) => p.id === plan.projectId);
      const others = prev.budgetPlans.filter((b) => b.projectId !== plan.projectId);
      return {
        ...prev,
        budgetPlans: [plan, ...others],
        activityLog: appendDemoLog(prev, {
          type: 'budget',
          titleEn: `Saved verified budget plan for ${proj?.name || 'project'}`,
          titleAr: `تم حفظ خطة الميزانية المعتمدة لمشروع ${proj?.name || ''}`,
          detailEn: `Ceiling: ${plan.availableBudget.toLocaleString()} ${plan.currency}.`,
          detailAr: `السقف المعتمد: ${plan.availableBudget.toLocaleString()} ${plan.currency}.`,
        }),
      };
    });
  };

  const handleApplyDocumentApproval = async (
    payload: DocumentApprovalPayload
  ): Promise<DocumentApprovalSnapshot> => {
    setWorkspaceBanner(null);
    const { project, sourceDocs, appliedItems, resolvedConflicts, createCrisisIfShock, notes } =
      payload;
    const nowIso = new Date().toISOString();

    const approvedBudgetTotal = appliedItems.find((i) => i.kind === 'budget_total')?.approvedValue;
    const approvedCeiling = appliedItems.find((i) => i.kind === 'available_ceiling')?.approvedValue;
    const approvedCostShock = appliedItems.find((i) => i.kind === 'crisis_cost_impact')?.approvedValue;
    const approvedDelayDays = appliedItems.find((i) => i.kind === 'schedule_delay_days')?.approvedValue;
    const approvedInflation = appliedItems.find((i) => i.kind === 'inflation_rate')?.approvedValue;

    const lineItems = appliedItems.filter(
      (i) => i.kind === 'budget_line_item' || i.kind === 'cashflow_item'
    );
    const activityCandidates = appliedItems.filter((i) => i.kind === 'activity');

    const prevOriginalBudget = project.originalBudget;
    const newOriginalBudget =
      approvedBudgetTotal && approvedBudgetTotal > 0
        ? Math.round(approvedBudgetTotal)
        : prevOriginalBudget;

    // Merge approved activities cleanly
    const nextActivities: ProjectActivity[] = [...project.activities];
    let activitiesAddedCount = 0;
    for (const actItem of activityCandidates) {
      const existingIdx = nextActivities.findIndex(
        (a) => a.title.toLowerCase().trim() === actItem.label.toLowerCase().trim()
      );
      if (existingIdx >= 0) {
        nextActivities[existingIdx] = {
          ...nextActivities[existingIdx],
          allocatedBudget: Math.round(actItem.approvedValue),
          priorityClass: actItem.priorityClass,
          updatedAt: nowIso,
        };
      } else {
        activitiesAddedCount += 1;
        nextActivities.push({
          id: generateId('act'),
          title: actItem.label,
          allocatedBudget: Math.round(actItem.approvedValue),
          progress: 0,
          status: 'pending',
          priorityClass: actItem.priorityClass,
          updatedAt: nowIso,
        });
      }
    }

    const updatedProject: Project = {
      ...project,
      originalBudget: newOriginalBudget,
      activities: nextActivities,
      status:
        createCrisisIfShock && approvedCostShock && approvedCostShock > 0 && project.status === 'active'
          ? 'at_risk'
          : project.status,
      updatedAt: nowIso,
    };

    const existingBudget = (isOrgMode ? orgBudgetPlans : demoWorkspace.budgetPlans).find(
      (b) => b.projectId === project.id
    );
    const prevAvailableCeiling = existingBudget?.availableBudget ?? prevOriginalBudget;
    const newAvailableCeiling =
      approvedCeiling !== undefined && approvedCeiling >= 0
        ? Math.round(approvedCeiling)
        : approvedBudgetTotal && approvedBudgetTotal > 0 && !existingBudget
        ? newOriginalBudget
        : prevAvailableCeiling;

    let nextCategories: BudgetCategoryItem[];
    if (lineItems.length > 0) {
      nextCategories = lineItems.map((li, idx) => ({
        id: `cat_doc_${idx}_${generateId('li').slice(-6)}`,
        key:
          li.priorityClass === 'critical'
            ? 'procurement'
            : li.priorityClass === 'admin'
            ? 'contingency'
            : 'logistics',
        label: li.label,
        originalAmount: Math.round(li.approvedValue),
        revisedAmount: Math.round(li.approvedValue),
        notes: `${li.fileName} (${li.location})`,
        priorityClass: li.priorityClass,
      }));
    } else if (existingBudget && existingBudget.categories.length > 0) {
      nextCategories = existingBudget.categories;
    } else {
      nextCategories = buildDefaultBudgetCategories(newOriginalBudget, lang);
    }

    const totalRevised = nextCategories.reduce((s, c) => s + c.revisedAmount, 0);
    const balanceCheck = computeBudgetBalanceCheck(totalRevised, newAvailableCeiling);

    const nextShockParams = {
      inflationPct:
        approvedInflation !== undefined
          ? Math.min(100, Math.max(0, approvedInflation))
          : existingBudget?.shockParams?.inflationPct ?? 12,
      delayDays:
        approvedDelayDays !== undefined
          ? Math.min(365, Math.max(0, Math.round(approvedDelayDays)))
          : existingBudget?.shockParams?.delayDays ?? 21,
      adminReductionCapPct: existingBudget?.shockParams?.adminReductionCapPct ?? 25,
      availableCeilingOverride: newAvailableCeiling,
    };

    const nextBudgetPlan: BudgetRecoveryPlan = {
      id: existingBudget?.id || generateId('bplan'),
      projectId: project.id,
      currency: project.currency,
      availableBudget: newAvailableCeiling,
      categories: nextCategories,
      assumptions: [
        ...(existingBudget?.assumptions || []),
        lang === 'ar'
          ? `اعتماد بشري لبيانات مستندات (${sourceDocs.map((d) => d.originalName).join('، ')})`
          : `Human-approved document update (${sourceDocs.map((d) => d.originalName).join(', ')})`,
      ].slice(-12),
      shockParams: nextShockParams,
      updatedAt: nowIso,
    };
    validateBudgetPlanNumbers(nextBudgetPlan);

    let createdCrisis: CrisisAssessment | null = null;
    if (
      createCrisisIfShock &&
      ((approvedCostShock && approvedCostShock > 0) || (approvedDelayDays && approvedDelayDays > 0))
    ) {
      createdCrisis = {
        id: generateId('crisis'),
        projectId: project.id,
        title:
          lang === 'ar'
            ? `أزمة مستخرجة ومعتمدة من المستندات (${sourceDocs[0]?.originalName || project.name})`
            : `Document-Verified Financial / Schedule Shock (${sourceDocs[0]?.originalName || project.name})`,
        crisisType: approvedCostShock && approvedCostShock > 0 ? 'material_cost_increase' : 'project_delay',
        description:
          notes ||
          (lang === 'ar'
            ? `تم رصد واعتماد أثر مالي بمقدار ${(approvedCostShock || 0).toLocaleString()} ${project.currency} وتأخير ${approvedDelayDays || 0} يوماً من المستندات المرفوعة.`
            : `Human-verified cost impact of ${(approvedCostShock || 0).toLocaleString()} ${project.currency} and ${approvedDelayDays || 0} delay days from uploaded documents.`),
        costImpact: Math.round(approvedCostShock || 0),
        scheduleDelayDays: Math.round(approvedDelayDays || 0),
        affectedActivityIds: nextActivities.slice(0, 3).map((a) => a.id),
        severity:
          approvedCostShock && approvedCostShock >= newOriginalBudget * 0.2 ? 'critical' : 'high',
        crisisDate: nowIso.slice(0, 10),
        createdAt: nowIso,
        status: 'open',
      };
    }

    const snapshot: DocumentApprovalSnapshot = {
      id: generateId('docapp'),
      organizationId: isOrgMode && activeOrg ? activeOrg.id : 'demo_sandbox',
      projectId: project.id,
      projectName: project.name,
      approvedByUid: isOrgMode && user ? user.uid : 'demo_advisor',
      approvedByEmail: isOrgMode && user?.email ? user.email : 'demo@siyaj.local',
      approvedAt: nowIso,
      sourceDocIds: sourceDocs.map((d) => d.id),
      sourceFileNames: sourceDocs.map((d) => d.originalName),
      appliedItems,
      resolvedConflicts,
      impactSummary: {
        previousOriginalBudget: prevOriginalBudget,
        newOriginalBudget,
        previousAvailableCeiling: prevAvailableCeiling,
        newAvailableCeiling,
        lineItemsAppliedCount: lineItems.length,
        activitiesAddedCount,
        ...(createdCrisis ? { crisisCreatedId: createdCrisis.id } : {}),
        balanceStatusAfter: balanceCheck.status,
      },
      ...(notes ? { notes } : {}),
    };

    if (isOrgMode) {
      if (!user || !activeOrg) {
        throw new Error('Organization session required.');
      }
      if (canManageProjects) {
        await saveOrgProject(activeOrg.id, user, updatedProject, false);
      }
      if (canManageBudgets) {
        await saveOrgBudgetPlan(activeOrg.id, user, nextBudgetPlan, !existingBudget);
      }
      if (createdCrisis && canAnalyzeCrises) {
        await saveOrgCrisis(activeOrg.id, user, createdCrisis, true);
      }
      const idToken = await getFreshIdToken();
      if (idToken) {
        await saveOrgDocumentApproval({
          idToken,
          organizationId: activeOrg.id,
          snapshot,
          lang,
        });
      }
      try {
        await appendOrgAuditLog(activeOrg.id, user, {
          type: 'budget',
          titleEn: `Approved & applied ${appliedItems.length} document figures to ${project.name}`,
          titleAr: `اعتماد وتطبيق ${appliedItems.length} بنود من المستندات على مشروع ${project.name}`,
          detailEn: `Sources: ${snapshot.sourceFileNames.join(', ')} · Ceiling: ${newAvailableCeiling.toLocaleString()} ${project.currency}.`,
          detailAr: `المصادر: ${snapshot.sourceFileNames.join('، ')} · السقف المعتمد: ${newAvailableCeiling.toLocaleString()} ${project.currency}.`,
        });
      } catch {
        // Non-fatal
      }
      setDocApprovalsVersion((v) => v + 1);
      return snapshot;
    }

    saveDemoDocumentApproval(snapshot);
    setDemoWorkspace((prev) => {
      const otherBudgets = prev.budgetPlans.filter((b) => b.projectId !== project.id);
      return {
        ...prev,
        projects: prev.projects.map((p) => (p.id === project.id ? updatedProject : p)),
        budgetPlans: [nextBudgetPlan, ...otherBudgets],
        crises: createdCrisis ? [createdCrisis, ...prev.crises] : prev.crises,
        activityLog: appendDemoLog(prev, {
          type: 'budget',
          titleEn: `Approved & applied ${appliedItems.length} document figures to ${project.name}`,
          titleAr: `اعتماد وتطبيق ${appliedItems.length} بنود من المستندات على مشروع ${project.name}`,
          detailEn: `Sources: ${snapshot.sourceFileNames.join(', ')} · Ceiling: ${newAvailableCeiling.toLocaleString()} ${project.currency}.`,
          detailAr: `المصادر: ${snapshot.sourceFileNames.join('، ')} · السقف المعتمد: ${newAvailableCeiling.toLocaleString()} ${project.currency}.`,
        }),
      };
    });
    setDocApprovalsVersion((v) => v + 1);
    return snapshot;
  };

  const handleSaveSettings = async (nextSettings: WorkspaceSettings): Promise<void> => {
    setWorkspaceBanner(null);
    setUiLang(nextSettings.language);
    if (isOrgMode) {
      try {
        if (user && canAccessWorkspace) {
          await updateUserPreferredLanguage(user.uid, nextSettings.language);
        }
        if (activeOrg && isOwner) {
          await updateOrganizationProfile(activeOrg.id, {
            name: nextSettings.organizationName,
            directorName: nextSettings.directorName,
            directorTitle: nextSettings.directorTitle,
            defaultCurrency: nextSettings.defaultCurrency,
            fiscalYear: nextSettings.fiscalYear,
          });
          const refreshed = await getOrganization(activeOrg.id);
          setActiveOrg(refreshed);
        }
      } catch (err) {
        reportAsyncActionError(err, 'Failed to save organization settings.', 'تعذّر حفظ إعدادات المؤسسة.');
      }
      return;
    }

    setDemoWorkspace((prev) => ({
      ...prev,
      settings: nextSettings,
    }));
  };

  const handleImportWorkspace = (imported: WorkspaceState) => {
    if (isOrgMode) return;
    setDemoWorkspace(imported);
  };

  const handleResetDemo = () => {
    if (isOrgMode) return;
    const fresh = resetWorkspaceState();
    setDemoWorkspace(fresh);
  };

  const handleSelectOrg = async (orgId: string) => {
    setActiveOrgId(orgId);
    setShowOnboarding(false);
    setActiveSection('dashboard');
    if (user) {
      void updateActiveUserOrg(user.uid, orgId).catch(() => {});
    }
  };

  const handleSignOutAll = async () => {
    await signOutUser();
    setWorkspaceMode('demo');
    setHasEnteredWorkspace(false);
    setMemberships([]);
    setActiveOrgId(null);
    setActiveOrg(null);
    setCurrentMember(null);
    setOrgProjects([]);
    setOrgCrises([]);
    setOrgRecoveryPlans([]);
    setOrgBudgetPlans([]);
    setOrgMembers([]);
    setOrgAuditLogs([]);
    setActiveSection('dashboard');
    navigateRoute('/', true);
  };

  const consumeProjectTriggers = useCallback(() => {
    setInspectProjectId(null);
    setOpenCreateProject(false);
  }, []);

  const consumeCrisisPreselect = useCallback(() => {
    setPreselectCrisisProjectId(null);
  }, []);

  const consumeRecoveryCrisis = useCallback(() => {
    setActiveRecoveryCrisisId(null);
  }, []);

  const consumeShockProject = useCallback(() => {
    setActiveShockProjectId(null);
  }, []);

  const consumeBudgetProject = useCallback(() => {
    setActiveBudgetProjectId(null);
  }, []);

  const gateDecision = resolveAuthGateDecision({
    authReady,
    isAuthenticated: Boolean(user),
    routePath,
    hasEnteredWorkspace,
    workspaceMode,
    emailVerified: canAccessWorkspace,
  });

  useEffect(() => {
    if (gateDecision.redirectTo && gateDecision.redirectTo !== routePath) {
      navigateRoute(gateDecision.redirectTo, true);
    }
  }, [gateDecision.redirectTo, routePath, navigateRoute]);

  if (gateDecision.view === 'loading') {
    return (
      <div className="min-h-screen bg-[var(--siyaj-canvas)] text-[var(--siyaj-ink)] flex items-center justify-center p-6">
        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-8 flex flex-col items-center text-center gap-4 shadow-xs max-w-sm w-full">
          <SiyajLogo size="md" lang={lang} showArabicName showTagline />
          <div className="text-xs font-medium text-[var(--siyaj-muted)]">
            {lang === 'ar' ? 'جاري التحقق من الجلسة...' : 'Verifying session...'}
          </div>
        </div>
      </div>
    );
  }

  if (gateDecision.view === 'landing') {
    return (
      <LandingScreen
        lang={lang}
        t={t}
        onToggleLanguage={toggleLanguage}
        onNavigateRoute={(path) => navigateRoute(path)}
        onEnterDemoSandbox={() => {
          setWorkspaceMode('demo');
          setActiveSection('dashboard');
          setNavHistory(['dashboard']);
          setNavHistoryIndex(0);
          setHasEnteredWorkspace(true);
          navigateRoute('/workspace');
        }}
      />
    );
  }

  if (
    gateDecision.view === 'auth_login' ||
    gateDecision.view === 'auth_register' ||
    gateDecision.view === 'auth_forgot'
  ) {
    const authMode =
      gateDecision.view === 'auth_register'
        ? 'register'
        : gateDecision.view === 'auth_forgot'
        ? 'forgot'
        : 'login';
    return (
      <AuthPages
        mode={authMode}
        lang={lang}
        t={t}
        onToggleLanguage={toggleLanguage}
        onNavigateRoute={(path) => navigateRoute(path)}
        onAuthSuccess={() => {
          setHasEnteredWorkspace(false);
          navigateRoute('/profile', true);
        }}
      />
    );
  }

  const handleOpenModuleFromProfile = (
    section: NavSection,
    options?: { openCreateProject?: boolean; inspectProjectId?: string }
  ) => {
    if (accountStatus !== 'active') return;
    setWorkspaceMode('organization');
    if (options?.openCreateProject) {
      setOpenCreateProject(true);
    }
    if (options?.inspectProjectId) {
      setInspectProjectId(options.inspectProjectId);
    }
    setActiveSection(section);
    setNavHistory([section]);
    setNavHistoryIndex(0);
    setHasEnteredWorkspace(true);
    navigateRoute('/workspace');
  };

  const handleOpenAdminConsoleFromProfile = () => {
    if (!isPlatformAdmin || accountStatus !== 'active') return;
    setWorkspaceMode('organization');
    setActiveSection('super_admin');
    setNavHistory(['super_admin']);
    setNavHistoryIndex(0);
    setHasEnteredWorkspace(true);
    navigateRoute('/workspace');
  };

  if (gateDecision.view === 'profile') {
    return (
      <ProfileView
        lang={lang}
        t={t}
        onChangeLanguage={changeLanguage}
        memberships={memberships}
        activeOrg={activeOrg}
        currentMember={currentMember}
        projects={orgProjects}
        activityLog={orgAuditLogs}
        onOpenWorkspace={() => handleOpenModuleFromProfile('dashboard')}
        onOpenModule={handleOpenModuleFromProfile}
        onOpenAdminConsole={isPlatformAdmin ? handleOpenAdminConsoleFromProfile : undefined}
        onInvitationsAccepted={(acceptedOrgId) => {
          void loadMembershipsAndSelect(acceptedOrgId);
        }}
        onOpenDemoSandbox={() => {
          setWorkspaceMode('demo');
          setActiveSection('dashboard');
          setNavHistory(['dashboard']);
          setNavHistoryIndex(0);
          setHasEnteredWorkspace(true);
          navigateRoute('/workspace');
        }}
        onSignOut={handleSignOutAll}
      />
    );
  }

  // Organization Mode: Loading or Onboarding / Pending Invites view
  if (isOrgMode && (!user || !canAccessWorkspace)) {
    return null;
  }

  if (isOrgMode && loadingOrgs && !activeOrgId) {
    return (
      <div className="min-h-screen bg-[var(--siyaj-canvas)] text-[var(--siyaj-ink)] flex items-center justify-center p-6">
        <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-8 flex flex-col items-center text-center gap-4 shadow-xs max-w-sm w-full">
          <SiyajLogo size="md" lang={lang} showArabicName showTagline />
          <div className="text-sm font-medium text-[var(--siyaj-brand-text)]">
            {lang === 'ar' ? 'جاري تحميل مساحة المؤسسة...' : 'Loading organization workspace...'}
          </div>
          <button
            type="button"
            onClick={() => {
              setLoadingOrgs(false);
              setHasEnteredWorkspace(false);
              navigateRoute('/profile');
            }}
            className="mt-1 px-3 py-1.5 text-xs font-medium text-[var(--siyaj-muted)] hover:text-[var(--siyaj-ink)] border border-[var(--siyaj-border)] rounded-lg cursor-pointer transition-colors"
          >
            {lang === 'ar' ? 'العودة إلى الملف الشخصي' : 'Back to Profile'}
          </button>
        </div>
      </div>
    );
  }

  // Suspended or deleted accounts cannot enter live organization workspace
  if (isOrgMode && accountStatus !== 'active') {
    return (
      <ProfileView
        lang={lang}
        t={t}
        onChangeLanguage={changeLanguage}
        memberships={memberships}
        activeOrg={activeOrg}
        currentMember={currentMember}
        projects={orgProjects}
        activityLog={orgAuditLogs}
        onOpenWorkspace={() => {}}
        onSignOut={handleSignOutAll}
      />
    );
  }

  // Allow Platform Owner / Team Admin to access the Governance Console directly even without an org
  if (isOrgMode && isPlatformAdmin && activeSection === 'super_admin' && (!activeOrgId || showOnboarding)) {
    return (
      <div className="min-h-screen bg-[var(--siyaj-canvas)] text-[var(--siyaj-ink)] flex flex-col">
        <header className="border-b border-[var(--siyaj-border)] bg-[var(--siyaj-surface)]/95 backdrop-blur-sm sticky top-0 z-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
            <SiyajLogo size="sm" lang={lang} hideTextMeta />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleLanguage}
                className="px-3 py-1.5 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg cursor-pointer"
              >
                {lang === 'ar' ? t.switchToEnglish : t.switchToArabic}
              </button>
              <button
                type="button"
                onClick={() => {
                  setHasEnteredWorkspace(false);
                  navigateRoute('/profile');
                }}
                className="px-3 py-1.5 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] rounded-lg cursor-pointer"
              >
                {lang === 'ar' ? 'ملفي الشخصي' : 'My Profile'}
              </button>
            </div>
          </div>
        </header>
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8">
          <SuperAdminView
            lang={lang}
            onBackToProfile={() => {
              setHasEnteredWorkspace(false);
              navigateRoute('/profile');
            }}
          />
        </main>
      </div>
    );
  }

  if (isOrgMode && (showOnboarding || !activeOrgId)) {
    return (
      <OrgOnboardingView
        lang={lang}
        hasExistingOrgs={memberships.length > 0}
        onCancelOnboarding={
          memberships.length > 0
            ? () => {
                setShowOnboarding(false);
              }
            : undefined
        }
        onOrgReady={(newOrgId) => {
          void loadMembershipsAndSelect(newOrgId);
        }}
        onSwitchToDemo={() => {
          setWorkspaceMode('demo');
          setShowOnboarding(false);
          setActiveSection('dashboard');
          setNavHistory(['dashboard']);
          setNavHistoryIndex(0);
        }}
      />
    );
  }

  const openCrisisCount = activeCrises.filter((c) => c.status !== 'plan_adopted').length;
  const roleLabel = isTesterAccount
    ? lang === 'ar'
      ? 'مختبر (TESTER)'
      : 'Tester (TESTER)'
    : isOrgMode && currentMember
    ? st.roles[currentMember.role]
    : undefined;

  return (
    <div className="min-h-screen bg-[var(--siyaj-canvas)] text-[var(--siyaj-ink)] flex">
      <Sidebar
        lang={lang}
        t={t}
        activeSection={activeSection}
        onSelectSection={navigateToSection}
        directorName={activeSettings.directorName}
        organizationName={activeSettings.organizationName}
        openCrisisCount={openCrisisCount}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        workspaceMode={workspaceMode}
        roleLabel={roleLabel}
        userPhotoUrl={profile?.photoDataUrl || user?.photoURL || undefined}
        isSuperAdmin={isSuperAdmin}
        isPlatformAdmin={isPlatformAdmin}
        organizations={memberships}
        activeOrgId={activeOrgId}
        onSelectOrg={(orgId) => void handleSelectOrg(orgId)}
        onOpenOnboarding={() => setShowOnboarding(true)}
        onSignOut={() => void handleSignOutAll()}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          lang={lang}
          t={t}
          activeSection={activeSection}
          onToggleLanguage={toggleLanguage}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onBackToLanding={() => {
            setHasEnteredWorkspace(false);
            navigateRoute(user ? '/profile' : '/');
          }}
          onQuickCreateProject={() => {
            setOpenCreateProject(true);
            navigateToSection('projects');
          }}
          onQuickLogCrisis={() => {
            navigateToSection('crisis');
          }}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onGoBack={handleGoBack}
          onGoForward={handleGoForward}
          workspaceMode={workspaceMode}
          organizationName={activeSettings.organizationName}
          roleLabel={roleLabel}
          canQuickCreateProject={canManageProjects}
          canQuickLogCrisis={canAnalyzeCrises}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {workspaceBanner && (
            <div
              className={`no-print mb-6 rounded-xl px-4 py-3 border flex flex-wrap items-center justify-between gap-3 text-xs ${
                workspaceBanner.type === 'err'
                  ? 'bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)] text-[var(--siyaj-danger)]'
                  : 'bg-[var(--siyaj-success-soft)] border-[var(--siyaj-success-border)] text-[var(--siyaj-success)]'
              }`}
            >
              <span>{workspaceBanner.text}</span>
              <button
                type="button"
                onClick={() => setWorkspaceBanner(null)}
                className="font-semibold underline cursor-pointer"
              >
                {lang === 'ar' ? 'إغلاق' : 'Dismiss'}
              </button>
            </div>
          )}

          {workspaceMode === 'demo' && (
            <div className="no-print mb-6 bg-[var(--siyaj-surface)] border border-[var(--siyaj-warning-border)] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center gap-2.5 text-xs">
                <span className="font-mono-nums font-bold text-[var(--siyaj-warning)]">
                  نسخة تجريبية للعرض — Demo Environment
                </span>
                <span className="text-[var(--siyaj-muted)]">
                  {lang === 'ar'
                    ? 'بيانات عرض افتراضية معزولة كلياً عن حسابات المؤسسات، إعدادات الإدارة العليا، وأي توكنات خارجية.'
                    : 'Isolated Advisor Demo sandbox with zero access to live organizations, admin controls, or external OAuth tokens.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setHasEnteredWorkspace(false);
                  navigateRoute(user ? '/profile' : '/login');
                }}
                className="text-[11px] font-semibold text-[var(--siyaj-brand-text)] hover:underline cursor-pointer"
              >
                {lang === 'ar' ? 'تسجيل الدخول كـ مؤسسة' : 'Switch to Organization Sign-In'}
              </button>
            </div>
          )}

          {activeSection === 'dashboard' && (
            <DashboardView
              lang={lang}
              t={t}
              projects={activeProjects}
              crises={activeCrises}
              recoveryPlans={activeRecoveryPlans}
              budgetPlans={activeBudgetPlans}
              activityLog={activeActivityLog}
              defaultCurrency={activeSettings.defaultCurrency}
              workspaceMode={workspaceMode}
              onNavigateSection={navigateToSection}
              onNavigateProjects={() => navigateToSection('projects')}
              onOpenRecoveryForCrisis={(crisisId) => {
                setActiveRecoveryCrisisId(crisisId);
                navigateToSection('recovery');
              }}
              onOpenShockForProject={(projectId) => {
                setActiveShockProjectId(projectId);
                navigateToSection('recovery');
              }}
              onOpenBudgetForProject={(projectId) => {
                setActiveBudgetProjectId(projectId);
                navigateToSection('budget');
              }}
              onInspectProject={(projectId) => {
                setInspectProjectId(projectId);
                navigateToSection('projects');
              }}
            />
          )}

          {activeSection === 'prototype_lab' && (
            <PrototypeLabView
              lang={lang}
              t={t}
              workspaceMode={workspaceMode}
              organizationId={activeOrgId}
              orgRole={currentMember?.role}
              canRunAi={canRunAi}
              getFreshIdToken={getFreshIdToken}
              initialProject={prototypeLabPreloadProject}
              onConsumeInitialProject={() => setPrototypeLabPreloadProject(null)}
            />
          )}

          {activeSection === 'shock_simulator' && (
            <CrisisShockSimulatorView
              lang={lang}
              projects={activeProjects}
              crises={activeCrises}
              budgetPlans={activeBudgetPlans}
              workspaceMode={workspaceMode}
              activeOrgId={activeOrgId}
              currentUser={user}
              orgRole={currentMember?.role}
              getIdToken={getFreshIdToken}
              initialProjectId={shockSimulatorProjectId}
              onConsumeInitialProject={() => setShockSimulatorProjectId(null)}
              onOpenBudgetForProject={() => {
                navigateToSection('budget');
              }}
            />
          )}

          {activeSection === 'projects' && (
            <ProjectsView
              lang={lang}
              t={t}
              projects={activeProjects}
              budgetPlans={activeBudgetPlans}
              defaultCurrency={activeSettings.defaultCurrency}
              initialInspectProjectId={inspectProjectId}
              openCreateInitially={openCreateProject}
              onConsumeInitialTriggers={consumeProjectTriggers}
              onCreateProject={handleCreateProject}
              onUpdateProject={handleUpdateProject}
              onDeleteProject={handleDeleteProject}
              onLogCrisisForProject={(projectId) => {
                setPreselectCrisisProjectId(projectId);
                navigateToSection('crisis');
              }}
              onOpenPrototypeLabForProject={(proj) => {
                setPrototypeLabPreloadProject(proj);
                navigateToSection('prototype_lab');
              }}
              onOpenShockSimulatorForProject={(proj) => {
                setShockSimulatorProjectId(proj.id);
                navigateToSection('shock_simulator');
              }}
              onApplyDocumentApproval={handleApplyDocumentApproval}
              onApprovalRecorded={() => setDocApprovalsVersion((v) => v + 1)}
              canEdit={canManageProjects}
              canDelete={canDeleteProjects}
              canLogCrisis={canAnalyzeCrises}
              workspaceMode={workspaceMode}
              organizationId={activeOrgId}
              orgRole={currentMember?.role}
              getFreshIdToken={getFreshIdToken}
            />
          )}

          {activeSection === 'crisis' && (
            <CrisisAnalysisView
              lang={lang}
              t={t}
              projects={activeProjects}
              crises={activeCrises}
              preselectedProjectId={preselectCrisisProjectId}
              onConsumePreselect={consumeCrisisPreselect}
              onSubmitCrisis={handleSubmitCrisis}
              onRunRecoveryForCrisis={(crisisId) => {
                setActiveRecoveryCrisisId(crisisId);
                navigateToSection('recovery');
              }}
              onOpenShockSimulatorForProject={(projectId) => {
                setShockSimulatorProjectId(projectId);
                navigateToSection('shock_simulator');
              }}
              canSubmit={canAnalyzeCrises}
            />
          )}

          {activeSection === 'recovery' && (
            <RecoveryPlansView
              lang={lang}
              t={t}
              projects={activeProjects}
              crises={activeCrises}
              recoveryPlans={activeRecoveryPlans}
              budgetPlans={activeBudgetPlans}
              initialCrisisId={activeRecoveryCrisisId}
              initialProjectId={activeShockProjectId}
              onConsumeInitialCrisis={consumeRecoveryCrisis}
              onConsumeInitialProject={consumeShockProject}
              onSaveRecoveryPlan={handleSaveRecoveryPlan}
              onAdoptScenario={handleAdoptScenario}
              onGoToCrisis={() => navigateToSection('crisis')}
              onGoToBudget={(projectId) => {
                setActiveBudgetProjectId(projectId);
                navigateToSection('budget');
              }}
              workspaceMode={workspaceMode}
              organizationId={activeOrgId}
              canRunAi={canRunAi}
              canAdoptScenario={canAnalyzeCrises || canManageBudgets}
              getFreshIdToken={getFreshIdToken}
            />
          )}

          {activeSection === 'budget' && (
            <BudgetRecoveryView
              lang={lang}
              t={t}
              projects={activeProjects}
              budgetPlans={activeBudgetPlans}
              initialProjectId={activeBudgetProjectId}
              onConsumeInitialProject={consumeBudgetProject}
              onSaveBudgetPlan={handleSaveBudgetPlan}
              canEdit={canManageBudgets}
              workspaceMode={workspaceMode}
            />
          )}

          {activeSection === 'reports' && (
            <ReportsView
              lang={lang}
              t={t}
              projects={activeProjects}
              crises={activeCrises}
              recoveryPlans={activeRecoveryPlans}
              budgetPlans={activeBudgetPlans}
              settings={activeSettings}
              workspaceMode={workspaceMode}
              organizationId={activeOrgId}
              currentUser={user}
              orgRole={currentMember?.role}
              canRunAi={canRunAi}
              getFreshIdToken={getFreshIdToken}
              docApprovalsVersion={docApprovalsVersion}
            />
          )}

          {activeSection === 'integrations' && (
            <IntegrationsView
              lang={lang}
              t={t}
              projects={activeProjects}
              crises={activeCrises}
              recoveryPlans={activeRecoveryPlans}
              workspaceMode={workspaceMode}
              organizationId={activeOrgId || undefined}
              orgRole={currentMember?.role}
              onApplySyncedActivities={handleApplySyncedActivities}
            />
          )}

          {activeSection === 'team' && isOrgMode && activeOrg && currentMember && (
            <TeamManagementView
              lang={lang}
              organization={activeOrg}
              currentMember={currentMember}
              members={orgMembers}
              auditLogs={orgAuditLogs}
            />
          )}

          {activeSection === 'billing' && isOrgMode && activeOrg && currentMember && (
            <BillingView
              lang={lang}
              organization={activeOrg}
              currentMember={currentMember}
            />
          )}

          {activeSection === 'super_admin' && isOrgMode && isPlatformAdmin && (
            <SuperAdminView
              lang={lang}
              onBackToProfile={() => navigateToSection('profile')}
            />
          )}

          {activeSection === 'profile' && isOrgMode && user && (
            <ProfileView
              embedded
              lang={lang}
              t={t}
              onChangeLanguage={changeLanguage}
              memberships={memberships}
              activeOrg={activeOrg}
              currentMember={currentMember}
              projects={orgProjects}
              activityLog={orgAuditLogs}
              onOpenWorkspace={() => navigateToSection('dashboard')}
              onOpenModule={(sec, opts) => {
                if (opts?.openCreateProject) setOpenCreateProject(true);
                if (opts?.inspectProjectId) setInspectProjectId(opts.inspectProjectId);
                navigateToSection(sec);
              }}
              onOpenAdminConsole={isPlatformAdmin ? () => navigateToSection('super_admin') : undefined}
              onInvitationsAccepted={(acceptedOrgId) => {
                void loadMembershipsAndSelect(acceptedOrgId);
              }}
              onSignOut={handleSignOutAll}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              lang={lang}
              t={t}
              settings={activeSettings}
              workspaceState={activeWorkspaceSnapshot}
              onSaveSettings={handleSaveSettings}
              onImportWorkspace={handleImportWorkspace}
              onResetDemo={handleResetDemo}
              workspaceMode={workspaceMode}
              canEditOrgProfile={!isOrgMode || isOwner}
            />
          )}
        </main>
      </div>
    </div>
  );
}
