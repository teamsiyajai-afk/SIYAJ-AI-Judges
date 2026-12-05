import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from '@google/genai';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  parseEncryptionKey,
  type IntegrationTokenVault,
} from './server/cryptoVault.ts';
import {
  DocumentValidationError,
  VALID_DOC_ID_REGEX,
  validateAndDecodeDocument,
  type DocumentVault,
} from './server/documentVault.ts';
import { FirestoreChunkedDocumentVault } from './server/firestoreDocumentVault.ts';
import {
  extractAndAnalyzeStoredDocument,
  validateOpenXmlContainer,
} from './server/documentExtractor.ts';
import { FirestoreOrgIntegrationDataStore } from './server/firestoreTokenVault.ts';
import { resolveRuntimeTokenVault } from './server/postgresVault.ts';
import {
  DEV_APP_BASE_URL,
  SHARED_APP_BASE_URL,
  UpstreamHttpError,
  buildIntegrationsReadiness,
  buildProviderAuthorizeUrl,
  callWithAutoTokenRefresh,
  evaluateAsanaGrantedScopes,
  exchangeAuthorizationCode,
  generateOAuthStateToken,
  generatePkceChallengePair,
  getProviderEnvConfig,
  parseRetryAfterMs,
  renderOAuthCallbackHtml,
  resolvePublicAppBaseUrl,
  revokeProviderToken,
  verifyWebhookSignature,
  type OAuthPendingState,
} from './server/integrationsOAuth.ts';
import {
  getDefaultFieldMappings,
  type ExternalTaskRecord,
} from './server/fieldMapping.ts';

import {
  buildSyncLogEntry,
  computeSyncPlan,
  executeWithRetry,
} from './server/syncEngine.ts';
import type {
  BudgetRecoveryPlan,
  CrisisAssessment,
  CrisisShockInputs,
  DocumentAnalysisResult,
  DocumentApprovalSnapshot,
  ExternalProjectBinding,
  ExternalProjectOption,
  FieldMappingRule,
  IntegrationProvider,
  Project,
  SyncMode,
  SyncRunLog,
} from './src/types/index.ts';
import {
  buildPrototypeAiPromptPayload,
  computePrototypeDeterministicBaseline,
  normalizePrototypeAiReport,
  validatePrototypeInputs,
} from './src/lib/prototypeLabEngine.ts';
import {
  buildCrisisShockAiPrompt,
  normalizeCrisisShockAiReport,
  runCrisisShockSimulation,
} from './src/services/crisisShockEngine.ts';
import {
  MANDATORY_LETTER_SECTIONS,
  extractNumericTokens,
  validateJustificationLetter,
} from './src/services/justificationLetterEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const firebaseAdminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(firebaseAdminApp);

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const TESTER_INTERNAL_EMAIL_REGEX = /^tester0[1-5]@users\.siyaj\.internal$/i;
const ALLOWED_PLANS = new Set(['starter_free', 'growth_ngo', 'enterprise_relief']);
const ACTIVE_SUBSCRIPTION_STATUSES = new Set(['trial', 'active']);

interface VerifiedOrgContext {
  organizationId: string;
  name: string;
  directorName: string;
  directorTitle: string;
  planId: string;
  subscriptionStatus: string;
}

interface AuthenticatedRequest extends Request {
  firebaseUser?: DecodedIdToken;
  firebaseIdToken?: string;
  orgRole?: string;
  orgContext?: VerifiedOrgContext;
}

export interface ServerDependencies {
  verifyIdToken: (idToken: string) => Promise<DecodedIdToken>;
  fetchFirestoreDoc: (
    docPath: string,
    idToken: string
  ) => Promise<{ status: number; data: FirestoreRestDoc | null }>;
  getAiClient: () => GoogleGenAI | null;
  tokenVault?: IntegrationTokenVault;
  integrationDataStore?: Pick<
    FirestoreOrgIntegrationDataStore,
    'appendSyncLog' | 'listSyncLogs' | 'getFieldMappings' | 'saveFieldMappings'
  >;
  documentVault?: DocumentVault;
  externalFetch?: typeof fetch;
  encryptionKeyOverride?: Buffer | null;
  allowedCorsOrigins?: string[];
  serveStaticDist?: boolean;
  distDirPath?: string;
}

export function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || trimmed === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveAllowedCorsOrigins(options?: {
  explicitOrigins?: string[];
  isProduction?: boolean;
}): Set<string> {
  const isProd = options?.isProduction ?? process.env.NODE_ENV === 'production';
  const allowed = new Set<string>();

  const addOrigin = (candidate?: string) => {
    const norm = normalizeOrigin(candidate);
    if (norm) allowed.add(norm);
  };

  const envList = (process.env.CORS_ALLOWED_ORIGINS || '').split(',');
  for (const item of envList) {
    addOrigin(item);
  }
  addOrigin(process.env.PUBLIC_APP_URL);
  addOrigin(process.env.APP_URL);

  for (const explicit of options?.explicitOrigins || []) {
    addOrigin(explicit);
  }

  if (!isProd) {
    addOrigin(DEV_APP_BASE_URL);
    addOrigin(SHARED_APP_BASE_URL);
    addOrigin('http://localhost:3000');
    addOrigin('http://127.0.0.1:3000');
  }

  return allowed;
}

export function isSameOriginRequest(req: Request, normalizedOrigin: string): boolean {
  const trustProxyEnabled = Boolean(req.app?.get('trust proxy'));
  const forwardedHost = trustProxyEnabled
    ? (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim()
    : undefined;
  const effectiveHost = forwardedHost || req.get('host')?.trim();
  if (!effectiveHost) return false;
  const requestOrigin = normalizeOrigin(`${req.protocol}://${effectiveHost}`);
  return Boolean(requestOrigin && requestOrigin === normalizedOrigin);
}

// Verified documented free-tier models ONLY (strictly zero paid-only models, zero unverified models)
const PREFERRED_FREE_TIER_MODELS = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
] as const;

// Hard allowlist guaranteeing NO automatic routing to paid-only models (e.g., carbon/neon/argon/image/video)
const STRICT_FREE_TIER_MODEL_ALLOWLIST = new Set<string>(PREFERRED_FREE_TIER_MODELS);

const DEFAULT_FALLBACK_MODEL = 'gemini-2.5-flash';
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const AI_REQUEST_TIMEOUT_MS = 45_000;

interface ModelCache {
  fetchedAt: number;
  listedModels: string[];
  candidateModels: string[];
  unsupportedModels: Set<string>;
}

interface AiExecutionLogEntry {
  timestamp: string;
  endpoint: string;
  modelName: string;
  status: 'success' | 'error';
  httpStatus: number;
  durationMs: number;
  errorCode?: string;
}

let modelCache: ModelCache | null = null;
const aiExecutionLogs: AiExecutionLogEntry[] = [];

function recordAiLog(entry: AiExecutionLogEntry): void {
  aiExecutionLogs.unshift(entry);
  if (aiExecutionLogs.length > 100) {
    aiExecutionLogs.length = 100;
  }
  const logLine = JSON.stringify(entry);
  if (entry.status === 'success') {
    console.info('[SiyajAI]', logLine);
  } else {
    console.warn('[SiyajAI]', logLine);
  }
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: AI_REQUEST_TIMEOUT_MS,
    },
  });
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const providedHash = crypto.createHash('sha256').update(provided).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

interface FirestoreRestValue {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  arrayValue?: {
    values?: FirestoreRestValue[];
  };
  mapValue?: {
    fields?: Record<string, FirestoreRestValue>;
  };
}

export interface FirestoreRestDoc {
  fields?: Record<string, FirestoreRestValue>;
}

function fsStr(val: FirestoreRestValue | undefined, fallback = ''): string {
  return typeof val?.stringValue === 'string' ? val.stringValue : fallback;
}

function fsNum(val: FirestoreRestValue | undefined, fallback = 0): number {
  if (typeof val?.doubleValue === 'number' && Number.isFinite(val.doubleValue)) {
    return val.doubleValue;
  }
  if (typeof val?.integerValue === 'string') {
    const parsed = Number(val.integerValue);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function fsBool(val: FirestoreRestValue | undefined, fallback = false): boolean {
  return typeof val?.booleanValue === 'boolean' ? val.booleanValue : fallback;
}

function fsStringArray(val: FirestoreRestValue | undefined): string[] {
  const arr = val?.arrayValue?.values;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => (typeof item?.stringValue === 'string' ? item.stringValue : ''))
    .filter(Boolean);
}

function fsActivitiesArray(val: FirestoreRestValue | undefined): Array<{
  title: string;
  allocatedBudget: number;
  progress: number;
  status: string;
}> {
  const arr = val?.arrayValue?.values;
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 20).map((item) => {
    const fields = item?.mapValue?.fields || {};
    return {
      title: sanitizeText(fsStr(fields.title), 150),
      allocatedBudget: sanitizeNumber(fsNum(fields.allocatedBudget), 0),
      progress: sanitizeNumber(fsNum(fields.progress), 0, 100),
      status: sanitizeText(fsStr(fields.status), 30),
    };
  });
}

async function fetchFirestoreDocAsUser(
  docPath: string,
  idToken: string
): Promise<{ status: number; data: FirestoreRestDoc | null }> {
  const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseConfig.projectId
  )}/databases/${dbId}/documents/${docPath}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { status: resp.status, data: null };
    }
    const json = (await resp.json()) as FirestoreRestDoc;
    return { status: 200, data: json };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyBearerFirebaseToken(
  req: AuthenticatedRequest,
  res: Response,
  deps: ServerDependencies
): Promise<{ decoded: DecodedIdToken; idToken: string } | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required: missing Firebase Bearer token.',
      code: 'UNAUTHORIZED',
    });
    return null;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({
      error: 'Authentication required: empty Bearer token.',
      code: 'UNAUTHORIZED',
    });
    return null;
  }

  try {
    const decoded = await deps.verifyIdToken(idToken);
    const isFixedTester =
      typeof decoded.email === 'string' && TESTER_INTERNAL_EMAIL_REGEX.test(decoded.email.trim());
    if (!decoded.email_verified && !isFixedTester) {
      res.status(403).json({
        error: 'Email verification is required before using live AI services.',
        code: 'EMAIL_NOT_VERIFIED',
      });
      return null;
    }
    req.firebaseUser = decoded;
    req.firebaseIdToken = idToken;
    return { decoded, idToken };
  } catch {
    res.status(401).json({
      error: 'Invalid or expired Firebase authentication token.',
      code: 'INVALID_TOKEN',
    });
    return null;
  }
}

function requireOrgAiPermission(
  allowedRoles: string[],
  deps: ServerDependencies,
  requiredPermission: string | null = 'run_ai',
  requireAiPlan = true
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const authResult = await verifyBearerFirebaseToken(req, res, deps);
    if (!authResult) return;

    const { decoded, idToken } = authResult;
    const rawBodyOrgId = typeof req.body?.organizationId === 'string' ? req.body.organizationId.trim() : '';
    const rawQueryOrgId =
      typeof req.query?.organizationId === 'string' ? req.query.organizationId.trim() : '';
    const orgId = rawBodyOrgId || rawQueryOrgId;
    if (!VALID_ID_REGEX.test(orgId) || !VALID_ID_REGEX.test(decoded.uid)) {
      res.status(400).json({
        error: 'A valid organizationId is required for organization operations.',
        errorAr: 'معرّف مؤسسة صالح مطلوب لتنفيذ هذه العملية.',
        code: 'INVALID_ORGANIZATION',
      });
      return;
    }

    try {
      const memberDocPath = `organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(
        decoded.uid
      )}`;
      const orgDocPath = `organizations/${encodeURIComponent(orgId)}`;
      const userDocPath = `users/${encodeURIComponent(decoded.uid)}`;
      const [memberRes, orgRes, userRes] = await Promise.all([
        deps.fetchFirestoreDoc(memberDocPath, idToken),
        deps.fetchFirestoreDoc(orgDocPath, idToken),
        deps.fetchFirestoreDoc(userDocPath, idToken).catch(() => ({ status: 404, data: null })),
      ]);

      if (memberRes.status === 429 || orgRes.status === 429) {
        res.status(503).json({
          error: 'Daily Firestore Spark quota temporarily exceeded. Please try again tomorrow.',
          code: 'FIRESTORE_QUOTA_EXCEEDED',
        });
        return;
      }

      const isFixedTester =
        typeof decoded.email === 'string' && TESTER_INTERNAL_EMAIL_REGEX.test(decoded.email.trim());
      const userAccountStatus =
        userRes.status === 200 && userRes.data?.fields
          ? fsStr(userRes.data.fields.accountStatus)
          : '';

      if (userAccountStatus === 'suspended') {
        res.status(403).json({
          error: 'Forbidden: your user account is currently suspended.',
          errorAr: 'غير مصرح: حسابك معلّق مؤقتاً من قبل إدارة المنصة.',
          code: 'ACCOUNT_SUSPENDED',
        });
        return;
      }

      if (userAccountStatus === 'deleted') {
        res.status(403).json({
          error: 'Forbidden: this trial account has been deactivated and deleted.',
          errorAr: 'غير مصرح: تم إنهاء وحذف هذا الحساب التجريبي من قبل إدارة المنصة.',
          code: 'ACCOUNT_DELETED',
        });
        return;
      }

      if (isFixedTester && (userRes.status !== 200 || (userAccountStatus && userAccountStatus !== 'active'))) {
        res.status(403).json({
          error: 'Forbidden: tester account profile is not active.',
          errorAr: 'غير مصرح: ملف حساب الاختبار غير مفعّل.',
          code: 'TESTER_ACCOUNT_INACTIVE',
        });
        return;
      }

      if (memberRes.status !== 200 || !memberRes.data?.fields) {
        res.status(403).json({
          error: 'Forbidden: you are not an active member of this organization.',
          code: 'ORG_MEMBERSHIP_REQUIRED',
        });
        return;
      }

      const memberFields = memberRes.data.fields;
      const memberUid = fsStr(memberFields.uid);
      const memberOrgId = fsStr(memberFields.organizationId);
      const memberStatus = fsStr(memberFields.status);
      const memberRole = fsStr(memberFields.role);
      const memberPermissions = fsStringArray(memberFields.permissions);

      if (memberUid !== decoded.uid || memberOrgId !== orgId) {
        res.status(403).json({
          error: 'Forbidden: membership record integrity check failed.',
          code: 'ORG_MEMBERSHIP_INVALID',
        });
        return;
      }

      if (memberStatus !== 'active' || !allowedRoles.includes(memberRole)) {
        res.status(403).json({
          error: 'Forbidden: your organization role does not permit live AI execution.',
          code: 'INSUFFICIENT_ROLE',
        });
        return;
      }

      if (requiredPermission && memberRole !== 'owner' && !memberPermissions.includes(requiredPermission)) {
        res.status(403).json({
          error: 'Forbidden: missing required permission on your member profile.',
          errorAr: 'غير مصرح: تفتقر عضويتك إلى الصلاحية المطلوبة لهذه العملية.',
          code: 'INSUFFICIENT_PERMISSIONS',
        });
        return;
      }

      if (orgRes.status !== 200 || !orgRes.data?.fields) {
        res.status(403).json({
          error: 'Forbidden: organization record not accessible.',
          code: 'ORG_NOT_FOUND',
        });
        return;
      }

      const orgFields = orgRes.data.fields;
      const verifiedOrgId = fsStr(orgFields.id);
      const subscriptionStatus = fsStr(orgFields.subscriptionStatus);
      const planId = fsStr(orgFields.planId);

      if (verifiedOrgId !== orgId) {
        res.status(403).json({
          error: 'Forbidden: organization record mismatch.',
          code: 'ORG_MISMATCH',
        });
        return;
      }

      if (!ACTIVE_SUBSCRIPTION_STATUSES.has(subscriptionStatus)) {
        res.status(403).json({
          error: 'Forbidden: organization subscription is not active for AI operations.',
          code: 'SUBSCRIPTION_INACTIVE',
        });
        return;
      }

      if (!ALLOWED_PLANS.has(planId)) {
        res.status(403).json({
          error: 'Forbidden: invalid organization subscription plan.',
          code: 'INVALID_PLAN',
        });
        return;
      }

      if (requireAiPlan) {
        const planRes = await deps.fetchFirestoreDoc(
          `subscriptionPlans/${encodeURIComponent(planId)}`,
          idToken
        );
        if (planRes.status === 429) {
          res.status(503).json({
            error: 'Daily Firestore Spark quota temporarily exceeded. Please try again tomorrow.',
            code: 'FIRESTORE_QUOTA_EXCEEDED',
          });
          return;
        }
        if (planRes.status === 200 && planRes.data?.fields) {
          const planActive = fsBool(planRes.data.fields.active, true);
          const aiEnabled = fsBool(planRes.data.fields.aiAnalysisEnabled, true);
          if (!planActive || !aiEnabled) {
            res.status(403).json({
              error: 'Forbidden: your current subscription plan does not permit AI execution.',
              code: 'PLAN_AI_DISABLED',
            });
            return;
          }
        }
      }

      req.orgRole = memberRole;
      req.orgContext = {
        organizationId: orgId,
        name: sanitizeText(fsStr(orgFields.name), 200),
        directorName: sanitizeText(fsStr(orgFields.directorName), 120),
        directorTitle: sanitizeText(fsStr(orgFields.directorTitle), 120),
        planId,
        subscriptionStatus,
      };
      next();
    } catch {
      res.status(503).json({
        error: 'Unable to verify organization membership and subscription right now.',
        code: 'MEMBERSHIP_CHECK_UNAVAILABLE',
      });
    }
  };
}

function createRequireSuperAdmin(
  deps: ServerDependencies,
  allowTeamAdminPermission?: string
) {
  return async function requireSuperAdmin(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const expectedToken = process.env.SUPER_ADMIN_TOKEN?.trim();
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken =
      typeof req.headers['x-admin-token'] === 'string' ? req.headers['x-admin-token'].trim() : '';

    if (expectedToken && (headerToken || bearerToken)) {
      const candidate = headerToken || bearerToken;
      if (timingSafeTokenMatch(candidate, expectedToken)) {
        next();
        return;
      }
    }

    if (bearerToken) {
      try {
        const decoded = await deps.verifyIdToken(bearerToken);
        if (decoded.email_verified && VALID_ID_REGEX.test(decoded.uid)) {
          const { status, data } = await deps.fetchFirestoreDoc(
            `admins/${encodeURIComponent(decoded.uid)}`,
            bearerToken
          );
          const isActive = status === 200 && data?.fields?.active?.booleanValue === true;
          const role = data?.fields?.role?.stringValue || '';
          const adminPerms = fsStringArray(data?.fields?.adminPermissions);
          const allowedAsSuper = isActive && role === 'super_admin';
          const allowedAsTeam =
            isActive &&
            role === 'team_admin' &&
            Boolean(allowTeamAdminPermission) &&
            adminPerms.includes(allowTeamAdminPermission as string);

          if (allowedAsSuper || allowedAsTeam) {
            req.firebaseUser = decoded;
            next();
            return;
          }
        }
        res.status(403).json({
          error: 'Forbidden: Platform Admin record required.',
          code: 'FORBIDDEN',
        });
        return;
      } catch {
        res.status(403).json({
          error: 'Invalid administrator credentials.',
          code: 'FORBIDDEN',
        });
        return;
      }
    }

    res.status(401).json({
      error: 'Platform Admin authorization token required.',
      code: 'UNAUTHORIZED',
    });
  };
}

async function resolveCandidateModels(
  ai: GoogleGenAI,
  forceRefresh = false
): Promise<{ candidateModels: string[]; listedModels: string[]; listError?: string }> {
  if (
    !forceRefresh &&
    modelCache &&
    Date.now() - modelCache.fetchedAt < MODEL_CACHE_TTL_MS
  ) {
    const activeCandidates = modelCache.candidateModels.filter(
      (m) => !modelCache!.unsupportedModels.has(m)
    );
    return {
      candidateModels:
        activeCandidates.length > 0 ? activeCandidates : [DEFAULT_FALLBACK_MODEL],
      listedModels: modelCache.listedModels,
    };
  }

  try {
    const pager = await ai.models.list();
    const listedModels: string[] = [];

    for await (const model of pager) {
      const rawName = typeof model.name === 'string' ? model.name : '';
      const shortName = rawName.replace(/^models\//, '');
      const actions = Array.isArray(model.supportedActions) ? model.supportedActions : null;
      // Do not assume models.list() alone implies generateContent support if supportedActions is provided
      const explicitlySupportsGenerate = actions
        ? actions.includes('generateContent')
        : true;

      if (shortName && explicitlySupportsGenerate && shortName.includes('gemini')) {
        listedModels.push(shortName);
      }
      if (listedModels.length >= 60) break;
    }

    const matchedPreferred = PREFERRED_FREE_TIER_MODELS.filter((candidate) =>
      listedModels.includes(candidate)
    );
    const candidateModels =
      matchedPreferred.length > 0 ? matchedPreferred : [DEFAULT_FALLBACK_MODEL];

    modelCache = {
      fetchedAt: Date.now(),
      listedModels,
      candidateModels,
      unsupportedModels: modelCache?.unsupportedModels ?? new Set<string>(),
    };

    const filteredCandidates = candidateModels.filter(
      (m) => !modelCache!.unsupportedModels.has(m)
    );

    return {
      candidateModels:
        filteredCandidates.length > 0 ? filteredCandidates : [DEFAULT_FALLBACK_MODEL],
      listedModels,
    };
  } catch (err: unknown) {
    const listError = err instanceof Error ? err.message : 'Unable to list models';
    return {
      candidateModels: [...PREFERRED_FREE_TIER_MODELS],
      listedModels: modelCache?.listedModels || [],
      listError,
    };
  }
}

function supportsThinkingLevel(modelId: string): boolean {
  return modelId.startsWith('gemini-3') || modelId.startsWith('gemini-4');
}

function extractReadableApiError(err: unknown): { status: number; message: string } {
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : 502;
  const rawMessage = err instanceof Error ? err.message : 'Unknown upstream Gemini API error';
  try {
    const parsed = JSON.parse(rawMessage) as { error?: { message?: string; code?: number } };
    if (parsed?.error?.message) {
      return {
        status: typeof parsed.error.code === 'number' ? parsed.error.code : status,
        message: parsed.error.message,
      };
    }
  } catch {
    // rawMessage is already plain text
  }
  return { status, message: rawMessage };
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  endpoint: string,
  invokeForModel: (modelId: string) => Promise<GenerateContentResponse>
): Promise<{ response: GenerateContentResponse; modelName: string }> {
  const { candidateModels } = await resolveCandidateModels(ai);
  const safeFreeTierCandidates = candidateModels.filter((m) =>
    STRICT_FREE_TIER_MODEL_ALLOWLIST.has(m)
  );
  const effectiveCandidates =
    safeFreeTierCandidates.length > 0 ? safeFreeTierCandidates : [DEFAULT_FALLBACK_MODEL];
  let lastError: unknown = null;
  let lastModelTried = effectiveCandidates[0] || DEFAULT_FALLBACK_MODEL;

  for (const modelId of effectiveCandidates) {
    lastModelTried = modelId;
    const startedAt = Date.now();
    try {
      const response = await invokeForModel(modelId);
      recordAiLog({
        timestamp: new Date().toISOString(),
        endpoint,
        modelName: modelId,
        status: 'success',
        httpStatus: 200,
        durationMs: Date.now() - startedAt,
      });
      return { response, modelName: modelId };
    } catch (err: unknown) {
      lastError = err;
      const { status } = extractReadableApiError(err);
      recordAiLog({
        timestamp: new Date().toISOString(),
        endpoint,
        modelName: modelId,
        status: 'error',
        httpStatus: status,
        durationMs: Date.now() - startedAt,
        errorCode: status === 503 ? 'OVERLOADED' : status === 404 ? 'MODEL_UNSUPPORTED' : 'UPSTREAM_ERROR',
      });

      if (status === 404 || status === 400) {
        modelCache?.unsupportedModels.add(modelId);
        continue;
      }
      if (status === 429 || status === 500 || status === 503 || status === 504) {
        continue;
      }
      throw err;
    }
  }

  const finalErr = lastError instanceof Error ? lastError : new Error(`All candidate models failed (last tried: ${lastModelTried})`);
  throw finalErr;
}

function parseJsonSafely(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

interface RawScenarioLike {
  type?: unknown;
  title?: unknown;
  summary?: unknown;
  assumptions?: unknown;
  risks?: unknown;
  tradeOffs?: unknown;
  timelineExtensionDays?: unknown;
  recommendedAvailableCeilingRatio?: unknown;
  recommendedActions?: unknown;
  budgetAdjustments?: unknown;
}

const VALID_SCENARIO_TYPES = new Set(['conservative', 'balanced', 'emergency']);
const VALID_CATEGORIES = ['personnel', 'procurement', 'logistics', 'subcontractors', 'contingency'];

function normalizeScenariosPayload(raw: unknown): unknown[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawScenarios = (raw as { scenarios?: unknown }).scenarios;
  if (!Array.isArray(rawScenarios) || rawScenarios.length === 0) return null;

  const normalized = rawScenarios
    .filter((item): item is RawScenarioLike => Boolean(item && typeof item === 'object'))
    .map((sc, idx) => {
      const fallbackType = idx === 0 ? 'conservative' : idx === 1 ? 'balanced' : 'emergency';
      const type =
        typeof sc.type === 'string' && VALID_SCENARIO_TYPES.has(sc.type)
          ? sc.type
          : fallbackType;
      const ratioRaw = Number(sc.recommendedAvailableCeilingRatio);
      const ratio = Number.isFinite(ratioRaw)
        ? Math.min(1.15, Math.max(0.55, Number(ratioRaw.toFixed(2))))
        : 0.9;
      const extDaysRaw = Number(sc.timelineExtensionDays);
      const timelineExtensionDays = Number.isFinite(extDaysRaw)
        ? Math.max(0, Math.round(extDaysRaw))
        : 14;

      const rawAdjs = Array.isArray(sc.budgetAdjustments) ? sc.budgetAdjustments : [];
      const adjByCat = new Map<string, { categoryLabel: string; pct: number; rationale: string }>();
      for (const adj of rawAdjs) {
        if (!adj || typeof adj !== 'object') continue;
        const rec = adj as Record<string, unknown>;
        const key = typeof rec.categoryKey === 'string' ? rec.categoryKey : '';
        if (!VALID_CATEGORIES.includes(key)) continue;
        adjByCat.set(key, {
          categoryLabel: sanitizeText(rec.categoryLabel, 120) || key,
          pct: Math.max(0, Number(rec.recommendedSharePct) || 0),
          rationale: sanitizeText(rec.rationale, 300),
        });
      }

      const rawTotalPct = Array.from(adjByCat.values()).reduce((sum, v) => sum + v.pct, 0);
      let runningPct = 0;
      const budgetAdjustments = VALID_CATEGORIES.map((key, cIdx) => {
        const entry = adjByCat.get(key);
        const rawPct = entry ? entry.pct : 20;
        const normalizedPct =
          cIdx === VALID_CATEGORIES.length - 1
            ? Math.max(0, Math.round(100 - runningPct))
            : rawTotalPct > 0
            ? Math.round((rawPct / rawTotalPct) * 100)
            : 20;
        runningPct += normalizedPct;
        return {
          categoryKey: key,
          categoryLabel: entry?.categoryLabel || key,
          recommendedSharePct: normalizedPct,
          rationale: entry?.rationale || '',
        };
      });

      const recommendedActions = Array.isArray(sc.recommendedActions)
        ? sc.recommendedActions
            .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
            .map((a) => ({
              action: sanitizeText(a.action, 300),
              owner: sanitizeText(a.owner, 120),
              timeframe: sanitizeText(a.timeframe, 80),
              priority:
                a.priority === 'high' || a.priority === 'medium' || a.priority === 'low'
                  ? a.priority
                  : 'medium',
            }))
            .filter((a) => a.action.length > 0)
        : [];

      return {
        type,
        title: sanitizeText(sc.title, 200),
        summary: sanitizeText(sc.summary, 1000),
        assumptions: Array.isArray(sc.assumptions)
          ? sc.assumptions.map((x) => sanitizeText(x, 300)).filter(Boolean)
          : [],
        risks: Array.isArray(sc.risks)
          ? sc.risks.map((x) => sanitizeText(x, 300)).filter(Boolean)
          : [],
        tradeOffs: Array.isArray(sc.tradeOffs)
          ? sc.tradeOffs.map((x) => sanitizeText(x, 300)).filter(Boolean)
          : [],
        timelineExtensionDays,
        recommendedAvailableCeilingRatio: ratio,
        recommendedActions,
        budgetAdjustments,
      };
    })
    .filter((sc) => sc.title.length > 0 && sc.summary.length > 0);

  return normalized.length > 0 ? normalized : null;
}

function sanitizeText(value: unknown, maxLen = 2000): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeNumber(value: unknown, min = 0, max = 1_000_000_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function createSiyajApp(customDeps?: Partial<ServerDependencies>): express.Express {
  const deps: ServerDependencies = {
    verifyIdToken: customDeps?.verifyIdToken ?? ((token) => adminAuth.verifyIdToken(token)),
    fetchFirestoreDoc: customDeps?.fetchFirestoreDoc ?? fetchFirestoreDocAsUser,
    getAiClient: customDeps?.getAiClient ?? getGeminiClient,
  };

  const isProdRuntime = process.env.NODE_ENV === 'production';
  const runtimeVaultResolution = customDeps?.tokenVault
    ? {
        vault: customDeps.tokenVault,
        backend:
          customDeps.tokenVault.backendName ||
          (customDeps.tokenVault.isPersistent ? 'custom_persistent' : 'memory_ephemeral'),
      }
    : resolveRuntimeTokenVault({
        encryptionKeyOverride: customDeps?.encryptionKeyOverride,
        firestoreProjectId: firebaseConfig.projectId,
        firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
        fetchImpl: customDeps?.externalFetch,
      });
  const tokenVault: IntegrationTokenVault = runtimeVaultResolution.vault;
  const integrationDataStore =
    customDeps?.integrationDataStore ??
    new FirestoreOrgIntegrationDataStore({
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      fetchImpl: customDeps?.externalFetch,
    });
  const documentVault: DocumentVault =
    customDeps?.documentVault ??
    new FirestoreChunkedDocumentVault({
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
    });

  const externalFetch = customDeps?.externalFetch ?? fetch;
  const pendingOAuthStates = new Map<string, OAuthPendingState>();
  const orgMappingsStore = new Map<string, FieldMappingRule[]>();
  const orgSyncLogsStore = new Map<string, SyncRunLog[]>();
  const processedWebhookDeliveries = new Map<string, number>();

  const requireSuperAdmin = createRequireSuperAdmin(deps);
  const requirePlatformAdminStats = createRequireSuperAdmin(deps, 'view_stats');
  const app = express();
  app.disable('x-powered-by');
  if (
    isProdRuntime ||
    process.env.TRUST_PROXY === 'true' ||
    Boolean(process.env.K_SERVICE) ||
    process.env.VERCEL === '1' ||
    Boolean(process.env.RENDER) ||
    Boolean(process.env.RAILWAY_ENVIRONMENT)
  ) {
    app.set('trust proxy', 1);
  }

  const allowedCorsOrigins = resolveAllowedCorsOrigins({
    explicitOrigins: customDeps?.allowedCorsOrigins,
    isProduction: isProdRuntime,
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (rawOrigin) {
      const normalized = normalizeOrigin(rawOrigin);
      const isPermittedOrigin = Boolean(
        normalized && (allowedCorsOrigins.has(normalized) || isSameOriginRequest(req, normalized))
      );
      if (normalized && isPermittedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', normalized);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Admin-Token');
        res.setHeader('Access-Control-Max-Age', '86400');
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      } else if (req.method === 'OPTIONS' || req.path.startsWith('/api/')) {
        res.status(403).json({
          code: 'CORS_ORIGIN_DENIED',
          error: 'Origin is not permitted by CORS policy.',
          errorAr: 'النطاق المرسل للطلب غير مصرّح به ضمن سياسة CORS المعتمدة.',
        });
        return;
      }
    }
    next();
  });

  // Allow up to 8MB JSON payload exclusively for base64 file uploads on /api/documents
  app.use('/api/documents', express.json({ limit: '8mb' }));

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBodyString?: string }).rawBodyString = buf.toString('utf8');
      },
    })
  );

  // Public health endpoint: reports only non-secret configuration booleans
  app.get('/api/health', (_req, res) => {
    const ai = deps.getAiClient();
    res.json({
      ok: true,
      service: 'siyaj-ai-api',
      subscriptionMode: 'free_only',
      aiConfigured: Boolean(ai),
      vaultPersistent: tokenVault.isPersistent,
      tokenVaultBackend: runtimeVaultResolution.backend,
      documentStorageBackend: documentVault.backendName || 'custom',
      timestamp: new Date().toISOString(),
    });
  });

  // Super Admin-only AI diagnostics & live generateContent capability probe
  app.get('/api/admin/ai-diagnostics', requireSuperAdmin, async (req, res) => {
    const ai = deps.getAiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        aiConfigured: false,
        error: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const { candidateModels, listedModels, listError } = await resolveCandidateModels(
      ai,
      req.query.refresh === '1'
    );

    const runLiveProbe = req.query.verify === '1';
    const probeResults: Array<{
      model: string;
      supported: boolean;
      status: number;
      latencyMs: number;
      detail?: string;
    }> = [];

    if (runLiveProbe) {
      for (const candidate of PREFERRED_FREE_TIER_MODELS) {
        const startedAt = Date.now();
        try {
          const r = await ai.models.generateContent({
            model: candidate,
            contents: 'Reply with OK',
            config: supportsThinkingLevel(candidate)
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : undefined,
          });
          probeResults.push({
            model: candidate,
            supported: Boolean(r.text?.trim()),
            status: 200,
            latencyMs: Date.now() - startedAt,
          });
        } catch (err: unknown) {
          const { status, message } = extractReadableApiError(err);
          probeResults.push({
            model: candidate,
            supported: false,
            status,
            latencyMs: Date.now() - startedAt,
            detail: message,
          });
        }
      }
    }

    res.json({
      ok: true,
      aiConfigured: true,
      preferredModels: PREFERRED_FREE_TIER_MODELS,
      activeCandidateOrder: candidateModels,
      listedGeminiModelsCount: listedModels.length,
      listedGeminiModels: listedModels,
      listError: listError || null,
      liveGenerateContentProbe: runLiveProbe ? probeResults : undefined,
      recentExecutions: aiExecutionLogs.slice(0, 25),
      timestamp: new Date().toISOString(),
    });
  });

  // Platform Admin Telemetry (real server-side uploaded document counts & AI execution metrics)
  app.get('/api/admin/platform-telemetry', requirePlatformAdminStats, (_req, res) => {
    const ai = deps.getAiClient();
    let uploadedDocumentsCount = 0;
    let storedAnalysesCount = 0;
    try {
      const docsRoot = path.resolve(process.cwd(), 'data', 'documents');
      if (fs.existsSync(docsRoot)) {
        const orgDirs = fs.readdirSync(docsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
        for (const orgDir of orgDirs) {
          const metaFile = path.join(docsRoot, orgDir.name, 'index.json');
          if (fs.existsSync(metaFile)) {
            const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
            if (Array.isArray(parsed)) uploadedDocumentsCount += parsed.length;
          }
          const analysesDir = path.join(docsRoot, orgDir.name, 'analyses');
          if (fs.existsSync(analysesDir)) {
            storedAnalysesCount += fs.readdirSync(analysesDir).filter((f) => f.endsWith('.json')).length;
          }
        }
      }
    } catch {
      // Non-fatal fallback to 0 when no local disk documents exist
    }

    const successfulAiCalls = aiExecutionLogs.filter((e) => e.status === 'success').length;
    const failedAiCalls = aiExecutionLogs.filter((e) => e.status === 'error').length;

    res.json({
      ok: true,
      aiConfigured: Boolean(ai),
      subscriptionMode: 'free_only',
      vaultPersistent: tokenVault.isPersistent,
      uploadedDocumentsCount,
      storedAnalysesCount,
      recentAiExecutionsCount: aiExecutionLogs.length,
      successfulAiCalls,
      failedAiCalls,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Server-side Gemini Recovery Advisor endpoint (strictly gated by verified Firebase token + org role + Firestore project/crisis ownership)
  app.post(
    '/api/recovery/analyze',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, 'run_ai'),
    async (req: AuthenticatedRequest, res) => {
    const ai = deps.getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
        code: 'AI_UNAVAILABLE',
        aiAvailable: false,
      });
      return;
    }

    const orgId = req.orgContext?.organizationId || '';
    const idToken = req.firebaseIdToken || '';
    const body = req.body ?? {};
    const language = body.language === 'ar' ? 'ar' : 'en';

    const rawProjectId =
      typeof body.project?.id === 'string'
        ? body.project.id.trim()
        : typeof body.projectId === 'string'
        ? body.projectId.trim()
        : '';
    const rawCrisisId =
      typeof body.crisis?.id === 'string'
        ? body.crisis.id.trim()
        : typeof body.crisisId === 'string'
        ? body.crisisId.trim()
        : '';

    if (!VALID_ID_REGEX.test(rawProjectId) || !VALID_ID_REGEX.test(rawCrisisId)) {
      res.status(400).json({
        error: 'Valid project.id and crisis.id are required.',
        code: 'INVALID_INPUT',
      });
      return;
    }

    let projFields: Record<string, FirestoreRestValue>;
    let crisisFields: Record<string, FirestoreRestValue>;

    try {
      const [projRes, crisisRes] = await Promise.all([
        deps.fetchFirestoreDoc(
          `organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(rawProjectId)}`,
          idToken
        ),
        deps.fetchFirestoreDoc(
          `organizations/${encodeURIComponent(orgId)}/crises/${encodeURIComponent(rawCrisisId)}`,
          idToken
        ),
      ]);

      if (projRes.status === 429 || crisisRes.status === 429) {
        res.status(503).json({
          error: 'Daily Firestore Spark quota temporarily exceeded.',
          code: 'FIRESTORE_QUOTA_EXCEEDED',
        });
        return;
      }

      if (projRes.status !== 200 || !projRes.data?.fields) {
        res.status(403).json({
          error: 'Forbidden: project does not belong to this organization or is inaccessible.',
          code: 'PROJECT_NOT_IN_ORG',
        });
        return;
      }

      if (crisisRes.status !== 200 || !crisisRes.data?.fields) {
        res.status(403).json({
          error: 'Forbidden: crisis does not belong to this organization or is inaccessible.',
          code: 'CRISIS_NOT_IN_ORG',
        });
        return;
      }

      projFields = projRes.data.fields;
      crisisFields = crisisRes.data.fields;
    } catch {
      res.status(503).json({
        error: 'Unable to verify project and crisis ownership right now.',
        code: 'OWNERSHIP_CHECK_UNAVAILABLE',
      });
      return;
    }

    if (
      fsStr(projFields.id) !== rawProjectId ||
      fsStr(projFields.organizationId) !== orgId ||
      fsStr(crisisFields.id) !== rawCrisisId ||
      fsStr(crisisFields.organizationId) !== orgId ||
      fsStr(crisisFields.projectId) !== rawProjectId
    ) {
      res.status(403).json({
        error: 'Forbidden: project and crisis do not belong to the verified organization.',
        code: 'CROSS_TENANT_MISMATCH',
      });
      return;
    }

    const projectName = sanitizeText(fsStr(projFields.name), 200);
    const projectSector = sanitizeText(fsStr(projFields.sector), 80);
    const currency = sanitizeText(fsStr(projFields.currency), 10) || 'USD';
    const originalBudget = sanitizeNumber(fsNum(projFields.originalBudget), 1);
    const progress = sanitizeNumber(fsNum(projFields.progress), 0, 100);
    const startDate = sanitizeText(fsStr(projFields.startDate), 30);
    const endDate = sanitizeText(fsStr(projFields.endDate), 30);
    const activities = fsActivitiesArray(projFields.activities);

    const crisisTitle = sanitizeText(fsStr(crisisFields.title), 200);
    const crisisType = sanitizeText(fsStr(crisisFields.crisisType), 60);
    const crisisDescription = sanitizeText(fsStr(crisisFields.description), 2500);
    const costImpact = sanitizeNumber(fsNum(crisisFields.costImpact), 0);
    const scheduleDelayDays = sanitizeNumber(fsNum(crisisFields.scheduleDelayDays), 0, 3650);
    const severity = sanitizeText(fsStr(crisisFields.severity), 30);
    const crisisDate = sanitizeText(fsStr(crisisFields.crisisDate), 30);

    if (!projectName || !crisisTitle || !crisisDescription) {
      res.status(400).json({
        error: 'Stored project name, crisis title, and crisis description are required.',
        code: 'MISSING_FIELDS',
      });
      return;
    }

    const outputLangInstruction =
      language === 'ar'
        ? 'Write ALL human-readable fields (title, summary, assumptions, risks, tradeOffs, action, owner, timeframe, categoryLabel, rationale) in clear, formal, executive Arabic.'
        : 'Write ALL human-readable fields in clear, executive English.';

    const prompt = `
Analyze the following project crisis and generate exactly THREE distinct recovery scenarios in strict order:
1. "conservative" (preserves core deliverables and strict budget ceiling, absorbs timeline extensions or phases non-critical scope)
2. "balanced" (rebalances scope, supplier contracts, and milestone sequencing to protect core KPIs within realistic schedule adjustment)
3. "emergency" (fast-track stabilization protocol prioritizing critical life-safety/essential milestones, immediate cashflow protection, and rapid scope consolidation)

Project Context:
- Name: ${projectName}
- Sector: ${projectSector}
- Original Budget: ${originalBudget} ${currency}
- Current Progress: ${progress}%
- Timeline: ${startDate} to ${endDate}
- Activities: ${JSON.stringify(activities)}

Crisis Assessment:
- Title: ${crisisTitle}
- Crisis Type: ${crisisType}
- Severity: ${severity}
- Crisis Date: ${crisisDate}
- Estimated Financial Impact / Shortfall: ${costImpact} ${currency}
- Estimated Schedule Delay: ${scheduleDelayDays} days
- Description: ${crisisDescription}

Budget Constraints:
- Recommended category budget adjustments MUST include these 5 exact categoryKey values: "personnel", "procurement", "logistics", "subcontractors", "contingency".
- The sum of recommendedSharePct across the 5 categories in each scenario MUST equal 100.
- recommendedAvailableCeilingRatio must be between 0.55 and 1.15 representing the realistic available budget ceiling relative to the original budget (${originalBudget} ${currency}) after accounting for the crisis impact.
- Keep each text array concise (2-4 bullet items per array, 3-4 recommended actions per scenario).

${outputLangInstruction}
`;

    try {
      const { response, modelName } = await generateWithModelFallback(
        ai,
        '/api/recovery/analyze',
        (modelId) =>
          ai.models.generateContent({
            model: modelId,
            contents: prompt,
            config: {
              systemInstruction:
                'You are SIYAJ AI, an expert senior program director and financial crisis recovery strategist for public infrastructure, humanitarian, and enterprise capital projects. Always provide concrete, arithmetic-consistent, realistic operational recommendations grounded strictly in the provided project and crisis inputs.',
              ...(supportsThinkingLevel(modelId)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  scenarios: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        type: {
                          type: Type.STRING,
                          enum: ['conservative', 'balanced', 'emergency'],
                        },
                        title: { type: Type.STRING },
                        summary: { type: Type.STRING },
                        assumptions: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        risks: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        tradeOffs: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        timelineExtensionDays: { type: Type.INTEGER },
                        recommendedAvailableCeilingRatio: { type: Type.NUMBER },
                        recommendedActions: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              action: { type: Type.STRING },
                              owner: { type: Type.STRING },
                              timeframe: { type: Type.STRING },
                              priority: {
                                type: Type.STRING,
                                enum: ['high', 'medium', 'low'],
                              },
                            },
                            required: ['action', 'owner', 'timeframe', 'priority'],
                          },
                        },
                        budgetAdjustments: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              categoryKey: {
                                type: Type.STRING,
                                enum: ['personnel', 'procurement', 'logistics', 'subcontractors', 'contingency'],
                              },
                              categoryLabel: { type: Type.STRING },
                              recommendedSharePct: { type: Type.NUMBER },
                              rationale: { type: Type.STRING },
                            },
                            required: ['categoryKey', 'categoryLabel', 'recommendedSharePct', 'rationale'],
                          },
                        },
                      },
                      required: [
                        'type',
                        'title',
                        'summary',
                        'assumptions',
                        'risks',
                        'tradeOffs',
                        'timelineExtensionDays',
                        'recommendedAvailableCeilingRatio',
                        'recommendedActions',
                        'budgetAdjustments',
                      ],
                    },
                  },
                },
                required: ['scenarios'],
              },
            },
          })
      );

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Gemini returned an empty response.',
          code: 'EMPTY_RESPONSE',
          aiAvailable: true,
        });
        return;
      }

      let parsed: unknown;
      try {
        parsed = parseJsonSafely(rawText);
      } catch {
        res.status(502).json({
          error: 'Gemini response could not be parsed as valid JSON.',
          code: 'INVALID_AI_JSON',
          aiAvailable: true,
        });
        return;
      }

      const scenarios = normalizeScenariosPayload(parsed);
      if (!scenarios) {
        res.status(502).json({
          error: 'Gemini response did not include valid recovery scenarios.',
          code: 'INVALID_AI_SCHEMA',
          aiAvailable: true,
        });
        return;
      }

      res.json({
        source: 'gemini_ai',
        modelName,
        generatedAt: new Date().toISOString(),
        scenarios,
      });
    } catch (err: unknown) {
      const { status, message } = extractReadableApiError(err);
      res.status(status >= 400 && status < 600 ? status : 502).json({
        error: `Gemini API request failed: ${message}`,
        code: status === 503 || status === 429 ? 'GEMINI_OVERLOADED' : 'GEMINI_UPSTREAM_ERROR',
        aiAvailable: false,
      });
    }
  });

  // Server-side formal donor/board justification letter polishing endpoint
  app.post(
    '/api/reports/polish-letter',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, 'run_ai'),
    async (req: AuthenticatedRequest, res) => {
    const ai = deps.getAiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
        code: 'AI_UNAVAILABLE',
        aiAvailable: false,
      });
      return;
    }

    const orgId = req.orgContext?.organizationId || '';
    const idToken = req.firebaseIdToken || '';
    const body = req.body ?? {};
    const language = body.language === 'ar' ? 'ar' : 'en';
    const recipient = sanitizeText(body.recipient, 200);
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
    const crisisId = typeof body.crisisId === 'string' ? body.crisisId.trim() : '';
    const scenarioSummary = sanitizeText(body.scenarioSummary, 1500);
    const budgetSummary = sanitizeText(body.budgetSummary, 1000);

    if (!recipient || !VALID_ID_REGEX.test(projectId)) {
      res.status(400).json({
        error: 'Recipient and valid projectId are required.',
        code: 'INVALID_INPUT',
      });
      return;
    }

    if (crisisId && !VALID_ID_REGEX.test(crisisId)) {
      res.status(400).json({
        error: 'Invalid crisisId format.',
        code: 'INVALID_INPUT',
      });
      return;
    }

    let projFields: Record<string, FirestoreRestValue>;
    let crisisFields: Record<string, FirestoreRestValue> | null = null;

    try {
      const [projRes, crisisRes] = await Promise.all([
        deps.fetchFirestoreDoc(
          `organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}`,
          idToken
        ),
        crisisId
          ? deps.fetchFirestoreDoc(
              `organizations/${encodeURIComponent(orgId)}/crises/${encodeURIComponent(crisisId)}`,
              idToken
            )
          : Promise.resolve(null),
      ]);

      if (projRes.status === 429 || crisisRes?.status === 429) {
        res.status(503).json({
          error: 'Daily Firestore Spark quota temporarily exceeded.',
          code: 'FIRESTORE_QUOTA_EXCEEDED',
        });
        return;
      }

      if (projRes.status !== 200 || !projRes.data?.fields) {
        res.status(403).json({
          error: 'Forbidden: project does not belong to this organization or is inaccessible.',
          code: 'PROJECT_NOT_IN_ORG',
        });
        return;
      }

      projFields = projRes.data.fields;
      if (fsStr(projFields.id) !== projectId || fsStr(projFields.organizationId) !== orgId) {
        res.status(403).json({
          error: 'Forbidden: project does not belong to the verified organization.',
          code: 'CROSS_TENANT_MISMATCH',
        });
        return;
      }

      if (crisisId) {
        if (!crisisRes || crisisRes.status !== 200 || !crisisRes.data?.fields) {
          res.status(403).json({
            error: 'Forbidden: crisis does not belong to this organization or is inaccessible.',
            code: 'CRISIS_NOT_IN_ORG',
          });
          return;
        }
        crisisFields = crisisRes.data.fields;
        if (
          fsStr(crisisFields.id) !== crisisId ||
          fsStr(crisisFields.organizationId) !== orgId ||
          fsStr(crisisFields.projectId) !== projectId
        ) {
          res.status(403).json({
            error: 'Forbidden: crisis does not match the verified organization and project.',
            code: 'CROSS_TENANT_MISMATCH',
          });
          return;
        }
      }
    } catch {
      res.status(503).json({
        error: 'Unable to verify project and crisis ownership right now.',
        code: 'OWNERSHIP_CHECK_UNAVAILABLE',
      });
      return;
    }

    const organizationName = req.orgContext?.name || sanitizeText(body.organizationName, 200);
    const directorName = req.orgContext?.directorName || sanitizeText(body.directorName, 120);
    const directorTitle = req.orgContext?.directorTitle || sanitizeText(body.directorTitle, 120);

    const projectSummary = `${sanitizeText(fsStr(projFields.name), 200)} (${sanitizeText(
      fsStr(projFields.sector),
      80
    )}), Original Budget: ${sanitizeNumber(fsNum(projFields.originalBudget), 0)} ${sanitizeText(
      fsStr(projFields.currency),
      10
    )}, Progress: ${sanitizeNumber(fsNum(projFields.progress), 0, 100)}%`;

    const crisisSummary = crisisFields
      ? `${sanitizeText(fsStr(crisisFields.title), 200)} (${sanitizeText(
          fsStr(crisisFields.crisisType),
          60
        )}), Cost Impact: ${sanitizeNumber(fsNum(crisisFields.costImpact), 0)}, Delay: ${sanitizeNumber(
          fsNum(crisisFields.scheduleDelayDays),
          0,
          3650
        )} days. ${sanitizeText(fsStr(crisisFields.description), 1000)}`
      : 'Routine preventive realignment.';

    const minWords = sanitizeNumber(body.minWords, 80, 2000) || 180;
    const maxWords = Math.max(minWords + 40, sanitizeNumber(body.maxWords, 140, 4000) || 480);
    const donorProfileName = sanitizeText(body.donorProfileName, 160);
    const donorAdminCapPct =
      body.donorAdminCapPct === null || body.donorAdminCapPct === undefined
        ? null
        : sanitizeNumber(body.donorAdminCapPct, 0, 100);
    const donorTemplateNote = sanitizeText(body.donorTemplateNote, 1000);

    const sectionHeadings = MANDATORY_LETTER_SECTIONS.map((s) =>
      language === 'ar' ? s.headingAr : s.headingEn
    ).join('\n- ');

    const langDirective =
      language === 'ar'
        ? 'Write a formal, diplomatic, executive board/donor justification letter in eloquent formal Arabic (العربية الفصحى المؤسسية).'
        : 'Write a formal, executive donor/board justification letter in polished institutional English.';

    try {
      const { response, modelName } = await generateWithModelFallback(
        ai,
        '/api/reports/polish-letter',
        (modelId) =>
          ai.models.generateContent({
            model: modelId,
            contents: `${langDirective}

MANDATORY STRUCTURE — Include ALL 9 numbered section headings verbatim in exact order:
- ${sectionHeadings}

STRICT RULES:
1. Target word count MUST be strictly between ${minWords} and ${maxWords} words.
2. Reference ONLY the exact numbers provided below. NEVER invent unstated monetary figures, percentages, dates, or commitments.
3. Address formal salutation to ${recipient} and sign off as ${directorName} (${directorTitle}, ${organizationName}).
${donorProfileName ? `4. Align with donor profile "${donorProfileName}"${donorAdminCapPct !== null ? ` (configured admin share cap: ${donorAdminCapPct}%)` : ''}.` : ''}
${donorTemplateNote ? `5. Respect donor template guidance: ${donorTemplateNote}` : ''}

Data Provided:
- Project: ${projectSummary}
- Crisis Impact: ${crisisSummary}
- Adopted Recovery Strategy: ${scenarioSummary}
- Budget Allocation & Ceiling Verification: ${budgetSummary}
`,
            config: {
              systemInstruction:
                'You are an institutional governance and donor relations writer. Output clean plain-text formal letter paragraphs with no markdown syntax (no ** or #). Include all 9 required numbered section headings verbatim. Stick strictly to the numbers provided and never fabricate figures or commitments.',
              ...(supportsThinkingLevel(modelId)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
            },
          })
      );

      const letterText = (response.text ?? '').trim();
      if (!letterText) {
        res.status(502).json({ error: 'Gemini returned an empty letter.', code: 'EMPTY_RESPONSE' });
        return;
      }

      const clientAllowed = Array.isArray(body.allowedSourceNumbers)
        ? body.allowedSourceNumbers.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      const derivedAllowed = [
        ...clientAllowed,
        ...extractNumericTokens(projectSummary),
        ...extractNumericTokens(crisisSummary),
        ...extractNumericTokens(scenarioSummary),
        ...extractNumericTokens(budgetSummary),
        ...(donorAdminCapPct !== null ? [String(donorAdminCapPct)] : []),
      ];

      const validation = validateJustificationLetter({
        text: letterText,
        language,
        minWords,
        maxWords,
        allowedSourceNumbers: Array.from(new Set(derivedAllowed)),
      });

      res.json({
        source: 'gemini_ai',
        modelName,
        letterText,
        validation,
      });
    } catch (err: unknown) {
      const { status, message } = extractReadableApiError(err);
      res.status(status >= 400 && status < 600 ? status : 502).json({
        error: `Gemini API request failed: ${message}`,
        code: status === 503 || status === 429 ? 'GEMINI_OVERLOADED' : 'GEMINI_UPSTREAM_ERROR',
      });
    }
  });

  // ============================================================================
  // Read-Only SIYAJ AI Advisory Assistant (Guidance, Math Explanation & Advice ONLY)
  // Never executes edits, deletions, approvals, or financial mutations.
  // ============================================================================
  app.post(
    '/api/assistant/advise',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, 'run_ai', true),
    async (req: AuthenticatedRequest, res) => {
      const ai = deps.getAiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Gemini API key is not configured on the server.',
          errorAr: 'مفتاح Gemini AI غير مضبوط على الخادم. تعذّر تشغيل المساعد الاستشاري.',
          code: 'AI_UNAVAILABLE',
          aiAvailable: false,
        });
        return;
      }

      const orgId = req.orgContext?.organizationId || '';
      const idToken = req.firebaseIdToken || '';
      const body = req.body ?? {};
      const language = body.language === 'ar' ? 'ar' : 'en';
      const question = sanitizeText(body.question, 1200);
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
      const crisisId = typeof body.crisisId === 'string' ? body.crisisId.trim() : '';

      if (!question || !VALID_ID_REGEX.test(projectId)) {
        res.status(400).json({
          error: 'A valid projectId and advisory question are required.',
          errorAr: 'معرّف المشروع وسؤال الاستشارة مطلوبان.',
          code: 'INVALID_INPUT',
        });
        return;
      }

      if (crisisId && !VALID_ID_REGEX.test(crisisId)) {
        res.status(400).json({
          error: 'Invalid crisisId format.',
          errorAr: 'صيغة معرّف الأزمة غير صالحة.',
          code: 'INVALID_INPUT',
        });
        return;
      }

      let projFields: Record<string, FirestoreRestValue>;
      let crisisFields: Record<string, FirestoreRestValue> | null = null;

      try {
        const [projRes, crisisRes] = await Promise.all([
          deps.fetchFirestoreDoc(
            `organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}`,
            idToken
          ),
          crisisId
            ? deps.fetchFirestoreDoc(
                `organizations/${encodeURIComponent(orgId)}/crises/${encodeURIComponent(crisisId)}`,
                idToken
              )
            : Promise.resolve(null),
        ]);

        if (projRes.status === 429 || crisisRes?.status === 429) {
          res.status(503).json({
            error: 'Daily Firestore Spark quota temporarily exceeded.',
            code: 'FIRESTORE_QUOTA_EXCEEDED',
          });
          return;
        }

        if (projRes.status !== 200 || !projRes.data?.fields) {
          res.status(403).json({
            error: 'Forbidden: project does not belong to this organization or is inaccessible.',
            code: 'PROJECT_NOT_IN_ORG',
          });
          return;
        }

        projFields = projRes.data.fields;
        if (fsStr(projFields.id) !== projectId || fsStr(projFields.organizationId) !== orgId) {
          res.status(403).json({
            error: 'Forbidden: project does not belong to the verified organization.',
            code: 'CROSS_TENANT_MISMATCH',
          });
          return;
        }

        if (crisisId) {
          if (!crisisRes || crisisRes.status !== 200 || !crisisRes.data?.fields) {
            res.status(403).json({
              error: 'Forbidden: crisis does not belong to this organization or is inaccessible.',
              code: 'CRISIS_NOT_IN_ORG',
            });
            return;
          }
          crisisFields = crisisRes.data.fields;
          if (
            fsStr(crisisFields.id) !== crisisId ||
            fsStr(crisisFields.organizationId) !== orgId ||
            fsStr(crisisFields.projectId) !== projectId
          ) {
            res.status(403).json({
              error: 'Forbidden: crisis does not match the verified organization and project.',
              code: 'CROSS_TENANT_MISMATCH',
            });
            return;
          }
        }
      } catch {
        res.status(503).json({
          error: 'Unable to verify project ownership right now.',
          code: 'OWNERSHIP_CHECK_UNAVAILABLE',
        });
        return;
      }

      const projectName = sanitizeText(fsStr(projFields.name), 200);
      const currency = sanitizeText(fsStr(projFields.currency), 10) || 'USD';
      const originalBudget = sanitizeNumber(fsNum(projFields.originalBudget), 0);
      const progress = sanitizeNumber(fsNum(projFields.progress), 0, 100);
      const activities = fsActivitiesArray(projFields.activities);

      const shockContext =
        body.shockSummary && typeof body.shockSummary === 'object'
          ? {
              inflationPct: sanitizeNumber(body.shockSummary.inflationPct, 0, 100),
              delayDays: sanitizeNumber(body.shockSummary.delayDays, 0, 3650),
              revisedTotal: sanitizeNumber(body.shockSummary.revisedTotal, 0),
              availableCeiling: sanitizeNumber(body.shockSummary.availableCeiling, 0),
              uncoveredDeficit: sanitizeNumber(body.shockSummary.uncoveredDeficit, 0),
              balanceStatus: sanitizeText(body.shockSummary.balanceStatus, 40),
            }
          : null;

      const langDirective =
        language === 'ar'
          ? 'Respond strictly in clear, professional institutional Arabic.'
          : 'Respond strictly in clear, professional institutional English.';

      try {
        const { response, modelName } = await generateWithModelFallback(
          ai,
          '/api/assistant/advise',
          (modelId) =>
            ai.models.generateContent({
              model: modelId,
              contents: `
You are SIYAJ AI Read-Only Advisory Assistant.
CRITICAL SAFETY CONSTRAINT: You have ZERO ability to modify records, approve budgets, change permissions, delete items, or apply scenarios. You ONLY explain verified figures, answer user questions, point out missing/uncertain data, and suggest steps for human review and confirmation.

Verified Firestore Context:
- Organization: ${req.orgContext?.name || orgId}
- Project: ${projectName} (Budget: ${originalBudget} ${currency}, Progress: ${progress}%, Activities: ${activities.length})
- Activities Detail: ${JSON.stringify(activities)}
${
  crisisFields
    ? `- Crisis: ${sanitizeText(fsStr(crisisFields.title), 200)}, Type: ${sanitizeText(
        fsStr(crisisFields.crisisType),
        60
      )}, Cost Impact: ${sanitizeNumber(fsNum(crisisFields.costImpact), 0)} ${currency}, Delay: ${sanitizeNumber(
        fsNum(crisisFields.scheduleDelayDays),
        0,
        3650
      )} days`
    : '- Crisis: None linked in this query.'
}
${shockContext ? `- Active Shock Engine Snapshot: ${JSON.stringify(shockContext)}` : ''}

User Question:
${question}

${langDirective}
`,
              config: {
                systemInstruction:
                  'You are a strict read-only financial resilience advisor. Never claim to have edited, saved, deleted, or approved any record. Never invent unprovided figures.',
                ...(supportsThinkingLevel(modelId)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    answer: { type: Type.STRING },
                    explanations: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    recommendations: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    missingDataWarnings: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ['answer', 'explanations', 'recommendations', 'missingDataWarnings'],
                },
              },
            })
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          res.status(502).json({
            error: 'Gemini returned an empty advisory response.',
            code: 'EMPTY_RESPONSE',
          });
          return;
        }

        const parsed = parseJsonSafely(rawText) as {
          answer?: unknown;
          explanations?: unknown;
          recommendations?: unknown;
          missingDataWarnings?: unknown;
        };

        const answer = sanitizeText(parsed?.answer, 2500);
        if (!answer) {
          res.status(502).json({
            error: 'Gemini advisory response missing answer content.',
            code: 'INVALID_AI_SCHEMA',
          });
          return;
        }

        res.json({
          source: 'gemini_ai',
          readOnly: true,
          requiresHumanConfirmation: true,
          modelName,
          generatedAt: new Date().toISOString(),
          answer,
          explanations: Array.isArray(parsed?.explanations)
            ? parsed.explanations.map((x) => sanitizeText(x, 400)).filter(Boolean).slice(0, 6)
            : [],
          recommendations: Array.isArray(parsed?.recommendations)
            ? parsed.recommendations.map((x) => sanitizeText(x, 400)).filter(Boolean).slice(0, 6)
            : [],
          missingDataWarnings: Array.isArray(parsed?.missingDataWarnings)
            ? parsed.missingDataWarnings.map((x) => sanitizeText(x, 400)).filter(Boolean).slice(0, 6)
            : [],
        });
      } catch (err: unknown) {
        const { status, message } = extractReadableApiError(err);
        res.status(status >= 400 && status < 600 ? status : 502).json({
          error: `Gemini API request failed: ${message}`,
          code: status === 503 || status === 429 ? 'GEMINI_OVERLOADED' : 'GEMINI_UPSTREAM_ERROR',
          aiAvailable: false,
        });
      }
    }
  );

  // ============================================================================
  // Workshop 03 Practical Prototype Lab: Bounded End-to-End Risk Analysis Route
  // Strictly advisory & tenant-isolated; never mutates Firestore project state.
  // ============================================================================
  app.post(
    '/api/prototype-lab/analyze',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, 'run_ai', true),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const body = req.body ?? {};
      const language = body.language === 'en' ? 'en' : 'ar';

      const validation = validatePrototypeInputs(body.inputs ?? {});
      if (!validation.valid || !validation.sanitized) {
        res.status(400).json({
          code: 'INVALID_PROTOTYPE_INPUT',
          error:
            validation.issues[0]?.messageEn ||
            'Invalid prototype project inputs. Check required fields and numeric constraints.',
          errorAr:
            validation.issues[0]?.messageAr ||
            'مدخلات المشروع التجريبي غير صالحة. تحقق من الحقول المطلوبة والقيود الرقمية.',
          issues: validation.issues,
        });
        return;
      }

      const sanitizedInput = validation.sanitized;
      const rawDocId = typeof body.docId === 'string' ? body.docId.trim() : '';
      let docAnalysis: DocumentAnalysisResult | null = null;

      if (rawDocId) {
        if (!VALID_DOC_ID_REGEX.test(rawDocId)) {
          res.status(400).json({
            code: 'INVALID_DOC_ID',
            error: 'Invalid document ID format.',
            errorAr: 'صيغة معرّف الملف المرفق غير صالحة.',
          });
          return;
        }
        try {
          const authToken = req.firebaseIdToken || '';
          const found = await documentVault.getDocumentContent(orgId, rawDocId, authToken);
          if (!found) {
            res.status(404).json({
              code: 'DOCUMENT_NOT_FOUND',
              error: 'Referenced document was not found inside this organization.',
              errorAr: 'الملف المشار إليه غير موجود ضمن هذه المؤسسة.',
            });
            return;
          }
          docAnalysis = await documentVault.getAnalysis(orgId, rawDocId, authToken);
          if (!docAnalysis) {
            docAnalysis = await extractAndAnalyzeStoredDocument({
              meta: found.meta,
              buffer: found.buffer,
              ai: null,
            });
            await documentVault.saveAnalysis(orgId, docAnalysis, authToken);
          }
        } catch (err) {
          if (err instanceof DocumentValidationError) {
            res.status(err.status).json({
              code: err.code,
              error: err.message,
              errorAr: err.messageAr,
            });
            return;
          }
          res.status(500).json({
            code: 'DOCUMENT_EXTRACTION_FAILED',
            error: 'Failed to read or extract uploaded document data.',
            errorAr: 'تعذّرت قراءة أو استخراج بيانات الملف المرفوع.',
          });
          return;
        }
      }

      const ai = deps.getAiClient();
      if (!ai) {
        res.status(503).json({
          code: 'AI_UNAVAILABLE',
          error: 'Gemini API key is not configured on the server.',
          errorAr: 'مفتاح Gemini AI غير مضبوط على الخادم؛ تعذّر إكمال التحليل الذكي.',
          aiAvailable: false,
        });
        return;
      }

      const deterministic = computePrototypeDeterministicBaseline(sanitizedInput, docAnalysis);
      const { systemInstruction, prompt } = buildPrototypeAiPromptPayload({
        input: sanitizedInput,
        deterministic,
        language,
        docAnalysis,
      });

      try {
        const { response, modelName } = await generateWithModelFallback(
          ai,
          '/api/prototype-lab/analyze',
          (modelId) =>
            ai.models.generateContent({
              model: modelId,
              contents: prompt,
              config: {
                systemInstruction,
                ...(supportsThinkingLevel(modelId)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    projectSummary: { type: Type.STRING },
                    financialIndicators: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          valueText: { type: Type.STRING },
                          basis: {
                            type: Type.STRING,
                            enum: ['actual_input', 'extracted_file', 'computed_gap', 'estimated'],
                          },
                        },
                        required: ['label', 'valueText', 'basis'],
                      },
                    },
                    performanceIndicators: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          label: { type: Type.STRING },
                          valueText: { type: Type.STRING },
                          statusNote: { type: Type.STRING },
                        },
                        required: ['label', 'valueText', 'statusNote'],
                      },
                    },
                    risks: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          severity: {
                            type: Type.STRING,
                            enum: ['low', 'medium', 'high', 'critical'],
                          },
                          cause: { type: Type.STRING },
                          impact: { type: Type.STRING },
                        },
                        required: ['title', 'severity', 'cause', 'impact'],
                      },
                    },
                    recommendations: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          action: { type: Type.STRING },
                          priority: {
                            type: Type.STRING,
                            enum: ['high', 'medium', 'low'],
                          },
                          rationale: { type: Type.STRING },
                        },
                        required: ['action', 'priority', 'rationale'],
                      },
                    },
                    missingOrReviewData: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    discrepancies: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    insufficiencyAlert: { type: Type.STRING },
                    estimationNotice: { type: Type.STRING },
                  },
                  required: [
                    'projectSummary',
                    'financialIndicators',
                    'performanceIndicators',
                    'risks',
                    'recommendations',
                    'missingOrReviewData',
                    'discrepancies',
                    'estimationNotice',
                  ],
                },
              },
            })
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          res.status(502).json({
            code: 'EMPTY_RESPONSE',
            error: 'Gemini returned an empty prototype analysis response.',
            errorAr: 'أعاد نموذج الذكاء الاصطناعي استجابة فارغة.',
          });
          return;
        }

        let parsed: unknown;
        try {
          parsed = parseJsonSafely(rawText);
        } catch {
          res.status(502).json({
            code: 'INVALID_AI_JSON',
            error: 'Gemini response could not be parsed as valid JSON.',
            errorAr: 'تعذّر تحليل مخرجات الذكاء الاصطناعي بصيغة JSON صالحة.',
          });
          return;
        }

        const report = normalizePrototypeAiReport({
          rawParsed: parsed,
          input: sanitizedInput,
          deterministic,
          modelName,
          language,
          docAnalysis,
        });

        if (!report) {
          res.status(502).json({
            code: 'INVALID_AI_SCHEMA',
            error: 'Gemini response did not match the required Prototype Lab report structure.',
            errorAr: 'مخرجات الذكاء الاصطناعي لم تطابق البنية المطلوبة لتقرير المختبر.',
          });
          return;
        }

        res.json({ report });
      } catch (err: unknown) {
        const { status, message } = extractReadableApiError(err);
        res.status(status >= 400 && status < 600 ? status : 502).json({
          code: status === 503 || status === 429 ? 'GEMINI_OVERLOADED' : 'GEMINI_UPSTREAM_ERROR',
          error: `Gemini API request failed: ${message}`,
          errorAr: `تعذّر إتمام تحليل الذكاء الاصطناعي عبر الخادم: ${message}`,
          aiAvailable: false,
        });
      }
    }
  );

  // ============================================================================
  // Crisis & Shock Simulator Live AI Advisor (Strictly Server-Computed & Grounded)
  // ============================================================================
  app.post(
    '/api/shock-simulator/analyze',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, 'run_ai', true),
    async (req: Request, res: Response) => {
      const body = req.body as {
        project?: Project;
        budgetPlan?: BudgetRecoveryPlan | null;
        crisis?: CrisisAssessment | null;
        inputs?: CrisisShockInputs;
        language?: 'en' | 'ar';
      };

      if (!body || !body.project || !body.inputs) {
        res.status(400).json({
          code: 'INVALID_INPUT',
          error: 'Missing required project or shock simulation inputs.',
          errorAr: 'بيانات المشروع أو معاملات الصدمة غير مكتملة.',
        });
        return;
      }

      const language: 'en' | 'ar' = body.language === 'ar' ? 'ar' : 'en';

      let simulation;
      try {
        simulation = runCrisisShockSimulation(body.project, body.budgetPlan, body.inputs);
      } catch (err) {
        res.status(400).json({
          code: 'INVALID_SHOCK_PARAMETERS',
          error: err instanceof Error ? err.message : 'Invalid shock simulation parameters.',
          errorAr: 'معاملات محاكاة الصدمة خارج النطاق الصالح.',
        });
        return;
      }

      const ai = deps.getAiClient();
      if (!ai) {
        res.status(503).json({
          code: 'AI_UNAVAILABLE',
          error: 'Gemini API key is not configured on the server.',
          errorAr: 'مفتاح Gemini AI غير مضبوط على الخادم؛ تعذّر تشغيل المستشار الذكي.',
          aiAvailable: false,
        });
        return;
      }

      const prompt = buildCrisisShockAiPrompt(simulation, body.crisis, language);

      try {
        const { response, modelName } = await generateWithModelFallback(
          ai,
          '/api/shock-simulator/analyze',
          (modelId) =>
            ai.models.generateContent({
              model: modelId,
              contents: prompt,
              config: {
                ...(supportsThinkingLevel(modelId)
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    executiveSummary: { type: Type.STRING },
                    crisisCauses: { type: Type.ARRAY, items: { type: Type.STRING } },
                    financialAndOperationalImpact: { type: Type.STRING },
                    scenarioComparisonInsights: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          scenarioId: {
                            type: Type.STRING,
                            enum: ['impact_protection', 'balanced_adjustment', 'local_alternatives'],
                          },
                          assessment: { type: Type.STRING },
                        },
                        required: ['scenarioId', 'assessment'],
                      },
                    },
                    recommendedScenarioId: {
                      type: Type.STRING,
                      enum: ['impact_protection', 'balanced_adjustment', 'local_alternatives'],
                    },
                    recommendedScenarioRationale: { type: Type.STRING },
                    prioritizedActionPlan: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          phase: { type: Type.STRING },
                          action: { type: Type.STRING },
                          suggestedOwner: { type: Type.STRING },
                          priority: { type: Type.STRING, enum: ['critical', 'high', 'medium'] },
                        },
                        required: ['phase', 'action', 'suggestedOwner', 'priority'],
                      },
                    },
                    risksAndWarnings: { type: Type.ARRAY, items: { type: Type.STRING } },
                    earlyWarningSignals: { type: Type.ARRAY, items: { type: Type.STRING } },
                    governanceAndMissingDataNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
                    advisoryDisclaimer: { type: Type.STRING },
                  },
                  required: [
                    'executiveSummary',
                    'crisisCauses',
                    'financialAndOperationalImpact',
                    'scenarioComparisonInsights',
                    'recommendedScenarioId',
                    'recommendedScenarioRationale',
                    'prioritizedActionPlan',
                    'risksAndWarnings',
                    'earlyWarningSignals',
                    'governanceAndMissingDataNotes',
                    'advisoryDisclaimer',
                  ],
                },
              },
            })
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          res.status(502).json({
            code: 'EMPTY_RESPONSE',
            error: 'Gemini returned an empty crisis advisory response.',
            errorAr: 'أعاد نموذج الذكاء الاصطناعي استجابة فارغة لمختبر الصدمات.',
          });
          return;
        }

        let parsed: Record<string, unknown>;
        try {
          parsed = parseJsonSafely(rawText) as Record<string, unknown>;
        } catch {
          res.status(502).json({
            code: 'INVALID_AI_JSON',
            error: 'Gemini response could not be parsed as valid JSON.',
            errorAr: 'تعذّر تحليل استجابة الذكاء الاصطناعي بصيغة JSON صالحة.',
          });
          return;
        }

        const report = normalizeCrisisShockAiReport(parsed, simulation, modelName, language);
        res.json({ report, simulation });
      } catch (err: unknown) {
        const { status, message } = extractReadableApiError(err);
        res.status(status >= 400 && status < 600 ? status : 502).json({
          code: status === 503 || status === 429 ? 'GEMINI_OVERLOADED' : 'GEMINI_UPSTREAM_ERROR',
          error: `Gemini API request failed: ${message}`,
          errorAr: `تعذّر إتمام استشارة الذكاء الاصطناعي: ${message}`,
          aiAvailable: false,
        });
      }
    }
  );

  // ============================================================================
  // Organization & Project Document Vault (Tenant-Isolated, Validated Uploads)
  // ============================================================================
  app.get(
    '/api/documents',
    requireOrgAiPermission(
      ['owner', 'project_manager', 'financial_analyst', 'reviewer', 'viewer'],
      deps,
      null,
      false
    ),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const rawProjectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      if (rawProjectId && !VALID_DOC_ID_REGEX.test(rawProjectId)) {
        res.status(400).json({
          code: 'INVALID_PROJECT_ID',
          error: 'Invalid projectId parameter.',
          errorAr: 'معرّف المشروع غير صالح.',
        });
        return;
      }
      try {
        const documents = await documentVault.listDocuments(
          orgId,
          rawProjectId || undefined,
          req.firebaseIdToken || ''
        );
        res.json({
          organizationId: orgId,
          documents,
        });
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          res.status(err.status).json({
            code: err.code,
            error: err.message,
            errorAr: err.messageAr,
          });
          return;
        }
        res.status(500).json({
          code: 'DOCUMENT_LIST_FAILED',
          error: 'Unable to list organization documents.',
          errorAr: 'تعذّر تحميل قائمة مستندات المؤسسة.',
        });
      }
    }
  );

  app.post(
    '/api/documents',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, null, false),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const idToken = req.firebaseIdToken || '';
      const body = req.body ?? {};
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';

      if (projectId) {
        if (!VALID_DOC_ID_REGEX.test(projectId)) {
          res.status(400).json({
            code: 'INVALID_PROJECT_ID',
            error: 'Invalid projectId.',
            errorAr: 'معرّف المشروع غير صالح.',
          });
          return;
        }
        try {
          const projRes = await deps.fetchFirestoreDoc(
            `organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}`,
            idToken
          );
          if (
            projRes.status !== 200 ||
            !projRes.data?.fields ||
            fsStr(projRes.data.fields.organizationId) !== orgId
          ) {
            res.status(403).json({
              code: 'PROJECT_NOT_IN_ORG',
              error: 'Forbidden: project does not belong to this organization.',
              errorAr: 'غير مصرح: المشروع لا ينتمي إلى هذه المؤسسة.',
            });
            return;
          }
        } catch {
          res.status(503).json({
            code: 'OWNERSHIP_CHECK_UNAVAILABLE',
            error: 'Unable to verify project ownership.',
            errorAr: 'تعذّر التحقق من ملكية المشروع حالياً.',
          });
          return;
        }
      }

      try {
        const saveInput = {
          organizationId: orgId,
          projectId: projectId || undefined,
          fileName: typeof body.fileName === 'string' ? body.fileName : '',
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : '',
          contentBase64: typeof body.contentBase64 === 'string' ? body.contentBase64 : '',
          uploadedByUid: req.firebaseUser?.uid || '',
          uploadedByEmail: req.firebaseUser?.email || '',
          category: body.category,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
        };

        // Pre-validate binary signatures & OpenXML container BEFORE writing any chunks to Firestore
        const preValidated = validateAndDecodeDocument(saveInput);
        if (preValidated.extension === '.docx' || preValidated.extension === '.xlsx') {
          await validateOpenXmlContainer(preValidated.buffer, preValidated.extension);
        }

        const meta = await documentVault.saveDocument(saveInput, idToken);

        res.status(201).json({ document: meta });
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          res.status(err.status).json({
            code: err.code,
            error: err.message,
            errorAr: err.messageAr,
          });
          return;
        }
        res.status(500).json({
          code: 'DOCUMENT_SAVE_FAILED',
          error: 'Failed to store uploaded document.',
          errorAr: 'فشل حفظ المستند المرفوع.',
        });
      }
    }
  );

  app.get(
    '/api/documents/:docId/download',
    requireOrgAiPermission(
      ['owner', 'project_manager', 'financial_analyst', 'reviewer', 'viewer'],
      deps,
      null,
      false
    ),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const docId = typeof req.params.docId === 'string' ? req.params.docId.trim() : '';
      if (!VALID_DOC_ID_REGEX.test(docId)) {
        res.status(400).json({
          code: 'INVALID_DOC_ID',
          error: 'Invalid document ID.',
          errorAr: 'معرّف المستند غير صالح.',
        });
        return;
      }

      try {
        const found = await documentVault.getDocumentContent(
          orgId,
          docId,
          req.firebaseIdToken || ''
        );
        if (!found) {
          res.status(404).json({
            code: 'DOCUMENT_NOT_FOUND',
            error: 'Document not found inside this organization.',
            errorAr: 'المستند غير موجود ضمن هذه المؤسسة.',
          });
          return;
        }

        const safeAsciiName = found.meta.originalName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        res.setHeader('Content-Type', found.meta.mimeType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(
            found.meta.originalName
          )}`
        );
        res.setHeader('Cache-Control', 'no-store');
        res.send(found.buffer);
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          res.status(err.status).json({ code: err.code, error: err.message, errorAr: err.messageAr });
          return;
        }
        res.status(500).json({
          code: 'DOCUMENT_DOWNLOAD_FAILED',
          error: 'Unable to download document.',
        });
      }
    }
  );

  app.delete(
    '/api/documents/:docId',
    requireOrgAiPermission(['owner', 'project_manager'], deps, null, false),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const docId = typeof req.params.docId === 'string' ? req.params.docId.trim() : '';
      if (!VALID_DOC_ID_REGEX.test(docId)) {
        res.status(400).json({
          code: 'INVALID_DOC_ID',
          error: 'Invalid document ID.',
          errorAr: 'معرّف المستند غير صالح.',
        });
        return;
      }

      try {
        const deleted = await documentVault.deleteDocument(orgId, docId, req.firebaseIdToken || '');
        if (!deleted) {
          res.status(404).json({
            code: 'DOCUMENT_NOT_FOUND',
            error: 'Document not found inside this organization.',
            errorAr: 'المستند غير موجود ضمن هذه المؤسسة.',
          });
          return;
        }
        res.json({ ok: true, deletedId: docId });
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          res.status(err.status).json({ code: err.code, error: err.message, errorAr: err.messageAr });
          return;
        }
        res.status(500).json({
          code: 'DOCUMENT_DELETE_FAILED',
          error: 'Unable to delete document.',
        });
      }
    }
  );

  app.post(
    '/api/documents/:docId/analyze',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, null, false),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const docId = typeof req.params.docId === 'string' ? req.params.docId.trim() : '';
      if (!VALID_DOC_ID_REGEX.test(docId)) {
        res.status(400).json({
          code: 'INVALID_DOC_ID',
          error: 'Invalid document ID.',
          errorAr: 'معرّف المستند غير صالح.',
        });
        return;
      }

      try {
        const authToken = req.firebaseIdToken || '';
        const found = await documentVault.getDocumentContent(orgId, docId, authToken);
        if (!found) {
          res.status(404).json({
            code: 'DOCUMENT_NOT_FOUND',
            error: 'Document not found inside this organization.',
            errorAr: 'المستند غير موجود ضمن هذه المؤسسة.',
          });
          return;
        }

        const ai = deps.getAiClient();
        const candidateModels = ai
          ? (await resolveCandidateModels(ai)).candidateModels
          : [...PREFERRED_FREE_TIER_MODELS];

        const analysis = await extractAndAnalyzeStoredDocument({
          meta: found.meta,
          buffer: found.buffer,
          ai,
          candidateModels,
        });

        await documentVault.saveAnalysis(orgId, analysis, authToken);
        res.json({ analysis });
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          res.status(err.status).json({
            code: err.code,
            error: err.message,
            errorAr: err.messageAr,
          });
          return;
        }
        res.status(500).json({
          code: 'DOCUMENT_ANALYSIS_FAILED',
          error: err instanceof Error ? err.message : 'Unable to analyze document.',
          errorAr: 'تعذّر تحليل المستند واستخراج البيانات.',
        });
      }
    }
  );

  app.get(
    '/api/documents/analyses',
    requireOrgAiPermission(
      ['owner', 'project_manager', 'financial_analyst', 'reviewer', 'viewer'],
      deps,
      null,
      false
    ),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const rawProjectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      if (rawProjectId && !VALID_DOC_ID_REGEX.test(rawProjectId)) {
        res.status(400).json({
          code: 'INVALID_PROJECT_ID',
          error: 'Invalid projectId parameter.',
          errorAr: 'معرّف المشروع غير صالح.',
        });
        return;
      }
      try {
        const analyses = await documentVault.listAnalyses(
          orgId,
          rawProjectId || undefined,
          req.firebaseIdToken || ''
        );
        res.json({ organizationId: orgId, analyses });
      } catch {
        res.status(500).json({
          code: 'ANALYSES_LIST_FAILED',
          error: 'Unable to load document analyses.',
          errorAr: 'تعذّر تحميل نتائج تحليل المستندات.',
        });
      }
    }
  );

  app.post(
    '/api/documents/approvals',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst'], deps, null, false),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const idToken = req.firebaseIdToken || '';
      const snapshot = req.body?.snapshot as DocumentApprovalSnapshot | undefined;
      if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        !VALID_DOC_ID_REGEX.test(String(snapshot.projectId || '')) ||
        !Array.isArray(snapshot.appliedItems)
      ) {
        res.status(400).json({
          code: 'INVALID_APPROVAL_SNAPSHOT',
          error: 'Valid approval snapshot payload is required.',
          errorAr: 'بيانات لقطة الاعتماد البشري غير صالحة.',
        });
        return;
      }

      try {
        const projRes = await deps.fetchFirestoreDoc(
          `organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(snapshot.projectId)}`,
          idToken
        );
        if (
          projRes.status !== 200 ||
          !projRes.data?.fields ||
          fsStr(projRes.data.fields.organizationId) !== orgId
        ) {
          res.status(403).json({
            code: 'PROJECT_NOT_IN_ORG',
            error: 'Forbidden: project does not belong to this organization.',
            errorAr: 'غير مصرح: المشروع لا ينتمي إلى هذه المؤسسة.',
          });
          return;
        }
      } catch {
        res.status(503).json({
          code: 'OWNERSHIP_CHECK_UNAVAILABLE',
          error: 'Unable to verify project ownership.',
          errorAr: 'تعذّر التحقق من ملكية المشروع حالياً.',
        });
        return;
      }

      const normalizedSnapshot: DocumentApprovalSnapshot = {
        ...snapshot,
        id: VALID_DOC_ID_REGEX.test(String(snapshot.id || ''))
          ? snapshot.id
          : `docapp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        organizationId: orgId,
        approvedByUid: req.firebaseUser?.uid || snapshot.approvedByUid,
        approvedByEmail: req.firebaseUser?.email || snapshot.approvedByEmail,
        approvedAt: new Date().toISOString(),
      };

      try {
        await documentVault.saveApprovalSnapshot(orgId, normalizedSnapshot, idToken);
        res.status(201).json({ snapshot: normalizedSnapshot });
      } catch {
        res.status(500).json({
          code: 'APPROVAL_SAVE_FAILED',
          error: 'Failed to store document approval snapshot.',
          errorAr: 'تعذّر حفظ سجل اعتماد المستندات.',
        });
      }
    }
  );

  app.get(
    '/api/documents/approvals',
    requireOrgAiPermission(
      ['owner', 'project_manager', 'financial_analyst', 'reviewer', 'viewer'],
      deps,
      null,
      false
    ),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const rawProjectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      if (rawProjectId && !VALID_DOC_ID_REGEX.test(rawProjectId)) {
        res.status(400).json({
          code: 'INVALID_PROJECT_ID',
          error: 'Invalid projectId parameter.',
          errorAr: 'معرّف المشروع غير صالح.',
        });
        return;
      }
      try {
        const approvals = await documentVault.listApprovalSnapshots(
          orgId,
          rawProjectId || undefined,
          req.firebaseIdToken || ''
        );
        res.json({ organizationId: orgId, approvals });
      } catch {
        res.status(500).json({
          code: 'APPROVALS_LIST_FAILED',
          error: 'Unable to load document approval snapshots.',
          errorAr: 'تعذّر تحميل سجل اعتمادات المستندات.',
        });
      }
    }
  );

  // ============================================================================
  // External Integrations: Trello & Asana OAuth 2.0, Field Mapping, Sync & Webhooks
  // ============================================================================

  function parseProviderParam(raw: unknown): IntegrationProvider | null {
    if (raw === 'trello' || raw === 'asana') return raw;
    return null;
  }

  function isEncryptionKeyReady(): boolean {
    if (customDeps?.encryptionKeyOverride !== undefined) {
      return Boolean(customDeps.encryptionKeyOverride);
    }
    return Boolean(parseEncryptionKey(process.env.SIYAJ_TOKEN_ENCRYPTION_KEY));
  }

  function pushOrgSyncLog(orgId: string, log: SyncRunLog): void {
    const list = orgSyncLogsStore.get(orgId) || [];
    list.unshift(log);
    if (list.length > 50) list.length = 50;
    orgSyncLogsStore.set(orgId, list);
  }

  function buildVaultAuth(req: AuthenticatedRequest) {
    return {
      idToken: req.firebaseIdToken,
      actorUid: req.firebaseUser?.uid,
    };
  }

  async function persistOrgSyncLog(
    orgId: string,
    log: SyncRunLog,
    auth: { idToken?: string; actorUid?: string }
  ): Promise<boolean> {
    const enrichedLog: SyncRunLog = {
      ...log,
      organizationId: orgId,
      syncRunId: log.syncRunId || log.id,
    };
    pushOrgSyncLog(orgId, enrichedLog);
    const writer = tokenVault.appendSyncLog
      ? (o: string, l: SyncRunLog, a: { idToken?: string; actorUid?: string }) =>
          tokenVault.appendSyncLog!(o, l, a)
      : (o: string, l: SyncRunLog, a: { idToken?: string; actorUid?: string }) =>
          integrationDataStore.appendSyncLog(o, l, a);
    try {
      await writer(orgId, enrichedLog, auth);
      return true;
    } catch {
      // Non-blocking fallback for offline/unit-test environments without Firestore REST
      return false;
    }
  }

  function upsertLinkedProjectBinding(
    existing: ExternalProjectBinding[] | undefined,
    binding: ExternalProjectBinding
  ): ExternalProjectBinding[] {
    const list = Array.isArray(existing) ? [...existing] : [];
    const idx = list.findIndex(
      (item) =>
        item.siyajProjectId === binding.siyajProjectId &&
        item.externalProjectId === binding.externalProjectId
    );
    if (idx >= 0) {
      list[idx] = binding;
    } else {
      list.unshift(binding);
    }
    return list.slice(0, 50);
  }

  // 1. Readiness & Connection Status (Read-only metadata; no secrets returned)
  app.get(
    '/api/integrations/status',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst', 'reviewer', 'viewer'], deps, null),
    async (req: AuthenticatedRequest, res) => {
      try {
        const orgId = req.orgContext?.organizationId || '';
        const readiness = await buildIntegrationsReadiness({
          organizationId: orgId,
          vault: tokenVault,
          encryptionKeyConfigured: isEncryptionKeyReady(),
          auth: buildVaultAuth(req),
        });
        res.json(readiness);
      } catch {
        res.status(500).json({
          code: 'INTEGRATION_STATUS_ERROR',
          error: 'Unable to read integration readiness status.',
          errorAr: 'تعذّر قراءة حالة جاهزية التكاملات الخارجية.',
        });
      }
    }
  );

  // 2. Unified Field Mappings (Read & Update — Firestore-backed across restarts)
  app.get(
    '/api/integrations/mappings',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst', 'reviewer'], deps, 'export_reports'),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      let mappings = orgMappingsStore.get(orgId);
      let persistenceBackend: 'firestore' | 'memory' = 'memory';
      const reader = tokenVault.getFieldMappings
        ? (o: string, a: { idToken?: string; actorUid?: string }) =>
            tokenVault.getFieldMappings!(o, a)
        : (o: string, a: { idToken?: string; actorUid?: string }) =>
            integrationDataStore.getFieldMappings(o, a);
      try {
        const persisted = await reader(orgId, buildVaultAuth(req));
        if (persisted && persisted.length > 0) {
          mappings = persisted;
          orgMappingsStore.set(orgId, persisted);
          persistenceBackend = 'firestore';
        }
      } catch {
        // Fall back cleanly to memory cache or default mappings
      }
      res.json({
        organizationId: orgId,
        persistenceBackend,
        mappings: mappings || getDefaultFieldMappings(),
      });
    }
  );

  app.put(
    '/api/integrations/mappings',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      const incoming = req.body?.mappings;
      if (!Array.isArray(incoming) || incoming.length === 0) {
        res.status(400).json({
          code: 'INVALID_MAPPINGS',
          error: 'Valid field mappings array is required.',
          errorAr: 'مصفوفة ربط الحقول غير صالحة.',
        });
        return;
      }
      const defaultsByKey = new Map(getDefaultFieldMappings().map((m) => [m.siyajField, m]));
      const sanitized: FieldMappingRule[] = incoming
        .filter((item): item is Partial<FieldMappingRule> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const base = item.siyajField ? defaultsByKey.get(item.siyajField) : undefined;
          if (!base) return null;
          return {
            ...base,
            trelloField: sanitizeText(item.trelloField, 120) || base.trelloField,
            asanaField: sanitizeText(item.asanaField, 120) || base.asanaField,
            enabled: typeof item.enabled === 'boolean' ? item.enabled : base.enabled,
            preserveNonEmptyExternal:
              typeof item.preserveNonEmptyExternal === 'boolean'
                ? item.preserveNonEmptyExternal
                : true,
          };
        })
        .filter((x): x is FieldMappingRule => Boolean(x));

      if (sanitized.length === 0) {
        res.status(400).json({
          code: 'INVALID_MAPPINGS',
          error: 'No recognized SIYAJ AI field mapping keys were supplied.',
          errorAr: 'لم يتم تمرير أي حقول صالحة لخريطة الربط.',
        });
        return;
      }

      orgMappingsStore.set(orgId, sanitized);
      let persistedToFirestore = false;
      const writer = tokenVault.saveFieldMappings
        ? (o: string, m: FieldMappingRule[], a: { idToken?: string; actorUid?: string }) =>
            tokenVault.saveFieldMappings!(o, m, a)
        : (o: string, m: FieldMappingRule[], a: { idToken?: string; actorUid?: string }) =>
            integrationDataStore.saveFieldMappings(o, m, a);
      try {
        await writer(orgId, sanitized, buildVaultAuth(req));
        persistedToFirestore = true;
      } catch {
        // Keep in-memory mapping active if remote Firestore REST unavailable in offline tests
      }
      res.json({
        ok: true,
        organizationId: orgId,
        persistedToFirestore,
        mappings: sanitized,
      });
    }
  );

  // 3. Owner-Only Two-Way Sync Approval (Disabled while IMPORT_ONLY mode is enforced)
  app.post(
    '/api/integrations/:provider/two-way-approval',
    requireOrgAiPermission(['owner'], deps, 'manage_members'),
    (_req: AuthenticatedRequest, res) => {
      res.status(403).json({
        code: 'IMPORT_ONLY_MODE_ENFORCED',
        error:
          'This stage strictly enforces IMPORT ONLY from Trello and Asana. Two-way synchronization and outbound mutations are disabled.',
        errorAr:
          'المرحلة الحالية مقيّدة بوضع الاستيراد فقط (IMPORT ONLY) من Trello وAsana، وتم تعطيل المزامنة ثنائية الاتجاه والتصدير للخارج.',
      });
    }
  );

  // 4. Generate OAuth 2.0 + PKCE Authorization URL
  app.post(
    '/api/integrations/:provider/auth-url',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    (req: AuthenticatedRequest, res) => {
      const provider = parseProviderParam(req.params.provider);
      if (!provider) {
        res.status(400).json({
          code: 'INVALID_PROVIDER',
          error: 'Supported providers are trello and asana.',
          errorAr: 'المزودون المدعومون هم Trello و Asana فقط.',
        });
        return;
      }

      const envCfg = getProviderEnvConfig(provider);
      const missing: string[] = [];
      if (!envCfg.clientId) missing.push(provider === 'trello' ? 'TRELLO_CLIENT_ID' : 'ASANA_CLIENT_ID');
      if (!envCfg.clientSecret) {
        missing.push(provider === 'trello' ? 'TRELLO_CLIENT_SECRET' : 'ASANA_CLIENT_SECRET');
      }
      if (!isEncryptionKeyReady()) {
        missing.push('SIYAJ_TOKEN_ENCRYPTION_KEY');
      }

      if (missing.length > 0) {
        res.status(503).json({
          code: 'INTEGRATION_ENV_MISSING',
          missingEnvKeys: missing,
          error: `Server environment is missing ${missing.join(', ')}. Real OAuth cannot start without credentials and encryption key.`,
          errorAr: `البيئة الحالية تفتقر إلى متغيرات الخادم (${missing.join(', ')}). لا يمكن بدء ربط OAuth حقيقي دون بيانات التطبيق ومفتاح التشفير.`,
        });
        return;
      }

      if (!tokenVault.isPersistent) {
        res.status(503).json({
          code: 'INTEGRATION_VAULT_NOT_PERSISTENT',
          error:
            'Persistent server-side encrypted storage is not enabled yet. Set SIYAJ_PERSISTENT_VAULT=true and SIYAJ_TOKEN_ENCRYPTION_KEY on the server.',
          errorAr:
            'لا يتوفر حالياً مخزن خادم مشفّر ومستمر لحفظ التوكنات بأمان؛ فعّل SIYAJ_PERSISTENT_VAULT=true مع مفتاح SIYAJ_TOKEN_ENCRYPTION_KEY على الخادم.',
        });
        return;
      }

      const orgId = req.orgContext?.organizationId || '';
      const actorUid = req.firebaseUser?.uid || '';
      const { codeVerifier, codeChallenge } = generatePkceChallengePair();
      const state = generateOAuthStateToken();
      const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const validatedFrontendOrigin = normalizeOrigin(requestOrigin);
      const baseUrl = resolvePublicAppBaseUrl(validatedFrontendOrigin || undefined);
      const redirectUri = `${baseUrl}/api/integrations/${provider}/callback`;

      // Sweep any expired pending handshakes (>10 min) so memory stays bounded
      const nowMs = Date.now();
      for (const [k, v] of pendingOAuthStates.entries()) {
        if (nowMs - v.createdAtMs > 10 * 60 * 1000) {
          pendingOAuthStates.delete(k);
        }
      }

      pendingOAuthStates.set(state, {
        state,
        provider,
        organizationId: orgId,
        actorUid,
        firebaseIdToken: req.firebaseIdToken,
        codeVerifier,
        redirectUri,
        frontendOrigin: validatedFrontendOrigin || baseUrl,
        createdAtMs: nowMs,
      });

      const authUrl = buildProviderAuthorizeUrl({
        provider,
        clientId: envCfg.clientId!,
        redirectUri,
        state,
        codeChallenge,
      });

      res.json({
        provider,
        authUrl,
        redirectUri,
      });
    }
  );

  // 5. Official OAuth Callback Handler (handles both /callback and /callback/)
  async function handleOAuthCallback(req: Request, res: Response): Promise<void> {
    const provider = parseProviderParam(req.params.provider);
    if (!provider) {
      res.status(400).send('Unsupported integration provider.');
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const pending = state ? pendingOAuthStates.get(state) : undefined;
    if (state) pendingOAuthStates.delete(state);

    const targetOrigin = pending?.frontendOrigin || resolvePublicAppBaseUrl();
    const sendPopupResult = (ok: boolean, messageEn: string, messageAr: string, httpStatus = 200) => {
      res
        .status(httpStatus)
        .type('html')
        .send(
          renderOAuthCallbackHtml({
            provider,
            ok,
            messageEn,
            messageAr,
            targetOrigin,
          })
        );
    };

    const rawOauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const oauthError = rawOauthError.replace(/[^a-zA-Z0-9_.\-: ]/g, '').trim().slice(0, 80);
    if (rawOauthError) {
      const safeErrorLabel = oauthError || 'access_denied';
      sendPopupResult(
        false,
        `Authorization was denied or cancelled (${safeErrorLabel}).`,
        `تم رفض التفويض أو إلغاؤه (${safeErrorLabel}).`,
        400
      );
      return;
    }

    if (!code || !pending || pending.provider !== provider) {
      sendPopupResult(
        false,
        'Invalid or expired OAuth state/code. Restart authorization from SIYAJ AI.',
        'رمز التحقق أو حالة OAuth غير صالحة أو منتهية الصلاحية. أعد بدء الربط من منصة SIYAJ AI.',
        400
      );
      return;
    }

    if (Date.now() - pending.createdAtMs > 10 * 60 * 1000) {
      sendPopupResult(
        false,
        'OAuth handshake expired. Please retry connection.',
        'انتهت مهلة جلسة الربط. يرجى إعادة المحاولة.',
        400
      );
      return;
    }

    const envCfg = getProviderEnvConfig(provider);
    if (!envCfg.clientId || !envCfg.clientSecret || !tokenVault.isPersistent || !isEncryptionKeyReady()) {
      sendPopupResult(
        false,
        'Server credentials or encrypted persistent vault are unavailable.',
        'بيانات التطبيق على الخادم أو المخزن المشفر المستمر غير متوفرة.',
        503
      );
      return;
    }

    try {
      const tokenResult = await exchangeAuthorizationCode({
        provider,
        clientId: envCfg.clientId,
        clientSecret: envCfg.clientSecret,
        code,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
        fetchImpl: externalFetch,
      });

      let accountName = `${provider.toUpperCase()} Connected Account`;
      let accountId = '';
      let workspaceName = '';
      let workspaceId = '';

      if (provider === 'asana') {
        const meRes = await externalFetch('https://app.asana.com/api/1.0/users/me', {
          headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
        });
        if (meRes.ok) {
          const meJson = (await meRes.json()) as {
            data?: { gid?: string; name?: string; workspaces?: Array<{ gid: string; name: string }> };
          };
          accountName = meJson.data?.name || accountName;
          accountId = meJson.data?.gid || '';
          workspaceName = meJson.data?.workspaces?.[0]?.name || '';
          workspaceId = meJson.data?.workspaces?.[0]?.gid || '';
        }
      } else {
        // Official Trello OAuth 2.0 3LO: direct calls to https://api.trello.com/1 with Bearer token
        const [memberRes, orgsRes] = await Promise.all([
          externalFetch('https://api.trello.com/1/members/me?fields=id,fullName,username', {
            headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
          }),
          externalFetch(
            'https://api.trello.com/1/members/me/organizations?fields=id,displayName,name',
            {
              headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
            }
          ).catch(() => null),
        ]);

        if (memberRes.ok) {
          const memberJson = (await memberRes.json()) as {
            id?: string;
            fullName?: string;
            username?: string;
          };
          accountName = memberJson.fullName || memberJson.username || accountName;
          accountId = memberJson.id || '';
        }

        if (orgsRes?.ok) {
          const orgs = (await orgsRes.json()) as Array<{
            id?: string;
            displayName?: string;
            name?: string;
          }>;
          workspaceId = orgs?.[0]?.id || '';
          workspaceName = orgs?.[0]?.displayName || orgs?.[0]?.name || 'Trello Workspace';
        }
      }

      const vaultAuth = {
        idToken: pending.firebaseIdToken,
        actorUid: pending.actorUid,
      };
      const existingSummary = await tokenVault
        .getPublicSummary(pending.organizationId, provider, vaultAuth)
        .catch(() => null);

      await tokenVault.saveConnection(
        {
          organizationId: pending.organizationId,
          provider,
          accessToken: tokenResult.accessToken,
          refreshToken: tokenResult.refreshToken,
          tokenType: tokenResult.tokenType,
          scopes: tokenResult.scopes,
          expiresAt: tokenResult.expiresInSec
            ? new Date(Date.now() + tokenResult.expiresInSec * 1000).toISOString()
            : undefined,
          accountName,
          accountId,
          workspaceId,
          workspaceName,
          twoWayApprovedByOwner: false,
          connectedAt: new Date().toISOString(),
          lastTestedAt: new Date().toISOString(),
          lastError: undefined,
          linkedProjects: existingSummary?.linkedProjects,
        },
        vaultAuth
      );

      sendPopupResult(
        true,
        `Connected ${provider.toUpperCase()} securely with server-side AES-256-GCM encryption.`,
        `تم ربط ${provider.toUpperCase()} بأمان وتشفير التوكنات على الخادم بنجاح.`
      );
    } catch {
      sendPopupResult(
        false,
        `Failed to exchange OAuth code with ${provider.toUpperCase()}.`,
        `تعذّر إتمام تبادل رمز التفويض مع ${provider.toUpperCase()}.`,
        502
      );
    }
  }

  app.get('/api/integrations/:provider/callback', handleOAuthCallback);
  app.get('/api/integrations/:provider/callback/', handleOAuthCallback);

  // 6. Test Connection & Auto-Refresh Token
  app.post(
    '/api/integrations/:provider/test',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    async (req: AuthenticatedRequest, res) => {
      const provider = parseProviderParam(req.params.provider);
      if (!provider) {
        res.status(400).json({
          code: 'INVALID_PROVIDER',
          error: 'Unsupported provider.',
          errorAr: 'مزود غير مدعوم.',
        });
        return;
      }
      const orgId = req.orgContext?.organizationId || '';
      const vaultAuth = buildVaultAuth(req);
      const record = await tokenVault.getConnection(orgId, provider, vaultAuth);
      if (!record) {
        res.status(404).json({
          code: 'PROVIDER_NOT_CONNECTED',
          error: `${provider} is not connected for this organization.`,
          errorAr: `حساب ${provider} غير مربوط بهذه المؤسسة.`,
        });
        return;
      }

      try {
        const endpoint =
          provider === 'asana'
            ? 'https://app.asana.com/api/1.0/users/me'
            : 'https://api.trello.com/1/members/me?fields=id,fullName,username';
        const { response, refreshedRecord } = await callWithAutoTokenRefresh({
          vault: tokenVault,
          record,
          auth: vaultAuth,
          fetchImpl: externalFetch,
          onApiCall: (token) =>
            externalFetch(endpoint, { headers: { Authorization: `Bearer ${token}` } }),
        });

        if (!response.ok) {
          const errMsg = `Provider connection check returned HTTP ${response.status}.`;
          await tokenVault
            .updateMetadata(orgId, provider, { lastError: errMsg }, vaultAuth)
            .catch(() => undefined);
          res.status(502).json({
            code: 'INTEGRATION_CONNECTION_TEST_FAILED',
            error: errMsg,
            errorAr: `فشل اختبار الاتصال مع المزود (رمز الحالة ${response.status}).`,
          });
          return;
        }

        const testedAt = new Date().toISOString();
        await tokenVault.updateMetadata(
          orgId,
          provider,
          { lastTestedAt: testedAt, lastError: undefined },
          vaultAuth
        );
        const activeRecord = refreshedRecord || record;
        const scopeAudit =
          provider === 'asana' ? evaluateAsanaGrantedScopes(activeRecord.scopes || []) : undefined;

        res.json({
          ok: true,
          provider,
          tokenRefreshed: Boolean(refreshedRecord),
          accountName: activeRecord.accountName,
          workspaceName: activeRecord.workspaceName,
          scopes: activeRecord.scopes,
          ...(scopeAudit ? { scopeAudit } : {}),
          lastTestedAt: testedAt,
        });
      } catch {
        await tokenVault
          .updateMetadata(
            orgId,
            provider,
            { lastError: 'Unable to validate or refresh OAuth token with external provider.' },
            vaultAuth
          )
          .catch(() => undefined);
        res.status(502).json({
          code: 'INTEGRATION_REFRESH_OR_TEST_FAILED',
          error: 'Unable to validate or refresh OAuth token with external provider.',
          errorAr: 'تعذّر التحقق من صلاحية التوكن أو تجديده مع المنصة الخارجية.',
        });
      }
    }
  );

  // 7. Disconnect & Revoke
  app.post(
    '/api/integrations/:provider/disconnect',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    async (req: AuthenticatedRequest, res) => {
      const provider = parseProviderParam(req.params.provider);
      if (!provider) {
        res.status(400).json({
          code: 'INVALID_PROVIDER',
          error: 'Unsupported provider.',
          errorAr: 'مزود غير مدعوم.',
        });
        return;
      }
      const orgId = req.orgContext?.organizationId || '';
      const vaultAuth = buildVaultAuth(req);
      const record = await tokenVault.getConnection(orgId, provider, vaultAuth);
      let revokeOutcome: { revokedUpstream: boolean; manualRevokeUrl?: string } = {
        revokedUpstream: false,
      };
      if (record) {
        const envCfg = getProviderEnvConfig(provider);
        try {
          revokeOutcome = await revokeProviderToken({
            provider,
            clientId: envCfg.clientId,
            clientSecret: envCfg.clientSecret,
            refreshOrAccessToken: record.refreshToken || record.accessToken,
            fetchImpl: externalFetch,
          });
        } catch {
          // Proceed with local encrypted token deletion even if upstream revoke failed
        }
        await tokenVault.deleteConnection(orgId, provider, vaultAuth);
      }
      res.json({
        ok: true,
        provider,
        connected: false,
        revokedUpstream: revokeOutcome.revokedUpstream,
        manualRevokeUrl: revokeOutcome.manualRevokeUrl,
      });
    }
  );

  // 7b. List Real External Boards / Projects (Read-Only GET for IMPORT ONLY)
  app.get(
    '/api/integrations/:provider/external-projects',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    async (req: AuthenticatedRequest, res) => {
      const provider = parseProviderParam(req.params.provider);
      if (!provider) {
        res.status(400).json({
          code: 'INVALID_PROVIDER',
          error: 'Supported providers are trello and asana.',
          errorAr: 'المزودون المدعومون هم Trello و Asana فقط.',
        });
        return;
      }

      const orgId = req.orgContext?.organizationId || '';
      const vaultAuth = buildVaultAuth(req);
      const conn = await tokenVault.getConnection(orgId, provider, vaultAuth);
      if (!conn) {
        res.status(404).json({
          code: 'PROVIDER_NOT_CONNECTED',
          error: `${provider} is not connected for this organization.`,
          errorAr: `حساب ${provider} غير مربوط بهذه المؤسسة.`,
        });
        return;
      }

      try {
        const projectsList: ExternalProjectOption[] = [];

        if (provider === 'asana') {
          const response = await executeWithRetry(async () => {
            const { response: r } = await callWithAutoTokenRefresh({
              vault: tokenVault,
              record: conn,
              auth: vaultAuth,
              fetchImpl: externalFetch,
              onApiCall: (token) => {
                const projectsUrl = new URL('https://app.asana.com/api/1.0/projects');
                projectsUrl.searchParams.set(
                  'opt_fields',
                  'gid,name,archived,workspace.name,permalink_url'
                );
                if (conn.workspaceId) {
                  projectsUrl.searchParams.set('workspace', conn.workspaceId);
                }
                return externalFetch(projectsUrl.toString(), {
                  headers: { Authorization: `Bearer ${token}` },
                });
              },
            });
            if (r.status === 429 || r.status >= 500) {
              throw new UpstreamHttpError(
                r.status,
                `HTTP_${r.status}`,
                parseRetryAfterMs(r.headers.get('retry-after'))
              );
            }
            return r;
          });

          if (!response.ok) {
            throw new UpstreamHttpError(response.status, `ASANA_PROJECTS_HTTP_${response.status}`);
          }

          const json = (await response.json()) as {
            data?: Array<{
              gid: string;
              name: string;
              archived?: boolean;
              permalink_url?: string;
              workspace?: { name?: string };
            }>;
          };
          for (const item of json.data || []) {
            if (item.archived) continue;
            projectsList.push({
              id: item.gid,
              name: item.name,
              provider: 'asana',
              workspaceName: item.workspace?.name || conn.workspaceName,
              url: item.permalink_url,
            });
          }
        } else {
          // Official Trello OAuth 2.0 3LO: direct calls to https://api.trello.com/1
          const [boardsResponse, orgsResponse] = await Promise.all([
            executeWithRetry(async () => {
              const { response: r } = await callWithAutoTokenRefresh({
                vault: tokenVault,
                record: conn,
                auth: vaultAuth,
                fetchImpl: externalFetch,
                onApiCall: (token) =>
                  externalFetch(
                    'https://api.trello.com/1/members/me/boards?fields=id,name,url,closed,idOrganization',
                    {
                      headers: { Authorization: `Bearer ${token}` },
                    }
                  ),
              });
              if (r.status === 429 || r.status >= 500) {
                throw new UpstreamHttpError(
                  r.status,
                  `HTTP_${r.status}`,
                  parseRetryAfterMs(r.headers.get('retry-after'))
                );
              }
              return r;
            }),
            callWithAutoTokenRefresh({
              vault: tokenVault,
              record: conn,
              auth: vaultAuth,
              fetchImpl: externalFetch,
              onApiCall: (token) =>
                externalFetch(
                  'https://api.trello.com/1/members/me/organizations?fields=id,displayName,name',
                  {
                    headers: { Authorization: `Bearer ${token}` },
                  }
                ),
            }).catch(() => null),
          ]);

          if (!boardsResponse.ok) {
            throw new UpstreamHttpError(
              boardsResponse.status,
              `TRELLO_BOARDS_HTTP_${boardsResponse.status}`
            );
          }

          const orgNameById = new Map<string, string>();
          if (orgsResponse?.response?.ok) {
            const orgs = (await orgsResponse.response.json()) as Array<{
              id?: string;
              displayName?: string;
              name?: string;
            }>;
            for (const o of orgs || []) {
              if (o.id) {
                orgNameById.set(o.id, o.displayName || o.name || 'Trello Workspace');
              }
            }
          }

          const boards = (await boardsResponse.json()) as Array<{
            id: string;
            name: string;
            url?: string;
            closed?: boolean;
            idOrganization?: string;
          }>;
          for (const b of boards || []) {
            if (b.closed) continue;
            projectsList.push({
              id: b.id,
              name: b.name,
              provider: 'trello',
              workspaceName:
                (b.idOrganization ? orgNameById.get(b.idOrganization) : undefined) ||
                conn.workspaceName,
              url: b.url,
            });
          }
        }

        res.json({
          provider,
          organizationId: orgId,
          projects: projectsList,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : `Unable to fetch boards/projects from ${provider}.`;
        await tokenVault
          .updateMetadata(orgId, provider, { lastError: errMsg }, vaultAuth)
          .catch(() => undefined);
        res.status(502).json({
          code: 'EXTERNAL_PROJECTS_FETCH_FAILED',
          error: `Unable to fetch boards/projects from ${provider}.`,
          errorAr: `تعذّر جلب المشاريع أو اللوحات من ${provider}. تحقق من صلاحية الربط.`,
        });
      }
    }
  );

  // 8. Sync Dry-Run Preview & Execution (Strictly Enforced IMPORT ONLY)
  async function handleSyncOperation(
    req: AuthenticatedRequest,
    res: Response,
    dryRunOnly: boolean
  ): Promise<void> {
    const orgId = req.orgContext?.organizationId || '';
    const actorUid = req.firebaseUser?.uid || '';
    const vaultAuth = buildVaultAuth(req);
    const provider = parseProviderParam(req.body?.provider);
    const mode = req.body?.mode as SyncMode | undefined;
    const project = req.body?.project as Project | undefined;
    const externalProjectId = sanitizeText(req.body?.externalProjectId, 100) || undefined;
    const externalProjectName = sanitizeText(req.body?.externalProjectName, 160) || undefined;
    const externalProjectUrl = sanitizeText(req.body?.externalProjectUrl, 300) || undefined;
    const externalWorkspaceName = sanitizeText(req.body?.externalWorkspaceName, 160) || undefined;
    const detectImportConflicts = req.body?.detectImportConflicts === true;
    const externalTasks = Array.isArray(req.body?.externalTasks)
      ? (req.body.externalTasks as ExternalTaskRecord[])
      : undefined;
    const verifiedCustomFieldKeys = Array.isArray(req.body?.verifiedCustomFieldKeys)
      ? (req.body.verifiedCustomFieldKeys.filter((x: unknown) => typeof x === 'string') as string[])
      : [];
    const conflictResolutions =
      req.body?.conflictResolutions && typeof req.body.conflictResolutions === 'object'
        ? (req.body.conflictResolutions as Record<string, 'keep_siyaj' | 'keep_external' | 'skip'>)
        : {};

    if (!provider || (mode !== 'import' && mode !== 'export' && mode !== 'two_way') || !project?.id) {
      res.status(400).json({
        code: 'INVALID_SYNC_REQUEST',
        error: 'Valid provider, sync mode, and project payload are required.',
        errorAr: 'يجب تحديد المزود ونمط المزامنة وبيانات المشروع بشكل صحيح.',
      });
      return;
    }

    // Prevent cross-tenant project spoofing if project payload specifies an organizationId
    if (project.organizationId && project.organizationId !== orgId) {
      res.status(403).json({
        code: 'CROSS_TENANT_PROJECT_FORBIDDEN',
        error: 'The selected project does not belong to the active organization.',
        errorAr: 'المشروع المحدد لا ينتمي إلى المؤسسة النشطة.',
      });
      return;
    }

    // Strict Phase 3 Gate: Enforce IMPORT ONLY (no outbound export, external edits/deletes, or two-way sync)
    if (mode !== 'import' || req.body?.pushToExternalApi === true) {
      res.status(403).json({
        code: 'IMPORT_ONLY_MODE_ENFORCED',
        error:
          'This stage strictly enforces IMPORT ONLY from Trello and Asana. Exporting tasks, modifying/deleting external tasks, and Two-Way Sync are disabled.',
        errorAr:
          'هذا الإصدار مقيّد بوضع الاستيراد فقط (IMPORT ONLY) من Trello وAsana. التصدير أو تعديل/حذف المهام الخارجية والمزامنة الثنائية معطّلة.',
      });
      return;
    }

    const conn = await tokenVault.getConnection(orgId, provider, vaultAuth);
    if (!conn) {
      res.status(400).json({
        code: 'PROVIDER_NOT_CONNECTED',
        error: `${provider} is not connected for this organization.`,
        errorAr: `حساب ${provider} غير مربوط بهذه المؤسسة.`,
      });
      return;
    }

    let mappings = orgMappingsStore.get(orgId);
    if (!mappings && tokenVault.getFieldMappings) {
      try {
        const persistedMappings = await tokenVault.getFieldMappings(orgId, vaultAuth);
        if (persistedMappings && persistedMappings.length > 0) {
          mappings = persistedMappings;
          orgMappingsStore.set(orgId, persistedMappings);
        }
      } catch {
        // Fallback to default mappings
      }
    }
    const effectiveMappings = mappings || getDefaultFieldMappings();
    const startedAt = new Date().toISOString();

    let fetchedExternalTasks: ExternalTaskRecord[] = externalTasks || [];
    if (!externalTasks) {
      try {
        if (provider === 'asana') {
          if (!externalProjectId) {
            res.status(400).json({
              code: 'EXTERNAL_PROJECT_REQUIRED',
              error: 'externalProjectId is required to import tasks from Asana.',
              errorAr: 'مطلوب تحديد معرّف مشروع Asana قبل الاستيراد.',
            });
            return;
          }
          const response = await executeWithRetry(async () => {
            const { response: r } = await callWithAutoTokenRefresh({
              vault: tokenVault,
              record: conn,
              auth: vaultAuth,
              fetchImpl: externalFetch,
              onApiCall: (token) =>
                externalFetch(
                  `https://app.asana.com/api/1.0/projects/${encodeURIComponent(
                    externalProjectId
                  )}/tasks?opt_fields=gid,name,notes,completed,due_on,start_on,modified_at,permalink_url,assignee.name,memberships.section.name,custom_fields,tags.name`,
                  { headers: { Authorization: `Bearer ${token}` } }
                ),
            });
            if (r.status === 429 || r.status >= 500) {
              throw new UpstreamHttpError(
                r.status,
                `HTTP_${r.status}`,
                parseRetryAfterMs(r.headers.get('retry-after'))
              );
            }
            return r;
          });

          if (!response.ok) {
            throw new UpstreamHttpError(response.status, `ASANA_FETCH_${response.status}`);
          }
          const json = (await response.json()) as {
            data?: Array<{
              gid: string;
              name: string;
              notes?: string;
              completed?: boolean;
              due_on?: string;
              start_on?: string;
              modified_at?: string;
              permalink_url?: string;
              assignee?: { name?: string };
              memberships?: Array<{ section?: { name?: string } }>;
              tags?: Array<{ gid?: string; name?: string }>;
              custom_fields?: Array<{
                name?: string;
                display_value?: string | null;
                number_value?: number | null;
                text_value?: string | null;
                enum_value?: { name?: string } | null;
              }>;
            }>;
          };
          fetchedExternalTasks = (json.data || []).map((t) => {
            const cfMap: Record<string, string | number> = {};
            let priorityVal: string | undefined;
            for (const cf of t.custom_fields || []) {
              const name = (cf.name || '').trim();
              if (!name) continue;
              const val = cf.number_value ?? cf.enum_value?.name ?? cf.text_value ?? cf.display_value;
              if (val !== null && val !== undefined) {
                cfMap[name] = val;
              }
              if (name.toLowerCase().includes('priority') && !name.toLowerCase().includes('class')) {
                priorityVal = String(val || '');
              }
            }
            const tagNames = (t.tags || [])
              .map((tag) => (tag.name || '').trim())
              .filter(Boolean);
            if (!priorityVal && tagNames.length > 0) {
              priorityVal = tagNames.find((tag) =>
                /critical|urgent|high|medium|low|p1|p2|p3|حرج|عاجل|عالية|مرتفع|متوسط|منخفض/i.test(tag)
              );
            }
            return {
              externalId: t.gid,
              provider: 'asana',
              title: t.name,
              description: t.notes,
              completed: Boolean(t.completed),
              assignee: t.assignee?.name,
              priorityRaw: priorityVal,
              startDate: t.start_on,
              dueDate: t.due_on,
              section: t.memberships?.[0]?.section?.name,
              externalUrl: t.permalink_url,
              updatedAt: t.modified_at || new Date().toISOString(),
              tags: tagNames.length > 0 ? tagNames : undefined,
              customFields: Object.keys(cfMap).length > 0 ? cfMap : undefined,
            };
          });
        } else {
          if (!externalProjectId) {
            res.status(400).json({
              code: 'EXTERNAL_BOARD_REQUIRED',
              error: 'externalProjectId (Board ID) is required to import cards from Trello.',
              errorAr: 'مطلوب تحديد معرّف لوحة Trello قبل الاستيراد.',
            });
            return;
          }
          const baseApi = 'https://api.trello.com/1';

          const [cardsRes, listsRes] = await Promise.all([
            executeWithRetry(async () => {
              const { response: r } = await callWithAutoTokenRefresh({
                vault: tokenVault,
                record: conn,
                auth: vaultAuth,
                fetchImpl: externalFetch,
                onApiCall: (token) =>
                  externalFetch(
                    `${baseApi}/boards/${encodeURIComponent(
                      externalProjectId
                    )}/cards?fields=id,name,desc,due,start,dateLastActivity,shortUrl,closed,idList,labels&members=true&member_fields=fullName`,
                    { headers: { Authorization: `Bearer ${token}` } }
                  ),
              });
              if (r.status === 429 || r.status >= 500) {
                throw new UpstreamHttpError(
                  r.status,
                  `HTTP_${r.status}`,
                  parseRetryAfterMs(r.headers.get('retry-after'))
                );
              }
              return r;
            }),
            executeWithRetry(async () => {
              const { response: r } = await callWithAutoTokenRefresh({
                vault: tokenVault,
                record: conn,
                auth: vaultAuth,
                fetchImpl: externalFetch,
                onApiCall: (token) =>
                  externalFetch(
                    `${baseApi}/boards/${encodeURIComponent(externalProjectId)}/lists?fields=id,name`,
                    { headers: { Authorization: `Bearer ${token}` } }
                  ),
              });
              if (r.status === 429 || r.status >= 500) {
                throw new UpstreamHttpError(
                  r.status,
                  `HTTP_${r.status}`,
                  parseRetryAfterMs(r.headers.get('retry-after'))
                );
              }
              return r;
            }).catch(() => null),
          ]);

          if (!cardsRes.ok) {
            throw new UpstreamHttpError(cardsRes.status, `TRELLO_FETCH_${cardsRes.status}`);
          }

          const listNameById = new Map<string, string>();
          if (listsRes?.ok) {
            const lists = (await listsRes.json()) as Array<{ id: string; name: string }>;
            for (const l of lists || []) {
              listNameById.set(l.id, l.name);
            }
          }

          const cards = (await cardsRes.json()) as Array<{
            id: string;
            name: string;
            desc?: string;
            due?: string;
            start?: string;
            dateLastActivity?: string;
            shortUrl?: string;
            closed?: boolean;
            idList?: string;
            labels?: Array<{ name?: string; color?: string }>;
            members?: Array<{ fullName?: string }>;
          }>;
          fetchedExternalTasks = (cards || []).map((c) => {
            const listName = c.idList ? listNameById.get(c.idList) : undefined;
            const priorityLabel = c.labels?.find((l) => l.name)?.name;
            return {
              externalId: c.id,
              provider: 'trello',
              title: c.name,
              description: c.desc,
              statusRaw: listName,
              section: listName,
              completed: Boolean(c.closed),
              assignee: c.members?.[0]?.fullName,
              priorityRaw: priorityLabel,
              startDate: c.start?.slice(0, 10),
              dueDate: c.due?.slice(0, 10),
              externalUrl: c.shortUrl,
              updatedAt: c.dateLastActivity || new Date().toISOString(),
            };
          });
        }
      } catch (err) {
        const errMessage = err instanceof Error ? err.message : 'External fetch failed';
        const failedLog = buildSyncLogEntry({
          id: `sync_err_${Date.now()}`,
          provider,
          projectId: project.id,
          externalProjectId,
          mode: 'import',
          status: 'failed',
          importedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          exportedCount: 0,
          conflictCount: 0,
          failedCount: 1,
          startedAt,
          actorUid,
          errors: [
            {
              itemKey: externalProjectId || provider,
              code: 'EXTERNAL_SYNC_FETCH_FAILED',
              messageEn: errMessage,
              messageAr: `تعذّر جلب المهام من ${provider}.`,
            },
          ],
        });
        if (!dryRunOnly) {
          await persistOrgSyncLog(orgId, failedLog, vaultAuth);
          await tokenVault
            .updateMetadata(
              orgId,
              provider,
              {
                lastSyncAt: failedLog.finishedAt,
                lastSyncStatus: 'failed',
                lastError: errMessage,
                lastSyncSummary: {
                  importedCount: 0,
                  updatedCount: 0,
                  skippedCount: 0,
                  failedCount: 1,
                },
              },
              vaultAuth
            )
            .catch(() => undefined);
        }
        res.status(502).json({
          code: 'EXTERNAL_SYNC_FETCH_FAILED',
          error: `Failed to import tasks from ${provider}.`,
          errorAr: `تعذّر جلب المهام من ${provider}. تحقق من صلاحية الربط والمشروع المحدد.`,
        });
        return;
      }
    }

    const plan = computeSyncPlan({
      provider,
      organizationId: orgId,
      mode: 'import',
      project,
      externalTasks: fetchedExternalTasks,
      mappings: effectiveMappings,
      verifiedCustomFieldKeys,
      allowExternalDelete: false,
      detectImportConflicts,
      conflictResolutions,
    });

    if (dryRunOnly) {
      const previewLog = buildSyncLogEntry({
        id: `sync_prev_${Date.now()}`,
        provider,
        projectId: project.id,
        externalProjectId,
        mode: 'import',
        status: 'preview',
        importedCount: plan.importedCount,
        updatedCount: plan.updatedCount,
        skippedCount: plan.skippedCount,
        exportedCount: 0,
        conflictCount: plan.conflicts.length,
        failedCount: 0,
        startedAt,
        actorUid,
        errors: [],
      });
      res.json({ dryRun: true, plan, log: previewLog });
      return;
    }

    const finishedIso = new Date().toISOString();
    const runStatus: SyncRunLog['status'] = plan.conflicts.length > 0 ? 'partial' : 'completed';
    const runId = `sync_run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const runLog: SyncRunLog = {
      ...buildSyncLogEntry({
        id: runId,
        provider,
        projectId: project.id,
        externalProjectId,
        mode: 'import',
        status: runStatus,
        importedCount: plan.importedCount,
        updatedCount: plan.updatedCount,
        skippedCount: plan.skippedCount,
        exportedCount: 0,
        conflictCount: plan.conflicts.length,
        failedCount: 0,
        startedAt,
        actorUid,
        errors: [],
      }),
      syncRunId: runId,
      organizationId: orgId,
      conflicts: plan.conflicts.slice(0, 50).map((c) => ({
        taskTitle: c.taskTitle,
        field: c.field,
        externalId: c.externalId,
      })),
    };

    const providerLinkedTaskCount = plan.nextActivities.filter(
      (a) => a.externalSource === provider && Boolean(a.externalId)
    ).length;

    const updatedLinkedProjects = externalProjectId
      ? upsertLinkedProjectBinding(conn.linkedProjects, {
          siyajProjectId: project.id,
          siyajProjectName: project.name,
          externalProjectId,
          externalProjectName: externalProjectName || externalProjectId,
          workspaceName: externalWorkspaceName || conn.workspaceName,
          url: externalProjectUrl,
          lastSyncedAt: finishedIso,
          importedTasksCount: providerLinkedTaskCount,
        })
      : conn.linkedProjects;

    await tokenVault.updateMetadata(
      orgId,
      provider,
      {
        lastSyncAt: finishedIso,
        lastSyncStatus: runStatus,
        lastError: undefined,
        linkedProjects: updatedLinkedProjects,
        lastSyncSummary: {
          importedCount: plan.importedCount,
          updatedCount: plan.updatedCount,
          skippedCount: plan.skippedCount,
          failedCount: 0,
        },
      },
      vaultAuth
    );
    const persistedToFirestore = await persistOrgSyncLog(orgId, runLog, vaultAuth);

    res.json({
      dryRun: false,
      persistedToFirestore,
      plan,
      log: runLog,
    });
  }

  app.post(
    '/api/integrations/sync/preview',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    (req: AuthenticatedRequest, res) => void handleSyncOperation(req, res, true)
  );

  app.post(
    '/api/integrations/sync/execute',
    requireOrgAiPermission(['owner', 'project_manager'], deps, 'manage_projects'),
    (req: AuthenticatedRequest, res) => void handleSyncOperation(req, res, false)
  );

  app.get(
    '/api/integrations/logs',
    requireOrgAiPermission(['owner', 'project_manager', 'financial_analyst', 'reviewer'], deps, 'export_reports'),
    async (req: AuthenticatedRequest, res) => {
      const orgId = req.orgContext?.organizationId || '';
      let logs = orgSyncLogsStore.get(orgId) || [];
      let persistenceBackend: 'firestore' | 'memory' = 'memory';
      const reader = tokenVault.listSyncLogs
        ? (o: string, a: { idToken?: string; actorUid?: string }) =>
            tokenVault.listSyncLogs!(o, a)
        : (o: string, a: { idToken?: string; actorUid?: string }) =>
            integrationDataStore.listSyncLogs(o, a);
      try {
        const remoteLogs = await reader(orgId, buildVaultAuth(req));
        persistenceBackend = 'firestore';
        if (remoteLogs.length > 0) {
          const merged = new Map<string, SyncRunLog>();
          for (const item of [...remoteLogs, ...logs]) {
            merged.set(item.id, item);
          }
          logs = Array.from(merged.values())
            .sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''))
            .slice(0, 50);
          orgSyncLogsStore.set(orgId, logs);
        }
      } catch {
        // Serve in-memory logs if remote fetch unavailable
      }
      res.json({
        organizationId: orgId,
        persistenceBackend,
        logs,
      });
    }
  );

  // 9. Signed Webhook Receiver (Explicitly Disabled while IMPORT_ONLY mode is enforced)
  app.post('/api/integrations/webhooks/:provider', (req: Request, res: Response) => {
    const provider = parseProviderParam(req.params.provider);
    if (!provider) {
      res.status(400).json({ code: 'INVALID_PROVIDER', error: 'Unsupported provider.' });
      return;
    }

    if (process.env.SIYAJ_ENABLE_WEBHOOKS !== 'true') {
      res.status(503).json({
        code: 'WEBHOOKS_DISABLED_IN_IMPORT_ONLY',
        error: 'Incoming webhooks are disabled while IMPORT ONLY manual synchronization is active.',
        errorAr: 'استقبال Webhooks معطّل في مرحلة الاستيراد اليدوي فقط (IMPORT ONLY).',
      });
      return;
    }

    // Asana X-Hook-Secret initial webhook registration handshake
    const hookSecretHeader = req.headers['x-hook-secret'];
    if (provider === 'asana' && typeof hookSecretHeader === 'string' && hookSecretHeader.trim()) {
      res.setHeader('X-Hook-Secret', hookSecretHeader.trim());
      res.status(200).json({ ok: true, handshake: 'accepted' });
      return;
    }

    const envCfg = getProviderEnvConfig(provider);
    const rawBody =
      (req as Request & { rawBodyString?: string }).rawBodyString ??
      JSON.stringify(req.body ?? {});
    const signatureHeader =
      provider === 'asana'
        ? (req.headers['x-hook-signature'] as string | undefined)
        : (req.headers['x-trello-webhook'] as string | undefined);
    const callbackUrl = `${resolvePublicAppBaseUrl()}/api/integrations/webhooks/${provider}`;

    const signatureValid = verifyWebhookSignature({
      provider,
      rawBody,
      signatureHeader,
      secret: envCfg.webhookSecret,
      callbackUrl,
    });

    if (!signatureValid) {
      res.status(401).json({
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Webhook signature verification failed.',
        errorAr: 'فشل التحقق من التوقيع الرقمي للإشعار الوارد.',
      });
      return;
    }

    // Replay protection check
    const deliveryId =
      (typeof req.headers['x-hook-delivery-id'] === 'string' && req.headers['x-hook-delivery-id']) ||
      crypto.createHash('sha256').update(`${provider}:${signatureHeader}:${rawBody}`).digest('hex');

    if (processedWebhookDeliveries.has(deliveryId)) {
      res.status(409).json({
        code: 'DUPLICATE_WEBHOOK_REPLAY',
        error: 'Duplicate webhook delivery rejected (replay protection).',
        errorAr: 'تم رفض إعادة إرسال إشعار Webhook مكرر.',
      });
      return;
    }

    processedWebhookDeliveries.set(deliveryId, Date.now());
    if (processedWebhookDeliveries.size > 500) {
      const oldestKey = processedWebhookDeliveries.keys().next().value;
      if (oldestKey) processedWebhookDeliveries.delete(oldestKey);
    }

    res.status(202).json({
      ok: true,
      provider,
      acceptedDeliveryId: deliveryId,
    });
  });

  // Ensure unknown /api/* routes always return JSON 404 instead of SPA index.html
  app.all('/api/*', (_req, res) => {
    res.status(404).json({
      code: 'API_ROUTE_NOT_FOUND',
      error: 'API route not found.',
    });
  });

  const shouldServeStaticDist = customDeps?.serveStaticDist ?? isProdRuntime;
  if (shouldServeStaticDist) {
    const distPath = customDeps?.distDirPath
      ? path.resolve(customDeps.distDirPath)
      : path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.use(
      express.static(distPath, {
        index: 'index.html',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).json({
          code: 'FRONTEND_BUILD_MISSING',
          error: 'Production frontend bundle not found. Run npm run build first.',
        });
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(indexHtmlPath);
    });
  }

  return app;
}

export const createSumoodApp = createSiyajApp;

async function startServer() {
  const distIndexPath = path.resolve(__dirname, 'dist', 'index.html');
  const shouldUseBuiltDist =
    IS_PRODUCTION ||
    (process.env.npm_lifecycle_event === 'start' && fs.existsSync(distIndexPath));

  const app = createSiyajApp({ serveStaticDist: shouldUseBuiltDist });

  if (!shouldUseBuiltDist) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `SIYAJ AI server listening on http://0.0.0.0:${PORT} (mode=${shouldUseBuiltDist ? 'production-static' : 'vite-dev'})`
    );
  });
}

const isMainModule =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Failed to start SIYAJ AI server:', err);
    process.exit(1);
  });
}
