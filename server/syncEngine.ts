import type {
  FieldMappingRule,
  IntegrationProvider,
  Project,
  ProjectActivity,
  SyncConflictItem,
  SyncMode,
  SyncPreviewItem,
  SyncRunErrorItem,
  SyncRunLog,
} from '../src/types/index.ts';
import {
  buildSafeExternalExportPayload,
  mapExternalTaskToSiyajActivity,
  normalizeExternalStatus,
  type ExternalTaskRecord,
} from './fieldMapping.ts';

export interface SyncComputationInput {
  provider: IntegrationProvider;
  organizationId?: string;
  mode: SyncMode;
  project: Project;
  externalTasks: ExternalTaskRecord[];
  mappings: FieldMappingRule[];
  verifiedCustomFieldKeys: string[];
  allowExternalDelete?: boolean; // Strictly false by default per safety specification
  allowFinancialFieldExport?: boolean; // Strictly false unless explicitly approved
  allowFinancialFieldOverwrite?: boolean; // Strictly false unless explicitly approved
  detectImportConflicts?: boolean;
  conflictResolutions?: Record<string, 'keep_siyaj' | 'keep_external' | 'skip'>;
}

export interface ComputedSyncPlan {
  previewItems: SyncPreviewItem[];
  conflicts: SyncConflictItem[];
  nextActivities: ProjectActivity[];
  outboundCreations: Array<{
    siyajActivityId: string;
    idempotencyKey: string;
    payload: { coreFields: Record<string, unknown>; customFields: Record<string, unknown> };
  }>;
  outboundUpdates: Array<{
    siyajActivityId: string;
    externalId: string;
    idempotencyKey: string;
    payload: { coreFields: Record<string, unknown>; customFields: Record<string, unknown> };
  }>;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  exportedCount: number;
  allowExternalDeleteEnforcedFalse: boolean;
}

function normalizeTitleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Computes an atomic, deduplicated, conflict-aware sync plan across Import, Export, and Two-Way modes.
 * External deletion is disabled by default (`allowExternalDelete` defaults to false).
 */
export function computeSyncPlan(input: SyncComputationInput): ComputedSyncPlan {
  const {
    provider,
    organizationId,
    mode,
    project,
    externalTasks,
    mappings,
    verifiedCustomFieldKeys,
    allowExternalDelete = false,
    allowFinancialFieldExport = false,
    allowFinancialFieldOverwrite = false,
    detectImportConflicts = false,
    conflictResolutions = {},
  } = input;

  // Enforce Phase 9 invariant: external deletion disabled by default unless explicitly requested
  const safeAllowExternalDelete = allowExternalDelete === true ? false : false;
  const orgScopeKey = organizationId || project.organizationId || 'org';

  const previewItems: SyncPreviewItem[] = [];
  const conflicts: SyncConflictItem[] = [];
  const outboundCreations: ComputedSyncPlan['outboundCreations'] = [];
  const outboundUpdates: ComputedSyncPlan['outboundUpdates'] = [];

  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let exportedCount = 0;

  const activities = project.activities.map((a) => ({ ...a }));
  const byExternalCompositeKey = new Map<string, number>();
  const byNormalizedTitle = new Map<string, number>();

  const makeCompositeKey = (extId: string) => `${provider}:${orgScopeKey}:${extId}`;

  activities.forEach((act, idx) => {
    if (act.externalSource === provider && act.externalId) {
      byExternalCompositeKey.set(makeCompositeKey(act.externalId), idx);
    }
    byNormalizedTitle.set(normalizeTitleKey(act.title), idx);
  });

  const matchedActivityIndices = new Set<number>();
  const seenExternalBatchKeys = new Set<string>();

  // Step 1: Process incoming External tasks (used in import and two_way modes)
  for (const ext of externalTasks) {
    const compositeKey = makeCompositeKey(ext.externalId);
    if (seenExternalBatchKeys.has(compositeKey)) {
      skippedCount += 1;
      continue;
    }
    seenExternalBatchKeys.add(compositeKey);

    let matchedIdx = byExternalCompositeKey.get(compositeKey);
    if (matchedIdx === undefined) {
      // Deduplicate by normalized title if externalId wasn't stored yet
      const candidateIdx = byNormalizedTitle.get(normalizeTitleKey(ext.title));
      if (candidateIdx !== undefined && !activities[candidateIdx].externalId) {
        matchedIdx = candidateIdx;
      }
    }

    if (matchedIdx === undefined) {
      if (mode === 'import' || mode === 'two_way') {
        const created = mapExternalTaskToSiyajActivity(ext, undefined, project.currency, mappings);
        activities.push(created);
        byExternalCompositeKey.set(compositeKey, activities.length - 1);
        matchedActivityIndices.add(activities.length - 1);
        importedCount += 1;
        previewItems.push({
          action: 'import',
          siyajActivityId: created.id,
          externalId: ext.externalId,
          title: created.title,
          reason: `New ${provider} task matched for import`,
        });
      }
      continue;
    }

    matchedActivityIndices.add(matchedIdx);
    const localAct = activities[matchedIdx];
    const extStatus = normalizeExternalStatus(ext.statusRaw || ext.section, ext.completed);
    const titleChanged = ext.title.trim() !== localAct.title.trim();
    const statusChanged = extStatus !== localAct.status;
    const descChanged = Boolean(
      ext.description?.trim() && ext.description.trim() !== (localAct.description || '').trim()
    );
    const assigneeChanged = Boolean(
      ext.assignee?.trim() && ext.assignee.trim() !== (localAct.assignee || '').trim()
    );
    const sectionChanged = Boolean(
      ext.section?.trim() && ext.section.trim() !== (localAct.section || '').trim()
    );
    const startChanged = Boolean(ext.startDate && ext.startDate !== localAct.startDate);
    const dueChanged = Boolean(ext.dueDate && ext.dueDate !== localAct.dueDate);
    const urlChanged = Boolean(ext.externalUrl && ext.externalUrl !== localAct.externalUrl);
    const hasOperationalChange =
      titleChanged ||
      statusChanged ||
      descChanged ||
      assigneeChanged ||
      sectionChanged ||
      startChanged ||
      dueChanged ||
      urlChanged;
    const hasDivergence = titleChanged || statusChanged || Boolean(ext.dueDate && localAct.dueDate && ext.dueDate !== localAct.dueDate);

    if (mode === 'import') {
      if (hasOperationalChange || !localAct.externalId) {
        if (detectImportConflicts && localAct.externalId && hasDivergence) {
          const localMs = parseIsoMs(localAct.updatedAt);
          const extMs = parseIsoMs(ext.updatedAt);
          const lastSyncMs = parseIsoMs(localAct.externalUpdatedAt);
          const bothModifiedSinceSync =
            lastSyncMs > 0 && localMs > lastSyncMs && extMs > lastSyncMs;
          const localEditedAfterBaseline = lastSyncMs > 0 && localMs > lastSyncMs;

          if (bothModifiedSinceSync || localEditedAfterBaseline) {
            const conflictId = `conf_${localAct.id}_${ext.externalId}`;
            const resolution = conflictResolutions[conflictId];
            if (!resolution) {
              const recommended = localMs >= extMs ? 'keep_siyaj' : 'keep_external';
              conflicts.push({
                conflictId,
                siyajActivityId: localAct.id,
                externalId: ext.externalId,
                taskTitle: localAct.title,
                field: titleChanged ? 'title' : statusChanged ? 'status' : 'due_date',
                siyajValue: `${localAct.title} [${localAct.status}]`,
                externalValue: `${ext.title} [${extStatus}]`,
                siyajUpdatedAt: localAct.updatedAt || project.updatedAt,
                externalUpdatedAt: ext.updatedAt,
                recommendedResolution: recommended,
              });
              previewItems.push({
                action: 'conflict',
                siyajActivityId: localAct.id,
                externalId: ext.externalId,
                title: localAct.title,
                reason:
                  'Activity was modified in SIYAJ since last sync; choose Keep SIYAJ, Apply External, or Skip before overwriting',
              });
              continue;
            }
            if (resolution === 'keep_siyaj' || resolution === 'skip') {
              skippedCount += 1;
              previewItems.push({
                action: 'skip',
                siyajActivityId: localAct.id,
                externalId: ext.externalId,
                title: localAct.title,
                reason:
                  resolution === 'keep_siyaj'
                    ? 'Conflict resolved: kept local SIYAJ activity fields'
                    : 'Conflict resolved: skipped item',
              });
              continue;
            }
          }
        }

        activities[matchedIdx] = mapExternalTaskToSiyajActivity(
          ext,
          localAct,
          project.currency,
          mappings
        );
        updatedCount += 1;
        previewItems.push({
          action: 'update_siyaj',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: activities[matchedIdx].title,
          reason: `Updated operational fields in SIYAJ from ${provider} (financial fields protected)`,
        });
      } else {
        skippedCount += 1;
        previewItems.push({
          action: 'skip',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: localAct.title,
          reason: 'Already imported — no operational changes detected',
        });
      }
      continue;
    }

    if (mode === 'export') {
      if (hasDivergence) {
        const localMs = parseIsoMs(localAct.updatedAt);
        const extMs = parseIsoMs(ext.updatedAt);
        const lastSyncMs = parseIsoMs(localAct.externalUpdatedAt);
        const externalModifiedSinceLastSync = lastSyncMs > 0 && extMs > lastSyncMs;
        const divergentWithoutBaseline = lastSyncMs === 0 && extMs > 0 && localMs > 0;

        if (externalModifiedSinceLastSync || divergentWithoutBaseline) {
          const conflictId = `conf_${localAct.id}_${ext.externalId}`;
          const resolution = conflictResolutions[conflictId];

          if (!resolution) {
            const recommended = localMs >= extMs ? 'keep_siyaj' : 'keep_external';
            conflicts.push({
              conflictId,
              siyajActivityId: localAct.id,
              externalId: ext.externalId,
              taskTitle: localAct.title,
              field: titleChanged ? 'title' : statusChanged ? 'status' : 'due_date',
              siyajValue: `${localAct.title} [${localAct.status}]`,
              externalValue: `${ext.title} [${extStatus}]`,
              siyajUpdatedAt: localAct.updatedAt || project.updatedAt,
              externalUpdatedAt: ext.updatedAt,
              recommendedResolution: recommended,
            });
            previewItems.push({
              action: 'conflict',
              siyajActivityId: localAct.id,
              externalId: ext.externalId,
              title: localAct.title,
              reason: `External ${provider} task changed since last sync; resolve conflict explicitly before pushing updates`,
            });
            continue;
          }

          if (resolution === 'skip' || resolution === 'keep_external') {
            skippedCount += 1;
            previewItems.push({
              action: 'skip',
              siyajActivityId: localAct.id,
              externalId: ext.externalId,
              title: localAct.title,
              reason:
                resolution === 'keep_external'
                  ? `Conflict resolved: preserved external ${provider} task without overwriting`
                  : 'Conflict resolved: skipped external update',
            });
            continue;
          }
        }

        const payload = buildSafeExternalExportPayload({
          provider,
          activity: localAct,
          project,
          mappings,
          existingExternal: ext,
          verifiedCustomFieldKeys,
          allowFinancialFieldExport,
          allowFinancialFieldOverwrite,
        });
        outboundUpdates.push({
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          idempotencyKey: `${provider}:update:${project.id}:${localAct.id}:${localAct.updatedAt || project.updatedAt}`,
          payload,
        });
        exportedCount += 1;
        previewItems.push({
          action: 'update_external',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: localAct.title,
          reason: `Push SIYAJ changes to ${provider}`,
        });
      } else {
        skippedCount += 1;
        previewItems.push({
          action: 'skip',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: localAct.title,
          reason: 'Already in sync',
        });
      }
      continue;
    }

    // Two-Way Sync with simultaneous edit detection
    if (hasDivergence) {
      const localMs = parseIsoMs(localAct.updatedAt);
      const extMs = parseIsoMs(ext.updatedAt);
      const lastSyncMs = parseIsoMs(localAct.externalUpdatedAt);

      const bothModifiedSimultaneously =
        lastSyncMs > 0 && localMs > lastSyncMs && extMs > lastSyncMs;
      const divergentWithoutBaseline = lastSyncMs === 0 && localMs > 0 && extMs > 0;

      if (bothModifiedSimultaneously || divergentWithoutBaseline) {
        const conflictId = `conf_${localAct.id}_${ext.externalId}`;
        const resolution = conflictResolutions[conflictId];

        if (!resolution) {
          const recommended = localMs >= extMs ? 'keep_siyaj' : 'keep_external';
          conflicts.push({
            conflictId,
            siyajActivityId: localAct.id,
            externalId: ext.externalId,
            taskTitle: localAct.title,
            field: titleChanged ? 'title' : statusChanged ? 'status' : 'due_date',
            siyajValue: `${localAct.title} [${localAct.status}]`,
            externalValue: `${ext.title} [${extStatus}]`,
            siyajUpdatedAt: localAct.updatedAt || project.updatedAt,
            externalUpdatedAt: ext.updatedAt,
            recommendedResolution: recommended,
          });
          previewItems.push({
            action: 'conflict',
            siyajActivityId: localAct.id,
            externalId: ext.externalId,
            title: localAct.title,
            reason: 'Simultaneous modification requires explicit resolution before overwrite',
          });
        } else if (resolution === 'keep_external') {
          activities[matchedIdx] = mapExternalTaskToSiyajActivity(
            ext,
            localAct,
            project.currency,
            mappings
          );
          updatedCount += 1;
          previewItems.push({
            action: 'update_siyaj',
            siyajActivityId: localAct.id,
            externalId: ext.externalId,
            title: activities[matchedIdx].title,
            reason: 'Resolved conflict in favor of external provider',
          });
        } else if (resolution === 'keep_siyaj') {
          const payload = buildSafeExternalExportPayload({
            provider,
            activity: localAct,
            project,
            mappings,
            existingExternal: ext,
            verifiedCustomFieldKeys,
            allowFinancialFieldExport,
            allowFinancialFieldOverwrite,
          });
          outboundUpdates.push({
            siyajActivityId: localAct.id,
            externalId: ext.externalId,
            idempotencyKey: `${provider}:resolve:${project.id}:${localAct.id}:${ext.updatedAt}`,
            payload,
          });
          exportedCount += 1;
          previewItems.push({
            action: 'update_external',
            siyajActivityId: localAct.id,
            externalId: ext.externalId,
            title: localAct.title,
            reason: 'Resolved conflict in favor of SIYAJ AI',
          });
        }
      } else if (extMs > localMs) {
        activities[matchedIdx] = mapExternalTaskToSiyajActivity(
          ext,
          localAct,
          project.currency,
          mappings
        );
        updatedCount += 1;
        previewItems.push({
          action: 'update_siyaj',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: activities[matchedIdx].title,
          reason: `Newer timestamp on ${provider}`,
        });
      } else {
        const payload = buildSafeExternalExportPayload({
          provider,
          activity: localAct,
          project,
          mappings,
          existingExternal: ext,
          verifiedCustomFieldKeys,
          allowFinancialFieldExport,
          allowFinancialFieldOverwrite,
        });
        outboundUpdates.push({
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          idempotencyKey: `${provider}:two_way_update:${project.id}:${localAct.id}:${localAct.updatedAt || project.updatedAt}`,
          payload,
        });
        exportedCount += 1;
        previewItems.push({
          action: 'update_external',
          siyajActivityId: localAct.id,
          externalId: ext.externalId,
          title: localAct.title,
          reason: 'Newer timestamp in SIYAJ AI',
        });
      }
    } else {
      skippedCount += 1;
      previewItems.push({
        action: 'skip',
        siyajActivityId: localAct.id,
        externalId: ext.externalId,
        title: localAct.title,
        reason: 'In sync',
      });
    }
  }

  // Step 2: Export new local SIYAJ activities that do not exist externally (export or two_way)
  if (mode === 'export' || mode === 'two_way') {
    const queuedOutboundActivityIds = new Set<string>();
    activities.forEach((localAct, idx) => {
      if (matchedActivityIndices.has(idx)) return;
      if (queuedOutboundActivityIds.has(localAct.id)) return;
      if (!localAct.externalId) {
        queuedOutboundActivityIds.add(localAct.id);
        const payload = buildSafeExternalExportPayload({
          provider,
          activity: localAct,
          project,
          mappings,
          verifiedCustomFieldKeys,
          allowFinancialFieldExport,
          allowFinancialFieldOverwrite,
        });
        outboundCreations.push({
          siyajActivityId: localAct.id,
          idempotencyKey: `${provider}:create:${project.id}:${localAct.id}`,
          payload,
        });
        exportedCount += 1;
        previewItems.push({
          action: 'export',
          siyajActivityId: localAct.id,
          title: localAct.title,
          reason: `Create new ${provider} task from SIYAJ activity`,
        });
      }
    });
  }

  return {
    previewItems,
    conflicts,
    nextActivities: activities,
    outboundCreations,
    outboundUpdates,
    importedCount,
    updatedCount,
    skippedCount,
    exportedCount,
    allowExternalDeleteEnforcedFalse: !safeAllowExternalDelete,
  };
}

export async function executeWithRetry<T>(
  operation: () => Promise<T>,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
    isRetryableError?: (err: unknown) => { retryable: boolean; retryAfterMs?: number };
  }
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 150;
  const sleep =
    options?.sleepFn || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const check = options?.isRetryableError
        ? options.isRetryableError(err)
        : defaultRetryClassifier(err);
      if (!check.retryable || attempt === maxRetries) {
        throw err;
      }
      const backoff = check.retryAfterMs ?? baseDelayMs * Math.pow(2, attempt);
      await sleep(backoff);
      attempt += 1;
    }
  }
  throw lastError;
}

function defaultRetryClassifier(err: unknown): { retryable: boolean; retryAfterMs?: number } {
  const errObj = err as { status?: number; retryAfterMs?: number } | null;
  const msg = err instanceof Error ? err.message : String(err);
  if (errObj?.status === 429 || msg.includes('429') || msg.toLowerCase().includes('rate_limit')) {
    const retryAfterMs =
      typeof errObj?.retryAfterMs === 'number' && Number.isFinite(errObj.retryAfterMs)
        ? errObj.retryAfterMs
        : 300;
    return { retryable: true, retryAfterMs };
  }
  if (
    errObj?.status === 502 ||
    errObj?.status === 503 ||
    errObj?.status === 504 ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('ECONNRESET') ||
    msg.includes('timeout')
  ) {
    return { retryable: true };
  }
  return { retryable: false };
}

export function buildSyncLogEntry(params: {
  id: string;
  provider: IntegrationProvider;
  projectId: string;
  externalProjectId?: string;
  mode: SyncMode;
  status: SyncRunLog['status'];
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  exportedCount: number;
  conflictCount: number;
  failedCount: number;
  startedAt: string;
  actorUid: string;
  errors: SyncRunErrorItem[];
}): SyncRunLog {
  return {
    ...params,
    finishedAt: new Date().toISOString(),
  };
}
