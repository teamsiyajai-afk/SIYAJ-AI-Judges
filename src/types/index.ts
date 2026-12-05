export type Language = 'en' | 'ar';

export type NavSection =
  | 'dashboard'
  | 'projects'
  | 'crisis'
  | 'recovery'
  | 'budget'
  | 'reports'
  | 'integrations'
  | 'team'
  | 'billing'
  | 'super_admin'
  | 'prototype_lab'
  | 'shock_simulator'
  | 'settings'
  | 'profile';

export type AppRoutePath =
  | '/'
  | '/login'
  | '/register'
  | '/forgot-password'
  | '/profile'
  | '/workspace';

export type ExpensePriorityClass = 'critical' | 'flexible' | 'admin';

export type BudgetBalanceStatus = 'balanced' | 'surplus' | 'deficit';

export interface AdminCapComplianceSummary {
  capConfigured: boolean;
  maxAdminBudgetSharePct: number | null;
  adminAmountBefore: number;
  adminShareBeforePct: number;
  adminAmountAfter: number;
  adminShareAfterPct: number;
  exceededBefore: boolean;
  exceededAfter: boolean;
  capEnforced: boolean;
  excessAdminTrimmed: number;
  remainingBreachAmount: number;
}

export interface ShockParameters {
  inflationPct: number;
  delayDays: number;
  adminReductionCapPct: number;
  /** Independent ceiling on administrative share of total budget (%), distinct from reduction cap. */
  maxAdminBudgetSharePct?: number;
  availableCeilingOverride?: number;
}

export interface EngineCategoryComparison {
  id: string;
  key: string;
  label: string;
  priorityClass: ExpensePriorityClass;
  originalAmount: number;
  shockedAmount: number;
  revisedAmount: number;
  inflationIncrease: number;
  delayPenalty: number;
  reductionApplied: number;
  varianceFromOriginal: number;
  rationale: string;
}

export interface PivotScenarioMetrics {
  type: ScenarioType;
  codeNameEn: string;
  codeNameAr: string;
  titleEn: string;
  titleAr: string;
  summaryEn: string;
  summaryAr: string;
  projectedCost: number;
  achievedSavings: number;
  netBalance: number;
  balanceStatus: BudgetBalanceStatus;
  beneficiaryImpactPct: number;
  adjustedDurationDays: number;
  delayMitigatedDays: number;
  recommendedCeilingRatio: number;
  categoryWeightsPct: Record<string, number>;
  tradeOffEn: string;
  tradeOffAr: string;
}

export interface ShockEngineOutput {
  originalTotal: number;
  availableCeiling: number;
  inflationImpactTotal: number;
  delayPenaltyTotal: number;
  shockedTotal: number;
  totalReductionsApplied: number;
  revisedTotal: number;
  uncoveredDeficit: number;
  surplusAmount: number;
  balanceStatus: BudgetBalanceStatus;
  categories: EngineCategoryComparison[];
  scenarios: PivotScenarioMetrics[];
  adminCapCompliance?: AdminCapComplianceSummary;
}

export type WorkspaceMode = 'demo' | 'organization';

export type OrgRole =
  | 'owner'
  | 'project_manager'
  | 'financial_analyst'
  | 'reviewer'
  | 'viewer';

export type PermissionKey =
  | 'manage_projects'
  | 'delete_projects'
  | 'analyze_crises'
  | 'run_ai'
  | 'manage_budgets'
  | 'export_reports'
  | 'manage_members'
  | 'manage_billing';

export type PlanId = 'starter_free' | 'growth_ngo' | 'enterprise_relief';

export type SubscriptionStatus = 'trial' | 'active' | 'pending_review' | 'suspended';

export type PaymentMethodCode =
  | 'kuraimi_bank'
  | 'cac_bank'
  | 'tadhamon_bank'
  | 'jawali_wallet'
  | 'wire_transfer'
  | 'cash_office';

export type ProjectSector =
  | 'infrastructure'
  | 'health'
  | 'education'
  | 'humanitarian'
  | 'energy_water'
  | 'agriculture'
  | 'digital'
  | 'industrial'
  | 'other';

export type ProjectStatus =
  | 'active'
  | 'at_risk'
  | 'critical'
  | 'recovering'
  | 'completed';

export type CurrencyCode = 'USD' | 'EUR' | 'JOD' | 'SAR' | 'AED' | 'EGP' | 'LBP' | 'TRY' | 'YER';

export interface ProjectActivity {
  id: string;
  title: string;
  allocatedBudget: number;
  progress: number;
  status: 'pending' | 'in_progress' | 'delayed' | 'completed';
  description?: string;
  assignee?: string;
  priority?: 'critical' | 'high' | 'medium' | 'low';
  priorityClass?: ExpensePriorityClass;
  startDate?: string;
  dueDate?: string;
  durationDays?: number;
  section?: string;
  currency?: CurrencyCode;
  inflationPct?: number;
  fundingStatus?: 'funded' | 'at_risk' | 'unfunded' | 'deferred';
  externalSource?: IntegrationProvider;
  externalId?: string;
  externalUrl?: string;
  externalUpdatedAt?: string;
  updatedAt?: string;
}

export interface Project {
  id: string;
  organizationId?: string;
  createdByUid?: string;
  name: string;
  nameAr?: string;
  nameEn?: string;
  isDemo?: boolean;
  sector: ProjectSector;
  originalBudget: number;
  targetBeneficiaries?: number;
  currency: CurrencyCode;
  startDate: string;
  endDate: string;
  progress: number;
  status: ProjectStatus;
  description: string;
  activities: ProjectActivity[];
  donorProfileId?: string;
  maxAdminBudgetSharePct?: number;
  updatedAt: string;
}

export type CrisisType =
  | 'currency_fluctuation'
  | 'material_cost_increase'
  | 'funding_delay'
  | 'supply_chain_disruption'
  | 'project_delay'
  | 'other';

export type SeverityLevel = 'low' | 'medium' | 'high' | 'critical';

export interface CrisisAssessment {
  id: string;
  organizationId?: string;
  createdByUid?: string;
  projectId: string;
  title: string;
  titleAr?: string;
  titleEn?: string;
  crisisType: CrisisType;
  description: string;
  descriptionAr?: string;
  descriptionEn?: string;
  costImpact: number;
  scheduleDelayDays: number;
  affectedActivityIds: string[];
  severity: SeverityLevel;
  crisisDate: string;
  createdAt: string;
  status: 'open' | 'analyzing' | 'plan_adopted';
  isDemo?: boolean;
  categoryBadge?: string;
  operationalData?: {
    productionLineStoppageDays?: number;
    inputPriceHikePct?: number;
    overdueReceivables?: number;
    collectionDelayDays?: number;
    productivityDropPct?: number;
    unplannedOperationalCost?: number;
    delayedOrdersCount?: number;
    currentProgressPct?: number;
    totalBudget?: number;
    recordedRevenues?: number;
    recordedExpenses?: number;
  };
}

export type ScenarioType = 'conservative' | 'balanced' | 'emergency';

export interface RecoveryActionItem {
  action: string;
  owner: string;
  timeframe: string;
  priority: 'high' | 'medium' | 'low';
  category?: string;
  status?: 'pending' | 'in_progress' | 'scheduled';
}

export interface ScenarioBudgetAdjustment {
  categoryKey: string;
  categoryLabel: string;
  recommendedSharePct: number;
  rationale: string;
}

export interface RecoveryScenario {
  type: ScenarioType;
  title: string;
  summary: string;
  assumptions: string[];
  risks: string[];
  tradeOffs: string[];
  recommendedActions: RecoveryActionItem[];
  timelineExtensionDays: number;
  recommendedAvailableCeilingRatio: number;
  budgetAdjustments: ScenarioBudgetAdjustment[];
}

export interface RecoveryPlan {
  id: string;
  organizationId?: string;
  createdByUid?: string;
  crisisId: string;
  projectId: string;
  generatedAt: string;
  language: Language;
  source: 'gemini_ai' | 'demo_simulation';
  modelName?: string;
  selectedScenarioType: ScenarioType;
  scenarios: RecoveryScenario[];
  isDemo?: boolean;
  categoryBadge?: string;
  executiveSummary?: string;
  threatLevel?: 'low' | 'medium' | 'high' | 'critical';
  rootCauses?: string[];
  riskMatrix?: Array<{
    risk: string;
    severity: 'low' | 'medium' | 'high' | 'critical';
    likelihood: 'low' | 'medium' | 'high';
    impact: string;
    mitigation: string;
  }>;
  earlyWarningIndicators?: Array<{
    indicator: string;
    frequency: string;
    threshold: string;
    owner: string;
  }>;
  financialExpectations?: {
    recordedRevenues: number;
    recordedExpenses: number;
    baselineApprovedBudget: number;
    unplannedCosts: number;
    delayedReceivables: number;
    projectedLiquidityGap: number;
    estimatedCostAfterRescue: number;
    estimatedSavings: number;
  };
  continuityRecommendation?: {
    decision: 'viable_with_rescue' | 'high_risk_conditional' | 'pivot_required';
    summaryAr: string;
    summaryEn: string;
  };
  disclosures?: {
    recordedFacts: string[];
    estimatesAndScenarios: string[];
    missingDataAndAssumptions: string[];
  };
}

export interface BudgetCategoryItem {
  id: string;
  key: string;
  label: string;
  originalAmount: number;
  revisedAmount: number;
  notes: string;
  priorityClass?: ExpensePriorityClass;
  linkedActivityIds?: string[];
}

export interface BudgetRecoveryPlan {
  id: string;
  organizationId?: string;
  updatedByUid?: string;
  projectId: string;
  crisisId?: string;
  recoveryPlanId?: string;
  currency: CurrencyCode;
  availableBudget: number;
  categories: BudgetCategoryItem[];
  assumptions: string[];
  shockParams?: ShockParameters;
  updatedAt: string;
}

export interface ActivityLogItem {
  id: string;
  timestamp: string;
  type: 'project' | 'crisis' | 'recovery' | 'budget' | 'report' | 'member' | 'billing' | 'integration';
  actorEmail?: string;
  titleEn: string;
  titleAr: string;
  detailEn: string;
  detailAr: string;
}

export interface WorkspaceSettings {
  organizationName: string;
  directorName: string;
  directorTitle: string;
  defaultCurrency: CurrencyCode;
  language: Language;
  fiscalYear: string;
}

export interface WorkspaceState {
  projects: Project[];
  crises: CrisisAssessment[];
  recoveryPlans: RecoveryPlan[];
  budgetPlans: BudgetRecoveryPlan[];
  activityLog: ActivityLogItem[];
  settings: WorkspaceSettings;
}

export type PlatformAdminRole = 'super_admin' | 'team_admin';

export type AdminPermissionKey =
  | 'view_stats'
  | 'manage_users'
  | 'manage_orgs'
  | 'manage_testers'
  | 'manage_packages'
  | 'manage_settings'
  | 'view_audit_logs';

export type CanonicalPlatformRole =
  | 'SUPER_ADMIN'
  | 'TEAM_ADMIN'
  | 'ORGANIZATION_OWNER'
  | 'PROJECT_MANAGER'
  | 'FINANCIAL_ANALYST'
  | 'REVIEWER'
  | 'VIEWER'
  | 'TESTER';

export interface PlatformAdminRecord {
  uid: string;
  role: PlatformAdminRole;
  active: boolean;
  email?: string;
  displayName?: string;
  adminPermissions: AdminPermissionKey[];
  grantedByUid?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PlatformInvitation {
  id: string;
  slotType: 'tester_slot' | 'team_admin';
  testerSlotNumber?: number;
  invitedEmail: string;
  label?: string;
  notes?: string;
  adminPermissions?: AdminPermissionKey[];
  status: 'pending' | 'accepted' | 'revoked';
  invitedByUid: string;
  invitedByEmail?: string;
  acceptedByUid?: string;
  expiresAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PlatformAuditLog {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorRole: PlatformAdminRole;
  actionType:
    | 'user_status'
    | 'org_update'
    | 'team_admin_grant'
    | 'team_admin_revoke'
    | 'tester_invite'
    | 'tester_revoke'
    | 'settings_update'
    | 'package_update';
  targetId?: string;
  targetEmail?: string;
  summaryEn: string;
  summaryAr: string;
  createdAt: string;
}

export interface PlatformTestimonial {
  id: string;
  authorName: string;
  authorTitle: string;
  organizationLabel: string;
  quoteAr: string;
  quoteEn: string;
  verifiedAt: string;
}

export interface PlatformSettingsConfig {
  contactEmail: string;
  pricingMode: 'free_pilot' | 'custom_tiers';
  registrationEnabled: boolean;
  maintenanceNoticeAr?: string;
  maintenanceNoticeEn?: string;
  verifiedTestimonials: PlatformTestimonial[];
  updatedByUid?: string;
  updatedAt?: string;
}

export type UserAccountStatus = 'active' | 'suspended' | 'deleted';

export interface UserProfile {
  uid: string;
  email: string;
  username?: string;
  accountType?: 'standard' | 'username_tester';
  platformRole?: 'USER' | 'TESTER';
  displayName: string;
  activeOrgId?: string;
  organizationHint?: string;
  accountStatus?: UserAccountStatus;
  acceptedTermsAt?: string;
  lastActiveAt?: string;
  preferredLanguage: Language;
  preferredTheme?: ThemeMode;
  phoneNumber?: string;
  jobTitle?: string;
  bio?: string;
  photoDataUrl?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserMembershipIndex {
  organizationId: string;
  organizationName: string;
  role: OrgRole;
  status: 'active' | 'suspended';
}

export interface Organization {
  id: string;
  name: string;
  sector?: string;
  country?: string;
  defaultCurrency: CurrencyCode;
  fiscalYear: string;
  directorName: string;
  directorTitle: string;
  ownerUid: string;
  planId: PlanId;
  subscriptionStatus: SubscriptionStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrganizationMember {
  uid: string;
  organizationId: string;
  email: string;
  displayName: string;
  role: OrgRole;
  permissions: PermissionKey[];
  status: 'active' | 'suspended';
  invitedByUid: string;
  invitationId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrganizationInvitation {
  id: string;
  organizationId: string;
  organizationName: string;
  invitedEmail: string;
  role: Exclude<OrgRole, 'owner'>;
  permissions: PermissionKey[];
  status: 'pending' | 'accepted' | 'revoked';
  invitedByUid: string;
  acceptedByUid?: string;
  expiresAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SubscriptionPlan {
  id: PlanId;
  nameEn: string;
  nameAr: string;
  monthlyPriceUsd: number;
  maxProjects: number;
  maxMembers: number;
  aiAnalysisEnabled: boolean;
  active: boolean;
}

export interface PaymentSubmission {
  id: string;
  organizationId: string;
  organizationName: string;
  submittedByUid: string;
  submittedByEmail: string;
  planId: PlanId;
  amountUsd: number;
  paymentMethod: PaymentMethodCode;
  referenceNumber: string;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedByUid?: string;
  reviewNotes?: string;
  createdAt?: string;
  updatedAt?: string;
}

// ============================================================================
// External Integrations (Trello / Asana), Field Mapping, Sync & Conflicts
// ============================================================================

export type IntegrationProvider = 'trello' | 'asana';

export type SyncMode = 'import' | 'export' | 'two_way';

export interface ExternalProjectOption {
  id: string;
  name: string;
  provider: IntegrationProvider;
  workspaceName?: string;
  url?: string;
}

export type SiyajTaskFieldKey =
  | 'task_name'
  | 'description'
  | 'status'
  | 'assignee'
  | 'priority'
  | 'priority_class'
  | 'start_date'
  | 'due_date'
  | 'section'
  | 'project'
  | 'external_id'
  | 'task_url'
  | 'budget_cost'
  | 'currency'
  | 'duration_days'
  | 'inflation_pct'
  | 'funding_status';

export interface FieldMappingRule {
  siyajField: SiyajTaskFieldKey;
  labelEn: string;
  labelAr: string;
  trelloField: string;
  asanaField: string;
  usesCustomField: boolean;
  enabled: boolean;
  preserveNonEmptyExternal: boolean;
}

export interface SyncRunSummaryCounts {
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
}

export interface ExternalProjectBinding {
  siyajProjectId: string;
  siyajProjectName?: string;
  externalProjectId: string;
  externalProjectName?: string;
  workspaceName?: string;
  url?: string;
  lastSyncedAt: string;
  importedTasksCount: number;
}

export interface IntegrationProviderStatus {
  provider: IntegrationProvider;
  connectionState?: 'connected' | 'disconnected' | 'error';
  envConfigured: boolean;
  missingEnvKeys: string[];
  encryptionKeyConfigured: boolean;
  persistentVaultReady: boolean;
  webhookEndpointReady: boolean;
  callbackUrls: {
    development: string;
    shared: string;
    active?: string;
  };
  connected: boolean;
  accountName?: string;
  workspaceName?: string;
  scopes: string[];
  tokenExpiresAt?: string;
  lastTestedAt?: string;
  lastSyncAt?: string;
  lastSyncStatus?: SyncRunLog['status'];
  lastSyncSummary?: SyncRunSummaryCounts;
  lastError?: string;
  linkedProjectsCount?: number;
  importedTasksCount?: number;
  linkedProjects?: ExternalProjectBinding[];
  twoWayApprovedByOwner: boolean;
}

export interface IntegrationsReadinessResponse {
  organizationId: string;
  integrationMode: 'import_only';
  activePublicBaseUrl?: string;
  vaultPersistent: boolean;
  vaultBackend?: 'firestore_encrypted' | 'postgresql' | 'memory_ephemeral';
  vaultWarningEn?: string;
  vaultWarningAr?: string;
  publicServerPersistent: boolean;
  providers: Record<IntegrationProvider, IntegrationProviderStatus>;
}

export interface SyncConflictItem {
  conflictId: string;
  siyajActivityId: string;
  externalId: string;
  taskTitle: string;
  field: string;
  siyajValue: string;
  externalValue: string;
  siyajUpdatedAt: string;
  externalUpdatedAt: string;
  recommendedResolution: 'keep_siyaj' | 'keep_external';
  selectedResolution?: 'keep_siyaj' | 'keep_external' | 'skip';
}

export interface SyncPreviewItem {
  action: 'import' | 'export' | 'update_siyaj' | 'update_external' | 'conflict' | 'skip';
  siyajActivityId?: string;
  externalId?: string;
  title: string;
  reason: string;
}

export interface SyncRunErrorItem {
  itemKey: string;
  code: string;
  messageEn: string;
  messageAr: string;
}

export interface SyncRunLog {
  id: string;
  syncRunId?: string;
  organizationId?: string;
  provider: IntegrationProvider;
  projectId: string;
  externalProjectId?: string;
  mode: SyncMode;
  status: 'preview' | 'completed' | 'partial' | 'failed';
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  exportedCount: number;
  conflictCount: number;
  failedCount: number;
  startedAt: string;
  finishedAt: string;
  actorUid: string;
  errors: SyncRunErrorItem[];
  conflicts?: Array<{
    taskTitle: string;
    field: string;
    externalId: string;
  }>;
}

export type ThemeMode = 'dark' | 'light';

export type ProjectDocumentCategory =
  | 'contract'
  | 'budget_sheet'
  | 'donor_brief'
  | 'crisis_evidence'
  | 'other';

export interface ProjectDocumentMeta {
  id: string;
  organizationId: string;
  projectId?: string;
  originalName: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  uploadedByUid: string;
  uploadedByEmail: string;
  category: ProjectDocumentCategory;
  notes?: string;
  uploadedAt: string;
  source?: 'server' | 'demo_local';
}

export interface AdvisoryAssistantResponse {
  source: 'gemini_ai';
  readOnly: true;
  requiresHumanConfirmation: true;
  modelName: string;
  generatedAt: string;
  answer: string;
  explanations: string[];
  recommendations: string[];
  missingDataWarnings: string[];
}

export interface PortfolioCurrencySummary {
  currency: CurrencyCode;
  projectCount: number;
  originalBudgetSum: number;
  projectsWithBudgetCount: number;
  availableBudgetSum: number;
  revisedPlannedSum: number;
  crisisCostImpactSum: number;
}

export interface PortfolioProjectDiagnostic {
  projectId: string;
  currency: CurrencyCode;
  hasBudgetPlan: boolean;
  hasCrisis: boolean;
  hasAdoptedScenario: boolean;
  activityBudgetSum: number;
  activityVariance: number;
  hasActivityAllocationMismatch: boolean;
  budgetBaselineMismatch: boolean;
  budgetOutdatedAgainstProject: boolean;
  uncoveredDeficit: number;
  latestTimestamp: string;
}

export interface PortfolioDiagnostics {
  currencies: PortfolioCurrencySummary[];
  isMixedCurrency: boolean;
  primaryCurrency: CurrencyCode;
  projectsWithoutBudgetCount: number;
  staleBudgetProjectCount: number;
  activityMismatchProjectCount: number;
  unaddressedCrisisCount: number;
  latestUpdatedAt: string | null;
  byProjectId: Record<string, PortfolioProjectDiagnostic>;
}

// ============================================================================
// Document Intelligence: Multi-Format Parsing, Extraction, Conflicts & Approval
// ============================================================================

export type DocumentProcessingStatus =
  | 'uploading'
  | 'uploaded'
  | 'extracting'
  | 'analyzing'
  | 'completed'
  | 'failed';

export type ExtractedCandidateKind =
  | 'budget_total'
  | 'available_ceiling'
  | 'spent_amount'
  | 'budget_line_item'
  | 'activity'
  | 'cashflow_item'
  | 'crisis_cost_impact'
  | 'schedule_delay_days'
  | 'inflation_rate';

export interface DocumentProvenance {
  docId: string;
  fileName: string;
  location: string; // e.g. "Sheet: Budget!B12", "Page 2, Line 14", "Table 1, Row 3"
  evidenceSnippet: string;
}

export interface ExtractedDocumentCandidate {
  candidateId: string;
  kind: ExtractedCandidateKind;
  label: string;
  numericValue: number;
  unitOrCurrency: string; // e.g. 'USD', 'YER', 'DAYS', 'PCT'
  priorityClass?: ExpensePriorityClass;
  confidence: 'high' | 'medium' | 'low';
  provenance: DocumentProvenance;
  uncertain: boolean;
  notes?: string;
}

export interface ExtractedTablePreview {
  title: string;
  location: string;
  headers: string[];
  rows: string[][];
  totalRowCount: number;
}

export interface DocumentFinancialIndicators {
  detectedCurrency: CurrencyCode | null;
  estimatedOriginalBudget?: number;
  estimatedAvailableCeiling?: number;
  estimatedSpentAmount?: number;
  estimatedCostImpact?: number;
  estimatedDelayDays?: number;
  estimatedInflationPct?: number;
  extractedLineItemsCount: number;
  extractedActivitiesCount: number;
}

export interface DocumentAnalysisResult {
  docId: string;
  organizationId: string;
  projectId?: string;
  fileName: string;
  extension: string;
  parserUsed: 'exceljs' | 'csv_rfc4180' | 'pdfjs' | 'mammoth_docx' | 'plain_text' | 'gemini_vision_ocr' | 'browser_local_parser';
  analyzedAt: string;
  languageHint: Language | 'mixed';
  pageOrSheetCount: number;
  extractedCharCount: number;
  executiveSummaryEn: string;
  executiveSummaryAr: string;
  rawTextExcerpt: string;
  tables: ExtractedTablePreview[];
  indicators: DocumentFinancialIndicators;
  candidates: ExtractedDocumentCandidate[];
  risksEn: string[];
  risksAr: string[];
  weaknessesEn: string[];
  weaknessesAr: string[];
  uncertainAssumptionsEn: string[];
  uncertainAssumptionsAr: string[];
  missingItemsEn: string[];
  missingItemsAr: string[];
  recommendationsEn: string[];
  recommendationsAr: string[];
  sheetNames?: string[];
  extractionWarningsEn?: string[];
  extractionWarningsAr?: string[];
  aiNarrativeModel?: string;
}

export interface DocumentConflictItem {
  conflictId: string;
  metricKey: string;
  metricLabelEn: string;
  metricLabelAr: string;
  unitOrCurrency: string;
  entries: Array<{
    candidateId: string;
    docId: string;
    fileName: string;
    location: string;
    value: number;
    evidenceSnippet: string;
  }>;
  severity: 'high' | 'medium';
  selectedCandidateId?: string;
}

export interface DocumentDuplicateItem {
  duplicateId: string;
  normalizedLabel: string;
  numericValue: number;
  unitOrCurrency: string;
  occurrences: Array<{
    candidateId: string;
    docId: string;
    fileName: string;
    location: string;
  }>;
}

export interface ApprovedDocumentCandidateInput {
  candidateId: string;
  docId: string;
  fileName: string;
  location: string;
  kind: ExtractedCandidateKind;
  label: string;
  approvedValue: number;
  unitOrCurrency: string;
  priorityClass: ExpensePriorityClass;
  included: boolean;
}

export interface DocumentApprovalSnapshot {
  id: string;
  organizationId: string;
  projectId: string;
  projectName: string;
  approvedByUid: string;
  approvedByEmail: string;
  approvedAt: string;
  sourceDocIds: string[];
  sourceFileNames: string[];
  appliedItems: ApprovedDocumentCandidateInput[];
  resolvedConflicts: Array<{
    conflictId: string;
    metricKey: string;
    chosenDocId: string;
    chosenFileName: string;
    chosenValue: number;
  }>;
  impactSummary: {
    previousOriginalBudget: number;
    newOriginalBudget: number;
    previousAvailableCeiling: number;
    newAvailableCeiling: number;
    lineItemsAppliedCount: number;
    activitiesAddedCount: number;
    crisisCreatedId?: string;
    balanceStatusAfter: BudgetBalanceStatus;
  };
  notes?: string;
}

// ============================================================================
// Workshop 03: Practical Prototype Lab Types
// ============================================================================

export type PrototypeSector = ProjectSector | 'industrial';

export type PrototypeWorkflowStage =
  | 'idle'
  | 'validating_inputs'
  | 'uploading_extracting'
  | 'review_ready'
  | 'ai_analyzing'
  | 'completed'
  | 'failed';

export interface PrototypeLabInput {
  projectName: string;
  sector: PrototypeSector;
  period: string;
  currency: CurrencyCode;
  approvedBudget: number;
  revenues: number;
  expenses: number;
  progressPct: number;
  description?: string;
  isSampleData?: boolean;
}

export interface PrototypeLabRawFormInput {
  projectName: string;
  sector: string;
  period: string;
  currency: string;
  approvedBudget: string;
  revenues: string;
  expenses: string;
  progressPct: string;
  description?: string;
  isSampleData?: boolean;
}

export interface PrototypeValidationIssue {
  field:
    | 'projectName'
    | 'sector'
    | 'period'
    | 'currency'
    | 'approvedBudget'
    | 'revenues'
    | 'expenses'
    | 'progressPct'
    | 'description'
    | 'file';
  messageEn: string;
  messageAr: string;
}

export interface PrototypeDeterministicMetrics {
  approvedBudget: number;
  revenues: number;
  expenses: number;
  revenuesMinusExpenses: number;
  revenueExpenseGapAbs: number;
  gapDirection: 'deficit_gap' | 'surplus_gap' | 'balanced';
  remainingVsBudget: number;
  expenseToBudgetPct: number | null;
  revenueToBudgetPct: number | null;
  progressPct: number;
  discrepanciesEn: string[];
  discrepanciesAr: string[];
  missingDataEn: string[];
  missingDataAr: string[];
  isDataSufficientForFullAnalysis: boolean;
  hasEstimatedItems: boolean;
}

export interface PrototypeRiskItem {
  title: string;
  severity: SeverityLevel;
  cause: string;
  impact: string;
}

export interface PrototypeRecommendationItem {
  action: string;
  priority: 'high' | 'medium' | 'low';
  rationale: string;
}

export interface PrototypeReportIndicator {
  label: string;
  valueText: string;
  basis: 'actual_input' | 'extracted_file' | 'computed_gap' | 'estimated';
}

export interface PrototypePerformanceIndicator {
  label: string;
  valueText: string;
  statusNote: string;
}

export interface PrototypeLabReport {
  id: string;
  source: 'gemini_ai';
  status: 'completed';
  modelName: string;
  analyzedAt: string;
  language: Language;
  isSampleData: boolean;
  sampleDisclaimerText?: string;
  inputSnapshot: PrototypeLabInput;
  deterministic: PrototypeDeterministicMetrics;
  documentMeta?: {
    docId?: string;
    fileName: string;
    extension: string;
    parserUsed: string;
    extractedCharCount: number;
    tablesCount: number;
  };
  projectSummary: string;
  financialIndicators: PrototypeReportIndicator[];
  performanceIndicators: PrototypePerformanceIndicator[];
  risks: PrototypeRiskItem[];
  recommendations: PrototypeRecommendationItem[];
  missingOrReviewData: string[];
  discrepancies: string[];
  insufficiencyAlert: string | null;
  estimationNotice: string;
  disclaimer: string;
}

// ============================================================================
// Crisis & Shock Simulator (Taiz Wheat Financial Model & Universal Engine)
// ============================================================================

export type ShockScenarioId =
  | 'impact_protection'
  | 'balanced_adjustment'
  | 'local_alternatives';

export interface LocalAlternativeInputs {
  localCostDeltaPct: number; // e.g., +12 means local inputs cost 12% more than baseline (never assumed cheaper)
  localAvailabilityPct: number; // 0..100 (% of critical inputs available locally)
  localQualityFactorPct: number; // 50..100 (% relative yield/quality factor of local substitute)
  /** Local supplier lead time in days (never assumed instantaneous = 0 unless explicitly verified). */
  localLeadTimeDays?: number;
  /** Verified available quantity share (0..100%) if confirmed in local stock surveys. */
  localAvailableQuantityPct?: number;
  /** Local supplier production/delivery capacity share (0..100%). */
  supplierCapacityPct?: number;
  /** Whether quality/germination lab certification is required before procurement sign-off. */
  qualityCertificationRequired?: boolean;
  /** Additional calendar days required for quality testing/certification. */
  certificationLeadDays?: number;
  /** Distinguishes verified field supplier data from theoretical planning assumptions. */
  availabilityBasis?: 'confirmed' | 'theoretical';
}

export interface LocalAlternativeRangeBand {
  band: 'optimistic' | 'base' | 'pessimistic';
  effectiveLocalSharePct: number;
  localCostDeltaPct: number;
  effectiveDelayDays: number;
  shockedCriticalCost: number;
  totalRevisedCost: number;
  uncoveredDeficit: number;
  beneficiariesReached: number;
  effectiveQualityFactorPct: number;
}

export interface LocalAlternativeRangeProjection {
  basis: 'confirmed' | 'theoretical';
  effectiveLocalSharePct: number;
  localTotalLeadTimeDays: number;
  qualityCertificationRequired: boolean;
  certificationLeadDays: number;
  importCutoffActive: boolean;
  unfulfilledImportSharePct: number;
  bands: {
    optimistic: LocalAlternativeRangeBand;
    base: LocalAlternativeRangeBand;
    pessimistic: LocalAlternativeRangeBand;
  };
  assumptionsDisclosedAr: string[];
  assumptionsDisclosedEn: string[];
}

export interface CrisisShockInputs {
  shockActive: boolean;
  inflationPct: number; // e.g., 30%
  delayDays: number; // e.g., 45 days
  reductionCapPct: number; // e.g., 50% cap on flexible + admin reduction
  /** Independent ceiling on administrative share of total budget (%), distinct from reductionCapPct. */
  maxAdminBudgetSharePct?: number;
  /** Optional total import cutoff flag (import channel unavailable; only verified local share can be fulfilled). */
  importCutoff?: boolean;
  /** Optional linked donor profile ID governing compliance caps. */
  donorProfileId?: string;
  availableCeilingOverride?: number;
  targetBeneficiaries?: number;
  localAlternatives: LocalAlternativeInputs;
}

export interface ShockLineItemComparison {
  id: string;
  key: string;
  labelAr: string;
  labelEn: string;
  priorityClass: ExpensePriorityClass;
  baselineAmount: number;
  shockedAmount: number;
  revisedAmount: number;
  reductionAmount: number;
  reductionPct: number;
  varianceFromBaseline: number;
  cappedAtLimit: boolean;
}

export interface CrisisShockScenarioResult {
  id: ShockScenarioId;
  mappedRecoveryType: ScenarioType;
  titleAr: string;
  titleEn: string;
  taglineAr: string;
  taglineEn: string;
  summaryAr: string;
  summaryEn: string;
  totalBaselineBudget: number;
  availableCeiling: number;
  shockedCriticalCost: number;
  fundedCriticalCost: number;
  nonCriticalSavings: number;
  totalRevisedCost: number;
  uncoveredDeficit: number;
  surplusAmount: number;
  balanceStatus: BudgetBalanceStatus;
  withinBudgetCeiling: boolean;
  maxReductionAppliedPct: number;
  beneficiariesTarget: number;
  beneficiariesReached: number;
  beneficiaryCoveragePct: number;
  effectiveQualityFactorPct: number;
  effectiveDelayDays: number;
  delayMitigatedDays: number;
  riskLevelAfter: SeverityLevel;
  lines: ShockLineItemComparison[];
  tradeOffsAr: string[];
  tradeOffsEn: string[];
  assumptionsAr: string[];
  assumptionsEn: string[];
  adminCapCompliance?: AdminCapComplianceSummary;
  localRangeProjection?: LocalAlternativeRangeProjection;
}

export interface ImpactDimensionEntry {
  dimension: 'financial' | 'operational' | 'beneficiaries' | 'food_security';
  titleAr: string;
  titleEn: string;
  basis: 'calculated' | 'qualitative_estimate';
  severity: SeverityLevel;
  metricLabelAr: string;
  metricLabelEn: string;
  metricValueText: string;
  summaryAr: string;
  summaryEn: string;
  detailsAr: string[];
  detailsEn: string[];
}

export interface ShockEarlyWarningIndicator {
  id: string;
  indicatorAr: string;
  indicatorEn: string;
  metricBasis: 'calculated' | 'field_monitor';
  currentValueText: string;
  thresholdText: string;
  status: 'normal' | 'warning' | 'critical';
  frequencyAr: string;
  frequencyEn: string;
  suggestedOwnerAr: string;
  suggestedOwnerEn: string;
}

export interface PhasedRecoveryActionRow {
  phase: '72h' | 'week_1' | 'days_30' | 'days_60_90';
  phaseLabelAr: string;
  phaseLabelEn: string;
  actionAr: string;
  actionEn: string;
  suggestedOwnerAr: string;
  suggestedOwnerEn: string;
  priority: 'critical' | 'high' | 'medium';
  durationAr: string;
  durationEn: string;
  resourcesAr: string;
  resourcesEn: string;
  kpiAr: string;
  kpiEn: string;
  residualRiskAr: string;
  residualRiskEn: string;
}

export interface CrisisShockSimulationOutput {
  projectId: string;
  projectNameAr: string;
  projectNameEn: string;
  currency: CurrencyCode;
  shockActive: boolean;
  inputs: CrisisShockInputs;
  baselineSnapshot: {
    originalBudget: number;
    criticalTotal: number;
    flexibleTotal: number;
    adminTotal: number;
    reallocatablePool: number;
    targetBeneficiaries: number;
    riskLevelBefore: SeverityLevel;
    lines: Array<{
      id: string;
      key: string;
      labelAr: string;
      labelEn: string;
      priorityClass: ExpensePriorityClass;
      amount: number;
      sharePct: number;
    }>;
  };
  unmitigatedShock: {
    shockedCriticalCost: number;
    criticalCostIncrease: number;
    grossShockedTotal: number;
    grossFundingGap: number;
    maxAllowableSavings: number;
    minUncoveredDeficitIfProtected: number;
    beneficiariesIfUnmitigated: number;
    beneficiariesAtRiskIfUnmitigated: number;
    delayDays: number;
    riskLevelAfterShock: SeverityLevel;
    balanceStatus: BudgetBalanceStatus;
  };
  scenarios: CrisisShockScenarioResult[];
  recommendedScenarioId: ShockScenarioId;
  multiDimensionalImpact: ImpactDimensionEntry[];
  earlyWarningIndicators: ShockEarlyWarningIndicator[];
  phasedRecoveryPlan: PhasedRecoveryActionRow[];
  sheetIsolationNoticeAr: string;
  sheetIsolationNoticeEn: string;
}

export interface CrisisShockAiAdvisorReport {
  source: 'gemini_ai';
  modelName: string;
  generatedAt: string;
  language: Language;
  readOnly: true;
  executiveSummary: string;
  crisisCauses: string[];
  financialAndOperationalImpact: string;
  scenarioComparisonInsights: Array<{
    scenarioId: ShockScenarioId;
    assessment: string;
  }>;
  recommendedScenarioId: ShockScenarioId;
  recommendedScenarioRationale: string;
  prioritizedActionPlan: Array<{
    phase: string;
    action: string;
    suggestedOwner: string;
    priority: 'critical' | 'high' | 'medium';
  }>;
  risksAndWarnings: string[];
  earlyWarningSignals: string[];
  governanceAndMissingDataNotes: string[];
  advisoryDisclaimer: string;
}

// ============================================================================
// Persistent Shock Simulation History (Phase 2)
// ============================================================================

export interface ShockSimulationHistoryEntry {
  id: string;
  organizationId: string;
  projectId: string;
  projectName: string;
  donorProfileId?: string;
  createdByUid: string;
  createdByEmail: string;
  createdAt: string;
  inputs: CrisisShockInputs;
  recommendedScenarioId: ShockScenarioId;
  selectedScenarioId: ShockScenarioId;
  summary: {
    originalBudget: number;
    availableCeiling: number;
    grossFundingGap: number;
    uncoveredDeficit: number;
    beneficiariesReached: number;
    beneficiariesTarget: number;
    effectiveDelayDays: number;
    adminShareAfterPct: number;
    maxAdminBudgetSharePct: number | null;
    adminCapViolated: boolean;
  };
  notes?: string;
}

// ============================================================================
// Extensible Donor Profiles & Compliance Templates (Phase 3)
// ============================================================================

export interface DonorComplianceChecklistItem {
  id: string;
  labelAr: string;
  labelEn: string;
  required: boolean;
  category: 'budget' | 'reporting' | 'governance' | 'attachment';
}

export interface DonorProfile {
  id: string;
  organizationId: string;
  name: string;
  code?: string;
  isBlankTemplate?: boolean;
  currency: CurrencyCode;
  /** Independent ceiling on administrative share of total budget (%), null if not yet supplied by user. */
  adminBudgetCapPct: number | null;
  complianceRequirements: string[];
  budgetRules: string[];
  reportStructure: string[];
  requiredFields: string[];
  justificationLetterTemplateAr: string;
  justificationLetterTemplateEn: string;
  wordLimitMin: number | null;
  wordLimitMax: number | null;
  requiredAttachments: string[];
  preSubmissionChecklist: DonorComplianceChecklistItem[];
  createdByUid?: string;
  updatedByUid?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DonorComplianceEvaluation {
  donorProfileId: string;
  donorName: string;
  compliant: boolean;
  adminCapChecked: boolean;
  adminCapPassed: boolean;
  actualAdminSharePct: number | null;
  donorAdminCapPct: number | null;
  currencyMatches: boolean;
  missingTemplateRequirementsAr: string[];
  missingTemplateRequirementsEn: string[];
  violationsAr: string[];
  violationsEn: string[];
  checklistStatus: Array<{
    id: string;
    labelAr: string;
    labelEn: string;
    required: boolean;
    satisfied: boolean;
    reasonAr: string;
    reasonEn: string;
  }>;
}

// ============================================================================
// Unified Bilingual Justification Letters (Phase 6)
// ============================================================================

export type JustificationLetterSectionId =
  | 'subject'
  | 'salutation'
  | 'project_background'
  | 'crisis'
  | 'financial_impact'
  | 'justification'
  | 'governance'
  | 'approval_request'
  | 'signature';

export type JustificationLetterLengthPreset = 'concise' | 'standard' | 'detailed' | 'custom';

export interface JustificationLetterSection {
  id: JustificationLetterSectionId;
  headingAr: string;
  headingEn: string;
  body: string;
}

export interface JustificationLetterConfig {
  language: Language;
  recipient: string;
  customSubject?: string;
  lengthPreset: JustificationLetterLengthPreset;
  minWords: number;
  maxWords: number;
  donorProfile?: DonorProfile | null;
}

export interface JustificationLetterValidationResult {
  valid: boolean;
  wordCount: number;
  minWords: number;
  maxWords: number;
  withinWordBounds: boolean;
  missingSectionIds: JustificationLetterSectionId[];
  unverifiedNumbers: string[];
  warningsAr: string[];
  warningsEn: string[];
}

export interface JustificationLetterOutput {
  language: Language;
  sections: JustificationLetterSection[];
  fullText: string;
  validation: JustificationLetterValidationResult;
  donorProfileId?: string;
  donorProfileName?: string;
  allowedSourceNumbers: string[];
}


