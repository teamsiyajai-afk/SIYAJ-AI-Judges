/**
 * SIYAJ AI — Integrations, OAuth 2.0, Encryption Vault, Field Mapping,
 * Sync Engine, Webhooks & Cross-Module Budget Linkage Test Suite
 *
 * Run with:
 *   npx tsx --test integrations.test.ts
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createSiyajApp, type FirestoreRestDoc } from './server.ts';
import {
  decryptTokenRecord,
  EncryptedMemoryTokenVault,
  encryptTokenRecord,
  parseEncryptionKey,
} from './server/cryptoVault.ts';
import {
  buildSafeExternalExportPayload,
  getDefaultFieldMappings,
  mapExternalTaskToSiyajActivity,
} from './server/fieldMapping.ts';
import { FirestoreEncryptedTokenVault } from './server/firestoreTokenVault.ts';
import {
  APPROVED_ASANA_OAUTH_SCOPES,
  buildProviderAuthorizeUrl,
  DEFAULT_ASANA_OAUTH_SCOPES_STRING,
  parseRetryAfterMs,
  resolveAsanaOAuthScopes,
  UpstreamHttpError,
  verifyWebhookSignature,
} from './server/integrationsOAuth.ts';
import { resolveRuntimeTokenVault } from './server/postgresVault.ts';
import { computeSyncPlan, executeWithRetry } from './server/syncEngine.ts';
import {
  applyScenarioToBudgetCategories,
  buildCategoriesFromProjectActivities,
  runShockAndReallocationEngine,
} from './src/services/financialEngine.ts';
import type { Project } from './src/types/index.ts';

function strField(value: string) {
  return { stringValue: value };
}

function boolField(value: boolean) {
  return { booleanValue: value };
}

function strArrayField(values: string[]) {
  return { arrayValue: { values: values.map((v) => ({ stringValue: v })) } };
}

const TEST_ENCRYPTION_KEY_HEX =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function buildDecoded(uid: string, email: string): DecodedIdToken {
  return {
    aud: 'gen-lang-client-0222443322',
    auth_time: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: { identities: {}, sign_in_provider: 'password' },
    iat: Math.floor(Date.now() / 1000),
    iss: 'https://securetoken.google.com/gen-lang-client-0222443322',
    sub: uid,
    uid,
    email,
    email_verified: true,
  } as DecodedIdToken;
}

const TEST_TOKENS: Record<string, DecodedIdToken> = {
  'owner-org-a': buildDecoded('owner_a', 'owner@orga.org'),
  'pm-org-a': buildDecoded('pm_a', 'pm@orga.org'),
  'fa-org-a': buildDecoded('fa_a', 'fa@orga.org'),
  'reviewer-org-a': buildDecoded('reviewer_a', 'reviewer@orga.org'),
  'viewer-org-a': buildDecoded('viewer_a', 'viewer@orga.org'),
  'owner-org-b': buildDecoded('owner_b', 'owner@orgb.org'),
};

function buildBaseDocs(): Map<string, FirestoreRestDoc> {
  return new Map<string, FirestoreRestDoc>([
    [
      'organizations/org_a',
      {
        fields: {
          id: strField('org_a'),
          name: strField('Alpha Relief Foundation'),
          directorName: strField('Dr. Omar'),
          directorTitle: strField('Director'),
          planId: strField('growth_ngo'),
          subscriptionStatus: strField('active'),
        },
      },
    ],
    [
      'organizations/org_b',
      {
        fields: {
          id: strField('org_b'),
          name: strField('Beta Logistics NGO'),
          directorName: strField('Sara Ali'),
          directorTitle: strField('CEO'),
          planId: strField('growth_ngo'),
          subscriptionStatus: strField('active'),
        },
      },
    ],
    [
      'subscriptionPlans/growth_ngo',
      {
        fields: {
          id: strField('growth_ngo'),
          active: boolField(true),
          aiAnalysisEnabled: boolField(true),
        },
      },
    ],
    [
      'organizations/org_a/members/owner_a',
      {
        fields: {
          uid: strField('owner_a'),
          organizationId: strField('org_a'),
          status: strField('active'),
          role: strField('owner'),
          permissions: strArrayField([
            'manage_projects',
            'delete_projects',
            'manage_members',
            'export_reports',
            'run_ai',
          ]),
        },
      },
    ],
    [
      'organizations/org_a/members/pm_a',
      {
        fields: {
          uid: strField('pm_a'),
          organizationId: strField('org_a'),
          status: strField('active'),
          role: strField('project_manager'),
          permissions: strArrayField(['manage_projects', 'export_reports']),
        },
      },
    ],
    [
      'organizations/org_a/members/fa_a',
      {
        fields: {
          uid: strField('fa_a'),
          organizationId: strField('org_a'),
          status: strField('active'),
          role: strField('financial_analyst'),
          permissions: strArrayField(['analyze_crises', 'run_ai', 'manage_budgets', 'export_reports']),
        },
      },
    ],
    [
      'organizations/org_a/members/reviewer_a',
      {
        fields: {
          uid: strField('reviewer_a'),
          organizationId: strField('org_a'),
          status: strField('active'),
          role: strField('reviewer'),
          permissions: strArrayField(['export_reports']),
        },
      },
    ],
    [
      'organizations/org_a/members/viewer_a',
      {
        fields: {
          uid: strField('viewer_a'),
          organizationId: strField('org_a'),
          status: strField('active'),
          role: strField('viewer'),
          permissions: strArrayField([]),
        },
      },
    ],
    [
      'organizations/org_b/members/owner_b',
      {
        fields: {
          uid: strField('owner_b'),
          organizationId: strField('org_b'),
          status: strField('active'),
          role: strField('owner'),
          permissions: strArrayField(['manage_projects', 'manage_members', 'export_reports']),
        },
      },
    ],
  ]);
}

function makeSampleProject(): Project {
  return {
    id: 'proj_wheat_1',
    name: 'Taiz Emergency Wheat Stabilization',
    sector: 'humanitarian',
    originalBudget: 400000,
    currency: 'USD',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    progress: 40,
    status: 'active',
    description: 'Emergency food & water stabilization corridor.',
    updatedAt: '2026-06-05T10:00:00.000Z',
    activities: [
      {
        id: 'act_water_core',
        title: 'Critical Borehole Pump Rehabilitation',
        allocatedBudget: 200000,
        progress: 50,
        status: 'in_progress',
        priorityClass: 'critical',
        currency: 'USD',
        externalSource: 'asana',
        externalId: 'asana_task_1',
        externalUpdatedAt: '2026-06-01T10:00:00.000Z',
        updatedAt: '2026-06-01T10:00:00.000Z',
      },
      {
        id: 'act_admin_office',
        title: 'Regional Liaison Office Rent & Admin Travel',
        allocatedBudget: 100000,
        progress: 30,
        status: 'pending',
        priorityClass: 'admin',
        currency: 'USD',
        updatedAt: '2026-06-02T10:00:00.000Z',
      },
      {
        id: 'act_field_outreach',
        title: 'Community Training Workshops',
        allocatedBudget: 100000,
        progress: 20,
        status: 'pending',
        priorityClass: 'flexible',
        currency: 'USD',
        updatedAt: '2026-06-02T10:00:00.000Z',
      },
    ],
  };
}

describe('SIYAJ AI External Integrations & Financial Linkage Suite', () => {
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {
      TRELLO_CLIENT_ID: process.env.TRELLO_CLIENT_ID,
      TRELLO_CLIENT_SECRET: process.env.TRELLO_CLIENT_SECRET,
      TRELLO_WEBHOOK_SECRET: process.env.TRELLO_WEBHOOK_SECRET,
      ASANA_CLIENT_ID: process.env.ASANA_CLIENT_ID,
      ASANA_CLIENT_SECRET: process.env.ASANA_CLIENT_SECRET,
      ASANA_OAUTH_SCOPES: process.env.ASANA_OAUTH_SCOPES,
      ASANA_WEBHOOK_SECRET: process.env.ASANA_WEBHOOK_SECRET,
      SIYAJ_TOKEN_ENCRYPTION_KEY: process.env.SIYAJ_TOKEN_ENCRYPTION_KEY,
      SIYAJ_PERSISTENT_VAULT: process.env.SIYAJ_PERSISTENT_VAULT,
      PUBLIC_APP_URL: process.env.PUBLIC_APP_URL,
    };
  });

  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('1 & 2. Fail-closed readiness check and persistent vault gate block unconfigured OAuth without leaking secrets', async () => {
    delete process.env.TRELLO_CLIENT_ID;
    delete process.env.TRELLO_CLIENT_SECRET;
    delete process.env.ASANA_CLIENT_ID;
    delete process.env.ASANA_CLIENT_SECRET;
    delete process.env.SIYAJ_TOKEN_ENCRYPTION_KEY;
    delete process.env.SIYAJ_PERSISTENT_VAULT;

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('bad'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      const statusRes = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
        headers: { Authorization: 'Bearer owner-org-a' },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        vaultPersistent: boolean;
        providers: { asana: { envConfigured: boolean; missingEnvKeys: string[] } };
      };
      assert.equal(statusJson.vaultPersistent, false);
      assert.equal(statusJson.providers.asana.envConfigured, false);
      assert.ok(statusJson.providers.asana.missingEnvKeys.includes('ASANA_CLIENT_ID'));
      assert.ok(statusJson.providers.asana.missingEnvKeys.includes('SIYAJ_TOKEN_ENCRYPTION_KEY'));

      // Missing env -> 503 INTEGRATION_ENV_MISSING
      const authMissingEnv = await fetch(`${url}/api/integrations/asana/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(authMissingEnv.status, 503);
      const missingJson = (await authMissingEnv.json()) as { code: string };
      assert.equal(missingJson.code, 'INTEGRATION_ENV_MISSING');

      // Credentials present, key present, but vault is non-persistent -> 503 INTEGRATION_VAULT_NOT_PERSISTENT
      process.env.ASANA_CLIENT_ID = 'asana_client_test';
      process.env.ASANA_CLIENT_SECRET = 'asana_secret_test';
      process.env.SIYAJ_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY_HEX;
      const nonPersistRes = await fetch(`${url}/api/integrations/asana/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(nonPersistRes.status, 503);
      const nonPersistJson = (await nonPersistRes.json()) as { code: string };
      assert.equal(nonPersistJson.code, 'INTEGRATION_VAULT_NOT_PERSISTENT');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('3, 4, 5, 7, 8 & 17. Full Read-Only OAuth 2.0 + PKCE handshake, external projects list, 401 refresh, revoke & tenant isolation', async () => {
    process.env.ASANA_CLIENT_ID = 'asana_client_123';
    process.env.ASANA_CLIENT_SECRET = 'asana_super_secret';
    process.env.TRELLO_CLIENT_ID = 'trello_client_123';
    process.env.TRELLO_CLIENT_SECRET = 'trello_super_secret';
    process.env.SIYAJ_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY_HEX;
    process.env.PUBLIC_APP_URL = 'https://ais-dev-oqcjmk3gxf6v3uezrckdcs-155268316825.europe-west3.run.app';

    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const persistentVault = new EncryptedMemoryTokenVault({
      isPersistent: true,
      keyProvider: () => key,
    });

    let accessTokenCallCount = 0;
    let revokeCalled = false;
    let capturedCodeVerifier = '';

    const mockExternalFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      if (target === 'https://app.asana.com/-/oauth_token') {
        const bodyStr = String(init?.body || '');
        const params = new URLSearchParams(bodyStr);
        if (params.get('grant_type') === 'authorization_code') {
          capturedCodeVerifier = params.get('code_verifier') || '';
          return new Response(
            JSON.stringify({
              access_token: 'asana_expired_token_v1',
              refresh_token: 'asana_refresh_token_v1',
              expires_in: 3600,
              token_type: 'Bearer',
              scope: DEFAULT_ASANA_OAUTH_SCOPES_STRING,
            }),
            { status: 200 }
          );
        }
        if (params.get('grant_type') === 'refresh_token') {
          assert.equal(params.get('refresh_token'), 'asana_refresh_token_v1');
          return new Response(
            JSON.stringify({
              access_token: 'asana_fresh_token_v2',
              refresh_token: 'asana_refresh_token_v2',
              expires_in: 3600,
            }),
            { status: 200 }
          );
        }
      }

      if (target === 'https://app.asana.com/api/1.0/users/me') {
        const auth = (init?.headers as Record<string, string>)?.Authorization || '';
        accessTokenCallCount += 1;
        if (auth === 'Bearer asana_expired_token_v1' && accessTokenCallCount >= 2) {
          return new Response(JSON.stringify({ error: 'expired' }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            data: {
              gid: 'u_99',
              name: 'Mariam Ops',
              workspaces: [{ gid: 'ws_1', name: 'SIYAJ Yemen Relief' }],
            },
          }),
          { status: 200 }
        );
      }

      if (target.startsWith('https://app.asana.com/api/1.0/projects?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                gid: 'asana_proj_1',
                name: 'Taiz Water & Wheat Response',
                archived: false,
                workspace: { name: 'SIYAJ Yemen Relief' },
                permalink_url: 'https://app.asana.com/0/asana_proj_1',
              },
              {
                gid: 'asana_proj_archived',
                name: 'Old Archived Project',
                archived: true,
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target === 'https://app.asana.com/-/oauth_revoke') {
        revokeCalled = true;
        return new Response('{}', { status: 200 });
      }

      return new Response('{}', { status: 404 });
    };

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('invalid'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: persistentVault,
      encryptionKeyOverride: key,
      externalFetch: mockExternalFetch,
    });

    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // Viewer blocked from auth-url
      const viewerRes = await fetch(`${url}/api/integrations/asana/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer viewer-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(viewerRes.status, 403);

      // PM starts Trello 3LO URL with STRICT read-only scopes (NO write scopes)
      const trelloStart = await fetch(`${url}/api/integrations/trello/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pm-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(trelloStart.status, 200);
      const trelloData = (await trelloStart.json()) as { authUrl: string };
      assert.ok(trelloData.authUrl.startsWith('https://auth.atlassian.com/authorize'));
      assert.ok(trelloData.authUrl.includes('code_challenge_method=S256'));
      assert.equal(trelloData.authUrl.includes('write:'), false);
      assert.ok(trelloData.authUrl.includes('read%3Aboard%3Atrello'));

      const asanaStart = await fetch(`${url}/api/integrations/asana/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(asanaStart.status, 200);
      const asanaData = (await asanaStart.json()) as { authUrl: string };
      const parsedAuth = new URL(asanaData.authUrl);
      const state = parsedAuth.searchParams.get('state') || '';
      assert.ok(state.length >= 16);
      assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256');
      const requestedAsanaScopes = (parsedAuth.searchParams.get('scope') || '').split(' ').filter(Boolean);
      assert.deepEqual(requestedAsanaScopes, [...APPROVED_ASANA_OAUTH_SCOPES]);
      assert.equal(requestedAsanaScopes.some((s) => s.includes(':delete')), false);

      // Invalid state callback rejected with 400
      const badCb = await fetch(`${url}/api/integrations/asana/callback?code=abc&state=forged_state`);
      assert.equal(badCb.status, 400);
      const badHtml = await badCb.text();
      assert.ok(badHtml.includes('"status":"error"'));

      // Valid callback with trailing slash support (/callback/)
      const okCb = await fetch(
        `${url}/api/integrations/asana/callback/?code=valid_code_1&state=${encodeURIComponent(state)}`
      );
      assert.equal(okCb.status, 200);
      const okHtml = await okCb.text();
      assert.ok(okHtml.includes('SIYAJ_OAUTH_COMPLETE'));
      assert.ok(okHtml.includes('"status":"ok"'));
      assert.ok(capturedCodeVerifier.length >= 32);

      // Verify state is single-use (replay blocked)
      const replayCb = await fetch(
        `${url}/api/integrations/asana/callback?code=valid_code_1&state=${encodeURIComponent(state)}`
      );
      assert.equal(replayCb.status, 400);

      // Verify org_b cannot see org_a's connected Asana account or projects
      const orgBStatus = await fetch(`${url}/api/integrations/status?organizationId=org_b`, {
        headers: { Authorization: 'Bearer owner-org-b' },
      });
      const orgBJson = (await orgBStatus.json()) as {
        integrationMode: string;
        providers: { asana: { connected: boolean } };
      };
      assert.equal(orgBJson.integrationMode, 'import_only');
      assert.equal(orgBJson.providers.asana.connected, false);

      const orgBProjectsRes = await fetch(
        `${url}/api/integrations/asana/external-projects?organizationId=org_b`,
        { headers: { Authorization: 'Bearer owner-org-b' } }
      );
      assert.equal(orgBProjectsRes.status, 404);

      // Verify public status NEVER contains access_token or refresh_token
      const orgAStatus = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
        headers: { Authorization: 'Bearer owner-org-a' },
      });
      const orgAText = await orgAStatus.text();
      assert.equal(orgAText.includes('asana_expired_token_v1'), false);
      assert.equal(orgAText.includes('asana_refresh_token_v1'), false);
      assert.equal(orgAText.includes('Mariam Ops'), true);

      // Test connection triggers 401 -> refresh_token rotation -> retry -> 200
      const testRes = await fetch(`${url}/api/integrations/asana/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(testRes.status, 200);
      const testJson = (await testRes.json()) as { ok: boolean; tokenRefreshed: boolean };
      assert.equal(testJson.ok, true);
      assert.equal(testJson.tokenRefreshed, true);
      const storedAfterRefresh = await persistentVault.getConnection('org_a', 'asana');
      assert.equal(storedAfterRefresh?.accessToken, 'asana_fresh_token_v2');

      // Fetch real Asana projects list (archived projects filtered out)
      const extProjectsRes = await fetch(
        `${url}/api/integrations/asana/external-projects?organizationId=org_a`,
        { headers: { Authorization: 'Bearer pm-org-a' } }
      );
      assert.equal(extProjectsRes.status, 200);
      const extProjectsJson = (await extProjectsRes.json()) as {
        projects: Array<{ id: string; name: string }>;
      };
      assert.equal(extProjectsJson.projects.length, 1);
      assert.equal(extProjectsJson.projects[0].id, 'asana_proj_1');

      // Disconnect revokes upstream + wipes encrypted vault record
      const discRes = await fetch(`${url}/api/integrations/asana/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(discRes.status, 200);
      assert.equal(revokeCalled, true);
      assert.equal(await persistentVault.getConnection('org_a', 'asana'), null);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('6. AES-256-GCM vault binds AAD to organizationId:provider and blocks cross-tenant decryption', () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const bundle = encryptTokenRecord(
      {
        organizationId: 'org_a',
        provider: 'trello',
        accessToken: 'secret_tok',
        tokenType: 'Bearer',
        scopes: ['read:board:trello'],
        twoWayApprovedByOwner: false,
        connectedAt: '2026-06-01T00:00:00.000Z',
      },
      key
    );

    const decrypted = decryptTokenRecord(bundle, key, 'org_a', 'trello');
    assert.equal(decrypted.accessToken, 'secret_tok');

    // Cross-org decryption attempt must fail auth tag check
    assert.throws(() => decryptTokenRecord(bundle, key, 'org_b', 'trello'));
  });

  it('9 & 10. Field mapping protects SIYAJ local financial fields on re-import and never fabricates missing costs/duration/inflation', () => {
    const mappings = getDefaultFieldMappings();
    const project = makeSampleProject();

    // Brand-new import without financial custom fields -> zero cost, undefined duration/inflation (no fabrication!)
    const freshNoFinance = mapExternalTaskToSiyajActivity(
      {
        externalId: 'card_no_fin',
        provider: 'trello',
        title: 'Emergency Fuel Generator Overhaul ($50k Urgent)',
        statusRaw: 'In Progress',
        externalUrl: 'https://trello.com/c/card_no_fin',
        updatedAt: '2026-06-06T08:00:00.000Z',
      },
      undefined,
      'USD',
      mappings
    );
    assert.equal(freshNoFinance.allocatedBudget, 0);
    assert.equal(freshNoFinance.durationDays, undefined);
    assert.equal(freshNoFinance.inflationPct, undefined);
    assert.equal(freshNoFinance.priorityClass, undefined);
    assert.equal(freshNoFinance.progress, 0);

    // Re-import into existing SIYAJ activity with local user-entered financial values -> protected!
    const existingLocal = {
      ...project.activities[0],
      allocatedBudget: 250000,
      priorityClass: 'critical' as const,
      currency: 'EUR' as const,
      inflationPct: 18,
      fundingStatus: 'at_risk' as const,
    };
    const reimported = mapExternalTaskToSiyajActivity(
      {
        externalId: 'asana_task_1',
        provider: 'asana',
        title: 'Borehole Pump Phase II (Renamed in Asana)',
        statusRaw: 'Completed',
        completed: true,
        startDate: '2026-06-01',
        dueDate: '2026-06-11',
        externalUrl: 'https://app.asana.com/0/1/2',
        updatedAt: '2026-06-07T08:00:00.000Z',
        customFields: {
          budget_cost: 999,
          priority_class: 'admin',
          currency: 'TRY',
          inflation_pct: 5,
          funding_status: 'deferred',
        },
      },
      existingLocal,
      'USD',
      mappings
    );
    // Operational fields updated cleanly
    assert.equal(reimported.title, 'Borehole Pump Phase II (Renamed in Asana)');
    assert.equal(reimported.status, 'completed');
    assert.equal(reimported.durationDays, 10);
    // Financial fields strictly protected
    assert.equal(reimported.allocatedBudget, 250000);
    assert.equal(reimported.priorityClass, 'critical');
    assert.equal(reimported.currency, 'EUR');
    assert.equal(reimported.inflationPct, 18);
    assert.equal(reimported.fundingStatus, 'at_risk');

    // Outbound helper guard blocks financial fields by default without explicit approval
    const blockedPayload = buildSafeExternalExportPayload({
      provider: 'asana',
      activity: { ...project.activities[0], description: undefined, priorityClass: 'critical' },
      project,
      mappings,
      existingExternal: {
        externalId: 'asana_task_1',
        provider: 'asana',
        title: 'Old Title',
        description: 'Existing field notes in Asana must NOT be wiped',
        updatedAt: '2026-06-01T10:00:00.000Z',
      },
      verifiedCustomFieldKeys: ['budget_cost'],
    });
    assert.equal(blockedPayload.coreFields.description, undefined);
    assert.equal(blockedPayload.customFields.budget_cost, undefined);
    assert.deepEqual(blockedPayload.blockedFinancialFields, ['budget_cost']);

    // Emitted ONLY when explicit financial export approval is granted
    const approvedPayload = buildSafeExternalExportPayload({
      provider: 'asana',
      activity: { ...project.activities[0], description: undefined, priorityClass: 'critical' },
      project,
      mappings,
      existingExternal: {
        externalId: 'asana_task_1',
        provider: 'asana',
        title: 'Old Title',
        description: 'Existing field notes in Asana must NOT be wiped',
        updatedAt: '2026-06-01T10:00:00.000Z',
      },
      verifiedCustomFieldKeys: ['budget_cost'],
      allowFinancialFieldExport: true,
    });
    assert.equal(approvedPayload.coreFields.description, undefined);
    assert.equal(approvedPayload.customFields.budget_cost, 200000);
    assert.equal(approvedPayload.customFields.priority_class, undefined);
  });

  it('11, 12, 13 & 14. Strict IMPORT ONLY enforcement, deduplication on re-import, and blocking of export/two-way/outbound writes', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_a',
      provider: 'trello',
      accessToken: 'trello_tok',
      tokenType: 'Bearer',
      scopes: ['read:board:trello', 'read:organization:trello', 'read:member:trello'],
      twoWayApprovedByOwner: false,
      connectedAt: '2026-06-01T00:00:00.000Z',
    });

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('invalid'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      const project = makeSampleProject();

      // Test Import Preview & Execution
      const importRes = await fetch(`${url}/api/integrations/sync/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pm-org-a' },
        body: JSON.stringify({
          organizationId: 'org_a',
          provider: 'trello',
          mode: 'import',
          project,
          externalTasks: [
            {
              externalId: 'trello_card_new',
              provider: 'trello',
              title: 'Chlorine Dosing Tank Assembly',
              statusRaw: 'Doing',
              updatedAt: '2026-06-04T12:00:00.000Z',
            },
          ],
        }),
      });
      assert.equal(importRes.status, 200);
      const importBody = (await importRes.json()) as {
        plan: {
          importedCount: number;
          skippedCount: number;
          nextActivities: Project['activities'];
          allowExternalDeleteEnforcedFalse: boolean;
        };
      };
      assert.equal(importBody.plan.importedCount, 1);
      assert.equal(importBody.plan.allowExternalDeleteEnforcedFalse, true);

      // Repeated import with identical task must deduplicate & skip without creating duplicates
      const updatedProj: Project = {
        ...project,
        activities: importBody.plan.nextActivities,
      };
      const repeatRes = await fetch(`${url}/api/integrations/sync/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pm-org-a' },
        body: JSON.stringify({
          organizationId: 'org_a',
          provider: 'trello',
          mode: 'import',
          project: updatedProj,
          externalTasks: [
            {
              externalId: 'trello_card_new',
              provider: 'trello',
              title: 'Chlorine Dosing Tank Assembly',
              statusRaw: 'Doing',
              updatedAt: '2026-06-04T12:00:00.000Z',
            },
          ],
        }),
      });
      assert.equal(repeatRes.status, 200);
      const repeatBody = (await repeatRes.json()) as {
        plan: { importedCount: number; updatedCount: number; skippedCount: number; nextActivities: Project['activities'] };
      };
      assert.equal(repeatBody.plan.importedCount, 0);
      assert.equal(repeatBody.plan.skippedCount, 1);
      assert.equal(
        repeatBody.plan.nextActivities.filter((a) => a.externalId === 'trello_card_new').length,
        1
      );

      // Export, Two-Way, and two-way-approval MUST all return 403 IMPORT_ONLY_MODE_ENFORCED
      for (const badMode of ['export', 'two_way'] as const) {
        const blockedRes = await fetch(`${url}/api/integrations/sync/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
          body: JSON.stringify({
            organizationId: 'org_a',
            provider: 'trello',
            mode: badMode,
            project,
            externalTasks: [],
          }),
        });
        assert.equal(blockedRes.status, 403);
        assert.equal(((await blockedRes.json()) as { code: string }).code, 'IMPORT_ONLY_MODE_ENFORCED');
      }

      const approvalBlocked = await fetch(`${url}/api/integrations/trello/two-way-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a', approved: true }),
      });
      assert.equal(approvalBlocked.status, 403);
      assert.equal(((await approvalBlocked.json()) as { code: string }).code, 'IMPORT_ONLY_MODE_ENFORCED');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('15. Retry & Rate-Limit (429) backoff retries transient failures cleanly', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const result = await executeWithRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('HTTP_429_rate_limit');
        return 'ok';
      },
      {
        maxRetries: 3,
        sleepFn: async (ms) => {
          sleeps.push(ms);
        },
      }
    );
    assert.equal(result, 'ok');
    assert.equal(attempts, 3);
    assert.equal(sleeps.length, 2);

    const plan = computeSyncPlan({
      provider: 'asana',
      organizationId: 'org_a',
      mode: 'import',
      project: makeSampleProject(),
      externalTasks: [],
      mappings: getDefaultFieldMappings(),
      verifiedCustomFieldKeys: [],
    });
    assert.equal(plan.allowExternalDeleteEnforcedFalse, true);
    assert.equal(plan.importedCount, 0);
  });

  it('16. Webhooks are disabled in IMPORT ONLY runtime while HMAC signature verifier stays intact', async () => {
    process.env.ASANA_WEBHOOK_SECRET = 'asana_hook_secret_xyz';
    process.env.TRELLO_WEBHOOK_SECRET = 'trello_hook_secret_xyz';
    process.env.PUBLIC_APP_URL = 'https://ais-dev-oqcjmk3gxf6v3uezrckdcs-155268316825.europe-west3.run.app';
    delete process.env.SIYAJ_ENABLE_WEBHOOKS;

    const app = createSiyajApp();
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      const disabledHook = await fetch(`${url}/api/integrations/webhooks/asana`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(disabledHook.status, 503);
      assert.equal(
        ((await disabledHook.json()) as { code: string }).code,
        'WEBHOOKS_DISABLED_IN_IMPORT_ONLY'
      );

      // Unit verification of HMAC signature validator
      const payloadStr = JSON.stringify({ events: [{ resource: { gid: 't1' } }] });
      const cbUrl = 'https://ais-dev-oqcjmk3gxf6v3uezrckdcs-155268316825.europe-west3.run.app/api/integrations/webhooks/trello';
      const trelloSig = crypto
        .createHmac('sha1', 'trello_hook_secret_xyz')
        .update(`${payloadStr}${cbUrl}`, 'utf8')
        .digest('base64');
      assert.equal(
        verifyWebhookSignature({
          provider: 'trello',
          rawBody: payloadStr,
          signatureHeader: trelloSig,
          secret: 'trello_hook_secret_xyz',
          callbackUrl: cbUrl,
        }),
        true
      );
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('18. End-to-End Task -> Financial Engine -> Shock Simulator -> Budget Adoption protects Critical deliverables', () => {
    const project = makeSampleProject();
    const categories = buildCategoriesFromProjectActivities(
      project.activities,
      project.originalBudget,
      'en'
    );

    assert.equal(categories.length, 3);
    assert.equal(categories.reduce((s, c) => s + c.revisedAmount, 0), 400000);
    assert.equal(categories[0].priorityClass, 'critical');
    assert.equal(categories[1].priorityClass, 'flexible');
    assert.equal(categories[2].priorityClass, 'admin');

    const shockParams = {
      inflationPct: 20,
      delayDays: 30,
      adminReductionCapPct: 30,
      availableCeilingOverride: 400000,
    };

    const engine = runShockAndReallocationEngine(project, categories, shockParams, 'en');
    const balancedMetric = engine.scenarios.find((s) => s.type === 'balanced')!;
    const adopted = applyScenarioToBudgetCategories(
      project,
      categories,
      {
        type: 'balanced',
        title: balancedMetric.titleEn,
        summary: balancedMetric.summaryEn,
        assumptions: ['Verified field baseline'],
        risks: ['Fuel price volatility'],
        tradeOffs: [balancedMetric.tradeOffEn],
        timelineExtensionDays: Math.max(0, balancedMetric.adjustedDurationDays - 300),
        recommendedAvailableCeilingRatio: balancedMetric.recommendedCeilingRatio,
        recommendedActions: [],
        budgetAdjustments: categories.map((c) => ({
          categoryKey: c.key,
          categoryLabel: c.label,
          recommendedSharePct: balancedMetric.categoryWeightsPct[c.key] ?? 33,
          rationale: 'Engine pivot weighting',
        })),
      },
      shockParams,
      'en'
    );

    const sumAdopted = adopted.categories.reduce((s, c) => s + c.revisedAmount, 0);
    assert.ok(sumAdopted > 0);
    assert.ok(adopted.categories[0].revisedAmount >= categories[0].originalAmount);
    assert.ok(adopted.categories[0].revisedAmount > adopted.categories[2].revisedAmount);
  });

  it('19. Role-based Integrations Access Control allows viewer read-only status (even with empty permissions) while blocking mutations, imports, mappings, and logs', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_a',
      provider: 'asana',
      accessToken: 'asana_secret_tok',
      tokenType: 'Bearer',
      scopes: ['users:read', 'projects:read', 'tasks:read'],
      accountName: 'Org A Ops',
      workspaceName: 'Relief Workspace',
      twoWayApprovedByOwner: false,
      connectedAt: '2026-06-01T00:00:00.000Z',
    });

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('bad'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // Viewer (with permissions: []) CAN read integration status without secret exposure
      const viewerStatus = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
        headers: { Authorization: 'Bearer viewer-org-a' },
      });
      assert.equal(viewerStatus.status, 200);
      const viewerStatusText = await viewerStatus.text();
      assert.equal(viewerStatusText.includes('asana_secret_tok'), false);
      assert.equal(viewerStatusText.includes('Org A Ops'), true);

      // Viewer MUST be blocked (403) from mappings, logs, external projects, connect, test, disconnect, preview, import, and two-way approval
      const viewerBlockedGets = [
        `${url}/api/integrations/mappings?organizationId=org_a`,
        `${url}/api/integrations/logs?organizationId=org_a`,
        `${url}/api/integrations/asana/external-projects?organizationId=org_a`,
      ];
      for (const endpoint of viewerBlockedGets) {
        const res = await fetch(endpoint, { headers: { Authorization: 'Bearer viewer-org-a' } });
        assert.equal(res.status, 403, `Expected 403 for viewer GET ${endpoint}`);
        assert.equal(((await res.json()) as { code: string }).code, 'INSUFFICIENT_ROLE');
      }

      const project = makeSampleProject();
      const viewerBlockedMutations: Array<{ path: string; method: string; body: unknown }> = [
        { path: '/api/integrations/mappings', method: 'PUT', body: { organizationId: 'org_a', mappings: getDefaultFieldMappings() } },
        { path: '/api/integrations/asana/auth-url', method: 'POST', body: { organizationId: 'org_a' } },
        { path: '/api/integrations/asana/test', method: 'POST', body: { organizationId: 'org_a' } },
        { path: '/api/integrations/asana/disconnect', method: 'POST', body: { organizationId: 'org_a' } },
        { path: '/api/integrations/sync/preview', method: 'POST', body: { organizationId: 'org_a', provider: 'asana', mode: 'import', project, externalTasks: [] } },
        { path: '/api/integrations/sync/execute', method: 'POST', body: { organizationId: 'org_a', provider: 'asana', mode: 'import', project, externalTasks: [] } },
        { path: '/api/integrations/asana/two-way-approval', method: 'POST', body: { organizationId: 'org_a', approved: true } },
      ];
      for (const reqSpec of viewerBlockedMutations) {
        const res = await fetch(`${url}${reqSpec.path}`, {
          method: reqSpec.method,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer viewer-org-a' },
          body: JSON.stringify(reqSpec.body),
        });
        assert.equal(res.status, 403, `Expected 403 for viewer ${reqSpec.method} ${reqSpec.path}`);
        assert.equal(((await res.json()) as { code: string }).code, 'INSUFFICIENT_ROLE');
      }

      // Financial analyst & reviewer permissions are NOT expanded: can read status/mappings/logs, CANNOT configure or import
      for (const readOnlyToken of ['fa-org-a', 'reviewer-org-a']) {
        const st = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
          headers: { Authorization: `Bearer ${readOnlyToken}` },
        });
        assert.equal(st.status, 200);
        const mp = await fetch(`${url}/api/integrations/mappings?organizationId=org_a`, {
          headers: { Authorization: `Bearer ${readOnlyToken}` },
        });
        assert.equal(mp.status, 200);
        const lg = await fetch(`${url}/api/integrations/logs?organizationId=org_a`, {
          headers: { Authorization: `Bearer ${readOnlyToken}` },
        });
        assert.equal(lg.status, 200);

        const blockedTest = await fetch(`${url}/api/integrations/asana/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readOnlyToken}` },
          body: JSON.stringify({ organizationId: 'org_a' }),
        });
        assert.equal(blockedTest.status, 403);
        const blockedSync = await fetch(`${url}/api/integrations/sync/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readOnlyToken}` },
          body: JSON.stringify({ organizationId: 'org_a', provider: 'asana', mode: 'import', project, externalTasks: [] }),
        });
        assert.equal(blockedSync.status, 403);
      }

      // Cross-org viewer cannot read org_a status
      const crossOrgStatus = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
        headers: { Authorization: 'Bearer owner-org-b' },
      });
      assert.equal(crossOrgStatus.status, 403);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('20. Full Trello OAuth 2.0 3LO (audience=api.trello.com) handshake, boards/cards/lists import, 401 refresh & honest disconnect', async () => {
    process.env.TRELLO_CLIENT_ID = 'trello_client_free_123';
    process.env.TRELLO_CLIENT_SECRET = 'trello_secret_free_456';
    process.env.SIYAJ_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY_HEX;
    process.env.PUBLIC_APP_URL = 'https://siyaj-ai.onrender.com';

    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const persistentVault = new EncryptedMemoryTokenVault({
      isPersistent: true,
      keyProvider: () => key,
    });

    let trelloMeCalls = 0;
    const mockTrelloFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      if (target === 'https://auth.atlassian.com/oauth/token') {
        const body = JSON.parse(String(init?.body || '{}')) as {
          grant_type?: string;
          refresh_token?: string;
          code_verifier?: string;
        };
        if (body.grant_type === 'authorization_code') {
          assert.ok((body.code_verifier || '').length >= 32);
          return new Response(
            JSON.stringify({
              access_token: 'trello_tok_v1',
              refresh_token: 'trello_ref_v1',
              expires_in: 3600,
              token_type: 'Bearer',
              scope: 'read:board:trello read:organization:trello read:member:trello offline_access',
            }),
            { status: 200 }
          );
        }
        if (body.grant_type === 'refresh_token') {
          assert.equal(body.refresh_token, 'trello_ref_v1');
          return new Response(
            JSON.stringify({
              access_token: 'trello_tok_v2',
              refresh_token: 'trello_ref_v2',
              expires_in: 3600,
            }),
            { status: 200 }
          );
        }
      }

      if (target === 'https://api.trello.com/1/members/me?fields=id,fullName,username') {
        trelloMeCalls += 1;
        const auth = (init?.headers as Record<string, string>)?.Authorization || '';
        if (auth === 'Bearer trello_tok_v1' && trelloMeCalls >= 2) {
          return new Response('unauthorized', { status: 401 });
        }
        return new Response(
          JSON.stringify({ id: 'mem_1', fullName: 'Huda Relief Coordinator', username: 'huda_yemen' }),
          { status: 200 }
        );
      }

      if (target === 'https://api.trello.com/1/members/me/organizations?fields=id,displayName,name') {
        return new Response(
          JSON.stringify([{ id: 'torg_1', displayName: 'Aden Humanitarian Ops', name: 'aden_ops' }]),
          { status: 200 }
        );
      }

      if (target === 'https://api.trello.com/1/members/me/boards?fields=id,name,url,closed,idOrganization') {
        return new Response(
          JSON.stringify([
            {
              id: 'board_aden_1',
              name: 'Aden Solar Water Stations',
              url: 'https://trello.com/b/board_aden_1',
              closed: false,
              idOrganization: 'torg_1',
            },
            {
              id: 'board_closed',
              name: 'Archived 2024 Board',
              closed: true,
              idOrganization: 'torg_1',
            },
          ]),
          { status: 200 }
        );
      }

      if (target.startsWith('https://api.trello.com/1/boards/board_aden_1/cards?')) {
        return new Response(
          JSON.stringify([
            {
              id: 'card_101',
              name: 'Install Solar Inverter Bank A',
              desc: 'Procurement & field commissioning',
              due: '2026-08-15T00:00:00.000Z',
              start: '2026-07-01T00:00:00.000Z',
              dateLastActivity: '2026-07-10T10:00:00.000Z',
              shortUrl: 'https://trello.com/c/card_101',
              closed: false,
              idList: 'list_in_progress',
              labels: [{ name: 'High', color: 'red' }],
              members: [{ fullName: 'Eng. Sami' }],
            },
          ]),
          { status: 200 }
        );
      }

      if (target === 'https://api.trello.com/1/boards/board_aden_1/lists?fields=id,name') {
        return new Response(
          JSON.stringify([{ id: 'list_in_progress', name: 'In Progress' }]),
          { status: 200 }
        );
      }

      return new Response('not found', { status: 404 });
    };

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('invalid'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: persistentVault,
      encryptionKeyOverride: key,
      externalFetch: mockTrelloFetch,
    });

    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // 1. Auth URL must use official Trello audience=api.trello.com + Render callback URL
      const authUrlRes = await fetch(`${url}/api/integrations/trello/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(authUrlRes.status, 200);
      const authJson = (await authUrlRes.json()) as { authUrl: string; redirectUri: string };
      assert.equal(authJson.redirectUri, 'https://siyaj-ai.onrender.com/api/integrations/trello/callback');
      const parsedAuth = new URL(authJson.authUrl);
      assert.equal(parsedAuth.origin, 'https://auth.atlassian.com');
      assert.equal(parsedAuth.searchParams.get('audience'), 'api.trello.com');
      assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256');
      const state = parsedAuth.searchParams.get('state')!;
      assert.ok(state.length > 10);

      // 2. Callback exchanges code + queries api.trello.com/1 directly
      const cbRes = await fetch(
        `${url}/api/integrations/trello/callback?code=trello_auth_code&state=${encodeURIComponent(state)}`
      );
      assert.equal(cbRes.status, 200);

      // 3. Test connection triggers 401 -> automatic token rotation
      const testRes = await fetch(`${url}/api/integrations/trello/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(testRes.status, 200);
      const testJson = (await testRes.json()) as {
        ok: boolean;
        tokenRefreshed: boolean;
        accountName: string;
        workspaceName: string;
      };
      assert.equal(testJson.ok, true);
      assert.equal(testJson.tokenRefreshed, true);
      assert.equal(testJson.accountName, 'Huda Relief Coordinator');
      assert.equal(testJson.workspaceName, 'Aden Humanitarian Ops');

      // 4. List open Trello boards (archived excluded)
      const boardsRes = await fetch(`${url}/api/integrations/trello/external-projects?organizationId=org_a`, {
        headers: { Authorization: 'Bearer owner-org-a' },
      });
      assert.equal(boardsRes.status, 200);
      const boardsJson = (await boardsRes.json()) as {
        projects: Array<{ id: string; name: string; workspaceName?: string }>;
      };
      assert.equal(boardsJson.projects.length, 1);
      assert.equal(boardsJson.projects[0].id, 'board_aden_1');
      assert.equal(boardsJson.projects[0].workspaceName, 'Aden Humanitarian Ops');

      // 5. Execute real Trello board card import -> binds project & updates counts in status
      const project = makeSampleProject();
      const execRes = await fetch(`${url}/api/integrations/sync/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({
          organizationId: 'org_a',
          provider: 'trello',
          mode: 'import',
          project,
          externalProjectId: 'board_aden_1',
          externalProjectName: 'Aden Solar Water Stations',
          externalWorkspaceName: 'Aden Humanitarian Ops',
        }),
      });
      assert.equal(execRes.status, 200);
      const execJson = (await execRes.json()) as {
        plan: { importedCount: number; nextActivities: Project['activities'] };
      };
      assert.equal(execJson.plan.importedCount, 1);
      const importedCard = execJson.plan.nextActivities.find((a) => a.externalId === 'card_101');
      assert.ok(importedCard);
      assert.equal(importedCard.externalSource, 'trello');
      assert.equal(importedCard.status, 'in_progress');
      assert.equal(importedCard.assignee, 'Eng. Sami');

      // Verify status reflects connected state + linkedProjectsCount + importedTasksCount
      const statusRes = await fetch(`${url}/api/integrations/status?organizationId=org_a`, {
        headers: { Authorization: 'Bearer owner-org-a' },
      });
      const statusJson = (await statusRes.json()) as {
        providers: {
          trello: {
            connectionState: string;
            linkedProjectsCount: number;
            importedTasksCount: number;
          };
        };
      };
      assert.equal(statusJson.providers.trello.connectionState, 'connected');
      assert.equal(statusJson.providers.trello.linkedProjectsCount, 1);
      assert.equal(statusJson.providers.trello.importedTasksCount, 1);

      // 6. Disconnect removes local encrypted token and honestly surfaces Trello manual revoke URL
      const discRes = await fetch(`${url}/api/integrations/trello/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({ organizationId: 'org_a' }),
      });
      assert.equal(discRes.status, 200);
      const discJson = (await discRes.json()) as {
        connected: boolean;
        revokedUpstream: boolean;
        manualRevokeUrl?: string;
      };
      assert.equal(discJson.connected, false);
      assert.equal(discJson.revokedUpstream, false);
      assert.equal(discJson.manualRevokeUrl, 'https://trello.com/u/my/account');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('21. Free FirestoreEncryptedTokenVault stores AES-256-GCM ciphertext only, enforces AAD isolation, and persists logs/mappings without paid PostgreSQL', async () => {
    process.env.SIYAJ_PERSISTENT_VAULT = 'true';
    delete process.env.DATABASE_URL;
    process.env.SIYAJ_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY_HEX;

    const fakeFirestoreStore = new Map<string, { name: string; fields: Record<string, unknown> }>();
    const recordedPayloads: string[] = [];

    const mockFirestoreFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const bodyStr = init?.body ? String(init.body) : '';
      if (bodyStr) recordedPayloads.push(bodyStr);

      if (target.endsWith(':commit') && method === 'POST') {
        const payload = JSON.parse(bodyStr) as {
          writes: Array<{
            update?: { name: string; fields: Record<string, unknown> };
            delete?: string;
          }>;
        };
        for (const w of payload.writes || []) {
          if (w.update) {
            fakeFirestoreStore.set(w.update.name, {
              name: w.update.name,
              fields: w.update.fields,
            });
          } else if (w.delete) {
            fakeFirestoreStore.delete(w.delete);
          }
        }
        return new Response(JSON.stringify({ writeResults: [] }), { status: 200 });
      }

      if (target.endsWith(':runQuery') && method === 'POST') {
        const docs = Array.from(fakeFirestoreStore.values())
          .filter((d) => d.name.includes('/integrationSyncLogs/'))
          .map((document) => ({ document }));
        return new Response(JSON.stringify(docs), { status: 200 });
      }

      if (method === 'GET') {
        const docName = target.replace('https://firestore.googleapis.com/v1/', '');
        const found = fakeFirestoreStore.get(docName);
        if (!found) return new Response('not found', { status: 404 });
        return new Response(JSON.stringify(found), { status: 200 });
      }

      return new Response('not found', { status: 404 });
    };

    // Resolver selects 100% free firestore_encrypted with NO DATABASE_URL!
    const resolved = resolveRuntimeTokenVault({
      firestoreProjectId: 'test-free-proj',
      firestoreDatabaseId: 'test-db',
      fetchImpl: mockFirestoreFetch,
    });
    assert.equal(resolved.backend, 'firestore_encrypted');
    assert.equal(resolved.vault.isPersistent, true);
    assert.ok(resolved.vault instanceof FirestoreEncryptedTokenVault);

    const auth = { idToken: 'user-firebase-jwt', actorUid: 'u_owner_a' };
    await resolved.vault.saveConnection(
      {
        organizationId: 'org_a',
        provider: 'asana',
        accessToken: 'SUPER_SECRET_ASANA_ACCESS_TOKEN_999',
        refreshToken: 'SUPER_SECRET_ASANA_REFRESH_TOKEN_888',
        tokenType: 'Bearer',
        scopes: ['users:read', 'projects:read', 'tasks:read'],
        accountName: 'Free Tier Manager',
        workspaceName: 'Yemen Relief',
        twoWayApprovedByOwner: false,
        connectedAt: '2026-06-01T00:00:00.000Z',
      },
      auth
    );

    // Zero plaintext token leakage in ANY Firestore REST payload!
    const allWireData = recordedPayloads.join('\n');
    assert.equal(allWireData.includes('SUPER_SECRET_ASANA_ACCESS_TOKEN_999'), false);
    assert.equal(allWireData.includes('SUPER_SECRET_ASANA_REFRESH_TOKEN_888'), false);

    // Public summary reads integrationStatus without touching secrets
    const summary = await resolved.vault.getPublicSummary('org_a', 'asana', auth);
    assert.equal(summary.connected, true);
    assert.equal(summary.accountName, 'Free Tier Manager');
    assert.equal(summary.workspaceName, 'Yemen Relief');

    // Full connection decrypts cleanly for org_a
    const restored = await resolved.vault.getConnection('org_a', 'asana', auth);
    assert.equal(restored?.accessToken, 'SUPER_SECRET_ASANA_ACCESS_TOKEN_999');
    assert.equal(restored?.refreshToken, 'SUPER_SECRET_ASANA_REFRESH_TOKEN_888');

    // Cross-tenant ciphertext swap fails AES-GCM AAD verification!
    const orgASecretKey = Array.from(fakeFirestoreStore.keys()).find((k) =>
      k.includes('/organizations/org_a/integrationSecrets/asana')
    )!;
    const tamperedKey = orgASecretKey.replace('/organizations/org_a/', '/organizations/org_b/');
    fakeFirestoreStore.set(tamperedKey, fakeFirestoreStore.get(orgASecretKey)!);
    await assert.rejects(() => resolved.vault.getConnection('org_b', 'asana', auth));

    // Persistent sync logs & field mappings round-trip cleanly
    await resolved.vault.saveFieldMappings!('org_a', getDefaultFieldMappings(), auth);
    const loadedMappings = await resolved.vault.getFieldMappings!('org_a', auth);
    assert.equal(loadedMappings?.length, 17);

    await resolved.vault.appendSyncLog!(
      'org_a',
      {
        id: 'sync_log_1',
        provider: 'asana',
        projectId: 'proj_1',
        mode: 'import',
        status: 'completed',
        importedCount: 3,
        updatedCount: 1,
        skippedCount: 0,
        exportedCount: 0,
        conflictCount: 0,
        failedCount: 0,
        startedAt: '2026-06-01T10:00:00.000Z',
        finishedAt: '2026-06-01T10:00:02.000Z',
        actorUid: 'u_owner_a',
        errors: [],
      },
      auth
    );
    const loadedLogs = await resolved.vault.listSyncLogs!('org_a', auth);
    assert.equal(loadedLogs.length, 1);
    assert.equal(loadedLogs[0].importedCount, 3);

    // Delete cleans both secret and status docs
    const deleted = await resolved.vault.deleteConnection('org_a', 'asana', auth);
    assert.equal(deleted, true);
    assert.equal((await resolved.vault.getPublicSummary('org_a', 'asana', auth)).connected, false);
  });

  it('22. Rate-limit 429 Retry-After header parsing and retry backoff honor upstream delay', async () => {
    assert.equal(parseRetryAfterMs('2'), 2000);
    assert.equal(parseRetryAfterMs('0'), 0);
    assert.equal(parseRetryAfterMs(null), undefined);

    const observedDelays: number[] = [];
    let attempt = 0;
    const result = await executeWithRetry(
      async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new UpstreamHttpError(429, 'HTTP_429', parseRetryAfterMs('3'));
        }
        return 'ok_after_429';
      },
      {
        maxRetries: 2,
        sleepFn: async (ms) => {
          observedDelays.push(ms);
        },
      }
    );
    assert.equal(result, 'ok_after_429');
    assert.deepEqual(observedDelays, [3000]);
  });

  it('23. Import conflict detection, explicit resolution & cross-tenant project spoofing protection', async () => {
    const project = makeSampleProject();
    project.organizationId = 'org_a';
    project.activities[0] = {
      ...project.activities[0],
      externalSource: 'trello',
      externalId: 'card_conflict_1',
      title: 'Local Edited Water Tank Activity',
      status: 'delayed',
      allocatedBudget: 72000,
      priorityClass: 'critical',
      updatedAt: '2026-06-12T12:00:00.000Z',
      externalUpdatedAt: '2026-06-10T08:00:00.000Z',
    };

    const incomingExt = [
      {
        externalId: 'card_conflict_1',
        provider: 'trello' as const,
        title: 'External Renamed Water Tank Card',
        statusRaw: 'In Progress',
        completed: false,
        updatedAt: '2026-06-13T09:00:00.000Z',
      },
    ];

    // Without resolution -> conflict surfaced & local edit preserved (never silently overwritten!)
    const conflictPlan = computeSyncPlan({
      provider: 'trello',
      organizationId: 'org_a',
      mode: 'import',
      project,
      externalTasks: incomingExt,
      mappings: getDefaultFieldMappings(),
      verifiedCustomFieldKeys: [],
      detectImportConflicts: true,
    });
    assert.equal(conflictPlan.conflicts.length, 1);
    assert.equal(conflictPlan.nextActivities[0].title, 'Local Edited Water Tank Activity');

    const conflictId = conflictPlan.conflicts[0].conflictId;

    // Resolving keep_siyaj preserves local title & status
    const keepLocalPlan = computeSyncPlan({
      provider: 'trello',
      organizationId: 'org_a',
      mode: 'import',
      project,
      externalTasks: incomingExt,
      mappings: getDefaultFieldMappings(),
      verifiedCustomFieldKeys: [],
      detectImportConflicts: true,
      conflictResolutions: { [conflictId]: 'keep_siyaj' },
    });
    assert.equal(keepLocalPlan.conflicts.length, 0);
    assert.equal(keepLocalPlan.skippedCount, 1);
    assert.equal(keepLocalPlan.nextActivities[0].title, 'Local Edited Water Tank Activity');

    // Resolving keep_external updates operational title/status while protecting financial fields
    const keepExternalPlan = computeSyncPlan({
      provider: 'trello',
      organizationId: 'org_a',
      mode: 'import',
      project,
      externalTasks: incomingExt,
      mappings: getDefaultFieldMappings(),
      verifiedCustomFieldKeys: [],
      detectImportConflicts: true,
      conflictResolutions: { [conflictId]: 'keep_external' },
    });
    assert.equal(keepExternalPlan.conflicts.length, 0);
    assert.equal(keepExternalPlan.updatedCount, 1);
    assert.equal(keepExternalPlan.nextActivities[0].title, 'External Renamed Water Tank Card');
    assert.equal(keepExternalPlan.nextActivities[0].allocatedBudget, 72000);
    assert.equal(keepExternalPlan.nextActivities[0].priorityClass, 'critical');

    // Cross-tenant project spoofing (org_a user submitting project belonging to org_b) -> 403
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_a',
      provider: 'trello',
      accessToken: 'tok_a',
      tokenType: 'Bearer',
      scopes: ['read:board:trello'],
      twoWayApprovedByOwner: false,
      connectedAt: new Date().toISOString(),
    });
    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('invalid'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const spoofedProject = { ...makeSampleProject(), organizationId: 'org_b' };
      const res = await fetch(`${url}/api/integrations/sync/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({
          organizationId: 'org_a',
          provider: 'trello',
          mode: 'import',
          project: spoofedProject,
          externalTasks: [],
        }),
      });
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { code: string }).code, 'CROSS_TENANT_PROJECT_FORBIDDEN');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('24. Asana OAuth scopes enforce exact 8 granular scopes, block delete/extra scopes, and fetch custom_fields + tags.name', async () => {
    const expectedScopes =
      'users:read workspaces:read projects:read projects:write tasks:read tasks:write custom_fields:read tags:read';

    // Default when env is unset -> exact 8 approved scopes
    delete process.env.ASANA_OAUTH_SCOPES;
    assert.equal(resolveAsanaOAuthScopes(), expectedScopes);

    // Strip any delete scopes or unapproved extra scopes even if misconfigured in env
    process.env.ASANA_OAUTH_SCOPES =
      'users:read tasks:delete projects:delete attachments:write workspaces:read projects:read projects:write tasks:read tasks:write custom_fields:read tags:read tags:write';
    assert.equal(resolveAsanaOAuthScopes(), expectedScopes);

    // Authorize URL includes PKCE, state, exact 8 scopes, and zero delete scopes
    const authUrl = buildProviderAuthorizeUrl({
      provider: 'asana',
      clientId: 'asana_client_prod',
      redirectUri: 'https://siyaj-ai.onrender.com/api/integrations/asana/callback',
      state: 'state_token_1234567890',
      codeChallenge: 'pkce_challenge_xyz',
    });
    const parsed = new URL(authUrl);
    assert.equal(parsed.origin + parsed.pathname, 'https://app.asana.com/-/oauth_authorize');
    assert.equal(parsed.searchParams.get('scope'), expectedScopes);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('code_challenge'), 'pkce_challenge_xyz');
    assert.equal(parsed.searchParams.get('state'), 'state_token_1234567890');
    assert.equal(parsed.searchParams.get('redirect_uri'), 'https://siyaj-ai.onrender.com/api/integrations/asana/callback');
    assert.equal((parsed.searchParams.get('scope') || '').includes(':delete'), false);

    // Asana task fetch requests both custom_fields and tags.name and maps priority from tag fallback
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_a',
      provider: 'asana',
      accessToken: 'asana_tok_scopes',
      tokenType: 'Bearer',
      scopes: [...APPROVED_ASANA_OAUTH_SCOPES],
      twoWayApprovedByOwner: false,
      connectedAt: new Date().toISOString(),
    });

    let capturedTasksUrl = '';
    const mockAsanaFetch: typeof fetch = async (input) => {
      const target = String(input);
      if (target.includes('/api/1.0/projects/asana_proj_99/tasks')) {
        capturedTasksUrl = target;
        return new Response(
          JSON.stringify({
            data: [
              {
                gid: 'asana_task_cf_tag',
                name: 'Inspect Solar Water Pump',
                notes: 'Verify pressure valve',
                completed: false,
                due_on: '2026-08-15',
                modified_at: '2026-07-01T12:00:00.000Z',
                permalink_url: 'https://app.asana.com/0/asana_proj_99/asana_task_cf_tag',
                assignee: { name: 'Salma Eng' },
                memberships: [{ section: { name: 'In Progress' } }],
                tags: [{ gid: 'tag_1', name: 'High' }, { gid: 'tag_2', name: 'WASH' }],
                custom_fields: [
                  { name: 'SIYAJ Budget Cost', number_value: 14500 },
                  { name: 'SIYAJ Priority Class', enum_value: { name: 'critical' } },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const docs = buildBaseDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TEST_TOKENS[tok] || (() => { throw new Error('invalid'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
      externalFetch: mockAsanaFetch,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const previewRes = await fetch(`${url}/api/integrations/sync/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-org-a' },
        body: JSON.stringify({
          organizationId: 'org_a',
          provider: 'asana',
          mode: 'import',
          project: makeSampleProject(),
          externalProjectId: 'asana_proj_99',
        }),
      });
      assert.equal(previewRes.status, 200);
      assert.ok(capturedTasksUrl.includes('custom_fields'));
      assert.ok(capturedTasksUrl.includes('tags.name'));
      const previewJson = (await previewRes.json()) as {
        plan: { nextActivities: Array<{ externalId?: string; priority?: string; allocatedBudget: number; priorityClass?: string }> };
      };
      const imported = previewJson.plan.nextActivities.find((a) => a.externalId === 'asana_task_cf_tag');
      assert.ok(imported);
      assert.equal(imported.priority, 'high');
      assert.equal(imported.allocatedBudget, 14500);
      assert.equal(imported.priorityClass, 'critical');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
