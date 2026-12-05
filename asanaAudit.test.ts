/**
 * SIYAJ AI — Asana Pre-Activation Audit & Verification Suite
 *
 * Verifies:
 * 1. Real Asana read paths (/users/me, /projects, /projects/{gid}/tasks with custom_fields & tags.name)
 *    and guarantees ZERO external HTTP write/delete calls are issued while IMPORT_ONLY_MODE_ENFORCED is active.
 * 2. Complete IMPORT_ONLY_MODE_ENFORCED coverage across sync preview, sync execute, two-way approval, and webhooks.
 * 3. Export engine deduplication by externalId/GID and normalized title, plus conflict detection before external updates.
 * 4. Strict financial field export and overwrite protection (blocked unless explicitly approved).
 * 5. OAuth 2.0 + PKCE re-authorization flow, actual granted scope audit (detecting stale tokens),
 *    XSS neutralization on callback error params, and zero external deletion guarantee.
 *
 * Run with:
 *   npx tsx --test asanaAudit.test.ts
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, describe, it } from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createSiyajApp, type FirestoreRestDoc } from './server.ts';
import { EncryptedMemoryTokenVault, parseEncryptionKey } from './server/cryptoVault.ts';
import {
  buildSafeExternalExportPayload,
  getDefaultFieldMappings,
  PROTECTED_FINANCIAL_EXPORT_FIELDS,
} from './server/fieldMapping.ts';
import {
  APPROVED_ASANA_OAUTH_SCOPES,
  DEFAULT_ASANA_OAUTH_SCOPES_STRING,
  evaluateAsanaGrantedScopes,
  renderOAuthCallbackHtml,
  resolveAsanaOAuthScopes,
} from './server/integrationsOAuth.ts';
import { computeSyncPlan } from './server/syncEngine.ts';
import type { Project } from './src/types/index.ts';

const TEST_KEY_HEX = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function strField(value: string) {
  return { stringValue: value };
}

function boolField(value: boolean) {
  return { booleanValue: value };
}

function strArrayField(values: string[]) {
  return { arrayValue: { values: values.map((v) => ({ stringValue: v })) } };
}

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

const TOKENS: Record<string, DecodedIdToken> = {
  'owner-asana': buildDecoded('owner_asana_1', 'owner@asana-audit.org'),
  'pm-asana': buildDecoded('pm_asana_1', 'pm@asana-audit.org'),
};

function buildOrgDocs(): Map<string, FirestoreRestDoc> {
  return new Map<string, FirestoreRestDoc>([
    [
      'organizations/org_asana',
      {
        fields: {
          id: strField('org_asana'),
          name: strField('SIYAJ Asana Audit Org'),
          directorName: strField('Eng. Tariq'),
          directorTitle: strField('Director'),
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
      'organizations/org_asana/members/owner_asana_1',
      {
        fields: {
          uid: strField('owner_asana_1'),
          organizationId: strField('org_asana'),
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
      'organizations/org_asana/members/pm_asana_1',
      {
        fields: {
          uid: strField('pm_asana_1'),
          organizationId: strField('org_asana'),
          status: strField('active'),
          role: strField('project_manager'),
          permissions: strArrayField(['manage_projects', 'export_reports']),
        },
      },
    ],
  ]);
}

function makeAsanaAuditProject(): Project {
  return {
    id: 'proj_asana_wash_1',
    organizationId: 'org_asana',
    name: 'Taiz WASH & Solar Pumping Rehabilitation',
    sector: 'humanitarian',
    originalBudget: 320000,
    currency: 'USD',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    progress: 35,
    status: 'active',
    description: 'Emergency municipal water and solar pumping rehabilitation.',
    updatedAt: '2026-07-05T10:00:00.000Z',
    activities: [
      {
        id: 'act_existing_linked',
        title: 'Rehabilitate Well #4 Submersible Pump',
        allocatedBudget: 185000,
        progress: 45,
        status: 'in_progress',
        priorityClass: 'critical',
        currency: 'USD',
        inflationPct: 16,
        fundingStatus: 'funded',
        externalSource: 'asana',
        externalId: '1208001001',
        externalUpdatedAt: '2026-07-01T08:00:00.000Z',
        updatedAt: '2026-07-02T09:00:00.000Z',
      },
      {
        id: 'act_unlinked_same_title',
        title: 'Chlorination Dosing Station Calibration',
        allocatedBudget: 65000,
        progress: 10,
        status: 'pending',
        priorityClass: 'flexible',
        currency: 'USD',
        updatedAt: '2026-07-02T09:00:00.000Z',
      },
      {
        id: 'act_brand_new_local',
        title: 'Community Water Committee Handover Audit',
        allocatedBudget: 70000,
        progress: 0,
        status: 'pending',
        priorityClass: 'admin',
        currency: 'USD',
        inflationPct: 12,
        fundingStatus: 'at_risk',
        updatedAt: '2026-07-04T12:00:00.000Z',
      },
    ],
  };
}

describe('Asana Pre-Activation Audit & Verification Suite', () => {
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {
      ASANA_CLIENT_ID: process.env.ASANA_CLIENT_ID,
      ASANA_CLIENT_SECRET: process.env.ASANA_CLIENT_SECRET,
      ASANA_OAUTH_SCOPES: process.env.ASANA_OAUTH_SCOPES,
      SIYAJ_TOKEN_ENCRYPTION_KEY: process.env.SIYAJ_TOKEN_ENCRYPTION_KEY,
      SIYAJ_ENABLE_WEBHOOKS: process.env.SIYAJ_ENABLE_WEBHOOKS,
      PUBLIC_APP_URL: process.env.PUBLIC_APP_URL,
    };
  });

  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('A1. OAuth re-authorization detects stale scopes, upgrades to all 8 approved scopes, preserves linkedProjects, and neutralizes callback XSS', async () => {
    process.env.ASANA_CLIENT_ID = 'asana_audit_client_id';
    process.env.ASANA_CLIENT_SECRET = 'asana_audit_client_secret';
    process.env.ASANA_OAUTH_SCOPES =
      'users:read workspaces:read projects:read projects:write tasks:read tasks:write custom_fields:read tags:read tasks:delete custom_fields:write';
    process.env.SIYAJ_TOKEN_ENCRYPTION_KEY = TEST_KEY_HEX;
    process.env.PUBLIC_APP_URL = 'https://siyaj-ai.onrender.com';

    // Env sanitization strips tasks:delete and unapproved custom_fields:write
    assert.equal(resolveAsanaOAuthScopes(process.env.ASANA_OAUTH_SCOPES), DEFAULT_ASANA_OAUTH_SCOPES_STRING);

    const key = parseEncryptionKey(TEST_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });

    // Seed an older pre-update connection with ONLY legacy read scopes and an existing linked project
    await vault.saveConnection({
      organizationId: 'org_asana',
      provider: 'asana',
      accessToken: 'stale_asana_token_old',
      refreshToken: 'stale_asana_refresh_old',
      tokenType: 'Bearer',
      scopes: ['users:read', 'projects:read', 'tasks:read'],
      accountName: 'Eng. Tariq',
      workspaceId: 'ws_yemen_1',
      workspaceName: 'SIYAJ Yemen Relief',
      twoWayApprovedByOwner: false,
      connectedAt: '2026-06-01T00:00:00.000Z',
      linkedProjects: [
        {
          siyajProjectId: 'proj_asana_wash_1',
          externalProjectId: '120999001',
          externalProjectName: 'Taiz WASH Asana Board',
          importedTasksCount: 4,
          lastSyncedAt: '2026-06-15T10:00:00.000Z',
        },
      ],
    });

    const mockFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      if (target === 'https://app.asana.com/-/oauth_token') {
        const body = new URLSearchParams(String(init?.body || ''));
        assert.equal(body.get('grant_type'), 'authorization_code');
        assert.ok((body.get('code_verifier') || '').length >= 32);
        return new Response(
          JSON.stringify({
            access_token: 'upgraded_asana_token_v2',
            refresh_token: 'upgraded_asana_refresh_v2',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: DEFAULT_ASANA_OAUTH_SCOPES_STRING,
          }),
          { status: 200 }
        );
      }
      if (target === 'https://app.asana.com/api/1.0/users/me') {
        return new Response(
          JSON.stringify({
            data: {
              gid: 'u_tariq_1',
              name: 'Eng. Tariq',
              workspaces: [{ gid: 'ws_yemen_1', name: 'SIYAJ Yemen Relief' }],
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const docs = buildOrgDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TOKENS[tok] || (() => { throw new Error('bad'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
      externalFetch: mockFetch,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // 1. Test stale token -> flags missing scopes & reauthorizationRequired: true
      const staleTestRes = await fetch(`${url}/api/integrations/asana/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-asana' },
        body: JSON.stringify({ organizationId: 'org_asana' }),
      });
      assert.equal(staleTestRes.status, 200);
      const staleTestJson = (await staleTestRes.json()) as {
        ok: boolean;
        scopeAudit: {
          complete: boolean;
          reauthorizationRequired: boolean;
          missingScopes: string[];
          hasDeleteScopes: boolean;
        };
      };
      assert.equal(staleTestJson.ok, true);
      assert.equal(staleTestJson.scopeAudit.complete, false);
      assert.equal(staleTestJson.scopeAudit.reauthorizationRequired, true);
      assert.equal(staleTestJson.scopeAudit.hasDeleteScopes, false);
      assert.deepEqual(staleTestJson.scopeAudit.missingScopes, [
        'workspaces:read',
        'projects:write',
        'tasks:write',
        'custom_fields:read',
        'tags:read',
      ]);

      // 2. Callback XSS neutralization test
      const xssRes = await fetch(
        `${url}/api/integrations/asana/callback?error=${encodeURIComponent('<script>alert(1)</script>')}`
      );
      assert.equal(xssRes.status, 400);
      const xssHtml = await xssRes.text();
      assert.equal(xssHtml.includes('<script>alert(1)</script>'), false);

      const escapedRender = renderOAuthCallbackHtml({
        provider: 'asana',
        ok: false,
        messageEn: 'Denied <img src=x onerror=alert(1)>',
        messageAr: 'رفض </script><script>alert(2)</script>',
        targetOrigin: 'https://siyaj-ai.onrender.com',
      });
      assert.equal(escapedRender.includes('<img src=x'), false);
      assert.equal(escapedRender.includes('</script><script>alert(2)'), false);
      assert.ok(escapedRender.includes('&lt;img src=x'));

      // 3. Re-authorize via /auth-url + /callback
      const authUrlRes = await fetch(`${url}/api/integrations/asana/auth-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-asana' },
        body: JSON.stringify({ organizationId: 'org_asana' }),
      });
      assert.equal(authUrlRes.status, 200);
      const { authUrl, redirectUri } = (await authUrlRes.json()) as {
        authUrl: string;
        redirectUri: string;
      };
      assert.equal(redirectUri, 'https://siyaj-ai.onrender.com/api/integrations/asana/callback');
      const parsedAuth = new URL(authUrl);
      assert.equal(parsedAuth.searchParams.get('scope'), DEFAULT_ASANA_OAUTH_SCOPES_STRING);
      const state = parsedAuth.searchParams.get('state')!;

      const cbRes = await fetch(
        `${url}/api/integrations/asana/callback?code=reauth_code_2026&state=${encodeURIComponent(state)}`
      );
      assert.equal(cbRes.status, 200);

      // Verify upgraded token + preserved linkedProjects in vault
      const upgradedConn = await vault.getConnection('org_asana', 'asana');
      assert.equal(upgradedConn?.accessToken, 'upgraded_asana_token_v2');
      assert.deepEqual(upgradedConn?.scopes, [...APPROVED_ASANA_OAUTH_SCOPES]);
      assert.equal(upgradedConn?.linkedProjects?.length, 1);
      assert.equal(upgradedConn?.linkedProjects?.[0].externalProjectId, '120999001');
      assert.equal(upgradedConn?.twoWayApprovedByOwner, false);

      // 4. Test connection again -> scopeAudit is now 100% complete!
      const freshTestRes = await fetch(`${url}/api/integrations/asana/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-asana' },
        body: JSON.stringify({ organizationId: 'org_asana' }),
      });
      assert.equal(freshTestRes.status, 200);
      const freshTestJson = (await freshTestRes.json()) as {
        scopeAudit: {
          complete: boolean;
          reauthorizationRequired: boolean;
          missingScopes: string[];
          hasDeleteScopes: boolean;
        };
      };
      assert.equal(freshTestJson.scopeAudit.complete, true);
      assert.equal(freshTestJson.scopeAudit.reauthorizationRequired, false);
      assert.deepEqual(freshTestJson.scopeAudit.missingScopes, []);
      assert.equal(freshTestJson.scopeAudit.hasDeleteScopes, false);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('A2. Realistic mocked Asana reads (projects, tasks, tags, custom_fields) preserve existing import behavior with ZERO outbound Asana writes', async () => {
    const key = parseEncryptionKey(TEST_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_asana',
      provider: 'asana',
      accessToken: 'asana_read_tok_live_mock',
      refreshToken: 'asana_read_ref_live_mock',
      tokenType: 'Bearer',
      scopes: [...APPROVED_ASANA_OAUTH_SCOPES],
      accountName: 'Eng. Tariq',
      workspaceId: 'ws_yemen_1',
      workspaceName: 'SIYAJ Yemen Relief',
      twoWayApprovedByOwner: false,
      connectedAt: '2026-07-01T00:00:00.000Z',
    });

    const recordedAsanaCalls: Array<{ method: string; url: string }> = [];

    const mockAsanaApiFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (target.startsWith('https://app.asana.com/')) {
        recordedAsanaCalls.push({ method, url: target });
      }

      if (target.startsWith('https://app.asana.com/api/1.0/projects?')) {
        const parsed = new URL(target);
        assert.equal(parsed.searchParams.get('workspace'), 'ws_yemen_1');
        return new Response(
          JSON.stringify({
            data: [
              {
                gid: '120999001',
                name: 'Taiz WASH Phase 2',
                archived: false,
                workspace: { name: 'SIYAJ Yemen Relief' },
                permalink_url: 'https://app.asana.com/0/120999001',
              },
              {
                gid: '120999002',
                name: 'Archived 2024 Pilot',
                archived: true,
                workspace: { name: 'SIYAJ Yemen Relief' },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.startsWith('https://app.asana.com/api/1.0/projects/120999001/tasks?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                gid: '1208001001',
                name: 'Rehabilitate Well #4 Submersible Pump (Phase 2 Updated)',
                notes: 'Replaced riser pipes and tested pressure.',
                completed: false,
                start_on: '2026-07-01',
                due_on: '2026-07-21',
                modified_at: '2026-07-06T11:00:00.000Z',
                permalink_url: 'https://app.asana.com/0/120999001/1208001001',
                assignee: { name: 'Eng. Adel' },
                memberships: [{ section: { name: 'In Progress' } }],
                tags: [{ gid: 't1', name: 'High' }, { gid: 't2', name: 'WASH' }],
                custom_fields: [
                  { gid: 'cf_1', name: 'SIYAJ Budget Cost', number_value: 9999 },
                  { gid: 'cf_2', name: 'SIYAJ Priority Class', enum_value: { name: 'admin' } },
                  { gid: 'cf_3', name: 'SIYAJ Currency', text_value: 'EUR' },
                  { gid: 'cf_4', name: 'SIYAJ Inflation %', number_value: 2 },
                  { gid: 'cf_5', name: 'SIYAJ Funding Status', enum_value: { name: 'deferred' } },
                ],
              },
              {
                gid: '1208001099',
                name: 'Install Solar Array Fence & Telemetry Box',
                notes: 'Perimeter security + inverter monitoring.',
                completed: false,
                start_on: '2026-07-10',
                due_on: '2026-07-25',
                modified_at: '2026-07-06T12:00:00.000Z',
                permalink_url: 'https://app.asana.com/0/120999001/1208001099',
                assignee: { name: 'Eng. Salma' },
                memberships: [{ section: { name: 'Field Execution' } }],
                tags: [{ gid: 't3', name: 'Urgent' }],
                custom_fields: [
                  { gid: 'cf_1', name: 'SIYAJ Budget Cost', number_value: 42500 },
                  { gid: 'cf_2', name: 'SIYAJ Priority Class', enum_value: { name: 'critical' } },
                  { gid: 'cf_3', name: 'SIYAJ Currency', text_value: 'USD' },
                  { gid: 'cf_4', name: 'SIYAJ Inflation %', number_value: 14 },
                  { gid: 'cf_5', name: 'SIYAJ Funding Status', enum_value: { name: 'funded' } },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response('{}', { status: 404 });
    };

    const docs = buildOrgDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TOKENS[tok] || (() => { throw new Error('bad'); })(),
      fetchFirestoreDoc: async (p) => {
        const d = docs.get(decodeURIComponent(p));
        return d ? { status: 200, data: d } : { status: 404, data: null };
      },
      tokenVault: vault,
      encryptionKeyOverride: key,
      externalFetch: mockAsanaApiFetch,
    });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    try {
      // 1. Read external projects (active only, workspace-scoped)
      const projRes = await fetch(
        `${url}/api/integrations/asana/external-projects?organizationId=org_asana`,
        { headers: { Authorization: 'Bearer pm-asana' } }
      );
      assert.equal(projRes.status, 200);
      const projJson = (await projRes.json()) as {
        projects: Array<{ id: string; name: string }>;
      };
      assert.equal(projJson.projects.length, 1);
      assert.equal(projJson.projects[0].id, '120999001');

      // 2. Execute import from Asana project -> maps new task custom_fields + tags AND protects existing local financials
      const project = makeAsanaAuditProject();
      const execRes = await fetch(`${url}/api/integrations/sync/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pm-asana' },
        body: JSON.stringify({
          organizationId: 'org_asana',
          provider: 'asana',
          mode: 'import',
          project,
          externalProjectId: '120999001',
          externalProjectName: 'Taiz WASH Phase 2',
          detectImportConflicts: false,
        }),
      });
      assert.equal(execRes.status, 200);
      const execJson = (await execRes.json()) as {
        plan: {
          importedCount: number;
          updatedCount: number;
          nextActivities: Project['activities'];
          allowExternalDeleteEnforcedFalse: boolean;
        };
      };
      assert.equal(execJson.plan.importedCount, 1);
      assert.equal(execJson.plan.updatedCount, 1);
      assert.equal(execJson.plan.allowExternalDeleteEnforcedFalse, true);

      // Existing linked activity updated operationally, local financials 100% protected!
      const updatedExisting = execJson.plan.nextActivities.find(
        (a) => a.externalId === '1208001001'
      )!;
      assert.equal(updatedExisting.title, 'Rehabilitate Well #4 Submersible Pump (Phase 2 Updated)');
      assert.equal(updatedExisting.assignee, 'Eng. Adel');
      assert.equal(updatedExisting.durationDays, 20);
      assert.equal(updatedExisting.allocatedBudget, 185000);
      assert.equal(updatedExisting.priorityClass, 'critical');
      assert.equal(updatedExisting.currency, 'USD');
      assert.equal(updatedExisting.inflationPct, 16);
      assert.equal(updatedExisting.fundingStatus, 'funded');

      // Brand-new Asana task mapped with custom_fields + tags
      const newTask = execJson.plan.nextActivities.find((a) => a.externalId === '1208001099')!;
      assert.equal(newTask.title, 'Install Solar Array Fence & Telemetry Box');
      assert.equal(newTask.priority, 'critical'); // From 'Urgent' tag
      assert.equal(newTask.allocatedBudget, 42500);
      assert.equal(newTask.priorityClass, 'critical');
      assert.equal(newTask.inflationPct, 14);
      assert.equal(newTask.fundingStatus, 'funded');
      assert.equal(newTask.durationDays, 15);

      // 3. Re-run import immediately -> idempotent deduplication (0 new, 0 duplicate GIDs)
      const secondImportRes = await fetch(`${url}/api/integrations/sync/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pm-asana' },
        body: JSON.stringify({
          organizationId: 'org_asana',
          provider: 'asana',
          mode: 'import',
          project: { ...project, activities: execJson.plan.nextActivities },
          externalProjectId: '120999001',
          detectImportConflicts: false,
        }),
      });
      assert.equal(secondImportRes.status, 200);
      const secondJson = (await secondImportRes.json()) as {
        plan: { importedCount: number; skippedCount: number; nextActivities: Project['activities'] };
      };
      assert.equal(secondJson.plan.importedCount, 0);
      assert.equal(secondJson.plan.skippedCount, 2);
      assert.equal(
        secondJson.plan.nextActivities.filter((a) => a.externalId === '1208001099').length,
        1
      );

      // 4. Verify EVERY single Asana API call was strictly GET (zero POST/PUT/PATCH/DELETE)
      assert.ok(recordedAsanaCalls.length >= 3);
      for (const call of recordedAsanaCalls) {
        assert.equal(
          call.method,
          'GET',
          `Unexpected non-GET Asana HTTP call: ${call.method} ${call.url}`
        );
      }
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('A3. IMPORT_ONLY_MODE_ENFORCED blocks all Asana write paths, two-way approval, pushToExternalApi, and webhooks', async () => {
    delete process.env.SIYAJ_ENABLE_WEBHOOKS;
    const key = parseEncryptionKey(TEST_KEY_HEX)!;
    const vault = new EncryptedMemoryTokenVault({ isPersistent: true, keyProvider: () => key });
    await vault.saveConnection({
      organizationId: 'org_asana',
      provider: 'asana',
      accessToken: 'asana_tok',
      tokenType: 'Bearer',
      scopes: [...APPROVED_ASANA_OAUTH_SCOPES],
      twoWayApprovedByOwner: false,
      connectedAt: '2026-07-01T00:00:00.000Z',
    });

    const docs = buildOrgDocs();
    const app = createSiyajApp({
      verifyIdToken: async (tok) => TOKENS[tok] || (() => { throw new Error('bad'); })(),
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
      const project = makeAsanaAuditProject();

      // Status reports import_only and disabled two-way/webhooks
      const statusRes = await fetch(`${url}/api/integrations/status?organizationId=org_asana`, {
        headers: { Authorization: 'Bearer owner-asana' },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        integrationMode: string;
        providers: { asana: { twoWayApprovedByOwner: boolean; webhookEndpointReady: boolean } };
      };
      assert.equal(statusJson.integrationMode, 'import_only');
      assert.equal(statusJson.providers.asana.twoWayApprovedByOwner, false);
      assert.equal(statusJson.providers.asana.webhookEndpointReady, false);

      // Two-way approval endpoint blocked
      const approvalRes = await fetch(`${url}/api/integrations/asana/two-way-approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-asana' },
        body: JSON.stringify({ organizationId: 'org_asana', approved: true }),
      });
      assert.equal(approvalRes.status, 403);
      assert.equal(((await approvalRes.json()) as { code: string }).code, 'IMPORT_ONLY_MODE_ENFORCED');

      // Preview & Execute block export, two_way, and pushToExternalApi: true
      for (const endpoint of ['/api/integrations/sync/preview', '/api/integrations/sync/execute']) {
        for (const body of [
          { organizationId: 'org_asana', provider: 'asana', mode: 'export', project, externalTasks: [] },
          { organizationId: 'org_asana', provider: 'asana', mode: 'two_way', project, externalTasks: [] },
          {
            organizationId: 'org_asana',
            provider: 'asana',
            mode: 'import',
            pushToExternalApi: true,
            project,
            externalTasks: [],
          },
        ]) {
          const res = await fetch(`${url}${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner-asana' },
            body: JSON.stringify(body),
          });
          assert.equal(res.status, 403);
          assert.equal(((await res.json()) as { code: string }).code, 'IMPORT_ONLY_MODE_ENFORCED');
        }
      }

      // Asana webhook receiver disabled in IMPORT_ONLY mode
      const hookRes = await fetch(`${url}/api/integrations/webhooks/asana`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(hookRes.status, 503);
      assert.equal(
        ((await hookRes.json()) as { code: string }).code,
        'WEBHOOKS_DISABLED_IN_IMPORT_ONLY'
      );
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('A4. Export engine deduplicates via externalId/GID and title, blocks external update on conflict, and enforces zero external delete', () => {
    const project = makeAsanaAuditProject();
    const mappings = getDefaultFieldMappings();
    const externalTasks = [
      {
        externalId: '1208001001',
        provider: 'asana' as const,
        title: 'Rehabilitate Well #4 Submersible Pump (Edited in Asana)',
        statusRaw: 'In Progress',
        completed: false,
        updatedAt: '2026-07-04T15:00:00.000Z', // Newer than localAct.externalUpdatedAt (2026-07-01)!
      },
      {
        externalId: '1208002002',
        provider: 'asana' as const,
        title: 'Chlorination Dosing Station Calibration',
        statusRaw: 'Not Started',
        completed: false,
        updatedAt: '2026-07-02T09:00:00.000Z',
      },
    ];

    // 1. Export without conflict resolution -> conflict detected, ZERO outboundUpdates for conflicted GID, ZERO duplicate creations
    const conflictPlan = computeSyncPlan({
      provider: 'asana',
      organizationId: 'org_asana',
      mode: 'export',
      project,
      externalTasks,
      mappings,
      verifiedCustomFieldKeys: Array.from(PROTECTED_FINANCIAL_EXPORT_FIELDS),
      allowExternalDelete: true, // Must still be forced to false!
    });

    assert.equal(conflictPlan.allowExternalDeleteEnforcedFalse, true);
    assert.equal(conflictPlan.conflicts.length, 1);
    assert.equal(conflictPlan.conflicts[0].externalId, '1208001001');
    assert.equal(conflictPlan.outboundUpdates.length, 0);

    // Only act_brand_new_local is queued for creation (neither act_existing_linked nor act_unlinked_same_title is duplicated!)
    assert.equal(conflictPlan.outboundCreations.length, 1);
    assert.equal(conflictPlan.outboundCreations[0].siyajActivityId, 'act_brand_new_local');
    // Financial custom fields MUST be empty without explicit approval
    assert.deepEqual(conflictPlan.outboundCreations[0].payload.customFields, {});

    // 2. Resolving conflict as keep_external -> skips external update
    const conflictId = conflictPlan.conflicts[0].conflictId;
    const keepExternalPlan = computeSyncPlan({
      provider: 'asana',
      organizationId: 'org_asana',
      mode: 'export',
      project,
      externalTasks,
      mappings,
      verifiedCustomFieldKeys: Array.from(PROTECTED_FINANCIAL_EXPORT_FIELDS),
      conflictResolutions: { [conflictId]: 'keep_external' },
    });
    assert.equal(keepExternalPlan.conflicts.length, 0);
    assert.equal(keepExternalPlan.outboundUpdates.length, 0);

    // 3. Resolving conflict as keep_siyaj -> queues single update targeting externalId '1208001001' with zero financial fields
    const keepSiyajPlan = computeSyncPlan({
      provider: 'asana',
      organizationId: 'org_asana',
      mode: 'export',
      project,
      externalTasks,
      mappings,
      verifiedCustomFieldKeys: Array.from(PROTECTED_FINANCIAL_EXPORT_FIELDS),
      conflictResolutions: { [conflictId]: 'keep_siyaj' },
    });
    assert.equal(keepSiyajPlan.conflicts.length, 0);
    assert.equal(keepSiyajPlan.outboundUpdates.length, 1);
    assert.equal(keepSiyajPlan.outboundUpdates[0].externalId, '1208001001');
    assert.deepEqual(keepSiyajPlan.outboundUpdates[0].payload.customFields, {});
  });

  it('A5. Financial fields are never exported or overwritten externally without explicit approval, and scope audit rejects delete scopes', () => {
    const project = makeAsanaAuditProject();
    const activity = project.activities[0];
    const mappings = getDefaultFieldMappings();
    const allFinancialKeys = Array.from(PROTECTED_FINANCIAL_EXPORT_FIELDS);

    // Default (no approval): ALL 5 financial fields blocked
    const defaultExport = buildSafeExternalExportPayload({
      provider: 'asana',
      activity,
      project,
      mappings,
      existingExternal: {
        externalId: '1208001001',
        provider: 'asana',
        title: activity.title,
        updatedAt: '2026-07-01T08:00:00.000Z',
        customFields: { budget_cost: 95000 },
      },
      verifiedCustomFieldKeys: allFinancialKeys,
    });
    assert.deepEqual(defaultExport.customFields, {});
    assert.equal(defaultExport.blockedFinancialFields.length, 5);

    // Export approved, overwrite NOT approved: empty external financial fields allowed, existing differing budget_cost blocked!
    const exportOnlyApproved = buildSafeExternalExportPayload({
      provider: 'asana',
      activity,
      project,
      mappings,
      existingExternal: {
        externalId: '1208001001',
        provider: 'asana',
        title: activity.title,
        updatedAt: '2026-07-01T08:00:00.000Z',
        customFields: { budget_cost: 95000 },
      },
      verifiedCustomFieldKeys: allFinancialKeys,
      allowFinancialFieldExport: true,
      allowFinancialFieldOverwrite: false,
    });
    assert.equal(exportOnlyApproved.customFields.budget_cost, undefined);
    assert.deepEqual(exportOnlyApproved.blockedFinancialFields, ['budget_cost']);
    assert.equal(exportOnlyApproved.customFields.currency, 'USD');
    assert.equal(exportOnlyApproved.customFields.priority_class, 'critical');

    // Both export AND overwrite explicitly approved: differing budget_cost permitted
    const fullFinancialApproved = buildSafeExternalExportPayload({
      provider: 'asana',
      activity,
      project,
      mappings,
      existingExternal: {
        externalId: '1208001001',
        provider: 'asana',
        title: activity.title,
        updatedAt: '2026-07-01T08:00:00.000Z',
        customFields: { budget_cost: 95000 },
      },
      verifiedCustomFieldKeys: allFinancialKeys,
      allowFinancialFieldExport: true,
      allowFinancialFieldOverwrite: true,
    });
    assert.equal(fullFinancialApproved.customFields.budget_cost, 185000);
    assert.deepEqual(fullFinancialApproved.blockedFinancialFields, []);

    // Scope audit strictly flags any delete scope as non-compliant
    const deleteAudit = evaluateAsanaGrantedScopes([
      ...APPROVED_ASANA_OAUTH_SCOPES,
      'tasks:delete',
    ]);
    assert.equal(deleteAudit.hasDeleteScopes, true);
    assert.equal(deleteAudit.complete, false);
    assert.equal(deleteAudit.reauthorizationRequired, true);
  });
});
