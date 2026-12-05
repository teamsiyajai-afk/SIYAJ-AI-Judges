import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth as getSecondaryAuth,
  inMemoryPersistence,
  setPersistence as setSecondaryPersistence,
  signOut as signOutSecondary,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore as getSecondaryFirestore,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { db } from '../lib/firebase';
import { validateBudgetPlanNumbers } from '../lib/budgetValidation';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import {
  buildInvitationAcceptDisplayName,
  buildOrgBootstrapPayloads,
  buildUserProfileActiveOrgWrite,
  clampStr,
  OWNER_BOOTSTRAP_PERMISSIONS,
  requireVerifiedAuthClaims,
  resolveFallbackDisplayName,
} from '../lib/orgOnboardingHelpers';
import type {
  ActivityLogItem,
  AdminPermissionKey,
  BudgetRecoveryPlan,
  CrisisAssessment,
  CurrencyCode,
  DonorProfile,
  Language,
  Organization,
  OrganizationInvitation,
  OrganizationMember,
  OrgRole,
  PaymentMethodCode,
  PaymentSubmission,
  PermissionKey,
  PlanId,
  PlatformAdminRecord,
  PlatformAdminRole,
  PlatformAuditLog,
  PlatformInvitation,
  PlatformSettingsConfig,
  PlatformTestimonial,
  Project,
  RecoveryPlan,
  ShockSimulationHistoryEntry,
  SubscriptionPlan,
  ThemeMode,
  UserAccountStatus,
  UserMembershipIndex,
  UserProfile,
} from '../types';
import {
  buildSanitizedPersonalProfileWrite,
  extractUsernameFromInternalEmail,
  isFixedTesterUsername,
  isSyntheticTesterEmail,
  usernameToInternalEmail,
} from '../lib/profileHelpers';

export const ROLE_DEFAULT_PERMISSIONS: Record<OrgRole, PermissionKey[]> = {
  owner: OWNER_BOOTSTRAP_PERMISSIONS,
  project_manager: ['manage_projects', 'analyze_crises', 'run_ai', 'export_reports'],
  financial_analyst: ['analyze_crises', 'run_ai', 'manage_budgets', 'export_reports'],
  reviewer: ['export_reports'],
  viewer: [],
};

export const FREE_ONLY_SUBSCRIPTION_MODE = true;

export const DEFAULT_SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'starter_free',
    nameEn: 'Open Free Plan ($0)',
    nameAr: 'الخطة المجانية المفتوحة ($0)',
    monthlyPriceUsd: 0,
    maxProjects: 25,
    maxMembers: 25,
    aiAnalysisEnabled: true,
    active: true,
  },
];

function cleanId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function tsToIso(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

const profileSyncInFlight = new Map<string, Promise<void>>();

export async function ensureUserProfile(
  user: User,
  preferredLanguage: Language,
  explicitDisplayName?: string,
  options?: { organizationHint?: string; acceptedTerms?: boolean }
): Promise<void> {
  const existingTask = profileSyncInFlight.get(user.uid);
  if (existingTask) {
    await existingTask;
    if (!explicitDisplayName && !options?.organizationHint) return;
  }

  const run = (async () => {
    const path = `users/${user.uid}`;
    try {
      const ref = doc(db, 'users', user.uid);
      const snap = await getDoc(ref);
      const preferredName = clampStr(explicitDisplayName || user.displayName, 120);
      const displayName = resolveFallbackDisplayName(
        explicitDisplayName,
        user.displayName,
        user.email,
        'SIYAJ User'
      );
      const email = clampStr((user.email || `${user.uid}@user.local`).toLowerCase(), 254);
      const cleanOrgHint = clampStr(options?.organizationHint, 200);
      const isTester = isSyntheticTesterEmail(email);
      const testerUsername = isTester ? extractUsernameFromInternalEmail(email) : null;

      if (!snap.exists()) {
        const createPayload: Record<string, unknown> = {
          uid: user.uid,
          email,
          displayName,
          preferredLanguage,
          accountStatus: 'active',
          accountType: isTester ? 'username_tester' : 'standard',
          platformRole: isTester ? 'TESTER' : 'USER',
          lastActiveAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (testerUsername) {
          createPayload.username = testerUsername;
        }
        if (cleanOrgHint) {
          createPayload.organizationHint = cleanOrgHint;
        }
        if (options?.acceptedTerms) {
          createPayload.acceptedTermsAt = serverTimestamp();
        }
        await setDoc(ref, createPayload);
      } else {
        const data = snap.data();
        const isActiveAccount = !data?.accountStatus || data.accountStatus === 'active';
        if (isActiveAccount) {
          const updates: Record<string, unknown> = {
            lastActiveAt: serverTimestamp(),
          };
          if (explicitDisplayName && preferredName && data?.displayName !== preferredName) {
            updates.displayName = preferredName;
          } else if (
            (typeof data?.displayName !== 'string' || !data.displayName.trim()) &&
            displayName
          ) {
            updates.displayName = displayName;
          }
          if (data?.preferredLanguage !== 'en' && data?.preferredLanguage !== 'ar') {
            updates.preferredLanguage = preferredLanguage;
          }
          if (cleanOrgHint && !data?.organizationHint) {
            updates.organizationHint = cleanOrgHint;
          }
          updates.updatedAt = serverTimestamp();
          await updateDoc(ref, updates);
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  })();

  profileSyncInFlight.set(user.uid, run);
  try {
    await run;
  } finally {
    if (profileSyncInFlight.get(user.uid) === run) {
      profileSyncInFlight.delete(user.uid);
    }
  }
}

export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    throw new Error('INVALID_UID: Valid authenticated user UID is required.');
  }
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    const rawEmail = String(d.email || '');
    const extractedTesterUsername = extractUsernameFromInternalEmail(rawEmail);
    const status: UserAccountStatus =
      d.accountStatus === 'deleted'
        ? 'deleted'
        : d.accountStatus === 'suspended'
        ? 'suspended'
        : 'active';
    return {
      uid: String(d.uid || uid),
      email: rawEmail,
      username: typeof d.username === 'string' ? d.username : extractedTesterUsername || undefined,
      accountType:
        d.accountType === 'username_tester' || extractedTesterUsername
          ? 'username_tester'
          : 'standard',
      platformRole:
        d.platformRole === 'TESTER' || extractedTesterUsername ? 'TESTER' : 'USER',
      displayName: String(d.displayName || ''),
      activeOrgId: typeof d.activeOrgId === 'string' ? d.activeOrgId : undefined,
      organizationHint: typeof d.organizationHint === 'string' ? d.organizationHint : undefined,
      accountStatus: status,
      acceptedTermsAt: d.acceptedTermsAt ? tsToIso(d.acceptedTermsAt) : undefined,
      lastActiveAt: d.lastActiveAt ? tsToIso(d.lastActiveAt) : undefined,
      preferredLanguage: d.preferredLanguage === 'ar' ? 'ar' : 'en',
      preferredTheme:
        d.preferredTheme === 'light' || d.preferredTheme === 'dark' ? d.preferredTheme : undefined,
      phoneNumber: typeof d.phoneNumber === 'string' ? d.phoneNumber : undefined,
      jobTitle: typeof d.jobTitle === 'string' ? d.jobTitle : undefined,
      bio: typeof d.bio === 'string' ? d.bio : undefined,
      photoDataUrl: typeof d.photoDataUrl === 'string' ? d.photoDataUrl : undefined,
      createdAt: d.createdAt ? tsToIso(d.createdAt) : undefined,
      updatedAt: d.updatedAt ? tsToIso(d.updatedAt) : undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function touchUserLastActive(uid: string): Promise<void> {
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;
  try {
    await updateDoc(doc(db, 'users', uid), {
      lastActiveAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal telemetry update
  }
}

export async function updateActiveUserOrg(uid: string, activeOrgId: string): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      activeOrgId: clampStr(activeOrgId, 128),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateUserPreferredLanguage(uid: string, lang: Language): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      preferredLanguage: lang,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateUserPreferredTheme(uid: string, theme: ThemeMode): Promise<void> {
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      preferredTheme: theme,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateUserPersonalProfile(
  user: User,
  input: {
    displayName: string;
    phoneNumber?: string;
    jobTitle?: string;
    bio?: string;
    organizationHint?: string;
    photoDataUrl?: string;
    preferredLanguage?: Language;
    preferredTheme?: ThemeMode;
  }
): Promise<UserProfile | null> {
  const sanitized = buildSanitizedPersonalProfileWrite(input);
  const path = `users/${user.uid}`;
  try {
    if (user.displayName !== sanitized.displayName) {
      await updateProfile(user, { displayName: sanitized.displayName });
    }
    await updateDoc(doc(db, 'users', user.uid), {
      ...sanitized,
      updatedAt: serverTimestamp(),
    });
    return await getUserProfile(user.uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export const ALL_ADMIN_PERMISSIONS: AdminPermissionKey[] = [
  'view_stats',
  'manage_users',
  'manage_orgs',
  'manage_testers',
  'manage_packages',
  'manage_settings',
  'view_audit_logs',
];

export async function getPlatformAdminRecord(uid: string): Promise<PlatformAdminRecord | null> {
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    if (d.active !== true) return null;
    const role: PlatformAdminRole = d.role === 'super_admin' ? 'super_admin' : d.role === 'team_admin' ? 'team_admin' : 'team_admin';
    if (d.role !== 'super_admin' && d.role !== 'team_admin') return null;
    return {
      uid: String(d.uid || uid),
      role,
      active: true,
      email: typeof d.email === 'string' ? d.email : undefined,
      displayName: typeof d.displayName === 'string' ? d.displayName : undefined,
      adminPermissions:
        role === 'super_admin'
          ? [...ALL_ADMIN_PERMISSIONS]
          : Array.isArray(d.adminPermissions)
          ? (d.adminPermissions as AdminPermissionKey[])
          : ['view_stats'],
      grantedByUid: typeof d.grantedByUid === 'string' ? d.grantedByUid : undefined,
      createdAt: d.createdAt ? tsToIso(d.createdAt) : undefined,
      updatedAt: d.updatedAt ? tsToIso(d.updatedAt) : undefined,
    };
  } catch {
    return null;
  }
}

export async function checkIsSuperAdmin(uid: string): Promise<boolean> {
  const rec = await getPlatformAdminRecord(uid);
  return Boolean(rec?.active && rec.role === 'super_admin');
}

export async function listUserMemberships(uid: string): Promise<UserMembershipIndex[]> {
  const path = `users/${uid}/memberships`;
  try {
    const snap = await getDocs(collection(db, 'users', uid, 'memberships'));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        organizationId: String(data.organizationId || d.id),
        organizationName: String(data.organizationName || ''),
        role: (data.role as OrgRole) || 'viewer',
        status: data.status === 'suspended' ? 'suspended' : 'active',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function getOrganization(orgId: string): Promise<Organization | null> {
  const path = `organizations/${orgId}`;
  try {
    const snap = await getDoc(doc(db, 'organizations', orgId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: String(d.id || snap.id),
      name: String(d.name || ''),
      sector: typeof d.sector === 'string' ? d.sector : undefined,
      country: typeof d.country === 'string' ? d.country : undefined,
      defaultCurrency: (d.defaultCurrency as CurrencyCode) || 'USD',
      fiscalYear: String(d.fiscalYear || '2026'),
      directorName: String(d.directorName || ''),
      directorTitle: String(d.directorTitle || ''),
      ownerUid: String(d.ownerUid || ''),
      planId: (d.planId as PlanId) || 'starter_free',
      subscriptionStatus: (d.subscriptionStatus as Organization['subscriptionStatus']) || 'trial',
      createdAt: tsToIso(d.createdAt),
      updatedAt: tsToIso(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function getOrganizationMember(
  orgId: string,
  uid: string
): Promise<OrganizationMember | null> {
  const path = `organizations/${orgId}/members/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'organizations', orgId, 'members', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      uid: String(d.uid || uid),
      organizationId: String(d.organizationId || orgId),
      email: String(d.email || ''),
      displayName: String(d.displayName || ''),
      role: (d.role as OrgRole) || 'viewer',
      permissions: Array.isArray(d.permissions) ? (d.permissions as PermissionKey[]) : [],
      status: d.status === 'suspended' ? 'suspended' : 'active',
      invitedByUid: String(d.invitedByUid || ''),
      createdAt: tsToIso(d.createdAt),
      updatedAt: tsToIso(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function createOrganizationAtomic(params: {
  user: User;
  name: string;
  sector: string;
  country: string;
  defaultCurrency: CurrencyCode;
  directorName: string;
  directorTitle: string;
  fiscalYear?: string;
  preferredLanguage?: Language;
}): Promise<string> {
  const email = await requireVerifiedAuthClaims(params.user);
  const orgId = cleanId('org');
  const logId = cleanId('log');
  const payloads = buildOrgBootstrapPayloads({
    orgId,
    logId,
    uid: params.user.uid,
    verifiedEmail: email,
    userDisplayName: params.user.displayName,
    name: params.name,
    sector: params.sector,
    country: params.country,
    defaultCurrency: params.defaultCurrency,
    directorName: params.directorName,
    directorTitle: params.directorTitle,
    fiscalYear: params.fiscalYear,
    preferredLanguage: params.preferredLanguage,
  });

  const path = `organizations/${orgId}`;
  try {
    const userRef = doc(db, 'users', params.user.uid);
    const userSnap = await getDoc(userRef);

    const batch = writeBatch(db);
    const orgRef = doc(db, 'organizations', orgId);
    const memberRef = doc(db, 'organizations', orgId, 'members', params.user.uid);
    const indexRef = doc(db, 'users', params.user.uid, 'memberships', orgId);
    const logRef = doc(db, 'organizations', orgId, 'auditLogs', logId);

    batch.set(orgRef, {
      ...payloads.orgPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(memberRef, {
      ...payloads.memberPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(indexRef, {
      ...payloads.membershipIndexPayload,
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const userWrite = buildUserProfileActiveOrgWrite({
      existingUserData: userSnap.exists() ? userSnap.data() : null,
      uid: params.user.uid,
      email,
      displayName: payloads.displayName,
      preferredLanguage: payloads.preferredLanguage,
      activeOrgId: orgId,
    });
    if (userWrite.mode === 'create') {
      batch.set(userRef, {
        ...userWrite.data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(userRef, {
        ...userWrite.data,
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(logRef, {
      ...payloads.auditLogPayload,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    return orgId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateOrganizationProfile(
  orgId: string,
  updates: {
    name: string;
    directorName: string;
    directorTitle: string;
    defaultCurrency: CurrencyCode;
    fiscalYear: string;
  }
): Promise<void> {
  const path = `organizations/${orgId}`;
  try {
    await updateDoc(doc(db, 'organizations', orgId), {
      name: clampStr(updates.name, 200),
      directorName: clampStr(updates.directorName, 120),
      directorTitle: clampStr(updates.directorTitle, 120),
      defaultCurrency: updates.defaultCurrency,
      fiscalYear: clampStr(updates.fiscalYear, 16),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeOrgWorkspace(
  orgId: string,
  isOwner: boolean,
  handlers: {
    onProjects: (items: Project[]) => void;
    onCrises: (items: CrisisAssessment[]) => void;
    onRecoveryPlans: (items: RecoveryPlan[]) => void;
    onBudgetPlans: (items: BudgetRecoveryPlan[]) => void;
    onMembers: (items: OrganizationMember[]) => void;
    onAuditLogs: (items: ActivityLogItem[]) => void;
  }
): () => void {
  const unsubs: Unsubscribe[] = [];

  unsubs.push(
    onSnapshot(
      collection(db, 'organizations', orgId, 'projects'),
      (snap) => {
        const items: Project[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            organizationId: orgId,
            createdByUid: String(data.createdByUid || ''),
            name: String(data.name || ''),
            sector: (data.sector as Project['sector']) || 'other',
            originalBudget: Number(data.originalBudget) || 0,
            currency: (data.currency as CurrencyCode) || 'USD',
            startDate: String(data.startDate || ''),
            endDate: String(data.endDate || ''),
            progress: Number(data.progress) || 0,
            status: (data.status as Project['status']) || 'active',
            description: String(data.description || ''),
            activities: Array.isArray(data.activities) ? data.activities : [],
            donorProfileId: typeof data.donorProfileId === 'string' ? data.donorProfileId : undefined,
            maxAdminBudgetSharePct:
              typeof data.maxAdminBudgetSharePct === 'number' && Number.isFinite(data.maxAdminBudgetSharePct)
                ? data.maxAdminBudgetSharePct
                : undefined,
            updatedAt: tsToIso(data.updatedAt),
          };
        });
        items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        handlers.onProjects(items);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/projects`)
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'organizations', orgId, 'crises'),
      (snap) => {
        const items: CrisisAssessment[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            organizationId: orgId,
            createdByUid: String(data.createdByUid || ''),
            projectId: String(data.projectId || ''),
            title: String(data.title || ''),
            crisisType: (data.crisisType as CrisisAssessment['crisisType']) || 'other',
            description: String(data.description || ''),
            costImpact: Number(data.costImpact) || 0,
            scheduleDelayDays: Number(data.scheduleDelayDays) || 0,
            affectedActivityIds: Array.isArray(data.affectedActivityIds)
              ? data.affectedActivityIds
              : [],
            severity: (data.severity as CrisisAssessment['severity']) || 'medium',
            crisisDate: String(data.crisisDate || ''),
            createdAt: tsToIso(data.createdAt),
            status: (data.status as CrisisAssessment['status']) || 'open',
          };
        });
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        handlers.onCrises(items);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/crises`)
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'organizations', orgId, 'recoveryPlans'),
      (snap) => {
        const items: RecoveryPlan[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            organizationId: orgId,
            createdByUid: String(data.createdByUid || ''),
            crisisId: String(data.crisisId || ''),
            projectId: String(data.projectId || ''),
            generatedAt: String(data.generatedAt || tsToIso(data.createdAt)),
            language: data.language === 'ar' ? 'ar' : 'en',
            source: data.source === 'gemini_ai' ? 'gemini_ai' : 'demo_simulation',
            modelName: typeof data.modelName === 'string' ? data.modelName : undefined,
            selectedScenarioType:
              (data.selectedScenarioType as RecoveryPlan['selectedScenarioType']) || 'balanced',
            scenarios: Array.isArray(data.scenarios) ? data.scenarios : [],
          };
        });
        items.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
        handlers.onRecoveryPlans(items);
      },
      (error) =>
        handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/recoveryPlans`)
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'organizations', orgId, 'budgetPlans'),
      (snap) => {
        const items: BudgetRecoveryPlan[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: String(data.id || d.id),
            organizationId: orgId,
            updatedByUid: String(data.updatedByUid || ''),
            projectId: String(data.projectId || ''),
            crisisId: typeof data.crisisId === 'string' ? data.crisisId : undefined,
            recoveryPlanId:
              typeof data.recoveryPlanId === 'string' ? data.recoveryPlanId : undefined,
            currency: (data.currency as CurrencyCode) || 'USD',
            availableBudget: Number(data.availableBudget) || 0,
            categories: Array.isArray(data.categories) ? data.categories : [],
            assumptions: Array.isArray(data.assumptions) ? data.assumptions : [],
            shockParams: data.shockParams && typeof data.shockParams === 'object'
              ? (data.shockParams as BudgetRecoveryPlan['shockParams'])
              : undefined,
            updatedAt: tsToIso(data.updatedAt),
          };
        });
        handlers.onBudgetPlans(items);
      },
      (error) =>
        handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/budgetPlans`)
    )
  );

  unsubs.push(
    onSnapshot(
      collection(db, 'organizations', orgId, 'members'),
      (snap) => {
        const items: OrganizationMember[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            uid: String(data.uid || d.id),
            organizationId: orgId,
            email: String(data.email || ''),
            displayName: String(data.displayName || ''),
            role: (data.role as OrgRole) || 'viewer',
            permissions: Array.isArray(data.permissions)
              ? (data.permissions as PermissionKey[])
              : [],
            status: data.status === 'suspended' ? 'suspended' : 'active',
            invitedByUid: String(data.invitedByUid || ''),
            createdAt: tsToIso(data.createdAt),
            updatedAt: tsToIso(data.updatedAt),
          };
        });
        handlers.onMembers(items);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/members`)
    )
  );

  if (isOwner) {
    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'organizations', orgId, 'auditLogs'),
          orderBy('createdAt', 'desc')
        ),
        (snap) => {
          const items: ActivityLogItem[] = snap.docs.slice(0, 50).map((d) => {
            const data = d.data();
            return {
              id: String(data.id || d.id),
              timestamp: tsToIso(data.createdAt),
              type: (data.type as ActivityLogItem['type']) || 'project',
              actorEmail: typeof data.actorEmail === 'string' ? data.actorEmail : undefined,
              titleEn: String(data.titleEn || ''),
              titleAr: String(data.titleAr || ''),
              detailEn: String(data.detailEn || ''),
              detailAr: String(data.detailAr || ''),
            };
          });
          handlers.onAuditLogs(items);
        },
        (error) =>
          handleFirestoreError(error, OperationType.LIST, `organizations/${orgId}/auditLogs`)
      )
    );
  } else {
    handlers.onAuditLogs([]);
  }

  return () => {
    unsubs.forEach((u) => u());
  };
}

export async function appendOrgAuditLog(
  orgId: string,
  user: User,
  entry: Omit<ActivityLogItem, 'id' | 'timestamp'>
): Promise<void> {
  const logId = cleanId('log');
  const path = `organizations/${orgId}/auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'organizations', orgId, 'auditLogs', logId), {
      id: logId,
      organizationId: orgId,
      actorUid: user.uid,
      actorEmail: clampStr((user.email || '').toLowerCase(), 254),
      type: entry.type,
      titleEn: clampStr(entry.titleEn, 250),
      titleAr: clampStr(entry.titleAr, 250),
      detailEn: clampStr(entry.detailEn, 500),
      detailAr: clampStr(entry.detailAr, 500),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveOrgProject(
  orgId: string,
  user: User,
  project: Project,
  isNew: boolean
): Promise<void> {
  const path = `organizations/${orgId}/projects/${project.id}`;
  const cleanActivities = project.activities.slice(0, 50).map((act) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(act)) {
      if (v !== undefined) {
        clean[k] = v;
      }
    }
    return clean;
  });
  try {
    const ref = doc(db, 'organizations', orgId, 'projects', project.id);
    const optionalProjectFields: Record<string, unknown> = {};
    if (project.donorProfileId && project.donorProfileId.trim()) {
      optionalProjectFields.donorProfileId = clampStr(project.donorProfileId, 128);
    }
    if (
      typeof project.maxAdminBudgetSharePct === 'number' &&
      Number.isFinite(project.maxAdminBudgetSharePct) &&
      project.maxAdminBudgetSharePct >= 0 &&
      project.maxAdminBudgetSharePct <= 100
    ) {
      optionalProjectFields.maxAdminBudgetSharePct = project.maxAdminBudgetSharePct;
    }
    if (isNew) {
      await setDoc(ref, {
        id: project.id,
        organizationId: orgId,
        createdByUid: user.uid,
        name: clampStr(project.name, 200),
        sector: clampStr(project.sector, 60),
        originalBudget: Number(project.originalBudget),
        currency: clampStr(project.currency, 10),
        startDate: clampStr(project.startDate, 30),
        endDate: clampStr(project.endDate, 30),
        progress: Math.min(100, Math.max(0, Number(project.progress) || 0)),
        status: project.status,
        description: clampStr(project.description, 3000),
        activities: cleanActivities,
        ...optionalProjectFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: clampStr(project.name, 200),
        sector: clampStr(project.sector, 60),
        originalBudget: Number(project.originalBudget),
        currency: clampStr(project.currency, 10),
        startDate: clampStr(project.startDate, 30),
        endDate: clampStr(project.endDate, 30),
        progress: Math.min(100, Math.max(0, Number(project.progress) || 0)),
        status: project.status,
        description: clampStr(project.description, 3000),
        activities: cleanActivities,
        ...optionalProjectFields,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteOrgProject(orgId: string, projectId: string): Promise<void> {
  const path = `organizations/${orgId}/projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'organizations', orgId, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveOrgCrisis(
  orgId: string,
  user: User,
  crisis: CrisisAssessment,
  isNew: boolean
): Promise<void> {
  const path = `organizations/${orgId}/crises/${crisis.id}`;
  try {
    const ref = doc(db, 'organizations', orgId, 'crises', crisis.id);
    if (isNew) {
      await setDoc(ref, {
        id: crisis.id,
        organizationId: orgId,
        createdByUid: user.uid,
        projectId: crisis.projectId,
        title: clampStr(crisis.title, 240),
        crisisType: clampStr(crisis.crisisType, 60),
        description: clampStr(crisis.description, 4000),
        costImpact: Math.max(0, Number(crisis.costImpact) || 0),
        scheduleDelayDays: Math.max(0, Number(crisis.scheduleDelayDays) || 0),
        affectedActivityIds: crisis.affectedActivityIds.slice(0, 50),
        severity: crisis.severity,
        crisisDate: clampStr(crisis.crisisDate, 30),
        status: crisis.status,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: clampStr(crisis.title, 240),
        crisisType: clampStr(crisis.crisisType, 60),
        description: clampStr(crisis.description, 4000),
        costImpact: Math.max(0, Number(crisis.costImpact) || 0),
        scheduleDelayDays: Math.max(0, Number(crisis.scheduleDelayDays) || 0),
        affectedActivityIds: crisis.affectedActivityIds.slice(0, 50),
        severity: crisis.severity,
        crisisDate: clampStr(crisis.crisisDate, 30),
        status: crisis.status,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function saveOrgRecoveryPlan(
  orgId: string,
  user: User,
  plan: RecoveryPlan,
  isNew: boolean
): Promise<void> {
  const path = `organizations/${orgId}/recoveryPlans/${plan.id}`;
  try {
    const ref = doc(db, 'organizations', orgId, 'recoveryPlans', plan.id);
    const payload: Record<string, unknown> = {
      id: plan.id,
      organizationId: orgId,
      createdByUid: user.uid,
      crisisId: plan.crisisId,
      projectId: plan.projectId,
      language: plan.language,
      source: plan.source,
      selectedScenarioType: plan.selectedScenarioType,
      scenarios: plan.scenarios.slice(0, 5),
      generatedAt: clampStr(plan.generatedAt, 60),
      updatedAt: serverTimestamp(),
    };
    if (plan.modelName) {
      payload.modelName = clampStr(plan.modelName, 100);
    }

    if (isNew) {
      await setDoc(ref, { ...payload, createdAt: serverTimestamp() });
    } else {
      const updatePayload: Record<string, unknown> = {
        selectedScenarioType: plan.selectedScenarioType,
        scenarios: plan.scenarios.slice(0, 5),
        source: plan.source,
        generatedAt: clampStr(plan.generatedAt, 60),
        language: plan.language,
        updatedAt: serverTimestamp(),
      };
      if (plan.modelName) {
        updatePayload.modelName = clampStr(plan.modelName, 100);
      }
      await updateDoc(ref, updatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function saveOrgBudgetPlan(
  orgId: string,
  user: User,
  plan: BudgetRecoveryPlan,
  isNew: boolean
): Promise<void> {
  const path = `organizations/${orgId}/budgetPlans/${plan.id}`;
  try {
    validateBudgetPlanNumbers(plan);

    const ref = doc(db, 'organizations', orgId, 'budgetPlans', plan.id);
    const optionalFields: Record<string, unknown> = {};
    if (plan.crisisId) optionalFields.crisisId = clampStr(plan.crisisId, 128);
    if (plan.recoveryPlanId) optionalFields.recoveryPlanId = clampStr(plan.recoveryPlanId, 128);
    if (plan.shockParams && typeof plan.shockParams === 'object') {
      const normalizedShock: Record<string, number> = {
        inflationPct: plan.shockParams.inflationPct,
        delayDays: plan.shockParams.delayDays,
        adminReductionCapPct: plan.shockParams.adminReductionCapPct,
      };
      if (plan.shockParams.maxAdminBudgetSharePct !== undefined) {
        normalizedShock.maxAdminBudgetSharePct = plan.shockParams.maxAdminBudgetSharePct;
      }
      if (plan.shockParams.availableCeilingOverride !== undefined) {
        normalizedShock.availableCeilingOverride = plan.shockParams.availableCeilingOverride;
      }
      optionalFields.shockParams = normalizedShock;
    }

    const sanitizedCategories = plan.categories.slice(0, 20).map((cat) => {
      const item: Record<string, unknown> = {
        id: clampStr(cat.id, 128),
        key: clampStr(cat.key, 64),
        label: clampStr(cat.label, 200),
        originalAmount: cat.originalAmount,
        revisedAmount: cat.revisedAmount,
        notes: clampStr(cat.notes, 500),
      };
      if (cat.priorityClass) item.priorityClass = cat.priorityClass;
      if (Array.isArray(cat.linkedActivityIds)) {
        item.linkedActivityIds = cat.linkedActivityIds.slice(0, 50);
      }
      return item;
    });

    const sanitizedAssumptions = plan.assumptions
      .slice(0, 30)
      .map((a) => clampStr(a, 500))
      .filter(Boolean);

    if (isNew) {
      await setDoc(ref, {
        id: plan.id,
        organizationId: orgId,
        updatedByUid: user.uid,
        projectId: plan.projectId,
        ...optionalFields,
        currency: clampStr(plan.currency, 10),
        availableBudget: plan.availableBudget,
        categories: sanitizedCategories,
        assumptions: sanitizedAssumptions,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...optionalFields,
        currency: clampStr(plan.currency, 10),
        availableBudget: plan.availableBudget,
        categories: sanitizedCategories,
        assumptions: sanitizedAssumptions,
        updatedByUid: user.uid,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function createStaffInvitation(params: {
  orgId: string;
  organizationName: string;
  user: User;
  invitedEmail: string;
  role: Exclude<OrgRole, 'owner'>;
  permissions: PermissionKey[];
}): Promise<string> {
  const inviteId = cleanId('inv');
  const path = `invitations/${inviteId}`;
  try {
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await setDoc(doc(db, 'invitations', inviteId), {
      id: inviteId,
      organizationId: params.orgId,
      organizationName: clampStr(params.organizationName, 200),
      invitedEmail: clampStr(params.invitedEmail.toLowerCase(), 254),
      role: params.role,
      permissions: params.permissions.slice(0, 16),
      status: 'pending',
      invitedByUid: params.user.uid,
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return inviteId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listPendingInvitationsForEmail(
  email: string
): Promise<OrganizationInvitation[]> {
  const path = 'invitations';
  try {
    const q = query(
      collection(db, 'invitations'),
      where('invitedEmail', '==', email.trim().toLowerCase())
    );
    const snap = await getDocs(q);
    const nowMs = Date.now();
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          organizationId: String(data.organizationId || ''),
          organizationName: String(data.organizationName || ''),
          invitedEmail: String(data.invitedEmail || ''),
          role: (data.role as Exclude<OrgRole, 'owner'>) || 'viewer',
          permissions: Array.isArray(data.permissions)
            ? (data.permissions as PermissionKey[])
            : [],
          status: (data.status as OrganizationInvitation['status']) || 'pending',
          invitedByUid: String(data.invitedByUid || ''),
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .filter((inv) => {
        if (inv.status !== 'pending' || !inv.expiresAt) return false;
        const expMs = Date.parse(inv.expiresAt);
        return Number.isFinite(expMs) && expMs > nowMs;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listOrgSentInvitations(
  orgId: string,
  ownerUid: string
): Promise<OrganizationInvitation[]> {
  const path = 'invitations';
  try {
    const q = query(collection(db, 'invitations'), where('invitedByUid', '==', ownerUid));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          organizationId: String(data.organizationId || ''),
          organizationName: String(data.organizationName || ''),
          invitedEmail: String(data.invitedEmail || ''),
          role: (data.role as Exclude<OrgRole, 'owner'>) || 'viewer',
          permissions: Array.isArray(data.permissions)
            ? (data.permissions as PermissionKey[])
            : [],
          status: (data.status as OrganizationInvitation['status']) || 'pending',
          invitedByUid: String(data.invitedByUid || ''),
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .filter((inv) => inv.organizationId === orgId);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function acceptInvitationAtomic(
  invitation: OrganizationInvitation,
  user: User,
  preferredLanguage: Language = 'ar'
): Promise<void> {
  const verifiedEmail = await requireVerifiedAuthClaims(user);
  const { displayName, organizationName } = buildInvitationAcceptDisplayName(
    user.displayName,
    verifiedEmail,
    invitation
  );
  const path = `invitations/${invitation.id}`;
  try {
    const userRef = doc(db, 'users', user.uid);
    const userSnap = await getDoc(userRef);

    const batch = writeBatch(db);
    const invRef = doc(db, 'invitations', invitation.id);
    const memberRef = doc(db, 'organizations', invitation.organizationId, 'members', user.uid);
    const indexRef = doc(db, 'users', user.uid, 'memberships', invitation.organizationId);

    batch.update(invRef, {
      status: 'accepted',
      acceptedByUid: user.uid,
      updatedAt: serverTimestamp(),
    });

    batch.set(memberRef, {
      uid: user.uid,
      organizationId: invitation.organizationId,
      email: verifiedEmail,
      displayName,
      role: invitation.role,
      permissions: invitation.permissions,
      status: 'active',
      invitedByUid: invitation.invitedByUid,
      invitationId: invitation.id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(indexRef, {
      organizationId: invitation.organizationId,
      organizationName,
      role: invitation.role,
      status: 'active',
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const userWrite = buildUserProfileActiveOrgWrite({
      existingUserData: userSnap.exists() ? userSnap.data() : null,
      uid: user.uid,
      email: verifiedEmail,
      displayName,
      preferredLanguage,
      activeOrgId: invitation.organizationId,
    });
    if (userWrite.mode === 'create') {
      batch.set(userRef, {
        ...userWrite.data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(userRef, {
        ...userWrite.data,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function revokeInvitation(inviteId: string): Promise<void> {
  const path = `invitations/${inviteId}`;
  try {
    await updateDoc(doc(db, 'invitations', inviteId), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateOrgMemberAccess(params: {
  orgId: string;
  member: OrganizationMember;
  nextRole: Exclude<OrgRole, 'owner'>;
  nextPermissions: PermissionKey[];
  nextStatus: 'active' | 'suspended';
}): Promise<void> {
  const path = `organizations/${params.orgId}/members/${params.member.uid}`;
  try {
    await updateDoc(doc(db, 'organizations', params.orgId, 'members', params.member.uid), {
      displayName: clampStr(params.member.displayName, 120),
      role: params.nextRole,
      permissions: params.nextPermissions.slice(0, 16),
      status: params.nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeOrgMember(orgId: string, memberUid: string): Promise<void> {
  const path = `organizations/${orgId}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'organizations', orgId, 'members', memberUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function submitManualPayment(_params: {
  organization: Organization;
  user: User;
  planId: PlanId;
  amountUsd: number;
  paymentMethod: PaymentMethodCode;
  referenceNumber: string;
  notes?: string;
}): Promise<string> {
  throw new Error('FREE_ONLY_MODE: Paid upgrades and payment submissions are disabled.');
}

export async function listUserPaymentSubmissions(uid: string): Promise<PaymentSubmission[]> {
  const path = 'paymentSubmissions';
  try {
    const q = query(collection(db, 'paymentSubmissions'), where('submittedByUid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          organizationId: String(data.organizationId || ''),
          organizationName: String(data.organizationName || ''),
          submittedByUid: String(data.submittedByUid || ''),
          submittedByEmail: String(data.submittedByEmail || ''),
          planId: (data.planId as PlanId) || 'starter_free',
          amountUsd: Number(data.amountUsd) || 0,
          paymentMethod: (data.paymentMethod as PaymentMethodCode) || 'kuraimi_bank',
          referenceNumber: String(data.referenceNumber || ''),
          notes: typeof data.notes === 'string' ? data.notes : undefined,
          status: (data.status as PaymentSubmission['status']) || 'pending',
          reviewedByUid: typeof data.reviewedByUid === 'string' ? data.reviewedByUid : undefined,
          reviewNotes: typeof data.reviewNotes === 'string' ? data.reviewNotes : undefined,
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllOrganizationsForAdmin(): Promise<Organization[]> {
  const path = 'organizations';
  try {
    const snap = await getDocs(collection(db, 'organizations'));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || ''),
        sector: typeof data.sector === 'string' ? data.sector : undefined,
        country: typeof data.country === 'string' ? data.country : undefined,
        defaultCurrency: (data.defaultCurrency as CurrencyCode) || 'USD',
        fiscalYear: String(data.fiscalYear || '2026'),
        directorName: String(data.directorName || ''),
        directorTitle: String(data.directorTitle || ''),
        ownerUid: String(data.ownerUid || ''),
        planId: (data.planId as PlanId) || 'starter_free',
        subscriptionStatus:
          (data.subscriptionStatus as Organization['subscriptionStatus']) || 'trial',
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllPaymentsForAdmin(): Promise<PaymentSubmission[]> {
  const path = 'paymentSubmissions';
  try {
    const snap = await getDocs(collection(db, 'paymentSubmissions'));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          organizationId: String(data.organizationId || ''),
          organizationName: String(data.organizationName || ''),
          submittedByUid: String(data.submittedByUid || ''),
          submittedByEmail: String(data.submittedByEmail || ''),
          planId: (data.planId as PlanId) || 'starter_free',
          amountUsd: Number(data.amountUsd) || 0,
          paymentMethod: (data.paymentMethod as PaymentMethodCode) || 'kuraimi_bank',
          referenceNumber: String(data.referenceNumber || ''),
          notes: typeof data.notes === 'string' ? data.notes : undefined,
          status: (data.status as PaymentSubmission['status']) || 'pending',
          reviewedByUid: typeof data.reviewedByUid === 'string' ? data.reviewedByUid : undefined,
          reviewNotes: typeof data.reviewNotes === 'string' ? data.reviewNotes : undefined,
          createdAt: tsToIso(data.createdAt),
          updatedAt: tsToIso(data.updatedAt),
        };
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function reviewPaymentSubmissionAtomic(params: {
  submission: PaymentSubmission;
  adminUser: User;
  decision: 'approved' | 'rejected';
  reviewNotes: string;
}): Promise<void> {
  const path = `paymentSubmissions/${params.submission.id}`;
  try {
    const batch = writeBatch(db);
    const subRef = doc(db, 'paymentSubmissions', params.submission.id);
    const orgRef = doc(db, 'organizations', params.submission.organizationId);

    const subUpdate: Record<string, unknown> = {
      status: params.decision,
      reviewedByUid: params.adminUser.uid,
      updatedAt: serverTimestamp(),
    };
    if (params.reviewNotes.trim()) {
      subUpdate.reviewNotes = clampStr(params.reviewNotes, 500);
    }
    batch.update(subRef, subUpdate);

    if (params.decision === 'approved') {
      batch.update(orgRef, {
        planId: params.submission.planId,
        subscriptionStatus: 'active',
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ============================================================================
// Platform Owner (SUPER_ADMIN) & Team Admin Governance Services
// ============================================================================

export async function appendPlatformAuditLog(params: {
  adminUser: User;
  actorRole: PlatformAdminRole;
  actionType: PlatformAuditLog['actionType'];
  targetId?: string;
  targetEmail?: string;
  summaryEn: string;
  summaryAr: string;
}): Promise<void> {
  const logId = cleanId('palog');
  const path = `platformAuditLogs/${logId}`;
  try {
    const payload: Record<string, unknown> = {
      id: logId,
      actorUid: params.adminUser.uid,
      actorEmail: clampStr((params.adminUser.email || '').toLowerCase(), 254),
      actorRole: params.actorRole,
      actionType: params.actionType,
      summaryEn: clampStr(params.summaryEn, 500),
      summaryAr: clampStr(params.summaryAr, 500),
      createdAt: serverTimestamp(),
    };
    if (params.targetId) payload.targetId = clampStr(params.targetId, 128);
    if (params.targetEmail) payload.targetEmail = clampStr(params.targetEmail.toLowerCase(), 254);
    await setDoc(doc(db, 'platformAuditLogs', logId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listPlatformAuditLogs(): Promise<PlatformAuditLog[]> {
  const path = 'platformAuditLogs';
  try {
    const snap = await getDocs(
      query(collection(db, 'platformAuditLogs'), orderBy('createdAt', 'desc'))
    );
    return snap.docs.slice(0, 100).map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        actorUid: String(data.actorUid || ''),
        actorEmail: String(data.actorEmail || ''),
        actorRole: data.actorRole === 'super_admin' ? 'super_admin' : 'team_admin',
        actionType: (data.actionType as PlatformAuditLog['actionType']) || 'settings_update',
        targetId: typeof data.targetId === 'string' ? data.targetId : undefined,
        targetEmail: typeof data.targetEmail === 'string' ? data.targetEmail : undefined,
        summaryEn: String(data.summaryEn || ''),
        summaryAr: String(data.summaryAr || ''),
        createdAt: tsToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listAllUsersForAdmin(): Promise<UserProfile[]> {
  const path = 'users';
  try {
    const snap = await getDocs(collection(db, 'users'));
    return snap.docs
      .map((d) => {
        const data = d.data();
        const rawEmail = String(data.email || '');
        const extractedTesterUsername = extractUsernameFromInternalEmail(rawEmail);
        const status: UserAccountStatus =
          data.accountStatus === 'deleted'
            ? 'deleted'
            : data.accountStatus === 'suspended'
            ? 'suspended'
            : 'active';
        return {
          uid: String(data.uid || d.id),
          email: rawEmail,
          username:
            typeof data.username === 'string'
              ? data.username
              : extractedTesterUsername || undefined,
          accountType: (
            data.accountType === 'username_tester' || extractedTesterUsername
              ? 'username_tester'
              : 'standard'
          ) as 'standard' | 'username_tester',
          platformRole: (
            data.platformRole === 'TESTER' || extractedTesterUsername ? 'TESTER' : 'USER'
          ) as 'USER' | 'TESTER',
          displayName: String(data.displayName || ''),
          activeOrgId: typeof data.activeOrgId === 'string' ? data.activeOrgId : undefined,
          organizationHint:
            typeof data.organizationHint === 'string' ? data.organizationHint : undefined,
          accountStatus: status,
          acceptedTermsAt: data.acceptedTermsAt ? tsToIso(data.acceptedTermsAt) : undefined,
          lastActiveAt: data.lastActiveAt ? tsToIso(data.lastActiveAt) : undefined,
          preferredLanguage: (data.preferredLanguage === 'ar' ? 'ar' : 'en') as Language,
          preferredTheme:
            data.preferredTheme === 'light' || data.preferredTheme === 'dark'
              ? (data.preferredTheme as ThemeMode)
              : undefined,
          phoneNumber: typeof data.phoneNumber === 'string' ? data.phoneNumber : undefined,
          jobTitle: typeof data.jobTitle === 'string' ? data.jobTitle : undefined,
          bio: typeof data.bio === 'string' ? data.bio : undefined,
          createdAt: data.createdAt ? tsToIso(data.createdAt) : undefined,
          updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
        };
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function setUserAccountStatusForAdmin(params: {
  targetUid: string;
  targetEmail: string;
  targetLabel?: string;
  nextStatus: UserAccountStatus;
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<void> {
  if (params.targetUid === params.adminUser.uid) {
    throw new Error('SELF_STATUS_CHANGE_FORBIDDEN: Cannot suspend your own admin account.');
  }
  const path = `users/${params.targetUid}`;
  const label = params.targetLabel || params.targetEmail;
  const statusAr =
    params.nextStatus === 'deleted'
      ? 'محذوف / منتهي الصلاحية'
      : params.nextStatus === 'suspended'
      ? 'معلّق'
      : 'نشط';
  try {
    await updateDoc(doc(db, 'users', params.targetUid), {
      accountStatus: params.nextStatus,
      updatedAt: serverTimestamp(),
    });
    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: params.nextStatus === 'deleted' ? 'tester_revoke' : 'user_status',
      targetId: params.targetUid,
      targetEmail: params.targetEmail,
      summaryEn: `Set user ${label} account status to ${params.nextStatus}.`,
      summaryAr: `تم تحديث حالة حساب المستخدم ${label} إلى ${statusAr}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface AdminProjectSummary {
  id: string;
  name: string;
  sector: string;
  originalBudget: number;
  currency: string;
  progress: number;
  status: string;
  updatedAt: string;
}

export interface OrganizationAdminDetail {
  organizationId: string;
  members: OrganizationMember[];
  projects: AdminProjectSummary[];
  projectsCount: number;
  crisesCount: number;
  recoveryPlansCount: number;
}

export async function getOrganizationAdminDetail(orgId: string): Promise<OrganizationAdminDetail> {
  const [membersSnap, projectsSnap, crisesSnap, recoverySnap] = await Promise.all([
    getDocs(collection(db, 'organizations', orgId, 'members')),
    getDocs(collection(db, 'organizations', orgId, 'projects')),
    getDocs(collection(db, 'organizations', orgId, 'crises')),
    getDocs(collection(db, 'organizations', orgId, 'recoveryPlans')),
  ]);

  const members: OrganizationMember[] = membersSnap.docs.map((d) => {
    const data = d.data();
    return {
      uid: String(data.uid || d.id),
      organizationId: orgId,
      email: String(data.email || ''),
      displayName: String(data.displayName || ''),
      role: (data.role as OrgRole) || 'viewer',
      permissions: Array.isArray(data.permissions) ? (data.permissions as PermissionKey[]) : [],
      status: data.status === 'suspended' ? 'suspended' : 'active',
      invitedByUid: String(data.invitedByUid || ''),
      createdAt: tsToIso(data.createdAt),
      updatedAt: tsToIso(data.updatedAt),
    };
  });

  const projects: AdminProjectSummary[] = projectsSnap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: String(data.id || d.id),
        name: String(data.name || ''),
        sector: String(data.sector || 'other'),
        originalBudget: Number(data.originalBudget) || 0,
        currency: String(data.currency || 'USD'),
        progress: Number(data.progress) || 0,
        status: String(data.status || 'active'),
        updatedAt: tsToIso(data.updatedAt),
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return {
    organizationId: orgId,
    members,
    projects,
    projectsCount: projectsSnap.size,
    crisesCount: crisesSnap.size,
    recoveryPlansCount: recoverySnap.size,
  };
}

export async function updateOrganizationAdminControl(params: {
  orgId: string;
  orgName: string;
  planId: PlanId;
  subscriptionStatus: Organization['subscriptionStatus'];
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<void> {
  const path = `organizations/${params.orgId}`;
  try {
    await updateDoc(doc(db, 'organizations', params.orgId), {
      planId: params.planId,
      subscriptionStatus: params.subscriptionStatus,
      updatedAt: serverTimestamp(),
    });
    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: 'org_update',
      targetId: params.orgId,
      summaryEn: `Updated organization "${params.orgName}" to plan ${params.planId} (${params.subscriptionStatus}).`,
      summaryAr: `تم تحديث المؤسسة "${params.orgName}" إلى باقة ${params.planId} (${params.subscriptionStatus}).`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listPlatformAdminsForOwner(): Promise<PlatformAdminRecord[]> {
  const path = 'admins';
  try {
    const snap = await getDocs(collection(db, 'admins'));
    return snap.docs.map((d) => {
      const data = d.data();
      const role: PlatformAdminRole = data.role === 'super_admin' ? 'super_admin' : 'team_admin';
      return {
        uid: String(data.uid || d.id),
        role,
        active: data.active === true,
        email: typeof data.email === 'string' ? data.email : undefined,
        displayName: typeof data.displayName === 'string' ? data.displayName : undefined,
        adminPermissions:
          role === 'super_admin'
            ? [...ALL_ADMIN_PERMISSIONS]
            : Array.isArray(data.adminPermissions)
            ? (data.adminPermissions as AdminPermissionKey[])
            : [],
        grantedByUid: typeof data.grantedByUid === 'string' ? data.grantedByUid : undefined,
        createdAt: data.createdAt ? tsToIso(data.createdAt) : undefined,
        updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function grantOrUpdateTeamAdmin(params: {
  targetUid: string;
  targetEmail: string;
  targetDisplayName?: string;
  adminPermissions: AdminPermissionKey[];
  active: boolean;
  ownerUser: User;
  isNew: boolean;
}): Promise<void> {
  if (params.targetUid === params.ownerUser.uid) {
    throw new Error('CANNOT_MODIFY_SELF_ADMIN: Owner record cannot be modified from team console.');
  }
  const path = `admins/${params.targetUid}`;
  try {
    const ref = doc(db, 'admins', params.targetUid);
    const cleanPerms = params.adminPermissions.slice(0, 10);
    if (params.isNew) {
      await setDoc(ref, {
        uid: params.targetUid,
        role: 'team_admin',
        active: params.active,
        email: clampStr(params.targetEmail.toLowerCase(), 254),
        displayName: clampStr(params.targetDisplayName || params.targetEmail.split('@')[0], 120),
        adminPermissions: cleanPerms,
        grantedByUid: params.ownerUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        active: params.active,
        displayName: clampStr(params.targetDisplayName || params.targetEmail.split('@')[0], 120),
        adminPermissions: cleanPerms,
        updatedAt: serverTimestamp(),
      });
    }
    await appendPlatformAuditLog({
      adminUser: params.ownerUser,
      actorRole: 'super_admin',
      actionType: 'team_admin_grant',
      targetId: params.targetUid,
      targetEmail: params.targetEmail,
      summaryEn: `${params.isNew ? 'Granted' : 'Updated'} TEAM_ADMIN access for ${params.targetEmail} (${cleanPerms.join(', ')}).`,
      summaryAr: `تم ${params.isNew ? 'منح' : 'تحديث'} صلاحيات فريق إدارة المنصة للحساب ${params.targetEmail}.`,
    });
  } catch (error) {
    handleFirestoreError(error, params.isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function revokeTeamAdmin(params: {
  targetUid: string;
  targetEmail: string;
  ownerUser: User;
}): Promise<void> {
  const path = `admins/${params.targetUid}`;
  try {
    await deleteDoc(doc(db, 'admins', params.targetUid));
    await appendPlatformAuditLog({
      adminUser: params.ownerUser,
      actorRole: 'super_admin',
      actionType: 'team_admin_revoke',
      targetId: params.targetUid,
      targetEmail: params.targetEmail,
      summaryEn: `Revoked TEAM_ADMIN privileges from ${params.targetEmail}.`,
      summaryAr: `تم سحب صلاحيات فريق إدارة المنصة من ${params.targetEmail}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createPlatformInvitation(params: {
  slotType: 'tester_slot' | 'team_admin';
  testerSlotNumber?: number;
  invitedEmail: string;
  label?: string;
  notes?: string;
  adminPermissions?: AdminPermissionKey[];
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<string> {
  const inviteId = cleanId(params.slotType === 'tester_slot' ? 'tst' : 'tadm');
  const path = `platformInvitations/${inviteId}`;
  try {
    const expiresAt = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const cleanEmail = clampStr(params.invitedEmail.toLowerCase(), 254);
    const payload: Record<string, unknown> = {
      id: inviteId,
      slotType: params.slotType,
      invitedEmail: cleanEmail,
      status: 'pending',
      invitedByUid: params.adminUser.uid,
      invitedByEmail: clampStr((params.adminUser.email || '').toLowerCase(), 254),
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (
      params.slotType === 'tester_slot' &&
      typeof params.testerSlotNumber === 'number' &&
      params.testerSlotNumber >= 1 &&
      params.testerSlotNumber <= 5
    ) {
      payload.testerSlotNumber = Math.trunc(params.testerSlotNumber);
    }
    if (params.label?.trim()) {
      payload.label = clampStr(params.label, 120);
    }
    if (params.notes?.trim()) {
      payload.notes = clampStr(params.notes, 500);
    }
    if (Array.isArray(params.adminPermissions) && params.adminPermissions.length > 0) {
      payload.adminPermissions = params.adminPermissions.slice(0, 10);
    }
    await setDoc(doc(db, 'platformInvitations', inviteId), payload);

    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: 'tester_invite',
      targetId: inviteId,
      targetEmail: cleanEmail,
      summaryEn:
        params.slotType === 'tester_slot'
          ? `Issued Tester Slot #${params.testerSlotNumber || '-'} invitation to ${cleanEmail}.`
          : `Issued Platform Team Admin invitation to ${cleanEmail}.`,
      summaryAr:
        params.slotType === 'tester_slot'
          ? `تم إصدار دعوة حساب اختبار رقم ${params.testerSlotNumber || '-'} للبريد ${cleanEmail}.`
          : `تم إصدار دعوة عضو فريق إدارة المنصة للبريد ${cleanEmail}.`,
    });
    return inviteId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listPlatformInvitations(): Promise<PlatformInvitation[]> {
  const path = 'platformInvitations';
  try {
    const snap = await getDocs(collection(db, 'platformInvitations'));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          slotType:
            data.slotType === 'team_admin' ? ('team_admin' as const) : ('tester_slot' as const),
          testerSlotNumber:
            typeof data.testerSlotNumber === 'number' ? data.testerSlotNumber : undefined,
          invitedEmail: String(data.invitedEmail || ''),
          label: typeof data.label === 'string' ? data.label : undefined,
          notes: typeof data.notes === 'string' ? data.notes : undefined,
          adminPermissions: Array.isArray(data.adminPermissions)
            ? (data.adminPermissions as AdminPermissionKey[])
            : undefined,
          status: (data.status as PlatformInvitation['status']) || 'pending',
          invitedByUid: String(data.invitedByUid || ''),
          invitedByEmail: typeof data.invitedByEmail === 'string' ? data.invitedByEmail : undefined,
          acceptedByUid: typeof data.acceptedByUid === 'string' ? data.acceptedByUid : undefined,
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          createdAt: data.createdAt ? tsToIso(data.createdAt) : undefined,
          updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
        };
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listPendingPlatformInvitationsForEmail(
  email: string
): Promise<PlatformInvitation[]> {
  const path = 'platformInvitations';
  try {
    const q = query(
      collection(db, 'platformInvitations'),
      where('invitedEmail', '==', email.trim().toLowerCase())
    );
    const snap = await getDocs(q);
    const nowMs = Date.now();
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          slotType:
            data.slotType === 'team_admin' ? ('team_admin' as const) : ('tester_slot' as const),
          testerSlotNumber:
            typeof data.testerSlotNumber === 'number' ? data.testerSlotNumber : undefined,
          invitedEmail: String(data.invitedEmail || ''),
          label: typeof data.label === 'string' ? data.label : undefined,
          notes: typeof data.notes === 'string' ? data.notes : undefined,
          adminPermissions: Array.isArray(data.adminPermissions)
            ? (data.adminPermissions as AdminPermissionKey[])
            : undefined,
          status: (data.status as PlatformInvitation['status']) || 'pending',
          invitedByUid: String(data.invitedByUid || ''),
          invitedByEmail: typeof data.invitedByEmail === 'string' ? data.invitedByEmail : undefined,
          acceptedByUid: typeof data.acceptedByUid === 'string' ? data.acceptedByUid : undefined,
          expiresAt: data.expiresAt ? tsToIso(data.expiresAt) : undefined,
          createdAt: data.createdAt ? tsToIso(data.createdAt) : undefined,
          updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : undefined,
        };
      })
      .filter((inv) => {
        if (inv.status !== 'pending' || !inv.expiresAt) return false;
        const expMs = Date.parse(inv.expiresAt);
        return Number.isFinite(expMs) && expMs > nowMs;
      });
  } catch {
    return [];
  }
}

export async function acceptPlatformInvitation(
  invitation: PlatformInvitation,
  user: User
): Promise<void> {
  await requireVerifiedAuthClaims(user);
  const path = `platformInvitations/${invitation.id}`;
  try {
    await updateDoc(doc(db, 'platformInvitations', invitation.id), {
      status: 'accepted',
      acceptedByUid: user.uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function revokePlatformInvitation(params: {
  invitation: PlatformInvitation;
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<void> {
  const path = `platformInvitations/${params.invitation.id}`;
  try {
    await updateDoc(doc(db, 'platformInvitations', params.invitation.id), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: 'tester_revoke',
      targetId: params.invitation.id,
      targetEmail: params.invitation.invitedEmail,
      summaryEn: `Revoked ${params.invitation.slotType} invitation for ${params.invitation.invitedEmail}.`,
      summaryAr: `تم إلغاء دعوة ${params.invitation.invitedEmail}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettingsConfig = {
  contactEmail: 'team.siyaj.ai@gmail.com',
  pricingMode: 'free_pilot',
  registrationEnabled: true,
  maintenanceNoticeAr: '',
  maintenanceNoticeEn: '',
  verifiedTestimonials: [],
};

export async function getPlatformSettingsConfig(): Promise<PlatformSettingsConfig> {
  try {
    const snap = await getDoc(doc(db, 'platformSettings', 'config'));
    if (!snap.exists()) return { ...DEFAULT_PLATFORM_SETTINGS };
    const d = snap.data();
    return {
      contactEmail:
        typeof d.contactEmail === 'string' && d.contactEmail.trim()
          ? d.contactEmail.trim()
          : DEFAULT_PLATFORM_SETTINGS.contactEmail,
      pricingMode: d.pricingMode === 'custom_tiers' ? 'custom_tiers' : 'free_pilot',
      registrationEnabled: d.registrationEnabled !== false,
      maintenanceNoticeAr: typeof d.maintenanceNoticeAr === 'string' ? d.maintenanceNoticeAr : '',
      maintenanceNoticeEn: typeof d.maintenanceNoticeEn === 'string' ? d.maintenanceNoticeEn : '',
      verifiedTestimonials: Array.isArray(d.verifiedTestimonials)
        ? (d.verifiedTestimonials as PlatformTestimonial[])
        : [],
      updatedByUid: typeof d.updatedByUid === 'string' ? d.updatedByUid : undefined,
      updatedAt: d.updatedAt ? tsToIso(d.updatedAt) : undefined,
    };
  } catch {
    return { ...DEFAULT_PLATFORM_SETTINGS };
  }
}

export async function savePlatformSettingsConfig(params: {
  config: Omit<PlatformSettingsConfig, 'updatedByUid' | 'updatedAt'>;
  ownerUser: User;
}): Promise<void> {
  const path = 'platformSettings/config';
  try {
    await setDoc(doc(db, 'platformSettings', 'config'), {
      contactEmail: clampStr(params.config.contactEmail, 254) || DEFAULT_PLATFORM_SETTINGS.contactEmail,
      pricingMode: params.config.pricingMode === 'custom_tiers' ? 'custom_tiers' : 'free_pilot',
      registrationEnabled: Boolean(params.config.registrationEnabled),
      maintenanceNoticeAr: clampStr(params.config.maintenanceNoticeAr, 400),
      maintenanceNoticeEn: clampStr(params.config.maintenanceNoticeEn, 400),
      verifiedTestimonials: (params.config.verifiedTestimonials || []).slice(0, 20),
      updatedByUid: params.ownerUser.uid,
      updatedAt: serverTimestamp(),
    });
    await appendPlatformAuditLog({
      adminUser: params.ownerUser,
      actorRole: 'super_admin',
      actionType: 'settings_update',
      targetId: 'config',
      summaryEn: `Updated platform settings (registration=${params.config.registrationEnabled}, pricingMode=${params.config.pricingMode}).`,
      summaryAr: `تم تحديث إعدادات المنصة العامة.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listSubscriptionPlansForAdmin(): Promise<SubscriptionPlan[]> {
  try {
    const snap = await getDocs(collection(db, 'subscriptionPlans'));
    if (snap.empty) return [...DEFAULT_SUBSCRIPTION_PLANS];
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: (data.id || d.id) as PlanId,
        nameEn: String(data.nameEn || ''),
        nameAr: String(data.nameAr || ''),
        monthlyPriceUsd: Number(data.monthlyPriceUsd) || 0,
        maxProjects: Number(data.maxProjects) || 25,
        maxMembers: Number(data.maxMembers) || 25,
        aiAnalysisEnabled: data.aiAnalysisEnabled !== false,
        active: data.active !== false,
      };
    });
  } catch {
    return [...DEFAULT_SUBSCRIPTION_PLANS];
  }
}

export async function saveSubscriptionPlanForAdmin(params: {
  plan: SubscriptionPlan;
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<void> {
  const path = `subscriptionPlans/${params.plan.id}`;
  try {
    await setDoc(doc(db, 'subscriptionPlans', params.plan.id), {
      id: params.plan.id,
      nameEn: clampStr(params.plan.nameEn, 120),
      nameAr: clampStr(params.plan.nameAr, 120),
      monthlyPriceUsd: Math.max(0, Number(params.plan.monthlyPriceUsd) || 0),
      maxProjects: Math.max(1, Math.trunc(Number(params.plan.maxProjects) || 1)),
      maxMembers: Math.max(1, Math.trunc(Number(params.plan.maxMembers) || 1)),
      aiAnalysisEnabled: Boolean(params.plan.aiAnalysisEnabled),
      active: Boolean(params.plan.active),
      updatedAt: serverTimestamp(),
    });
    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: 'package_update',
      targetId: params.plan.id,
      summaryEn: `Updated subscription package ${params.plan.id} (${params.plan.nameEn}).`,
      summaryAr: `تم تحديث باقة المنصة ${params.plan.nameAr}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * Provisions a permanent fixed tester account (tester01..tester05) via an ephemeral
 * secondary Firebase App instance so the Platform Owner stays signed in.
 * Password is NEVER written to Firestore or stored anywhere in plaintext.
 */
export async function provisionFixedTesterAccountAsOwner(params: {
  username: string;
  password: string;
  displayName?: string;
  preferredLanguage: Language;
  adminUser: User;
  actorRole: PlatformAdminRole;
}): Promise<{ uid: string; username: string; organizationId: string }> {
  const cleanUsername = params.username.trim().toLowerCase();
  if (!isFixedTesterUsername(cleanUsername)) {
    throw new Error('INVALID_TESTER_USERNAME: Must be one of tester01..tester05.');
  }
  const internalEmail = usernameToInternalEmail(cleanUsername);
  const displayName = clampStr(
    params.displayName || `مختبر سِياج (${cleanUsername})`,
    120
  );
  const orgId = `ws_${cleanUsername}`;
  const orgName = `مساحة اختبار ${cleanUsername} | ${cleanUsername} Workspace`;

  const secondaryApp = initializeApp(
    firebaseConfig,
    `siyaj-tester-provisioner-${cleanUsername}-${Date.now()}`
  );

  try {
    const secAuth = getSecondaryAuth(secondaryApp);
    await setSecondaryPersistence(secAuth, inMemoryPersistence);
    const secDb = getSecondaryFirestore(secondaryApp, firebaseConfig.firestoreDatabaseId);

    const cred = await createUserWithEmailAndPassword(secAuth, internalEmail, params.password);
    const newUid = cred.user.uid;
    await updateProfile(cred.user, { displayName });
    await cred.user.getIdToken(true);

    const logId = cleanId('log');
    const bootstrap = buildOrgBootstrapPayloads({
      orgId,
      logId,
      uid: newUid,
      verifiedEmail: internalEmail,
      userDisplayName: displayName,
      name: orgName,
      sector: 'other',
      country: 'Yemen',
      defaultCurrency: 'USD',
      directorName: displayName,
      directorTitle: 'Platform Tester (TESTER)',
      fiscalYear: '2026',
      preferredLanguage: params.preferredLanguage,
    });

    // Step 1: Create /users/{uid} profile with immutable TESTER metadata
    await setDoc(doc(secDb, 'users', newUid), {
      uid: newUid,
      email: internalEmail,
      username: cleanUsername,
      accountType: 'username_tester',
      platformRole: 'TESTER',
      displayName,
      activeOrgId: orgId,
      accountStatus: 'active',
      preferredLanguage: params.preferredLanguage,
      lastActiveAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Step 2: Atomically create isolated tenant organization + membership + audit log
    const batch = writeBatch(secDb);
    batch.set(doc(secDb, 'organizations', orgId), {
      ...bootstrap.orgPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(secDb, 'organizations', orgId, 'members', newUid), {
      ...bootstrap.memberPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(secDb, 'users', newUid, 'memberships', orgId), {
      ...bootstrap.membershipIndexPayload,
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(secDb, 'organizations', orgId, 'auditLogs', logId), {
      ...bootstrap.auditLogPayload,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    await signOutSecondary(secAuth);

    await appendPlatformAuditLog({
      adminUser: params.adminUser,
      actorRole: params.actorRole,
      actionType: 'tester_invite',
      targetId: newUid,
      targetEmail: cleanUsername,
      summaryEn: `Provisioned permanent TESTER account ${cleanUsername} (UID: ${newUid}, Org: ${orgId}).`,
      summaryAr: `تم إنشاء وتجهيز حساب الاختبار الدائم ${cleanUsername} بمساحة بيانات معزولة (${orgId}).`,
    });

    return { uid: newUid, username: cleanUsername, organizationId: orgId };
  } finally {
    await deleteApp(secondaryApp).catch(() => {});
  }
}

export async function listOrgDonorProfiles(orgId: string): Promise<DonorProfile[]> {
  const path = `organizations/${orgId}/donorProfiles`;
  try {
    const snap = await getDocs(collection(db, 'organizations', orgId, 'donorProfiles'));
    const profiles: DonorProfile[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (typeof data.payloadJson === 'string') {
        try {
          const parsed = JSON.parse(data.payloadJson) as DonorProfile;
          profiles.push({
            ...parsed,
            id: String(data.id || d.id),
            organizationId: orgId,
            createdAt: data.createdAt ? tsToIso(data.createdAt) : parsed.createdAt,
            updatedAt: data.updatedAt ? tsToIso(data.updatedAt) : parsed.updatedAt,
          });
        } catch {
          // Skip malformed payload
        }
      }
    }
    return profiles.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveOrgDonorProfile(
  orgId: string,
  user: User,
  profile: DonorProfile,
  isNew: boolean
): Promise<void> {
  const path = `organizations/${orgId}/donorProfiles/${profile.id}`;
  try {
    const ref = doc(db, 'organizations', orgId, 'donorProfiles', profile.id);
    const payloadJson = JSON.stringify({
      ...profile,
      organizationId: orgId,
      updatedByUid: user.uid,
    });
    const baseFields: Record<string, unknown> = {
      name: clampStr(profile.name, 200),
      isTemplate: Boolean(profile.isBlankTemplate),
      payloadJson: payloadJson.slice(0, 59000),
      updatedByUid: user.uid,
      updatedAt: serverTimestamp(),
    };
    if (profile.code && profile.code.trim()) {
      baseFields.code = clampStr(profile.code, 40);
    }
    if (
      typeof profile.adminBudgetCapPct === 'number' &&
      Number.isFinite(profile.adminBudgetCapPct) &&
      profile.adminBudgetCapPct >= 0 &&
      profile.adminBudgetCapPct <= 100
    ) {
      baseFields.maxAdminBudgetSharePct = profile.adminBudgetCapPct;
    }

    if (isNew) {
      await setDoc(ref, {
        id: profile.id,
        organizationId: orgId,
        ...baseFields,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, baseFields);
    }
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteOrgDonorProfile(orgId: string, donorId: string): Promise<void> {
  const path = `organizations/${orgId}/donorProfiles/${donorId}`;
  try {
    await deleteDoc(doc(db, 'organizations', orgId, 'donorProfiles', donorId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listOrgShockRuns(
  orgId: string,
  projectId?: string
): Promise<ShockSimulationHistoryEntry[]> {
  const path = `organizations/${orgId}/shockRuns`;
  try {
    const snap = await getDocs(collection(db, 'organizations', orgId, 'shockRuns'));
    const runs: ShockSimulationHistoryEntry[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (projectId && data.projectId !== projectId) continue;
      if (typeof data.summaryJson === 'string') {
        try {
          const parsed = JSON.parse(data.summaryJson) as ShockSimulationHistoryEntry;
          runs.push({
            ...parsed,
            id: String(data.id || d.id),
            organizationId: orgId,
            projectId: String(data.projectId || parsed.projectId),
            createdByUid: String(data.createdByUid || parsed.createdByUid),
            createdAt: data.createdAt ? tsToIso(data.createdAt) : parsed.createdAt,
          });
        } catch {
          // Skip malformed run
        }
      }
    }
    return runs.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function appendOrgShockRun(
  orgId: string,
  user: User,
  entry: ShockSimulationHistoryEntry
): Promise<void> {
  const path = `organizations/${orgId}/shockRuns/${entry.id}`;
  try {
    const ref = doc(db, 'organizations', orgId, 'shockRuns', entry.id);
    const summaryJson = JSON.stringify({
      ...entry,
      organizationId: orgId,
      createdByUid: user.uid,
    });
    const docPayload: Record<string, unknown> = {
      id: entry.id,
      organizationId: orgId,
      projectId: entry.projectId,
      createdByUid: user.uid,
      actorEmail: clampStr((user.email || entry.createdByEmail || '').toLowerCase(), 254),
      summaryJson: summaryJson.slice(0, 59000),
      createdAt: serverTimestamp(),
    };
    if (entry.notes && entry.notes.trim()) {
      docPayload.presetLabel = clampStr(entry.notes, 140);
    }
    await setDoc(ref, docPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}



