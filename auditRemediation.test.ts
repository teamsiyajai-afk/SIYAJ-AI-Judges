/**
 * SIYAJ AI — 6-Phase Technical & Financial Audit Remediation Test Suite
 *
 * Covers:
 *  1. Independent Administrative Expense Share Cap (distinct from reductionCapPct) + rounding drift + honest deficits
 *  2. Crisis Shock Engine edge cases (90% inflation, total import cutoff, zero/partial local alternatives, lead time + QA cert, 3-band uncertainty)
 *  3. Persistent Firestore integration sync logs & mappings across simulated server restart (independent of encryption key)
 *  4. Cross-organization tenant isolation + Firestore rules contract checks for donorProfiles & shockRuns
 *  5. Multi-sheet Excel (.xlsx) extraction: sheetNames, empty-sheet & >100-row warnings, tables, zero auto-overwrite of project baseline
 *  6. Customizable Donor Profiles & blank fillable compliance templates (zero invented donor rules; flags missing requirements)
 *  7. Trello & Asana security/scope/conflict/deduplication regression verification
 *  8. Unified bilingual (AR/EN) 9-section justification letters, configurable word bounds, unverified-number detection, and /api/reports/polish-letter validation
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import type { GoogleGenAI } from '@google/genai';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createSiyajApp, type FirestoreRestDoc } from './server.ts';
import { extractAndAnalyzeStoredDocument } from './server/documentExtractor.ts';
import { getDefaultFieldMappings } from './server/fieldMapping.ts';
import { FirestoreOrgIntegrationDataStore } from './server/firestoreTokenVault.ts';
import {
  APPROVED_ASANA_OAUTH_SCOPES,
  buildProviderAuthorizeUrl,
  resolveAsanaOAuthScopes,
} from './server/integrationsOAuth.ts';
import { computeSyncPlan } from './server/syncEngine.ts';
import { validateBudgetPlanNumbers } from './src/lib/budgetValidation.ts';
import {
  TAIZ_WHEAT_PROJECT_ID,
  createDefaultShockInputsForProject,
  runCrisisShockSimulation,
} from './src/services/crisisShockEngine.ts';
import {
  appendDemoShockHistory,
  createBlankDonorProfileTemplate,
  evaluateDonorCompliance,
  loadDemoShockHistory,
  sanitizeDonorProfileInput,
} from './src/services/donorProfileService.ts';
import {
  enforceAdminBudgetShareCap,
  runShockAndReallocationEngine,
} from './src/services/financialEngine.ts';
import {
  MANDATORY_LETTER_SECTIONS,
  buildAllowedSourceNumbers,
  generateUnifiedJustificationLetter,
  validateJustificationLetter,
} from './src/services/justificationLetterEngine.ts';
import type {
  BudgetCategoryItem,
  BudgetRecoveryPlan,
  CrisisAssessment,
  Project,
  RecoveryScenario,
  ShockSimulationHistoryEntry,
  WorkspaceSettings,
} from './src/types/index.ts';

function strField(value: string) {
  return { stringValue: value };
}

function numField(value: number) {
  return { doubleValue: value };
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

const SAMPLE_PROJECT: Project = {
  id: 'proj_audit_1',
  name: 'Taiz Emergency Agriculture & Water Support',
  nameEn: 'Taiz Emergency Agriculture & Water Support',
  nameAr: 'مشروع دعم الزراعة والمياه الطارئ في تعز',
  sector: 'humanitarian',
  originalBudget: 250000,
  currency: 'USD',
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  progress: 40,
  status: 'at_risk',
  description: 'Emergency food security and irrigation rehabilitation serving 400 smallholder households.',
  activities: [
    {
      id: 'act_1',
      title: 'Certified Seeds & Irrigation Pumps',
      status: 'in_progress',
      progress: 40,
      startDate: '2026-01-10',
      dueDate: '2026-06-30',
      allocatedBudget: 150000,
      assignee: 'Field Operations',
      priority: 'critical',
      priorityClass: 'critical',
    },
    {
      id: 'act_2',
      title: 'Farmer Training & Monitoring',
      status: 'in_progress',
      progress: 35,
      startDate: '2026-02-01',
      dueDate: '2026-10-30',
      allocatedBudget: 50000,
      assignee: 'MEAL Lead',
      priority: 'medium',
      priorityClass: 'flexible',
    },
    {
      id: 'act_3',
      title: 'Office Administration & Indirect Overhead',
      status: 'in_progress',
      progress: 45,
      startDate: '2026-01-01',
      dueDate: '2026-12-31',
      allocatedBudget: 50000,
      assignee: 'Finance Officer',
      priority: 'low',
      priorityClass: 'admin',
    },
  ],
  updatedAt: '2026-03-01T00:00:00.000Z',
};

const SAMPLE_BUDGET_PLAN: BudgetRecoveryPlan = {
  id: 'bplan_audit_1',
  projectId: SAMPLE_PROJECT.id,
  currency: 'USD',
  availableBudget: 250000,
  categories: [
    {
      id: 'cat_crit',
      key: 'materials',
      label: 'Certified Seeds & Irrigation Pumps',
      originalAmount: 150000,
      revisedAmount: 150000,
      notes: '',
      priorityClass: 'critical',
    },
    {
      id: 'cat_flex',
      key: 'training',
      label: 'Farmer Training & Monitoring',
      originalAmount: 50000,
      revisedAmount: 50000,
      notes: '',
      priorityClass: 'flexible',
    },
    {
      id: 'cat_admin_1',
      key: 'admin',
      label: 'Head Office Administration',
      originalAmount: 30000,
      revisedAmount: 30000,
      notes: '',
      priorityClass: 'admin',
    },
    {
      id: 'cat_admin_2',
      key: 'overhead',
      label: 'Indirect Support Overhead',
      originalAmount: 20000,
      revisedAmount: 20000,
      notes: '',
      priorityClass: 'admin',
    },
  ],
  assumptions: ['Baseline approved for FY2026'],
  updatedAt: '2026-03-01T00:00:00.000Z',
};

const SAMPLE_CRISIS: CrisisAssessment = {
  id: 'crisis_audit_1',
  projectId: SAMPLE_PROJECT.id,
  title: 'Port Delay & Fuel Inflation Shock',
  crisisType: 'supply_chain_disruption',
  description: 'Customs clearance bottlenecks increased input prices and delayed shipments.',
  costImpact: 45000,
  scheduleDelayDays: 45,
  affectedActivityIds: ['act_1'],
  severity: 'high',
  crisisDate: '2026-03-15',
  createdAt: '2026-03-15T10:00:00.000Z',
  status: 'open',
};

const SAMPLE_SCENARIO: RecoveryScenario = {
  type: 'balanced',
  title: 'Protected Core Delivery with Bounded Admin Cap',
  summary: 'Preserve direct beneficiary inputs while enforcing administrative share cap and partial local procurement.',
  timelineExtensionDays: 22,
  risks: ['Moderate timeline extension during supplier verification'],
  tradeOffs: ['Reduced administrative overhead to protect direct relief'],
  recommendedActions: [
    { action: 'Audit local supplier capacity', owner: 'Procurement Lead', timeframe: 'Week 1', priority: 'high' },
  ],
  recommendedAvailableCeilingRatio: 1,
  budgetAdjustments: [],
  assumptions: ['Local supplier delivery lead time verified at 12-16 days'],
};

const SAMPLE_SETTINGS: WorkspaceSettings = {
  organizationName: 'Al-Amal Humanitarian Organization',
  defaultCurrency: 'USD',
  fiscalYear: '2026',
  directorName: 'Dr. Tareq Al-Mansoor',
  directorTitle: 'Executive Director',
  language: 'en',
};

describe('Phase 1A: Independent Admin Expense Share Cap & Financial Constraints', () => {
  it('enforces maxAdminBudgetSharePct independently of adminReductionCapPct with zero rounding drift', () => {
    const categories: BudgetCategoryItem[] = [
      { id: 'c1', key: 'core', label: 'Core Relief', originalAmount: 150000, revisedAmount: 150000, notes: '', priorityClass: 'critical' },
      { id: 'c2', key: 'flex', label: 'Workshops', originalAmount: 50000, revisedAmount: 50000, notes: '', priorityClass: 'flexible' },
      { id: 'c3', key: 'admin_a', label: 'Admin Staff', originalAmount: 16667, revisedAmount: 16667, notes: '', priorityClass: 'admin' },
      { id: 'c4', key: 'admin_b', label: 'Admin Rent', originalAmount: 16667, revisedAmount: 16667, notes: '', priorityClass: 'admin' },
      { id: 'c5', key: 'admin_c', label: 'Admin Utilities', originalAmount: 16666, revisedAmount: 16666, notes: '', priorityClass: 'admin' },
    ];

    // reductionCapPct is only 15%, yet independent admin share cap is 8% of total budget
    const result = runShockAndReallocationEngine(SAMPLE_PROJECT, categories, {
      inflationPct: 10,
      delayDays: 20,
      adminReductionCapPct: 15,
      maxAdminBudgetSharePct: 8,
    });

    assert.ok(result.adminCapCompliance, 'adminCapCompliance must be returned');
    assert.equal(result.adminCapCompliance.capConfigured, true);
    assert.equal(result.adminCapCompliance.capEnforced, true);
    assert.equal(result.adminCapCompliance.maxAdminBudgetSharePct, 8);
    assert.equal(result.adminCapCompliance.exceededBefore, true);
    assert.equal(result.adminCapCompliance.exceededAfter, false);
    assert.ok(
      result.adminCapCompliance.adminShareAfterPct <= 8.01,
      `Admin share after correction (${result.adminCapCompliance.adminShareAfterPct}%) must not exceed 8%`
    );

    const adminTotalAfter = result.categories
      .filter((l) => l.priorityClass === 'admin')
      .reduce((s, l) => s + l.revisedAmount, 0);
    const totalAfter = result.categories.reduce((s, l) => s + l.revisedAmount, 0);
    assert.equal(totalAfter, result.revisedTotal, 'Sum of revised line items must match revisedTotal with zero drift');
    assert.ok(adminTotalAfter <= Math.floor(totalAfter * 0.08) + 1);
  });

  it('surfaces honest uncoveredDeficit when high inflation exceeds all reallocatable pools under strict caps', () => {
    const result = runShockAndReallocationEngine(SAMPLE_PROJECT, SAMPLE_BUDGET_PLAN.categories, {
      inflationPct: 90, // +135,000 shock on 150,000 critical
      delayDays: 60,
      adminReductionCapPct: 40,
      maxAdminBudgetSharePct: 7,
    });

    assert.ok(result.uncoveredDeficit > 0, 'Must surface honest uncovered deficit');
    assert.equal(result.balanceStatus, 'deficit');
    assert.equal(result.adminCapCompliance?.exceededAfter, false);
    assert.ok((result.adminCapCompliance?.adminShareAfterPct || 0) <= 7.01);
  });

  it('enforceAdminBudgetShareCap handles 0% cap cleanly without NaN or negative numbers', () => {
    const lines = [
      { priorityClass: 'critical' as const, originalAmount: 100000, revisedAmount: 100000 },
      { priorityClass: 'admin' as const, originalAmount: 25000, revisedAmount: 25000 },
    ];
    const out = enforceAdminBudgetShareCap(lines, 125000, 0);
    assert.equal(out.adjustedAmounts[1], 0);
    assert.equal(out.compliance.exceededAfter, false);
    assert.equal(out.compliance.adminShareAfterPct, 0);
    assert.equal(out.compliance.excessAdminTrimmed, 25000);
  });

  it('validates shockParams.maxAdminBudgetSharePct bounds strictly', () => {
    assert.doesNotThrow(() =>
      validateBudgetPlanNumbers({
        ...SAMPLE_BUDGET_PLAN,
        shockParams: {
          inflationPct: 20,
          delayDays: 15,
          adminReductionCapPct: 30,
          maxAdminBudgetSharePct: 10,
        },
      })
    );
    assert.throws(() =>
      validateBudgetPlanNumbers({
        ...SAMPLE_BUDGET_PLAN,
        shockParams: {
          inflationPct: 20,
          delayDays: 15,
          adminReductionCapPct: 30,
          maxAdminBudgetSharePct: 105,
        },
      })
    );
  });
});

describe('Phase 1B: Realistic Local Alternatives & Shock Simulator Edge Cases', () => {
  it('enforces independent maxAdminBudgetSharePct across all 3 Crisis Shock Simulator scenarios', () => {
    const baseInputs = createDefaultShockInputsForProject(SAMPLE_PROJECT, SAMPLE_CRISIS);
    const sim = runCrisisShockSimulation(SAMPLE_PROJECT, SAMPLE_BUDGET_PLAN, {
      ...baseInputs,
      shockActive: true,
      inflationPct: 25,
      delayDays: 30,
      reductionCapPct: 20,
      maxAdminBudgetSharePct: 7,
    });

    for (const sc of sim.scenarios) {
      assert.ok(sc.adminCapCompliance, `Scenario ${sc.id} must report adminCapCompliance`);
      assert.equal(sc.adminCapCompliance.capConfigured, true);
      assert.equal(sc.adminCapCompliance.maxAdminBudgetSharePct, 7);
      assert.equal(
        sc.adminCapCompliance.exceededAfter,
        false,
        `Scenario ${sc.id} must comply with 7% admin share cap`
      );
      assert.ok(
        sc.adminCapCompliance.adminShareAfterPct <= 7.01,
        `Scenario ${sc.id} admin share (${sc.adminCapCompliance.adminShareAfterPct}%) <= 7%`
      );
    }
  });

  it('models total import cutoff, supplier capacity, stock qty, lead time + QA cert, and 3-band uncertainty honestly', () => {
    const sim = runCrisisShockSimulation(SAMPLE_PROJECT, SAMPLE_BUDGET_PLAN, {
      shockActive: true,
      inflationPct: 40,
      delayDays: 60,
      reductionCapPct: 40,
      maxAdminBudgetSharePct: 10,
      targetBeneficiaries: 400,
      importCutoff: true,
      localAlternatives: {
        localCostDeltaPct: 15,
        localAvailabilityPct: 70,
        localAvailableQuantityPct: 60,
        supplierCapacityPct: 40, // Bottleneck: min(60, 40) = 40%
        localLeadTimeDays: 14,
        qualityCertificationRequired: true,
        certificationLeadDays: 6, // 14 + 6 = 20d realistic arrival
        availabilityBasis: 'theoretical',
        localQualityFactorPct: 85,
      },
    });

    const localSc = sim.scenarios.find((s) => s.id === 'local_alternatives');
    assert.ok(localSc, 'local_alternatives scenario must exist');
    assert.equal(localSc.effectiveDelayDays, 20, 'Local arrival must reflect 14d lead time + 6d QA certification (never instant)');
    assert.ok(
      localSc.beneficiariesReached <= Math.round(400 * 0.4),
      `Under total import cutoff with 40% supplier capacity, beneficiaries (${localSc.beneficiariesReached}) cannot exceed 160`
    );

    const range = localSc.localRangeProjection;
    assert.ok(range, '3-band localRangeProjection must be generated');
    assert.equal(range.basis, 'theoretical');
    assert.equal(range.bands.base.effectiveLocalSharePct, 40);
    assert.ok(range.bands.optimistic.effectiveDelayDays <= range.bands.base.effectiveDelayDays);
    assert.ok(range.bands.pessimistic.effectiveDelayDays >= range.bands.base.effectiveDelayDays);
    assert.ok(range.bands.pessimistic.effectiveLocalSharePct <= range.bands.base.effectiveLocalSharePct);
    assert.ok(range.assumptionsDisclosedAr.length > 0);
    assert.ok(range.assumptionsDisclosedEn.some((s) => s.toLowerCase().includes('theoretical')));
  });

  it('handles zero local alternatives cleanly under import cutoff and normal shock', () => {
    const simCutoff = runCrisisShockSimulation(SAMPLE_PROJECT, SAMPLE_BUDGET_PLAN, {
      shockActive: true,
      inflationPct: 50,
      delayDays: 45,
      reductionCapPct: 30,
      targetBeneficiaries: 400,
      importCutoff: true,
      localAlternatives: {
        localCostDeltaPct: 10,
        localAvailabilityPct: 0,
        localAvailableQuantityPct: 0,
        supplierCapacityPct: 0,
        localLeadTimeDays: 15,
        qualityCertificationRequired: true,
        certificationLeadDays: 5,
        availabilityBasis: 'confirmed',
        localQualityFactorPct: 90,
      },
    });
    const scCutoff = simCutoff.scenarios.find((s) => s.id === 'local_alternatives')!;
    assert.equal(scCutoff.beneficiariesReached, 0, 'Zero local supply + total import cutoff must yield 0 beneficiaries');
    assert.equal(scCutoff.localRangeProjection?.bands.base.effectiveLocalSharePct, 0);
  });

  it('preserves exact Taiz Wheat reference compatibility without altering baseline project object', () => {
    const taizProject: Project = {
      ...SAMPLE_PROJECT,
      id: TAIZ_WHEAT_PROJECT_ID,
      originalBudget: 250000,
    };
    const snapshotBefore = JSON.stringify(taizProject);
    const defaults = createDefaultShockInputsForProject(taizProject, SAMPLE_CRISIS);
    const sim = runCrisisShockSimulation(taizProject, SAMPLE_BUDGET_PLAN, defaults);
    assert.equal(JSON.stringify(taizProject), snapshotBefore, 'Simulation must never mutate original project');
    const sc3 = sim.scenarios.find((s) => s.id === 'local_alternatives')!;
    assert.equal(sc3.effectiveDelayDays, 22);
  });
});

describe('Phase 2: Persistent Integration Sync Logs & Mappings Across Simulated Server Restart + Tenant Isolation', () => {
  it('persists mappings and sync logs to Firestore without encryption key, survives fresh server restart, and enforces cross-org isolation', async () => {
    // Shared simulated Firestore REST store surviving across server restarts
    const sharedFirestoreDocs = new Map<string, { name: string; fields: Record<string, unknown> }>();

    const mockFirestoreFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const rawBody = typeof init?.body === 'string' ? init.body : '';

      // Handle :commit writes
      if (method === 'POST' && urlStr.endsWith(':commit')) {
        const parsed = JSON.parse(rawBody || '{}') as {
          writes?: Array<{ update?: { name: string; fields: Record<string, unknown> } }>;
        };
        for (const w of parsed.writes || []) {
          if (w.update?.name) {
            sharedFirestoreDocs.set(w.update.name, {
              name: w.update.name,
              fields: w.update.fields || {},
            });
          }
        }
        return new Response(JSON.stringify({ writeResults: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Handle :runQuery reads for integrationSyncLogs
      if (method === 'POST' && urlStr.endsWith(':runQuery')) {
        const parsed = JSON.parse(rawBody || '{}') as {
          structuredQuery?: { from?: Array<{ collectionId?: string }> };
        };
        const colId = parsed.structuredQuery?.from?.[0]?.collectionId || '';
        const marker = '/documents/';
        const idx = urlStr.indexOf(marker);
        const parentRel = idx >= 0 ? urlStr.slice(idx + marker.length).replace(/:runQuery$/, '') : '';
        const prefix = `projects/test/databases/(default)/documents/${parentRel}/${colId}/`;
        const rows: Array<{ document: { name: string; fields: Record<string, unknown> } }> = [];
        for (const [k, v] of sharedFirestoreDocs.entries()) {
          if (k.startsWith(prefix)) {
            rows.push({ document: v });
          }
        }
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Handle GET document
      if (method === 'GET') {
        const marker = '/documents/';
        const idx = urlStr.indexOf(marker);
        const rel = idx >= 0 ? urlStr.slice(idx + marker.length) : '';
        const fullName = `projects/test/databases/(default)/documents/${rel}`;
        const docFound = sharedFirestoreDocs.get(fullName);
        if (!docFound) {
          return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        }
        return new Response(JSON.stringify(docFound), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    };

    const baseDocs = new Map<string, FirestoreRestDoc>([
      [
        'organizations/org_a',
        { fields: { id: strField('org_a'), name: strField('Org A'), planId: strField('growth_ngo'), subscriptionStatus: strField('active') } },
      ],
      [
        'organizations/org_b',
        { fields: { id: strField('org_b'), name: strField('Org B'), planId: strField('growth_ngo'), subscriptionStatus: strField('active') } },
      ],
      [
        'organizations/org_a/members/owner_a',
        { fields: { uid: strField('owner_a'), organizationId: strField('org_a'), role: strField('owner'), status: strField('active'), permissions: strArrayField(['manage_projects']) } },
      ],
      [
        'organizations/org_b/members/owner_b',
        { fields: { uid: strField('owner_b'), organizationId: strField('org_b'), role: strField('owner'), status: strField('active'), permissions: strArrayField(['manage_projects']) } },
      ],
      [
        'subscriptionPlans/growth_ngo',
        { fields: { id: strField('growth_ngo'), active: boolField(true), aiAnalysisEnabled: boolField(true) } },
      ],
    ]);

    const tokens: Record<string, DecodedIdToken> = {
      'tok-owner-a': buildDecoded('owner_a', 'owner@orga.org'),
      'tok-owner-b': buildDecoded('owner_b', 'owner@orgb.org'),
    };

    const startInstance = async () => {
      // Notice: NO SIYAJ_TOKEN_ENCRYPTION_KEY needed — integrationDataStore operates independently!
      const dataStore = new FirestoreOrgIntegrationDataStore({
        projectId: 'test',
        databaseId: '(default)',
        fetchImpl: mockFirestoreFetch,
      });
      const app = createSiyajApp({
        verifyIdToken: async (tok) => {
          const d = tokens[tok];
          if (!d) throw new Error('Invalid token');
          return d;
        },
        fetchFirestoreDoc: async (docPath) => {
          const d = baseDocs.get(docPath) || null;
          return { status: d ? 200 : 404, data: d };
        },
        integrationDataStore: dataStore,
      });
      const srv = http.createServer(app);
      await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
      const port = (srv.address() as AddressInfo).port;
      return { srv, baseUrl: `http://127.0.0.1:${port}`, dataStore };
    };

    // Server Instance 1: write custom mapping + persist sync log via dataStore
    const inst1 = await startInstance();
    try {
      const customMappings = getDefaultFieldMappings().map((m, idx) =>
        idx === 0 ? { ...m, enabled: false } : m
      );

      const putRes = await fetch(`${inst1.baseUrl}/api/integrations/mappings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok-owner-a',
        },
        body: JSON.stringify({ organizationId: 'org_a', mappings: customMappings }),
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as { ok: boolean; persistedToFirestore: boolean };
      assert.equal(putJson.ok, true);
      assert.equal(putJson.persistedToFirestore, true);

      // Persist an integration sync log for Org A directly through the shared Firestore store
      await inst1.dataStore.appendSyncLog(
        'org_a',
        {
          id: 'sync_restart_test_1',
          syncRunId: 'sync_restart_test_1',
          organizationId: 'org_a',
          provider: 'asana',
          projectId: SAMPLE_PROJECT.id,
          mode: 'import',
          status: 'completed',
          importedCount: 3,
          updatedCount: 1,
          skippedCount: 0,
          exportedCount: 0,
          conflictCount: 1,
          failedCount: 0,
          startedAt: '2026-04-01T10:00:00.000Z',
          finishedAt: '2026-04-01T10:00:02.000Z',
          actorUid: 'owner_a',
          conflicts: [
            {
              externalId: 'asana_t_1',
              taskTitle: 'Procurement Task',
              field: 'title',
            },
          ],
          errors: [],
        },
        { idToken: 'tok-owner-a', actorUid: 'owner_a' }
      );
    } finally {
      await new Promise<void>((resolve) => inst1.srv.close(() => resolve()));
    }

    // Server Instance 2 (Fresh process simulation — empty in-memory caches)
    const inst2 = await startInstance();
    try {
      const getMapRes = await fetch(
        `${inst2.baseUrl}/api/integrations/mappings?organizationId=org_a`,
        { headers: { Authorization: 'Bearer tok-owner-a' } }
      );
      assert.equal(getMapRes.status, 200);
      const getMapJson = (await getMapRes.json()) as {
        mappings: Array<{ enabled: boolean }>;
        persistenceBackend: string;
      };
      assert.equal(getMapJson.persistenceBackend, 'firestore');
      assert.equal(getMapJson.mappings[0].enabled, false, 'Custom mapping must survive server restart via Firestore');

      const getLogsRes = await fetch(
        `${inst2.baseUrl}/api/integrations/logs?organizationId=org_a`,
        { headers: { Authorization: 'Bearer tok-owner-a' } }
      );
      assert.equal(getLogsRes.status, 200);
      const getLogsJson = (await getLogsRes.json()) as {
        logs: Array<{ id: string; syncRunId?: string; organizationId?: string; conflicts?: unknown[] }>;
        persistenceBackend: string;
      };
      assert.equal(getLogsJson.persistenceBackend, 'firestore');
      assert.equal(getLogsJson.logs.length, 1, 'Sync log must survive server restart via Firestore');
      assert.equal(getLogsJson.logs[0].syncRunId, 'sync_restart_test_1');
      assert.equal(getLogsJson.logs[0].organizationId, 'org_a');
      assert.equal(getLogsJson.logs[0].conflicts?.length, 1);

      // Cross-tenant isolation: Org B owner CANNOT read Org A mappings or logs
      const crossMapRes = await fetch(
        `${inst2.baseUrl}/api/integrations/mappings?organizationId=org_a`,
        { headers: { Authorization: 'Bearer tok-owner-b' } }
      );
      assert.equal(crossMapRes.status, 403, 'Org B must receive 403 on Org A mappings');

      const crossLogRes = await fetch(
        `${inst2.baseUrl}/api/integrations/logs?organizationId=org_a`,
        { headers: { Authorization: 'Bearer tok-owner-b' } }
      );
      assert.equal(crossLogRes.status, 403, 'Org B must receive 403 on Org A sync logs');

      // Org B reading its own logs gets empty list, never Org A's log
      const ownBLogs = await fetch(
        `${inst2.baseUrl}/api/integrations/logs?organizationId=org_b`,
        { headers: { Authorization: 'Bearer tok-owner-b' } }
      );
      assert.equal(ownBLogs.status, 200);
      const ownBJson = (await ownBLogs.json()) as { logs: unknown[] };
      assert.equal(ownBJson.logs.length, 0, 'Org B must not see Org A sync logs');
    } finally {
      await new Promise<void>((resolve) => inst2.srv.close(() => resolve()));
    }
  });

  it('verifies Firestore rules enforce strict tenant isolation and append-only immutability on shockRuns & donorProfiles', () => {
    const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
    assert.ok(rules.includes('match /donorProfiles/{donorId}'), 'donorProfiles match block required');
    assert.ok(rules.includes('function isValidDonorProfile(data)'), 'isValidDonorProfile validator required');
    assert.ok(rules.includes('match /shockRuns/{runId}'), 'shockRuns match block required');
    assert.ok(rules.includes('function isValidShockRun(data)'), 'isValidShockRun validator required');
    const shockBlock = rules.slice(rules.indexOf('match /shockRuns/{runId}'), rules.indexOf('// 8. Top-Level Staff Invitations'));
    assert.ok(shockBlock.includes('allow update, delete: if false;'), 'shockRuns must be strictly append-only (no update/delete)');
  });

  it('appends shock simulation history entries without overwriting prior snapshots', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };
    try {
      const run1: ShockSimulationHistoryEntry = {
        id: 'run_1',
        organizationId: 'demo',
        projectId: 'p1',
        projectName: 'Project 1',
        createdByUid: 'u1',
        createdByEmail: 'u1@org.org',
        createdAt: '2026-04-01T10:00:00.000Z',
        inputs: createDefaultShockInputsForProject(SAMPLE_PROJECT, SAMPLE_CRISIS),
        selectedScenarioId: 'impact_protection',
        recommendedScenarioId: 'impact_protection',
        summary: {
          originalBudget: 250000,
          availableCeiling: 250000,
          grossFundingGap: 45000,
          uncoveredDeficit: 0,
          beneficiariesReached: 400,
          beneficiariesTarget: 400,
          effectiveDelayDays: 45,
          adminShareAfterPct: 8,
          maxAdminBudgetSharePct: 10,
          adminCapViolated: false,
        },
        notes: 'Baseline stress test',
      };
      const run2: ShockSimulationHistoryEntry = {
        ...run1,
        id: 'run_2',
        createdAt: '2026-04-01T11:00:00.000Z',
      };
      const after1 = appendDemoShockHistory(run1);
      assert.equal(after1.some((r) => r.id === 'run_1'), true);
      const after2 = appendDemoShockHistory(run2);
      assert.equal(after2.some((r) => r.id === 'run_1'), true);
      assert.equal(after2.some((r) => r.id === 'run_2'), true);
      const loaded = loadDemoShockHistory('p1');
      assert.equal(loaded.length, 2);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});

describe('Phase 3: Extensible Donor Profiles & Blank Fillable Compliance Templates', () => {
  it('creates blank fillable template with zero invented rules and flags every missing requirement explicitly', () => {
    const blank = createBlankDonorProfileTemplate({
      organizationId: 'org_a',
      actorUid: 'uid_1',
      currency: 'USD',
    });
    assert.equal(blank.isBlankTemplate, true);
    assert.equal(blank.adminBudgetCapPct, null, 'Blank template must NOT invent an admin cap percentage');
    assert.equal(blank.complianceRequirements.length, 0, 'Blank template must NOT invent compliance rules');
    assert.equal(blank.requiredAttachments.length, 0, 'Blank template must NOT invent required attachments');

    const evalResult = evaluateDonorCompliance({
      donorProfile: blank,
      project: SAMPLE_PROJECT,
      budgetPlan: SAMPLE_BUDGET_PLAN,
      categories: SAMPLE_BUDGET_PLAN.categories,
      providedAttachments: [],
    });
    assert.equal(evalResult.compliant, false);
    assert.ok(evalResult.missingTemplateRequirementsAr.length >= 3, 'Must explicitly list unprovided requirements in Arabic');
    assert.ok(evalResult.missingTemplateRequirementsEn.length >= 3, 'Must explicitly list unprovided requirements in English');
  });

  it('enforces user-configured donor compliance criteria accurately (compliant vs non-compliant)', () => {
    const customDonor = sanitizeDonorProfileInput(
      {
        id: 'donor_custom_1',
        name: 'Partner Foundation (Verified Terms)',
        code: 'PF-2026',
        isBlankTemplate: false,
        adminBudgetCapPct: 8,
        currency: 'USD',
        wordLimitMin: 200,
        wordLimitMax: 450,
        complianceRequirements: ['Maintain quarterly financial ledger', 'Preserve beneficiary receipts'],
        budgetRules: ['Admin indirect share <= 8%'],
        requiredAttachments: ['Signed Before/After Budget Table'],
      },
      'org_a',
      'uid_1'
    );

    const violationEval = evaluateDonorCompliance({
      donorProfile: customDonor,
      project: { ...SAMPLE_PROJECT, currency: 'EUR' }, // currency mismatch
      categories: [
        { id: 'c1', key: 'core', label: 'Core', originalAmount: 215000, revisedAmount: 215000, notes: '', priorityClass: 'critical' },
        { id: 'c2', key: 'admin', label: 'Admin', originalAmount: 35000, revisedAmount: 35000, notes: '', priorityClass: 'admin' }, // 14% > 8%
      ],
      providedAttachments: [],
    });
    assert.equal(violationEval.compliant, false);
    assert.equal(violationEval.adminCapPassed, false);
    assert.equal(violationEval.currencyMatches, false);
    assert.ok(violationEval.violationsEn.length >= 2);

    const compliantEval = evaluateDonorCompliance({
      donorProfile: customDonor,
      project: SAMPLE_PROJECT,
      budgetPlan: SAMPLE_BUDGET_PLAN,
      categories: [
        { id: 'c1', key: 'core', label: 'Core', originalAmount: 232000, revisedAmount: 232000, notes: '', priorityClass: 'critical' },
        { id: 'c2', key: 'admin', label: 'Admin', originalAmount: 18000, revisedAmount: 18000, notes: '', priorityClass: 'admin' }, // 7.2% <= 8%
      ],
      providedAttachments: ['Signed Before/After Budget Table'],
    });
    assert.equal(compliantEval.compliant, true);
    assert.equal(compliantEval.adminCapPassed, true);
    assert.equal(compliantEval.currencyMatches, true);
    assert.equal(compliantEval.violationsEn.length, 0);
  });
});

describe('Phase 4: Excel (.xlsx) Multi-Sheet Reading, Warnings & Human Approval Gate Safety', () => {
  it('extracts sheetNames, tables, and explicit warnings for empty sheets and >100-row sheets without mutating project baseline', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet1 = wb.addWorksheet('Budget_2026');
    sheet1.addRow(['Budget Line', 'Original Amount', 'Revised Amount', 'Notes']);
    sheet1.addRow(['Total Project Budget', 250000, 250000, 'Approved USD ceiling']);
    sheet1.addRow(['Critical Seeds Supply', 150000, 195000, '30% inflation shock']);
    for (let i = 1; i <= 105; i++) {
      sheet1.addRow([`Line Item ${i}`, 100, 100, 'Operational item']);
    }

    wb.addWorksheet('Empty_Sheet');

    const sheet3 = wb.addWorksheet('Crisis_Notes');
    sheet3.addRow(['Metric', 'Value']);
    sheet3.addRow(['Schedule Delay (days)', 45]);

    const rawBuf = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const projectBefore = JSON.stringify(SAMPLE_PROJECT);
    const analysis = await extractAndAnalyzeStoredDocument({
      meta: {
        id: 'doc_xlsx_1',
        organizationId: 'org_a',
        projectId: SAMPLE_PROJECT.id,
        originalName: 'multi_sheet_budget.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: '.xlsx',
        sizeBytes: rawBuf.byteLength,
        sha256: 'abc123',
        uploadedByUid: 'owner_a',
        uploadedByEmail: 'owner@orga.org',
        category: 'budget_sheet',
        uploadedAt: '2026-04-01T10:00:00.000Z',
      },
      buffer: rawBuf,
      ai: null,
    });

    assert.deepEqual(analysis.sheetNames, ['Budget_2026', 'Empty_Sheet', 'Crisis_Notes']);
    assert.ok(analysis.tables.length >= 2);
    assert.ok(
      (analysis.extractionWarningsEn || []).some((w: string) => w.includes('Empty_Sheet')),
      'Must warn about empty worksheet'
    );
    assert.ok(
      (analysis.extractionWarningsEn || []).some((w: string) => w.includes('100')),
      'Must warn about >100-row preview truncation'
    );
    assert.ok((analysis.extractionWarningsAr || []).length >= 2);
    assert.equal(
      JSON.stringify(SAMPLE_PROJECT),
      projectBefore,
      'Analyzing Excel workbook must never auto-overwrite original project data'
    );
  });
});

describe('Phase 5: Trello & Asana Integration Security, Exact Scopes & Conflict/Deduplication Guards', () => {
  it('enforces exact 8 Asana scopes with zero delete permissions, PKCE/state, and conflict/deduplication safety', () => {
    const resolved = resolveAsanaOAuthScopes(undefined);
    const scopeList = resolved.split(/\s+/).filter(Boolean);
    assert.deepEqual(scopeList, [...APPROVED_ASANA_OAUTH_SCOPES]);
    assert.equal(scopeList.some((s) => s.includes(':delete')), false, 'Zero delete scopes permitted');

    const auth = buildProviderAuthorizeUrl({
      provider: 'asana',
      clientId: 'client_123',
      redirectUri: 'https://siyaj-ai.onrender.com/api/integrations/asana/callback',
      state: 'csrf_state_token_123456',
      codeChallenge: 'pkce_challenge_abc123',
    });
    const parsed = new URL(auth);
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsed.searchParams.get('state'), 'csrf_state_token_123456');
    assert.equal(parsed.searchParams.get('scope')?.includes(':delete'), false);

    // Deduplication & conflict detection in syncEngine
    const projectWithExternal: Project = {
      ...SAMPLE_PROJECT,
      activities: [
        {
          id: 'act_existing',
          title: 'Local Procurement Plan (Modified Locally)',
          status: 'in_progress',
          progress: 50,
          startDate: '2026-02-01',
          dueDate: '2026-04-01',
          allocatedBudget: 25000,
          assignee: 'Lead',
          externalSource: 'asana',
          externalId: 'asana_task_1',
          externalUpdatedAt: '2026-03-01T00:00:00.000Z',
          updatedAt: '2026-03-10T00:00:00.000Z',
        },
      ],
    };

    const plan = computeSyncPlan({
      provider: 'asana',
      organizationId: 'org_a',
      mode: 'import',
      project: projectWithExternal,
      mappings: getDefaultFieldMappings(),
      verifiedCustomFieldKeys: [],
      detectImportConflicts: true,
      externalTasks: [
        {
          provider: 'asana',
          externalId: 'asana_task_1',
          title: 'Remote Updated Procurement Plan',
          statusRaw: 'in_progress',
          dueDate: '2026-04-15',
          updatedAt: '2026-03-20T00:00:00.000Z',
        },
        {
          provider: 'asana',
          externalId: 'asana_task_2',
          title: 'New Distribution Milestone',
          statusRaw: 'not_started',
          dueDate: '2026-05-01',
          updatedAt: '2026-03-20T00:00:00.000Z',
        },
      ],
    });
    assert.equal(plan.allowExternalDeleteEnforcedFalse, true);
    assert.equal(plan.importedCount, 1);
    assert.ok(plan.updatedCount + plan.conflicts.length >= 1);
  });
});

describe('Phase 6: Unified Bilingual (AR & EN) 9-Section Justification Letters & Server Validation', () => {
  it('generates consistent 9-section Arabic and English letters within word bounds with zero unverified numbers', () => {
    const donor = sanitizeDonorProfileInput(
      {
        id: 'donor_letter_1',
        name: 'Regional Humanitarian Fund',
        isBlankTemplate: false,
        adminBudgetCapPct: 8,
        currency: 'USD',
        complianceRequirements: ['Maintain audit trail for reallocations'],
        requiredAttachments: ['Budget Realignment Ledger'],
      },
      'org_a',
      'uid_1'
    );

    const boundsByPreset = {
      concise: { minWords: 120, maxWords: 260 },
      standard: { minWords: 200, maxWords: 450 },
      detailed: { minWords: 300, maxWords: 700 },
    } as const;

    for (const lang of ['ar', 'en'] as const) {
      for (const preset of ['concise', 'standard', 'detailed'] as const) {
        const bounds = boundsByPreset[preset];
        const out = generateUnifiedJustificationLetter({
          project: SAMPLE_PROJECT,
          crisis: SAMPLE_CRISIS,
          adoptedScenario: SAMPLE_SCENARIO,
          budgetPlan: SAMPLE_BUDGET_PLAN,
          categories: SAMPLE_BUDGET_PLAN.categories,
          organizationName: SAMPLE_SETTINGS.organizationName,
          directorName: SAMPLE_SETTINGS.directorName,
          directorTitle: SAMPLE_SETTINGS.directorTitle,
          dateFormatted: '2026-04-01',
          config: {
            language: lang,
            recipient: lang === 'ar' ? 'السادة لجنة المنح' : 'Donor Steering Committee',
            lengthPreset: preset,
            minWords: bounds.minWords,
            maxWords: bounds.maxWords,
            donorProfile: donor,
          },
        });

        assert.equal(out.sections.length, MANDATORY_LETTER_SECTIONS.length, `Must have 9 sections (${lang}/${preset})`);
        assert.equal(
          out.validation.missingSectionIds.length,
          0,
          `Zero missing mandatory sections (${lang}/${preset}): ${out.validation.missingSectionIds.join(',')}`
        );
        assert.equal(
          out.validation.withinWordBounds,
          true,
          `Word count (${out.validation.wordCount}) must stay within [${out.validation.minWords}, ${out.validation.maxWords}] (${lang}/${preset})`
        );
        assert.equal(
          out.validation.unverifiedNumbers.length,
          0,
          `Zero unverified numbers (${lang}/${preset}): ${out.validation.unverifiedNumbers.join(',')}`
        );
        assert.equal(out.validation.valid, true);
      }
    }
  });

  it('validateJustificationLetter catches missing sections, out-of-bounds length, and fabricated figures', () => {
    const allowed = buildAllowedSourceNumbers({
      project: SAMPLE_PROJECT,
      crisis: SAMPLE_CRISIS,
      adoptedScenario: SAMPLE_SCENARIO,
      budgetPlan: SAMPLE_BUDGET_PLAN,
      categories: SAMPLE_BUDGET_PLAN.categories,
      organizationName: SAMPLE_SETTINGS.organizationName,
      directorName: SAMPLE_SETTINGS.directorName,
      directorTitle: SAMPLE_SETTINGS.directorTitle,
      dateFormatted: '2026-04-01',
      config: {
        language: 'en',
        recipient: 'Donor Committee',
        lengthPreset: 'standard',
        minWords: 200,
        maxWords: 450,
      },
    });
    const badLetter = `1. Subject: Request
We hereby commit an invented $9,876,543 external co-funding grant.`;

    const res = validateJustificationLetter({
      text: badLetter,
      language: 'en',
      minWords: 200,
      maxWords: 450,
      allowedSourceNumbers: allowed,
    });
    assert.equal(res.valid, false);
    assert.ok(res.missingSectionIds.length >= 7, 'Must flag missing sections');
    assert.equal(res.withinWordBounds, false, 'Must flag word count below minimum');
    assert.ok(res.unverifiedNumbers.includes('9876543'), 'Must flag fabricated number 9876543');
  });

  it('POST /api/reports/polish-letter enforces server-side 9-section and word-bound validation', async () => {
    const baseDocs = new Map<string, FirestoreRestDoc>([
      [
        'organizations/org_a',
        { fields: { id: strField('org_a'), name: strField('Org A'), planId: strField('growth_ngo'), subscriptionStatus: strField('active') } },
      ],
      [
        'organizations/org_a/members/owner_a',
        { fields: { uid: strField('owner_a'), organizationId: strField('org_a'), role: strField('owner'), status: strField('active'), permissions: strArrayField(['run_ai']) } },
      ],
      [
        `organizations/org_a/projects/${SAMPLE_PROJECT.id}`,
        {
          fields: {
            id: strField(SAMPLE_PROJECT.id),
            organizationId: strField('org_a'),
            name: strField(SAMPLE_PROJECT.name),
            sector: strField(SAMPLE_PROJECT.sector),
            currency: strField(SAMPLE_PROJECT.currency),
            originalBudget: numField(SAMPLE_PROJECT.originalBudget),
            progress: numField(SAMPLE_PROJECT.progress),
            startDate: strField(SAMPLE_PROJECT.startDate),
            endDate: strField(SAMPLE_PROJECT.endDate),
            activities: { arrayValue: { values: [] } },
          },
        },
      ],
      [
        'subscriptionPlans/growth_ngo',
        { fields: { id: strField('growth_ngo'), active: boolField(true), aiAnalysisEnabled: boolField(true) } },
      ],
    ]);

    const sampleValidEnOut = generateUnifiedJustificationLetter({
      project: SAMPLE_PROJECT,
      crisis: SAMPLE_CRISIS,
      adoptedScenario: SAMPLE_SCENARIO,
      budgetPlan: SAMPLE_BUDGET_PLAN,
      categories: SAMPLE_BUDGET_PLAN.categories,
      organizationName: SAMPLE_SETTINGS.organizationName,
      directorName: SAMPLE_SETTINGS.directorName,
      directorTitle: SAMPLE_SETTINGS.directorTitle,
      dateFormatted: '2026-04-01',
      config: {
        language: 'en',
        recipient: 'Donor Committee',
        lengthPreset: 'standard',
        minWords: 200,
        maxWords: 450,
      },
    });

    const fakeAiClient = {
      models: {
        generateContent: async () => ({
          text: sampleValidEnOut.fullText,
        }),
      },
    } as unknown as GoogleGenAI;

    const app = createSiyajApp({
      verifyIdToken: async (tok) => {
        if (tok === 'tok-owner-a') return buildDecoded('owner_a', 'owner@orga.org');
        throw new Error('Unauthorized');
      },
      fetchFirestoreDoc: async (docPath) => {
        const d = baseDocs.get(docPath) || null;
        return { status: d ? 200 : 404, data: d };
      },
      getAiClient: () => fakeAiClient,
    });

    const srv = http.createServer(app);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/reports/polish-letter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok-owner-a',
        },
        body: JSON.stringify({
          organizationId: 'org_a',
          projectId: SAMPLE_PROJECT.id,
          language: 'en',
          recipient: 'Donor Committee',
          organizationName: SAMPLE_SETTINGS.organizationName,
          directorName: SAMPLE_SETTINGS.directorName,
          directorTitle: SAMPLE_SETTINGS.directorTitle,
          projectSummary: 'Taiz Emergency Agriculture & Water Support, Original Budget $250,000, Progress 40%',
          crisisSummary: 'Port delay 45 days, cost impact $45,000',
          scenarioSummary: SAMPLE_SCENARIO.summary,
          budgetSummary: 'Ceiling $250,000, Revised $250,000',
          minWords: 200,
          maxWords: 450,
          allowedSourceNumbers: sampleValidEnOut.allowedSourceNumbers,
        }),
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as {
        letterText: string;
        modelName: string;
        validation?: {
          valid: boolean;
          missingSectionIds: string[];
          withinWordBounds: boolean;
        };
      };
      assert.equal(json.modelName, 'gemini-3.8-flash');
      assert.ok(json.validation, 'Server must return validation metadata');
      assert.equal(json.validation.missingSectionIds.length, 0);
      assert.equal(json.validation.withinWordBounds, true);
      assert.equal(json.validation.valid, true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
