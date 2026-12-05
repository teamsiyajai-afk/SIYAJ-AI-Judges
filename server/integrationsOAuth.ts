import crypto from 'node:crypto';
import type {
  IntegrationProvider,
  IntegrationProviderStatus,
  IntegrationsReadinessResponse,
} from '../src/types/index.ts';
import type { IntegrationTokenVault, OAuthTokenRecord, VaultAuthContext } from './cryptoVault.ts';

export const DEV_APP_BASE_URL =
  'https://ais-dev-oqcjmk3gxf6v3uezrckdcs-155268316825.europe-west3.run.app';
export const SHARED_APP_BASE_URL =
  'https://ais-pre-oqcjmk3gxf6v3uezrckdcs-155268316825.europe-west3.run.app';

export class UpstreamHttpError extends Error {
  public readonly status: number;
  public readonly retryAfterMs?: number;

  constructor(status: number, message?: string, retryAfterMs?: number) {
    super(message || `HTTP_${status}`);
    this.name = 'UpstreamHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(60_000, Math.round(seconds * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - Date.now();
    return Math.min(60_000, Math.max(0, diff));
  }
  return undefined;
}

export interface OAuthPendingState {
  state: string;
  provider: IntegrationProvider;
  organizationId: string;
  actorUid: string;
  firebaseIdToken?: string;
  codeVerifier: string;
  redirectUri: string;
  frontendOrigin?: string;
  createdAtMs: number;
}

export interface ProviderOAuthEnv {
  clientId?: string;
  clientSecret?: string;
  webhookSecret?: string;
}

export function resolvePublicAppBaseUrl(requestOrigin?: string): string {
  const explicit = (process.env.PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (explicit && explicit !== 'MY_APP_URL' && /^https?:\/\//i.test(explicit)) {
    return explicit;
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, '');
  }
  return DEV_APP_BASE_URL;
}

export function getProviderEnvConfig(provider: IntegrationProvider): ProviderOAuthEnv {
  if (provider === 'trello') {
    return {
      clientId: process.env.TRELLO_CLIENT_ID?.trim() || undefined,
      clientSecret: process.env.TRELLO_CLIENT_SECRET?.trim() || undefined,
      webhookSecret: process.env.TRELLO_WEBHOOK_SECRET?.trim() || undefined,
    };
  }
  return {
    clientId: process.env.ASANA_CLIENT_ID?.trim() || undefined,
    clientSecret: process.env.ASANA_CLIENT_SECRET?.trim() || undefined,
    webhookSecret: process.env.ASANA_WEBHOOK_SECRET?.trim() || undefined,
  };
}

export function generatePkceChallengePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function generateOAuthStateToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export const APPROVED_ASANA_OAUTH_SCOPES = [
  'users:read',
  'workspaces:read',
  'projects:read',
  'projects:write',
  'tasks:read',
  'tasks:write',
  'custom_fields:read',
  'tags:read',
] as const;

export const DEFAULT_ASANA_OAUTH_SCOPES_STRING = APPROVED_ASANA_OAUTH_SCOPES.join(' ');

const APPROVED_ASANA_SCOPE_SET = new Set<string>(APPROVED_ASANA_OAUTH_SCOPES);

/**
 * Resolves Asana OAuth 2.0 scopes from environment or defaults, strictly enforcing:
 * - Only approved non-destructive scopes may be requested.
 * - Any delete scope (`*:delete`) or unapproved extra scope is stripped automatically.
 */
export function resolveAsanaOAuthScopes(rawEnvValue = process.env.ASANA_OAUTH_SCOPES): string {
  const trimmed = (rawEnvValue || '').trim();
  if (!trimmed) {
    return DEFAULT_ASANA_OAUTH_SCOPES_STRING;
  }
  const seen = new Set<string>();
  const sanitized: string[] = [];
  for (const token of trimmed.split(/[\s,]+/)) {
    const scope = token.trim();
    if (!scope || scope.includes(':delete') || !APPROVED_ASANA_SCOPE_SET.has(scope)) {
      continue;
    }
    if (!seen.has(scope)) {
      seen.add(scope);
      sanitized.push(scope);
    }
  }
  return sanitized.length > 0 ? sanitized.join(' ') : DEFAULT_ASANA_OAUTH_SCOPES_STRING;
}

export function buildProviderAuthorizeUrl(params: {
  provider: IntegrationProvider;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const { provider, clientId, redirectUri, state, codeChallenge } = params;
  if (provider === 'asana') {
    const asanaScope = resolveAsanaOAuthScopes(process.env.ASANA_OAUTH_SCOPES);
    const url = new URL('https://app.asana.com/-/oauth_authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('scope', asanaScope);
    return url.toString();
  }

  // Official Atlassian / Trello OAuth 2.0 3LO Authorization Code + PKCE (Strictly Read-Only IMPORT ONLY)
  // Per official Trello OAuth 2.0 docs, Trello is not site-based and uses audience=api.trello.com
  const trelloScope =
    (process.env.TRELLO_OAUTH_SCOPES || '').trim() ||
    'read:board:trello read:organization:trello read:member:trello offline_access';
  const url = new URL('https://auth.atlassian.com/authorize');
  url.searchParams.set('audience', 'api.trello.com');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('scope', trelloScope);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export async function exchangeAuthorizationCode(params: {
  provider: IntegrationProvider;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresInSec?: number;
  tokenType: string;
  scopes: string[];
  scopesVerifiedByProvider: boolean;
}> {
  const doFetch = params.fetchImpl || fetch;
  const endpoint =
    params.provider === 'asana'
      ? 'https://app.asana.com/-/oauth_token'
      : 'https://auth.atlassian.com/oauth/token';

  const body =
    params.provider === 'asana'
      ? new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: params.clientId,
          client_secret: params.clientSecret,
          redirect_uri: params.redirectUri,
          code: params.code,
          code_verifier: params.codeVerifier,
        })
      : JSON.stringify({
          grant_type: 'authorization_code',
          client_id: params.clientId,
          client_secret: params.clientSecret,
          code: params.code,
          redirect_uri: params.redirectUri,
          code_verifier: params.codeVerifier,
        });

  const response = await doFetch(endpoint, {
    method: 'POST',
    headers:
      params.provider === 'asana'
        ? { 'Content-Type': 'application/x-www-form-urlencoded' }
        : { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    throw new Error(`OAUTH_TOKEN_EXCHANGE_FAILED_${response.status}`);
  }

  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };

  if (!data.access_token) {
    throw new Error('OAUTH_ACCESS_TOKEN_MISSING');
  }

  const scopesVerifiedByProvider = Boolean(data.scope && data.scope.trim());
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresInSec: data.expires_in,
    tokenType: data.token_type || 'Bearer',
    scopes: scopesVerifiedByProvider
      ? data.scope!.split(/[\s,]+/).filter(Boolean)
      : params.provider === 'asana'
        ? resolveAsanaOAuthScopes(process.env.ASANA_OAUTH_SCOPES).split(' ')
        : ['default'],
    scopesVerifiedByProvider,
  };
}

export interface AsanaScopeAuditResult {
  requiredScopes: string[];
  grantedScopes: string[];
  missingScopes: string[];
  unauthorizedScopes: string[];
  hasDeleteScopes: boolean;
  complete: boolean;
  reauthorizationRequired: boolean;
}

/**
 * Audits actual granted Asana OAuth scopes against the 8 approved granular scopes.
 * Flags any missing scopes (e.g. stale pre-update tokens) or forbidden delete scopes.
 */
export function evaluateAsanaGrantedScopes(
  grantedScopes: readonly string[],
  requiredScopes: readonly string[] = APPROVED_ASANA_OAUTH_SCOPES
): AsanaScopeAuditResult {
  const normalizedGranted = Array.from(
    new Set(grantedScopes.map((s) => s.trim()).filter(Boolean))
  );
  const grantedSet = new Set(normalizedGranted);
  const requiredList = Array.from(new Set(requiredScopes));
  const approvedSet = new Set<string>(APPROVED_ASANA_OAUTH_SCOPES);

  const missingScopes = requiredList.filter((scope) => !grantedSet.has(scope));
  const hasDeleteScopes = normalizedGranted.some(
    (scope) => scope.toLowerCase().includes(':delete') || scope.toLowerCase().endsWith('delete')
  );
  const unauthorizedScopes = normalizedGranted.filter((scope) => !approvedSet.has(scope));
  const complete = missingScopes.length === 0 && !hasDeleteScopes;

  return {
    requiredScopes: requiredList,
    grantedScopes: normalizedGranted,
    missingScopes,
    unauthorizedScopes,
    hasDeleteScopes,
    complete,
    reauthorizationRequired: missingScopes.length > 0 || hasDeleteScopes,
  };
}

export async function refreshOAuthToken(params: {
  provider: IntegrationProvider;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresInSec?: number;
}> {
  const doFetch = params.fetchImpl || fetch;
  const endpoint =
    params.provider === 'asana'
      ? 'https://app.asana.com/-/oauth_token'
      : 'https://auth.atlassian.com/oauth/token';

  const body =
    params.provider === 'asana'
      ? new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: params.clientId,
          client_secret: params.clientSecret,
          refresh_token: params.refreshToken,
        })
      : JSON.stringify({
          grant_type: 'refresh_token',
          client_id: params.clientId,
          client_secret: params.clientSecret,
          refresh_token: params.refreshToken,
        });

  const response = await doFetch(endpoint, {
    method: 'POST',
    headers:
      params.provider === 'asana'
        ? { 'Content-Type': 'application/x-www-form-urlencoded' }
        : { 'Content-Type': 'application/json' },
    body,
  });

  if (!response.ok) {
    throw new Error(`OAUTH_TOKEN_REFRESH_FAILED_${response.status}`);
  }

  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!data.access_token) {
    throw new Error('OAUTH_REFRESH_ACCESS_TOKEN_MISSING');
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || params.refreshToken,
    expiresInSec: data.expires_in,
  };
}

export async function revokeProviderToken(params: {
  provider: IntegrationProvider;
  clientId?: string;
  clientSecret?: string;
  refreshOrAccessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ revokedUpstream: boolean; manualRevokeUrl?: string }> {
  const doFetch = params.fetchImpl || fetch;
  if (params.provider === 'asana' && params.clientId && params.clientSecret) {
    const res = await doFetch('https://app.asana.com/-/oauth_revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: params.clientId,
        client_secret: params.clientSecret,
        token: params.refreshOrAccessToken,
      }),
    });
    return { revokedUpstream: res.ok };
  }
  if (params.provider === 'trello') {
    // Trello OAuth 2.0 (Atlassian 3LO) does not expose a public programmatic revoke endpoint;
    // local encrypted tokens are deleted immediately and users can revoke grant in Trello settings.
    return {
      revokedUpstream: false,
      manualRevokeUrl: 'https://trello.com/u/my/account',
    };
  }
  return { revokedUpstream: false };
}

const activeTokenRefreshLocks = new Map<string, Promise<OAuthTokenRecord>>();

async function rotateTokenWithLock(params: {
  vault: IntegrationTokenVault;
  record: OAuthTokenRecord;
  auth?: VaultAuthContext;
  fetchImpl?: typeof fetch;
}): Promise<OAuthTokenRecord> {
  const lockKey = `${params.record.organizationId}::${params.record.provider}`;
  const inFlight = activeTokenRefreshLocks.get(lockKey);
  if (inFlight) {
    return inFlight;
  }

  const refreshPromise = (async () => {
    const latest =
      (await params.vault.getConnection(
        params.record.organizationId,
        params.record.provider,
        params.auth
      )) || params.record;
    if (!latest.refreshToken) {
      throw new Error('OAUTH_REFRESH_TOKEN_MISSING');
    }

    const envCfg = getProviderEnvConfig(latest.provider);
    if (!envCfg.clientId || !envCfg.clientSecret) {
      throw new Error('OAUTH_CLIENT_CREDENTIALS_MISSING_FOR_REFRESH');
    }

    const refreshed = await refreshOAuthToken({
      provider: latest.provider,
      clientId: envCfg.clientId,
      clientSecret: envCfg.clientSecret,
      refreshToken: latest.refreshToken,
      fetchImpl: params.fetchImpl,
    });

    const updatedRecord: OAuthTokenRecord = {
      ...latest,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken || latest.refreshToken,
      expiresAt: refreshed.expiresInSec
        ? new Date(Date.now() + refreshed.expiresInSec * 1000).toISOString()
        : latest.expiresAt,
      lastError: undefined,
    };
    await params.vault.saveConnection(updatedRecord, params.auth);
    return updatedRecord;
  })();

  activeTokenRefreshLocks.set(lockKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    activeTokenRefreshLocks.delete(lockKey);
  }
}

/**
 * Executes a provider API call with proactive expiry detection, atomic refresh-token rotation
 * (mutex-locked per org+provider), and transparent retry on 401 expiry.
 */
export async function callWithAutoTokenRefresh(params: {
  vault: IntegrationTokenVault;
  record: OAuthTokenRecord;
  auth?: VaultAuthContext;
  fetchImpl?: typeof fetch;
  onApiCall: (accessToken: string) => Promise<Response>;
}): Promise<{ response: Response; refreshedRecord?: OAuthTokenRecord }> {
  let workingRecord = params.record;
  let refreshedRecord: OAuthTokenRecord | undefined;

  if (workingRecord.expiresAt && workingRecord.refreshToken) {
    const expMs = Date.parse(workingRecord.expiresAt);
    if (!Number.isNaN(expMs) && expMs - Date.now() < 60_000) {
      refreshedRecord = await rotateTokenWithLock({
        vault: params.vault,
        record: workingRecord,
        auth: params.auth,
        fetchImpl: params.fetchImpl,
      });
      workingRecord = refreshedRecord;
    }
  }

  const res = await params.onApiCall(workingRecord.accessToken);
  if (res.status !== 401 || !workingRecord.refreshToken) {
    return { response: res, refreshedRecord };
  }

  const rotated = await rotateTokenWithLock({
    vault: params.vault,
    record: workingRecord,
    auth: params.auth,
    fetchImpl: params.fetchImpl,
  });

  const retryRes = await params.onApiCall(rotated.accessToken);
  return { response: retryRes, refreshedRecord: rotated };
}

/**
 * Timing-safe verification of Asana (`X-Hook-Signature` HMAC-SHA256) and
 * Trello (`X-Trello-Webhook` HMAC-SHA1 over `rawBody + callbackUrl`) webhook payloads.
 */
export function verifyWebhookSignature(params: {
  provider: IntegrationProvider;
  rawBody: string;
  signatureHeader?: string;
  secret?: string;
  callbackUrl?: string;
}): boolean {
  const { provider, rawBody, signatureHeader, secret, callbackUrl } = params;
  if (!secret || !signatureHeader) return false;

  if (provider === 'asana') {
    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
    const b = Buffer.from(expectedHex.toLowerCase(), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  // Trello signs (rawBody + callbackURL) using HMAC-SHA1 encoded base64
  if (!callbackUrl) return false;
  const expectedB64 = crypto
    .createHmac('sha1', secret)
    .update(`${rawBody}${callbackUrl}`, 'utf8')
    .digest('base64');
  const a = Buffer.from(signatureHeader.trim(), 'utf8');
  const b = Buffer.from(expectedB64, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Computes readiness state without leaking any secret value or token.
 */
export async function buildIntegrationsReadiness(params: {
  organizationId: string;
  vault: IntegrationTokenVault;
  encryptionKeyConfigured: boolean;
  auth?: VaultAuthContext;
}): Promise<IntegrationsReadinessResponse> {
  const providers: IntegrationProvider[] = ['trello', 'asana'];
  const statuses = {} as Record<IntegrationProvider, IntegrationProviderStatus>;
  const activeBaseUrl = resolvePublicAppBaseUrl();

  for (const p of providers) {
    const env = getProviderEnvConfig(p);
    const missingEnvKeys: string[] = [];
    if (p === 'trello') {
      if (!env.clientId) missingEnvKeys.push('TRELLO_CLIENT_ID');
      if (!env.clientSecret) missingEnvKeys.push('TRELLO_CLIENT_SECRET');
    } else {
      if (!env.clientId) missingEnvKeys.push('ASANA_CLIENT_ID');
      if (!env.clientSecret) missingEnvKeys.push('ASANA_CLIENT_SECRET');
    }
    if (!params.encryptionKeyConfigured) {
      missingEnvKeys.push('SIYAJ_TOKEN_ENCRYPTION_KEY');
    }

    const summary = await params.vault.getPublicSummary(params.organizationId, p, params.auth);
    const linkedProjects = summary.linkedProjects || [];
    const importedTasksCount = linkedProjects.reduce(
      (acc, item) => acc + (item.importedTasksCount || 0),
      0
    );
    const connectionState: 'connected' | 'disconnected' | 'error' = summary.connected
      ? summary.lastError || summary.lastSyncStatus === 'failed'
        ? 'error'
        : 'connected'
      : summary.lastError
        ? 'error'
        : 'disconnected';

    statuses[p] = {
      provider: p,
      envConfigured: Boolean(env.clientId && env.clientSecret),
      missingEnvKeys,
      encryptionKeyConfigured: params.encryptionKeyConfigured,
      persistentVaultReady: params.vault.isPersistent && params.encryptionKeyConfigured,
      webhookEndpointReady: false, // Webhooks disabled in IMPORT_ONLY mode
      callbackUrls: {
        development: `${DEV_APP_BASE_URL}/api/integrations/${p}/callback`,
        shared: `${SHARED_APP_BASE_URL}/api/integrations/${p}/callback`,
        active: `${activeBaseUrl}/api/integrations/${p}/callback`,
      },
      connected: summary.connected,
      connectionState,
      accountName: summary.accountName,
      workspaceName: summary.workspaceName,
      scopes: summary.scopes,
      tokenExpiresAt: summary.tokenExpiresAt,
      lastTestedAt: summary.lastTestedAt,
      lastSyncAt: summary.lastSyncAt,
      lastSyncStatus: summary.lastSyncStatus,
      lastSyncSummary: summary.lastSyncSummary,
      lastError: summary.lastError,
      linkedProjectsCount: linkedProjects.length,
      importedTasksCount,
      linkedProjects,
      twoWayApprovedByOwner: false,
    };
  }

  const vaultBackend =
    params.vault.backendName ||
    (params.vault.isPersistent ? 'firestore_encrypted' : 'memory_ephemeral');

  return {
    organizationId: params.organizationId,
    integrationMode: 'import_only',
    activePublicBaseUrl: activeBaseUrl,
    vaultPersistent: params.vault.isPersistent,
    vaultBackend,
    publicServerPersistent: params.vault.isPersistent,
    vaultWarningEn: params.vault.isPersistent
      ? undefined
      : 'Persistent encrypted token vault is not enabled yet. Set SIYAJ_PERSISTENT_VAULT=true and a 32-byte SIYAJ_TOKEN_ENCRYPTION_KEY in Render to activate the 100% free Firestore AES-256-GCM token vault (no paid database required).',
    vaultWarningAr: params.vault.isPersistent
      ? undefined
      : 'مخزن التوكنات المشفّر المستمر غير مُفعّل بعد. أضف SIYAJ_PERSISTENT_VAULT=true ومفتاح تشفير 32 بايت SIYAJ_TOKEN_ENCRYPTION_KEY في متغيرات Render لتفعيل المخزن السحابي المشفّر المجاني عبر Firebase Firestore (دون الحاجة لأي قاعدة بيانات مدفوعة).',
    providers: statuses,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthCallbackHtml(params: {
  provider: IntegrationProvider;
  ok: boolean;
  messageEn: string;
  messageAr: string;
  targetOrigin: string;
}): string {
  const safePayload = JSON.stringify({
    type: 'SIYAJ_OAUTH_COMPLETE',
    provider: params.provider,
    status: params.ok ? 'ok' : 'error',
    messageEn: params.messageEn,
    messageAr: params.messageAr,
  }).replace(/</g, '\\u003c');
  const safeOrigin = JSON.stringify(params.targetOrigin || '*').replace(/</g, '\\u003c');
  const escapedProvider = escapeHtml(params.provider.toUpperCase());
  const escapedMessageEn = escapeHtml(params.messageEn);
  const escapedMessageAr = escapeHtml(params.messageAr);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>سِياج AI | SIYAJ AI — OAuth Verification</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #061E38; color: #EFF5FA; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 440px; width: 100%; background: #0A2746; border: 1px solid #1D4570; border-radius: 12px; padding: 24px; text-align: center; }
    .logo-wrap { display: inline-flex; align-items: center; justify-content: center; background: transparent; padding: 0; margin-bottom: 14px; }
    .logo-wrap img { height: 42px; width: auto; display: block; object-fit: contain; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; margin-bottom: 12px; }
    .ok { background: rgba(0, 184, 124, 0.14); color: #00B87C; border: 1px solid rgba(0, 184, 124, 0.38); }
    .err { background: rgba(251, 113, 133, 0.13); color: #FB7185; border: 1px solid rgba(251, 113, 133, 0.38); }
    p { font-size: 13px; color: #9DB7D1; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo-wrap">
      <img src="/brand/siyaj-ai-logo-dark.png" alt="سِياج AI — SIYAJ AI" />
    </div>
    <div><div class="badge ${params.ok ? 'ok' : 'err'}">سِياج AI · SIYAJ AI · ${escapedProvider}</div></div>
    <h2 style="font-size:17px;margin:0 0 8px;">${params.ok ? 'Authorization Verified' : 'Authorization Failed'}</h2>
    <p>${escapedMessageEn}</p>
    <p dir="rtl">${escapedMessageAr}</p>
  </div>
  <script>
    (function() {
      var payload = ${safePayload};
      var targetOrigin = ${safeOrigin};
      if (window.opener && !window.opener.closed && targetOrigin && targetOrigin !== '*') {
        try {
          window.opener.postMessage(payload, targetOrigin);
        } catch (e) {
          // Intentionally do not broadcast OAuth status to wildcard '*'
        }
        setTimeout(function() { window.close(); }, 700);
      }
    })();
  </script>
</body>
</html>`;
}
