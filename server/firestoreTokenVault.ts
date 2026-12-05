import type {
  ExternalProjectBinding,
  FieldMappingRule,
  IntegrationProvider,
  SyncRunLog,
  SyncRunSummaryCounts,
} from '../src/types/index.ts';
import {
  decryptTokenRecord,
  encryptTokenRecord,
  parseEncryptionKey,
  type EncryptedCipherBundle,
  type IntegrationTokenVault,
  type OAuthTokenRecord,
  type PublicConnectionSummary,
  type VaultAuthContext,
} from './cryptoVault.ts';

interface FirestoreRestValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
}

interface FirestoreRestDoc {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
}

interface FirestoreRunQueryRow {
  document?: FirestoreRestDoc;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9._-]{1,128}$/;
const MAX_SYNC_LOGS_FETCH = 40;

export interface FirestoreTokenVaultConfig {
  projectId: string;
  databaseId: string;
  keyProvider?: () => Buffer | null;
  fetchImpl?: typeof fetch;
}

function getStr(fields: Record<string, FirestoreRestValue> | undefined, key: string): string {
  const val = fields?.[key]?.stringValue;
  return typeof val === 'string' ? val : '';
}

function getBool(fields: Record<string, FirestoreRestValue> | undefined, key: string): boolean {
  return fields?.[key]?.booleanValue === true;
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function strField(value: string): FirestoreRestValue {
  return { stringValue: value };
}

function boolField(value: boolean): FirestoreRestValue {
  return { booleanValue: value };
}

function sanitizeOptionalString(value: string | undefined, maxLen = 500): string {
  if (!value) return '';
  return value.trim().slice(0, maxLen);
}

/**
 * 100% Free-Tier Persistent Encrypted Token Vault backed by Firebase Firestore Spark.
 *
 * Security & Free-Tier Architecture:
 * - Splits secrets from non-secret status into two strictly isolated subcollections under
 *   `/organizations/{orgId}/`:
 *   1) `integrationSecrets/{provider}`: stores ONLY AES-256-GCM ciphertext (`iv`, `tag`, `ciphertext`),
 *      authenticated with AAD = `${organizationId}:${provider}`. Access restricted in Firestore rules
 *      exclusively to organization `owner` and `project_manager` (`allow list: if false`).
 *      Even with direct Firestore access, ciphertext cannot be decrypted without the server-only
 *      `SIYAJ_TOKEN_ENCRYPTION_KEY`.
 *   2) `integrationStatus/{provider}`: stores ONLY public non-secret connection metadata
 *      (accountName, workspaceName, scopes, lastSyncAt, lastError, linkedProjects) — NEVER tokens.
 *      Readable by any active organization member so RBAC viewers can inspect integration readiness
 *      without ever touching ciphertext or tokens.
 *   3) `integrationSyncLogs/{logId}` & `integrationMappings/default`: persists sync run audit logs
 *      and field mappings across Render Free restarts without needing any paid PostgreSQL database.
 */
export class FirestoreEncryptedTokenVault implements IntegrationTokenVault {
  public readonly isPersistent = true;
  public readonly backendName = 'firestore_encrypted' as const;

  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly keyProvider: () => Buffer | null;
  private readonly fetchImpl: typeof fetch;

  constructor(config: FirestoreTokenVaultConfig) {
    this.projectId = config.projectId;
    this.databaseId = config.databaseId || '(default)';
    this.keyProvider =
      config.keyProvider || (() => parseEncryptionKey(process.env.SIYAJ_TOKEN_ENCRYPTION_KEY));
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private get docRoot(): string {
    return `projects/${encodeURIComponent(this.projectId)}/databases/${encodeURIComponent(
      this.databaseId
    )}/documents`;
  }

  private get baseUrl(): string {
    return `https://firestore.googleapis.com/v1/${this.docRoot}`;
  }

  private getKeyOrThrow(): Buffer {
    const key = this.keyProvider();
    if (!key) {
      throw new Error('ENCRYPTION_KEY_MISSING_OR_INVALID');
    }
    return key;
  }

  private assertValidOrgAndProvider(organizationId: string, provider?: IntegrationProvider): void {
    if (!VALID_ID_REGEX.test(organizationId)) {
      throw new Error('INVALID_ORGANIZATION_ID');
    }
    if (provider !== undefined && provider !== 'trello' && provider !== 'asana') {
      throw new Error('INVALID_INTEGRATION_PROVIDER');
    }
  }

  private requireIdToken(auth?: VaultAuthContext): string {
    const token = (auth?.idToken || '').trim();
    if (!token) {
      throw new Error('VAULT_AUTH_TOKEN_REQUIRED');
    }
    return token;
  }

  private async getDoc(
    docPath: string,
    idToken: string
  ): Promise<FirestoreRestDoc | null> {
    const resp = await this.fetchImpl(`${this.baseUrl}/${docPath}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (resp.status === 404) return null;
    if (!resp.ok) {
      throw new Error(`FIRESTORE_VAULT_HTTP_${resp.status}`);
    }
    return (await resp.json()) as FirestoreRestDoc;
  }

  private async commitWrites(
    writes: Array<Record<string, unknown>>,
    idToken: string
  ): Promise<void> {
    const resp = await this.fetchImpl(`${this.baseUrl}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ writes }),
    });
    if (!resp.ok) {
      throw new Error(`FIRESTORE_VAULT_COMMIT_HTTP_${resp.status}`);
    }
  }

  private buildStatusFields(
    record: OAuthTokenRecord,
    actorUid: string
  ): Record<string, FirestoreRestValue> {
    return {
      provider: strField(record.provider),
      connected: boolField(true),
      accountName: strField(sanitizeOptionalString(record.accountName, 200)),
      workspaceName: strField(sanitizeOptionalString(record.workspaceName, 200)),
      scopesJson: strField(JSON.stringify(record.scopes || []).slice(0, 4000)),
      tokenExpiresAt: strField(sanitizeOptionalString(record.expiresAt, 80)),
      lastTestedAt: strField(sanitizeOptionalString(record.lastTestedAt, 80)),
      lastSyncAt: strField(sanitizeOptionalString(record.lastSyncAt, 80)),
      lastSyncStatus: strField(sanitizeOptionalString(record.lastSyncStatus, 40)),
      lastSyncSummaryJson: strField(
        record.lastSyncSummary ? JSON.stringify(record.lastSyncSummary).slice(0, 4000) : ''
      ),
      lastError: strField(sanitizeOptionalString(record.lastError, 500)),
      linkedProjectsJson: strField(
        record.linkedProjects && record.linkedProjects.length > 0
          ? JSON.stringify(record.linkedProjects.slice(0, 50)).slice(0, 20000)
          : '[]'
      ),
      twoWayApprovedByOwner: boolField(Boolean(record.twoWayApprovedByOwner)),
      updatedByUid: strField(sanitizeOptionalString(actorUid, 128) || 'system'),
    };
  }

  async saveConnection(record: OAuthTokenRecord, auth?: VaultAuthContext): Promise<void> {
    this.assertValidOrgAndProvider(record.organizationId, record.provider);
    const idToken = this.requireIdToken(auth);
    const key = this.getKeyOrThrow();
    const bundle = encryptTokenRecord(record, key);
    const actorUid = sanitizeOptionalString(auth?.actorUid, 128) || 'system';

    const secretDocName = `${this.docRoot}/organizations/${encodeURIComponent(
      record.organizationId
    )}/integrationSecrets/${record.provider}`;
    const statusDocName = `${this.docRoot}/organizations/${encodeURIComponent(
      record.organizationId
    )}/integrationStatus/${record.provider}`;

    const secretFields: Record<string, FirestoreRestValue> = {
      provider: strField(record.provider),
      alg: strField(bundle.alg),
      ivBase64: strField(bundle.ivBase64),
      tagBase64: strField(bundle.tagBase64),
      ciphertextBase64: strField(bundle.ciphertextBase64),
      keyFingerprint: strField(bundle.keyFingerprint),
      updatedByUid: strField(actorUid),
    };

    const statusFields = this.buildStatusFields(record, actorUid);

    await this.commitWrites(
      [
        {
          update: {
            name: secretDocName,
            fields: secretFields,
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
        {
          update: {
            name: statusDocName,
            fields: statusFields,
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
      idToken
    );
  }

  async getConnection(
    organizationId: string,
    provider: IntegrationProvider,
    auth?: VaultAuthContext
  ): Promise<OAuthTokenRecord | null> {
    this.assertValidOrgAndProvider(organizationId, provider);
    const idToken = this.requireIdToken(auth);
    const doc = await this.getDoc(
      `organizations/${encodeURIComponent(organizationId)}/integrationSecrets/${provider}`,
      idToken
    );
    if (!doc?.fields) return null;

    const bundle: EncryptedCipherBundle = {
      alg: getStr(doc.fields, 'alg') as 'aes-256-gcm',
      ivBase64: getStr(doc.fields, 'ivBase64'),
      tagBase64: getStr(doc.fields, 'tagBase64'),
      ciphertextBase64: getStr(doc.fields, 'ciphertextBase64'),
      keyFingerprint: getStr(doc.fields, 'keyFingerprint'),
    };
    if (!bundle.ivBase64 || !bundle.tagBase64 || !bundle.ciphertextBase64) {
      return null;
    }
    const key = this.getKeyOrThrow();
    return decryptTokenRecord(bundle, key, organizationId, provider);
  }

  async getPublicSummary(
    organizationId: string,
    provider: IntegrationProvider,
    auth?: VaultAuthContext
  ): Promise<PublicConnectionSummary> {
    this.assertValidOrgAndProvider(organizationId, provider);
    if (!auth?.idToken) {
      return {
        connected: false,
        scopes: [],
        twoWayApprovedByOwner: false,
      };
    }

    const doc = await this.getDoc(
      `organizations/${encodeURIComponent(organizationId)}/integrationStatus/${provider}`,
      auth.idToken
    );
    if (!doc?.fields || !getBool(doc.fields, 'connected')) {
      return {
        connected: false,
        scopes: [],
        twoWayApprovedByOwner: false,
      };
    }

    const lastSyncStatusRaw = getStr(doc.fields, 'lastSyncStatus');
    const lastSyncStatus =
      lastSyncStatusRaw === 'completed' ||
      lastSyncStatusRaw === 'partial' ||
      lastSyncStatusRaw === 'failed' ||
      lastSyncStatusRaw === 'preview'
        ? lastSyncStatusRaw
        : undefined;

    const linkedProjects = parseJsonSafe<ExternalProjectBinding[]>(
      getStr(doc.fields, 'linkedProjectsJson'),
      []
    );

    return {
      connected: true,
      accountName: getStr(doc.fields, 'accountName') || undefined,
      workspaceName: getStr(doc.fields, 'workspaceName') || undefined,
      scopes: parseJsonSafe<string[]>(getStr(doc.fields, 'scopesJson'), []),
      tokenExpiresAt: getStr(doc.fields, 'tokenExpiresAt') || undefined,
      lastTestedAt: getStr(doc.fields, 'lastTestedAt') || undefined,
      lastSyncAt: getStr(doc.fields, 'lastSyncAt') || undefined,
      lastSyncStatus,
      lastSyncSummary: parseJsonSafe<SyncRunSummaryCounts | undefined>(
        getStr(doc.fields, 'lastSyncSummaryJson'),
        undefined
      ),
      lastError: getStr(doc.fields, 'lastError') || undefined,
      linkedProjects: Array.isArray(linkedProjects) ? linkedProjects : [],
      twoWayApprovedByOwner: getBool(doc.fields, 'twoWayApprovedByOwner'),
    };
  }

  async deleteConnection(
    organizationId: string,
    provider: IntegrationProvider,
    auth?: VaultAuthContext
  ): Promise<boolean> {
    this.assertValidOrgAndProvider(organizationId, provider);
    const idToken = this.requireIdToken(auth);

    const existing = await this.getDoc(
      `organizations/${encodeURIComponent(organizationId)}/integrationSecrets/${provider}`,
      idToken
    );

    const secretDocName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationSecrets/${provider}`;
    const statusDocName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationStatus/${provider}`;

    await this.commitWrites(
      [{ delete: secretDocName }, { delete: statusDocName }],
      idToken
    );
    return Boolean(existing);
  }

  async updateMetadata(
    organizationId: string,
    provider: IntegrationProvider,
    patch: Partial<
      Pick<
        OAuthTokenRecord,
        | 'twoWayApprovedByOwner'
        | 'lastTestedAt'
        | 'lastSyncAt'
        | 'lastSyncStatus'
        | 'lastSyncSummary'
        | 'lastError'
        | 'linkedProjects'
        | 'workspaceId'
        | 'workspaceName'
      >
    >,
    auth?: VaultAuthContext
  ): Promise<void> {
    const existing = await this.getConnection(organizationId, provider, auth);
    if (!existing) {
      throw new Error('CONNECTION_NOT_FOUND');
    }
    await this.saveConnection(
      {
        ...existing,
        ...patch,
      },
      auth
    );
  }

  async appendSyncLog(
    organizationId: string,
    log: SyncRunLog,
    auth?: VaultAuthContext
  ): Promise<void> {
    this.assertValidOrgAndProvider(organizationId, log.provider);
    const idToken = this.requireIdToken(auth);
    const safeLogId = VALID_ID_REGEX.test(log.id) ? log.id : `sync_${Date.now()}`;
    const docName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationSyncLogs/${safeLogId}`;

    const fields: Record<string, FirestoreRestValue> = {
      id: strField(safeLogId),
      provider: strField(log.provider),
      mode: strField(log.mode),
      status: strField(log.status),
      startedAt: strField(sanitizeOptionalString(log.startedAt, 80)),
      finishedAt: strField(sanitizeOptionalString(log.finishedAt, 80)),
      payloadJson: strField(JSON.stringify(log).slice(0, 60000)),
      actorUid: strField(sanitizeOptionalString(auth?.actorUid || log.actorUid, 128) || 'system'),
    };

    await this.commitWrites(
      [
        {
          update: {
            name: docName,
            fields,
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
      idToken
    );
  }

  async listSyncLogs(organizationId: string, auth?: VaultAuthContext): Promise<SyncRunLog[]> {
    this.assertValidOrgAndProvider(organizationId);
    const idToken = this.requireIdToken(auth);

    const url = `${this.baseUrl}/organizations/${encodeURIComponent(organizationId)}:runQuery`;
    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'integrationSyncLogs' }],
          limit: MAX_SYNC_LOGS_FETCH,
        },
      }),
    });

    if (resp.status === 404) return [];
    if (!resp.ok) {
      throw new Error(`FIRESTORE_VAULT_LOGS_HTTP_${resp.status}`);
    }

    const rows = (await resp.json()) as FirestoreRunQueryRow[];
    if (!Array.isArray(rows)) return [];

    const logs: SyncRunLog[] = [];
    for (const row of rows) {
      const payloadRaw = getStr(row?.document?.fields, 'payloadJson');
      if (!payloadRaw) continue;
      const parsed = parseJsonSafe<SyncRunLog | null>(payloadRaw, null);
      if (parsed && parsed.id && parsed.provider) {
        logs.push(parsed);
      }
    }

    return logs
      .sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''))
      .slice(0, MAX_SYNC_LOGS_FETCH);
  }

  async getFieldMappings(
    organizationId: string,
    auth?: VaultAuthContext
  ): Promise<FieldMappingRule[] | null> {
    this.assertValidOrgAndProvider(organizationId);
    const idToken = this.requireIdToken(auth);
    const doc = await this.getDoc(
      `organizations/${encodeURIComponent(organizationId)}/integrationMappings/default`,
      idToken
    );
    if (!doc?.fields) return null;
    const raw = getStr(doc.fields, 'mappingsJson');
    if (!raw) return null;
    const parsed = parseJsonSafe<FieldMappingRule[] | null>(raw, null);
    return Array.isArray(parsed) ? parsed : null;
  }

  async saveFieldMappings(
    organizationId: string,
    mappings: FieldMappingRule[],
    auth?: VaultAuthContext
  ): Promise<void> {
    this.assertValidOrgAndProvider(organizationId);
    const idToken = this.requireIdToken(auth);
    const actorUid = sanitizeOptionalString(auth?.actorUid, 128) || 'system';
    const docName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationMappings/default`;

    await this.commitWrites(
      [
        {
          update: {
            name: docName,
            fields: {
              mappingsJson: strField(JSON.stringify(mappings).slice(0, 60000)),
              updatedByUid: strField(actorUid),
            },
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
      idToken
    );
  }
}

/**
 * Dedicated Firestore persistence adapter for non-secret organization integration data
 * (sync audit logs & field mappings). Operates independently of token encryption keys
 * so sync history and custom field mappings persist across server restarts in Firestore.
 */
export class FirestoreOrgIntegrationDataStore {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly docRoot: string;

  constructor(options: { projectId: string; databaseId: string; fetchImpl?: typeof fetch }) {
    this.projectId = options.projectId;
    this.databaseId = options.databaseId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/${encodeURIComponent(this.databaseId)}/documents`;
    this.docRoot = `projects/${this.projectId}/databases/${this.databaseId}/documents`;
  }

  private assertValidOrg(organizationId: string): void {
    if (!VALID_ID_REGEX.test(organizationId)) {
      throw new Error('INVALID_ORG_ID');
    }
  }

  private requireIdToken(auth?: VaultAuthContext): string {
    const token = auth?.idToken?.trim();
    if (!token) {
      throw new Error('FIRESTORE_AUTH_TOKEN_REQUIRED');
    }
    return token;
  }

  async appendSyncLog(
    organizationId: string,
    log: SyncRunLog,
    auth?: VaultAuthContext
  ): Promise<void> {
    this.assertValidOrg(organizationId);
    const idToken = this.requireIdToken(auth);
    const safeLogId = VALID_ID_REGEX.test(log.id) ? log.id : `sync_${Date.now()}`;
    const docName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationSyncLogs/${safeLogId}`;
    const enrichedLog: SyncRunLog = {
      ...log,
      id: safeLogId,
      syncRunId: log.syncRunId || safeLogId,
      organizationId,
    };

    const resp = await this.fetchImpl(`${this.baseUrl}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                id: strField(safeLogId),
                provider: strField(enrichedLog.provider),
                mode: strField(enrichedLog.mode),
                status: strField(enrichedLog.status),
                startedAt: strField(sanitizeOptionalString(enrichedLog.startedAt, 80)),
                finishedAt: strField(sanitizeOptionalString(enrichedLog.finishedAt, 80)),
                payloadJson: strField(JSON.stringify(enrichedLog).slice(0, 60000)),
                actorUid: strField(
                  sanitizeOptionalString(auth?.actorUid || enrichedLog.actorUid, 128) || 'system'
                ),
              },
            },
            updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
      }),
    });
    if (!resp.ok) {
      throw new Error(`FIRESTORE_SYNC_LOG_WRITE_HTTP_${resp.status}`);
    }
  }

  async listSyncLogs(organizationId: string, auth?: VaultAuthContext): Promise<SyncRunLog[]> {
    this.assertValidOrg(organizationId);
    const idToken = this.requireIdToken(auth);
    const url = `${this.baseUrl}/organizations/${encodeURIComponent(organizationId)}:runQuery`;
    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'integrationSyncLogs' }],
          limit: MAX_SYNC_LOGS_FETCH,
        },
      }),
    });
    if (resp.status === 404) return [];
    if (!resp.ok) {
      throw new Error(`FIRESTORE_SYNC_LOG_READ_HTTP_${resp.status}`);
    }
    const rows = (await resp.json()) as FirestoreRunQueryRow[];
    if (!Array.isArray(rows)) return [];
    const logs: SyncRunLog[] = [];
    for (const row of rows) {
      const payloadRaw = getStr(row?.document?.fields, 'payloadJson');
      if (!payloadRaw) continue;
      const parsed = parseJsonSafe<SyncRunLog | null>(payloadRaw, null);
      if (parsed && parsed.id && parsed.provider) {
        logs.push({
          ...parsed,
          organizationId: parsed.organizationId || organizationId,
          syncRunId: parsed.syncRunId || parsed.id,
        });
      }
    }
    return logs
      .sort((a, b) => Date.parse(b.startedAt || '') - Date.parse(a.startedAt || ''))
      .slice(0, MAX_SYNC_LOGS_FETCH);
  }

  async getFieldMappings(
    organizationId: string,
    auth?: VaultAuthContext
  ): Promise<FieldMappingRule[] | null> {
    this.assertValidOrg(organizationId);
    const idToken = this.requireIdToken(auth);
    const resp = await this.fetchImpl(
      `${this.baseUrl}/organizations/${encodeURIComponent(organizationId)}/integrationMappings/default`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${idToken}` },
      }
    );
    if (resp.status === 404) return null;
    if (!resp.ok) {
      throw new Error(`FIRESTORE_MAPPINGS_READ_HTTP_${resp.status}`);
    }
    const doc = (await resp.json()) as FirestoreRestDoc;
    const raw = getStr(doc?.fields, 'mappingsJson');
    if (!raw) return null;
    const parsed = parseJsonSafe<FieldMappingRule[] | null>(raw, null);
    return Array.isArray(parsed) ? parsed : null;
  }

  async saveFieldMappings(
    organizationId: string,
    mappings: FieldMappingRule[],
    auth?: VaultAuthContext
  ): Promise<void> {
    this.assertValidOrg(organizationId);
    const idToken = this.requireIdToken(auth);
    const actorUid = sanitizeOptionalString(auth?.actorUid, 128) || 'system';
    const docName = `${this.docRoot}/organizations/${encodeURIComponent(
      organizationId
    )}/integrationMappings/default`;

    const resp = await this.fetchImpl(`${this.baseUrl}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                mappingsJson: strField(JSON.stringify(mappings).slice(0, 60000)),
                updatedByUid: strField(actorUid),
              },
            },
            updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          },
        ],
      }),
    });
    if (!resp.ok) {
      throw new Error(`FIRESTORE_MAPPINGS_WRITE_HTTP_${resp.status}`);
    }
  }
}

