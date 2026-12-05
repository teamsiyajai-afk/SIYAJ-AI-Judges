import type {
  AdvisoryAssistantResponse,
  BudgetRecoveryPlan,
  CrisisAssessment,
  CrisisShockAiAdvisorReport,
  CrisisShockInputs,
  JustificationLetterValidationResult,
  Language,
  Project,
  PrototypeLabInput,
  PrototypeLabReport,
  RecoveryScenario,
} from '../types';

export interface AiHealthStatus {
  ok: boolean;
  aiConfigured: boolean;
  timestamp?: string;
}

export interface AnalyzeRecoveryResult {
  source: 'gemini_ai';
  modelName: string;
  generatedAt: string;
  scenarios: RecoveryScenario[];
}

export interface AdminAiDiagnosticsResponse {
  ok: boolean;
  aiConfigured: boolean;
  preferredModels: string[];
  activeCandidateOrder: string[];
  listedGeminiModelsCount: number;
  listedGeminiModels: string[];
  listError: string | null;
  liveGenerateContentProbe?: Array<{
    model: string;
    supported: boolean;
    status: number;
    latencyMs: number;
    detail?: string;
  }>;
  recentExecutions: Array<{
    timestamp: string;
    endpoint: string;
    modelName: string;
    status: 'success' | 'error';
    httpStatus: number;
    durationMs: number;
    errorCode?: string;
  }>;
  timestamp: string;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

function buildApiUrl(path: string): string {
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

export async function fetchServerHealth(): Promise<AiHealthStatus> {
  try {
    const res = await fetch(buildApiUrl('/api/health'));
    if (!res.ok) {
      return { ok: false, aiConfigured: false };
    }
    return (await res.json()) as AiHealthStatus;
  } catch {
    return { ok: false, aiConfigured: false };
  }
}

export async function analyzeCrisisWithGemini(
  project: Project,
  crisis: CrisisAssessment,
  language: Language,
  authContext: { idToken: string; organizationId: string }
): Promise<AnalyzeRecoveryResult> {
  if (!authContext.idToken || !authContext.organizationId) {
    throw new Error('Authenticated organization session is required for live Gemini AI.');
  }

  const res = await fetch(buildApiUrl('/api/recovery/analyze'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authContext.idToken}`,
    },
    body: JSON.stringify({
      organizationId: authContext.organizationId,
      project,
      crisis,
      language,
    }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error
        : `Server returned status ${res.status}`;
    const err = new Error(msg) as Error & { code?: string; status?: number };
    err.code = payload?.code || 'AI_REQUEST_FAILED';
    err.status = res.status;
    throw err;
  }

  if (
    payload?.source !== 'gemini_ai' ||
    !Array.isArray(payload?.scenarios) ||
    payload.scenarios.length === 0
  ) {
    throw new Error('Server returned an unexpected recovery response structure.');
  }

  return payload as AnalyzeRecoveryResult;
}

export async function polishLetterWithGemini(params: {
  idToken: string;
  organizationId: string;
  projectId: string;
  crisisId?: string;
  language: Language;
  recipient: string;
  organizationName: string;
  directorName: string;
  directorTitle: string;
  projectSummary: string;
  crisisSummary: string;
  scenarioSummary: string;
  budgetSummary: string;
  minWords?: number;
  maxWords?: number;
  donorProfileName?: string;
  donorAdminCapPct?: number | null;
  donorTemplateNote?: string;
  allowedSourceNumbers?: string[];
}): Promise<{
  letterText: string;
  modelName: string;
  validation?: JustificationLetterValidationResult;
}> {
  if (!params.idToken || !params.organizationId) {
    throw new Error('Authenticated organization session is required for live Gemini AI.');
  }

  const { idToken, ...body } = params;
  const res = await fetch(buildApiUrl('/api/reports/polish-letter'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Server returned status ${res.status}`);
  }
  if (typeof payload?.letterText !== 'string' || !payload.letterText.trim()) {
    throw new Error('Server returned an empty refined letter.');
  }
  return payload as {
    letterText: string;
    modelName: string;
    validation?: JustificationLetterValidationResult;
  };
}

export interface AdminPlatformTelemetryResponse {
  ok: boolean;
  aiConfigured: boolean;
  subscriptionMode: string;
  vaultPersistent: boolean;
  uploadedDocumentsCount: number;
  storedAnalysesCount: number;
  recentAiExecutionsCount: number;
  successfulAiCalls: number;
  failedAiCalls: number;
  uptimeSeconds: number;
  timestamp: string;
}

export async function fetchAdminAiDiagnostics(
  idToken: string,
  verifyLive = false
): Promise<AdminAiDiagnosticsResponse> {
  const res = await fetch(
    buildApiUrl(`/api/admin/ai-diagnostics${verifyLive ? '?verify=1&refresh=1' : ''}`),
    {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Diagnostics failed with status ${res.status}`);
  }
  return payload as AdminAiDiagnosticsResponse;
}

export async function fetchAdminPlatformTelemetry(
  idToken: string
): Promise<AdminPlatformTelemetryResponse> {
  const res = await fetch(buildApiUrl('/api/admin/platform-telemetry'), {
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Telemetry failed with status ${res.status}`);
  }
  return payload as AdminPlatformTelemetryResponse;
}

export async function askAdvisoryAssistant(params: {
  idToken: string;
  organizationId: string;
  projectId: string;
  crisisId?: string;
  language: Language;
  question: string;
  shockSummary?: {
    inflationPct: number;
    delayDays: number;
    revisedTotal: number;
    availableCeiling: number;
    uncoveredDeficit: number;
    balanceStatus: string;
  };
}): Promise<AdvisoryAssistantResponse> {
  if (!params.idToken || !params.organizationId) {
    throw new Error(
      params.language === 'ar'
        ? 'يتطلب المساعد الاستشاري جلسة مؤسسة موثّقة.'
        : 'Authenticated organization session is required for the AI advisory assistant.'
    );
  }

  const { idToken, ...body } = params;
  const res = await fetch(buildApiUrl('/api/assistant/advise'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (params.language === 'ar' && typeof payload?.errorAr === 'string' && payload.errorAr.trim()
        ? payload.errorAr
        : typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error
        : `Server returned status ${res.status}`);
    const err = new Error(msg) as Error & { code?: string; status?: number };
    err.code = payload?.code || 'AI_ASSISTANT_FAILED';
    err.status = res.status;
    throw err;
  }

  return payload as AdvisoryAssistantResponse;
}

export async function runPrototypeLabAnalysis(params: {
  idToken: string;
  organizationId: string;
  inputs: PrototypeLabInput;
  docId?: string;
  language: Language;
}): Promise<PrototypeLabReport> {
  if (!params.idToken || !params.organizationId) {
    throw new Error(
      params.language === 'ar'
        ? 'يتطلب تشغيل التحليل الذكي جلسة مؤسسة موثّقة.'
        : 'Authenticated organization session is required for live Prototype Lab AI analysis.'
    );
  }

  const res = await fetch(buildApiUrl('/api/prototype-lab/analyze'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      organizationId: params.organizationId,
      inputs: params.inputs,
      docId: params.docId,
      language: params.language,
    }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      params.language === 'ar' && typeof payload?.errorAr === 'string' && payload.errorAr.trim()
        ? payload.errorAr
        : typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error
        : `Server returned status ${res.status}`;
    const err = new Error(msg) as Error & { code?: string; status?: number };
    err.code = payload?.code || 'PROTOTYPE_ANALYSIS_FAILED';
    err.status = res.status;
    throw err;
  }

  if (!payload?.report || payload.report.source !== 'gemini_ai') {
    throw new Error(
      params.language === 'ar'
        ? 'استجابة الخادم لتقرير المختبر غير مكتملة.'
        : 'Server returned an invalid Prototype Lab report structure.'
    );
  }

  return payload.report as PrototypeLabReport;
}

export async function runCrisisShockAiAdvisor(params: {
  idToken: string;
  organizationId: string;
  project: Project;
  budgetPlan?: BudgetRecoveryPlan | null;
  crisis?: CrisisAssessment | null;
  inputs: CrisisShockInputs;
  language: Language;
}): Promise<CrisisShockAiAdvisorReport> {
  if (!params.idToken || !params.organizationId) {
    throw new Error(
      params.language === 'ar'
        ? 'يتطلب تشغيل مستشار الذكاء الاصطناعي الحي تسجيل الدخول بحساب مؤسسة موثّق. جميع حسابات المحاكاة والسيناريوهات والتقرير تعمل بالكامل في الوضع التجريبي.'
        : 'Live Gemini AI Advisor requires an authenticated Organization account. All deterministic shock calculations, 3 scenarios, charts, and Markdown reports work fully in Demo Mode.'
    );
  }

  const res = await fetch(buildApiUrl('/api/shock-simulator/analyze'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      organizationId: params.organizationId,
      project: params.project,
      budgetPlan: params.budgetPlan || null,
      crisis: params.crisis || null,
      inputs: params.inputs,
      language: params.language,
    }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      params.language === 'ar' && typeof payload?.errorAr === 'string' && payload.errorAr.trim()
        ? payload.errorAr
        : typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error
        : `Server returned status ${res.status}`;
    const err = new Error(msg) as Error & { code?: string; status?: number };
    err.code = payload?.code || 'SHOCK_AI_ADVISOR_FAILED';
    err.status = res.status;
    throw err;
  }

  if (!payload?.report || payload.report.source !== 'gemini_ai') {
    throw new Error(
      params.language === 'ar'
        ? 'استجابة الخادم لمستشار الأزمات غير مكتملة.'
        : 'Server returned an invalid Crisis Shock AI Advisor report.'
    );
  }

  return payload.report as CrisisShockAiAdvisorReport;
}

