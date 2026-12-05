import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  ApprovedDocumentCandidateInput,
  BudgetRecoveryPlan,
  DocumentAnalysisResult,
  DocumentApprovalSnapshot,
  DocumentProcessingStatus,
  ExpensePriorityClass,
  Language,
  OrgRole,
  Project,
  ProjectDocumentCategory,
  ProjectDocumentMeta,
} from '../types';
import type { Translations } from '../i18n/translations';
import {
  analyzeDemoDocument,
  analyzeOrgDocument,
  deleteDemoDocument,
  deleteOrgDocument,
  downloadDemoDocument,
  downloadOrgDocument,
  formatFileSize,
  listDemoDocumentAnalyses,
  listDemoDocumentApprovals,
  listDemoDocuments,
  listOrgDocumentAnalyses,
  listOrgDocumentApprovals,
  listOrgDocuments,
  saveDemoDocument,
  uploadOrgDocument,
  validateClientFile,
} from '../services/documentsService';
import { reconcileCrossDocumentAnalyses } from '../services/documentAnalysisEngine';
import { formatMoney, formatShortDate } from '../services/storage';

interface UploadQueueItem {
  queueId: string;
  file: File;
  fileName: string;
  sizeBytes: number;
  status: DocumentProcessingStatus;
  error?: string;
  docId?: string;
  abortController?: AbortController;
}

export interface DocumentApprovalPayload {
  project: Project;
  sourceDocs: ProjectDocumentMeta[];
  appliedItems: ApprovedDocumentCandidateInput[];
  resolvedConflicts: DocumentApprovalSnapshot['resolvedConflicts'];
  createCrisisIfShock: boolean;
  notes?: string;
}

interface DocumentIntelligencePanelProps {
  lang: Language;
  t: Translations;
  projects: Project[];
  budgetPlans: BudgetRecoveryPlan[];
  initialProjectId?: string | null;
  workspaceMode: 'demo' | 'organization';
  organizationId: string | null;
  orgRole?: OrgRole;
  getFreshIdToken?: () => Promise<string | null>;
  onApplyApproval: (payload: DocumentApprovalPayload) => Promise<DocumentApprovalSnapshot>;
  onApprovalRecorded?: () => void;
}

const DOC_CATEGORIES: ProjectDocumentCategory[] = [
  'budget_sheet',
  'contract',
  'donor_brief',
  'crisis_evidence',
  'other',
];

const CATEGORY_LABELS: Record<ProjectDocumentCategory, { en: string; ar: string }> = {
  budget_sheet: { en: 'Budget Ledger / Sheet', ar: 'جدول ميزانية' },
  contract: { en: 'Contract / Agreement', ar: 'عقد / اتفاقية' },
  donor_brief: { en: 'Donor Brief / Report', ar: 'ملف / تقرير مانح' },
  crisis_evidence: { en: 'Crisis Evidence', ar: 'وثيقة أزمة' },
  other: { en: 'Other Supporting File', ar: 'مرفق داعم آخر' },
};

export const DocumentIntelligencePanel: React.FC<DocumentIntelligencePanelProps> = ({
  lang,
  t,
  projects,
  budgetPlans,
  initialProjectId,
  workspaceMode,
  organizationId,
  orgRole = 'viewer',
  getFreshIdToken,
  onApplyApproval,
  onApprovalRecorded,
}) => {
  const isOrgMode = workspaceMode === 'organization' && Boolean(organizationId);
  const canUploadAndAnalyze =
    !isOrgMode ||
    orgRole === 'owner' ||
    orgRole === 'project_manager' ||
    orgRole === 'financial_analyst';
  const canApproveAndApply =
    !isOrgMode ||
    orgRole === 'owner' ||
    orgRole === 'project_manager' ||
    orgRole === 'financial_analyst';
  const canDeleteDocs = !isOrgMode || orgRole === 'owner' || orgRole === 'project_manager';

  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    initialProjectId || projects[0]?.id || ''
  );
  const [category, setCategory] = useState<ProjectDocumentCategory>('budget_sheet');
  const [notes, setNotes] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const [documents, setDocuments] = useState<ProjectDocumentMeta[]>([]);
  const [analyses, setAnalyses] = useState<DocumentAnalysisResult[]>([]);
  const [approvals, setApprovals] = useState<DocumentApprovalSnapshot[]>([]);
  const [loadingVault, setLoadingVault] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [analyzingDocId, setAnalyzingDocId] = useState<string | null>(null);
  const [autoAnalyzeOnUpload, setAutoAnalyzeOnUpload] = useState<boolean>(true);

  // Human Review & Approval Gate states
  const [editableItems, setEditableItems] = useState<ApprovedDocumentCandidateInput[]>([]);
  const [conflictChoiceById, setConflictChoiceById] = useState<Record<string, string>>({});
  const [createCrisisIfShock, setCreateCrisisIfShock] = useState(true);
  const [approvalNotes, setApprovalNotes] = useState('');
  const [isApplying, setIsApplying] = useState(false);
  const [approvalFeedback, setApprovalFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialProjectId) {
      setSelectedProjectId(initialProjectId);
    }
  }, [initialProjectId]);

  useEffect(() => {
    if (!selectedProjectId && projects.length > 0) {
      setSelectedProjectId(projects[0].id);
    }
  }, [selectedProjectId, projects]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );

  const selectedBudgetPlan = useMemo(
    () => budgetPlans.find((b) => b.projectId === selectedProjectId) || null,
    [budgetPlans, selectedProjectId]
  );

  const loadWorkspaceDocuments = useCallback(async () => {
    if (!selectedProjectId) {
      setDocuments([]);
      setAnalyses([]);
      setApprovals([]);
      return;
    }
    setVaultError(null);
    if (!isOrgMode) {
      setDocuments(listDemoDocuments(selectedProjectId));
      setAnalyses(listDemoDocumentAnalyses(selectedProjectId));
      setApprovals(listDemoDocumentApprovals(selectedProjectId));
      return;
    }
    if (!organizationId || !getFreshIdToken) return;
    setLoadingVault(true);
    try {
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      const [docsList, analysesList, approvalsList] = await Promise.all([
        listOrgDocuments({ idToken, organizationId, projectId: selectedProjectId, lang }),
        listOrgDocumentAnalyses({ idToken, organizationId, projectId: selectedProjectId, lang }),
        listOrgDocumentApprovals({ idToken, organizationId, projectId: selectedProjectId, lang }),
      ]);
      setDocuments(docsList);
      setAnalyses(analysesList);
      setApprovals(approvalsList);
      if (!activeDocId && docsList.length > 0) {
        setActiveDocId(docsList[0].id);
      }
    } catch (err) {
      setVaultError(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'تعذّر تحميل ملفات وتحليلات المشروع.'
          : 'Unable to load project documents & analyses.'
      );
    } finally {
      setLoadingVault(false);
    }
  }, [selectedProjectId, isOrgMode, organizationId, getFreshIdToken, lang, activeDocId]);

  useEffect(() => {
    void loadWorkspaceDocuments();
  }, [loadWorkspaceDocuments]);

  // Cross-file reconciliation whenever analyses or target project change
  const reconciliation = useMemo(
    () =>
      reconcileCrossDocumentAnalyses({
        analyses,
        project: selectedProject,
        budgetPlan: selectedBudgetPlan,
      }),
    [analyses, selectedProject, selectedBudgetPlan]
  );

  // Sync default conflict choices
  useEffect(() => {
    setConflictChoiceById((prev) => {
      const next: Record<string, string> = { ...prev };
      for (const c of reconciliation.conflicts) {
        if (!next[c.conflictId] && c.selectedCandidateId) {
          next[c.conflictId] = c.selectedCandidateId;
        }
      }
      return next;
    });
  }, [reconciliation.conflicts]);

  // Rebuild Human Review Gate editable candidates from analyses + conflict resolutions
  useEffect(() => {
    const losingConflictCandidateIds = new Set<string>();
    for (const c of reconciliation.conflicts) {
      const chosenId = conflictChoiceById[c.conflictId] || c.selectedCandidateId;
      for (const entry of c.entries) {
        if (chosenId && entry.candidateId !== chosenId) {
          losingConflictCandidateIds.add(entry.candidateId);
        }
      }
    }

    const seenDuplicates = new Set<string>();
    for (const dup of reconciliation.duplicates) {
      dup.occurrences.slice(1).forEach((occ) => seenDuplicates.add(occ.candidateId));
    }

    const nextItems: ApprovedDocumentCandidateInput[] = [];
    for (const analysis of analyses) {
      for (const cand of analysis.candidates) {
        const isSuperseded =
          losingConflictCandidateIds.has(cand.candidateId) ||
          seenDuplicates.has(cand.candidateId);
        nextItems.push({
          candidateId: cand.candidateId,
          docId: cand.provenance.docId,
          fileName: cand.provenance.fileName,
          location: cand.provenance.location,
          kind: cand.kind,
          label: cand.label,
          approvedValue: cand.numericValue,
          unitOrCurrency: cand.unitOrCurrency,
          priorityClass: cand.priorityClass || 'flexible',
          included: !isSuperseded && !cand.uncertain,
        });
      }
    }
    setEditableItems(nextItems);
  }, [analyses, reconciliation.conflicts, reconciliation.duplicates, conflictChoiceById]);

  const activeAnalysis = useMemo(
    () => analyses.find((a) => a.docId === activeDocId) || analyses[0] || null,
    [analyses, activeDocId]
  );

  const processSingleFile = async (queueId: string, file: File) => {
    if (!selectedProjectId) return;
    const validationErr = validateClientFile(file, lang);
    if (validationErr) {
      setQueue((prev) =>
        prev.map((q) =>
          q.queueId === queueId ? { ...q, status: 'failed', error: validationErr } : q
        )
      );
      return;
    }

    const controller = new AbortController();
    setQueue((prev) =>
      prev.map((q) =>
        q.queueId === queueId
          ? { ...q, status: 'uploading', error: undefined, abortController: controller }
          : q
      )
    );

    try {
      let uploadedMeta: ProjectDocumentMeta;
      if (!isOrgMode) {
        uploadedMeta = await saveDemoDocument({
          projectId: selectedProjectId,
          file,
          category,
          notes,
          lang,
        });
      } else {
        if (!organizationId || !getFreshIdToken) {
          throw new Error('Authentication required.');
        }
        const idToken = await getFreshIdToken();
        if (!idToken) throw new Error('Authentication required.');
        uploadedMeta = await uploadOrgDocument({
          idToken,
          organizationId,
          projectId: selectedProjectId,
          file,
          category,
          notes,
          lang,
          signal: controller.signal,
        });
      }

      if (controller.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      if (!autoAnalyzeOnUpload) {
        setQueue((prev) =>
          prev.map((q) =>
            q.queueId === queueId
              ? { ...q, status: 'uploaded', docId: uploadedMeta.id, abortController: undefined }
              : q
          )
        );
        setActiveDocId(uploadedMeta.id);
        await loadWorkspaceDocuments();
        return;
      }

      setQueue((prev) =>
        prev.map((q) =>
          q.queueId === queueId ? { ...q, status: 'extracting', docId: uploadedMeta.id } : q
        )
      );

      let analysisResult: DocumentAnalysisResult;
      if (!isOrgMode) {
        setQueue((prev) =>
          prev.map((q) => (q.queueId === queueId ? { ...q, status: 'analyzing' } : q))
        );
        analysisResult = await analyzeDemoDocument({ docId: uploadedMeta.id, lang });
      } else {
        const idToken = await getFreshIdToken!();
        if (!idToken) throw new Error('Authentication required.');
        setQueue((prev) =>
          prev.map((q) => (q.queueId === queueId ? { ...q, status: 'analyzing' } : q))
        );
        analysisResult = await analyzeOrgDocument({
          idToken,
          organizationId: organizationId!,
          docId: uploadedMeta.id,
          lang,
          signal: controller.signal,
        });
      }

      setQueue((prev) =>
        prev.map((q) =>
          q.queueId === queueId
            ? { ...q, status: 'completed', docId: uploadedMeta.id, abortController: undefined }
            : q
        )
      );
      setActiveDocId(analysisResult.docId);
      await loadWorkspaceDocuments();
    } catch (err) {
      const isAborted = err instanceof DOMException && err.name === 'AbortError';
      setQueue((prev) =>
        prev.map((q) =>
          q.queueId === queueId
            ? {
                ...q,
                status: 'failed',
                error: isAborted
                  ? lang === 'ar'
                    ? 'تم إلغاء الرفع/التحليل من قِبل المستخدم.'
                    : 'Cancelled by user.'
                  : err instanceof Error
                  ? err.message
                  : lang === 'ar'
                  ? 'فشلت معالجة الملف.'
                  : 'File processing failed.',
                abortController: undefined,
              }
            : q
        )
      );
      await loadWorkspaceDocuments();
    }
  };

  const handleFilesSelected = (filesList: FileList | File[]) => {
    if (!canUploadAndAnalyze || !selectedProjectId) return;
    const files = Array.from(filesList);
    if (files.length === 0) return;

    const newItems: UploadQueueItem[] = files.map((file, idx) => ({
      queueId: `q_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      file,
      fileName: file.name,
      sizeBytes: file.size,
      status: 'uploading',
    }));

    setQueue((prev) => [...newItems, ...prev].slice(0, 20));
    setApprovalFeedback(null);

    // Process each file sequentially to preserve Firestore/server quota and clear status transitions
    void (async () => {
      for (const item of newItems) {
        await processSingleFile(item.queueId, item.file);
      }
    })();
  };

  const handleRetryQueueItem = (item: UploadQueueItem) => {
    void processSingleFile(item.queueId, item.file);
  };

  const handleCancelQueueItem = (item: UploadQueueItem) => {
    item.abortController?.abort();
  };

  const handleManualAnalyzeDoc = async (doc: ProjectDocumentMeta) => {
    setAnalyzingDocId(doc.id);
    setVaultError(null);
    try {
      let res: DocumentAnalysisResult;
      if (!isOrgMode) {
        res = await analyzeDemoDocument({ docId: doc.id, lang });
      } else {
        if (!organizationId || !getFreshIdToken) throw new Error('Authentication required.');
        const idToken = await getFreshIdToken();
        if (!idToken) throw new Error('Authentication required.');
        res = await analyzeOrgDocument({
          idToken,
          organizationId,
          docId: doc.id,
          lang,
        });
      }
      setActiveDocId(res.docId);
      await loadWorkspaceDocuments();
    } catch (err) {
      setVaultError(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'فشل تحليل المستند.'
          : 'Document analysis failed.'
      );
    } finally {
      setAnalyzingDocId(null);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    if (!canDeleteDocs) return;
    setVaultError(null);
    try {
      if (!isOrgMode) {
        deleteDemoDocument(docId);
      } else {
        if (!organizationId || !getFreshIdToken) return;
        const idToken = await getFreshIdToken();
        if (!idToken) return;
        await deleteOrgDocument({ idToken, organizationId, docId, lang });
      }
      if (activeDocId === docId) setActiveDocId(null);
      await loadWorkspaceDocuments();
    } catch (err) {
      setVaultError(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'تعذّر حذف المستند.'
          : 'Unable to delete document.'
      );
    }
  };

  const handleDownloadDoc = async (doc: ProjectDocumentMeta) => {
    setVaultError(null);
    try {
      if (!isOrgMode) {
        downloadDemoDocument(doc.id);
        return;
      }
      if (!organizationId || !getFreshIdToken) return;
      const idToken = await getFreshIdToken();
      if (!idToken) return;
      await downloadOrgDocument({ idToken, organizationId, doc, lang });
    } catch (err) {
      setVaultError(
        err instanceof Error
          ? err.message
          : lang === 'ar'
          ? 'تعذّر تنزيل الملف.'
          : 'Download failed.'
      );
    }
  };

  const handleApproveAndApply = async () => {
    if (!selectedProject || !canApproveAndApply) return;
    const included = editableItems.filter(
      (i) => i.included && Number.isFinite(i.approvedValue) && i.approvedValue >= 0
    );
    if (included.length === 0) {
      setApprovalFeedback({
        type: 'err',
        text:
          lang === 'ar'
            ? 'اختر بنداً واحداً على الأقل للاعتماد قبل التطبيق على المشروع ومحرك الميزانية.'
            : 'Select at least one verified figure to approve before applying to Project & Financial Engine.',
      });
      return;
    }

    setIsApplying(true);
    setApprovalFeedback(null);
    try {
      const resolvedConflicts: DocumentApprovalSnapshot['resolvedConflicts'] =
        reconciliation.conflicts
          .map((c) => {
            const chosenId = conflictChoiceById[c.conflictId] || c.selectedCandidateId;
            const entry = c.entries.find((e) => e.candidateId === chosenId) || c.entries[0];
            if (!entry) return null;
            return {
              conflictId: c.conflictId,
              metricKey: c.metricKey,
              chosenDocId: entry.docId,
              chosenFileName: entry.fileName,
              chosenValue: entry.value,
            };
          })
          .filter((x): x is DocumentApprovalSnapshot['resolvedConflicts'][number] => Boolean(x));

      const snapshot = await onApplyApproval({
        project: selectedProject,
        sourceDocs: documents.filter((d) => included.some((i) => i.docId === d.id)),
        appliedItems: included,
        resolvedConflicts,
        createCrisisIfShock,
        notes: approvalNotes.trim() || undefined,
      });

      setApprovalFeedback({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم اعتماد وتطبيق ${included.length} بنود على "${selectedProject.name}" ومحرك الميزانية (حالة التوازن: ${t.balanceStatuses[snapshot.impactSummary.balanceStatusAfter]}).`
            : `Approved & applied ${included.length} verified item(s) to "${selectedProject.name}" and Financial Engine (Balance: ${t.balanceStatuses[snapshot.impactSummary.balanceStatusAfter]}).`,
      });
      setApprovalNotes('');
      await loadWorkspaceDocuments();
      onApprovalRecorded?.();
    } catch (err) {
      setApprovalFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : lang === 'ar'
            ? 'تعذّر اعتماد البيانات وتحديث المشروع.'
            : 'Failed to apply approved document figures.',
      });
    } finally {
      setIsApplying(false);
    }
  };

  const statusProgressPct = (status: DocumentProcessingStatus): number => {
    switch (status) {
      case 'uploading':
        return 25;
      case 'uploaded':
        return 50;
      case 'extracting':
        return 70;
      case 'analyzing':
        return 90;
      case 'completed':
        return 100;
      case 'failed':
        return 100;
    }
  };

  const statusBadge = (status: DocumentProcessingStatus) => {
    const labels: Record<DocumentProcessingStatus, { en: string; ar: string; cls: string }> = {
      uploading: { en: 'Uploading (25%)', ar: 'جاري الرفع (25%)', cls: 'text-[var(--siyaj-info)]' },
      uploaded: {
        en: 'Uploaded — Ready to Analyze (50%)',
        ar: 'تم الرفع — جاهز للتحليل اليدوي (50%)',
        cls: 'text-[var(--siyaj-brand-text)]',
      },
      extracting: {
        en: 'Extracting Sheets & Text (70%)',
        ar: 'جاري استخراج الجداول والنصوص (70%)',
        cls: 'text-[var(--siyaj-warning)]',
      },
      analyzing: {
        en: 'Analyzing Indicators (90%)',
        ar: 'جاري تحليل المؤشرات (90%)',
        cls: 'text-[var(--siyaj-brand-text)]',
      },
      completed: { en: 'Completed (100%)', ar: 'مكتمل (100%)', cls: 'text-[var(--siyaj-success)]' },
      failed: { en: 'Failed', ar: 'فشل', cls: 'text-[var(--siyaj-danger)]' },
    };
    const item = labels[status];
    return <span className={`text-[11px] font-semibold font-mono-nums ${item.cls}`}>{item[lang]}</span>;
  };

  if (projects.length === 0) {
    return (
      <div className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-10 text-center space-y-2">
        <FileSpreadsheet className="w-8 h-8 text-[var(--siyaj-brand-text)] mx-auto" />
        <p className="text-sm font-medium text-[var(--siyaj-ink)]">
          {lang === 'ar'
            ? 'أنشئ مشروعاً أولاً قبل رفع وتحليل المستندات وربطها بالمحرك المالي.'
            : 'Create a project first before uploading and analyzing supporting documents.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Project Context Selector */}
      <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-[var(--siyaj-ink)]">
              {lang === 'ar'
                ? 'محلل المستندات وبوابة الاعتماد البشري (Document Intelligence)'
                : 'Document Intelligence & Human Review Gate'}
            </h2>
            <p className="text-xs text-[var(--siyaj-muted)] mt-1">
              {lang === 'ar'
                ? 'ارفع ملفات المشروع (.xlsx, .csv, .pdf, .docx, .txt, والصور عبر Gemini Vision OCR) لاستخراج الأرقام والبنود، كشف التعارضات بين الملفات، واعتمادها بشرياً قبل دخولها لمحرك الميزانية.'
                : 'Upload project files (.xlsx, .csv, .pdf, .docx, .txt, and images via Gemini Vision OCR) to extract metrics, detect cross-file conflicts, and verify before updating Financial Engine.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={selectedProjectId}
              onChange={(e) => {
                setSelectedProjectId(e.target.value);
                setActiveDocId(null);
                setApprovalFeedback(null);
              }}
              aria-label={lang === 'ar' ? 'اختر المشروع' : 'Select Project'}
              className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-xs font-medium text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {lang === 'ar' ? (p.nameAr || p.name) : (p.nameEn || p.name)} ({p.currency})
                  {p.isDemo ? (lang === 'ar' ? ' [تجريبي]' : ' [Demo]') : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadWorkspaceDocuments()}
              disabled={loadingVault}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-lg hover:border-[var(--siyaj-brand-border)] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingVault ? 'animate-spin' : ''}`} />
              <span>{lang === 'ar' ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Supported formats & safety disclosure */}
        <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-4 py-2.5 text-[11px] text-[var(--siyaj-muted)] flex flex-wrap items-center justify-between gap-2">
          <span>
            {lang === 'ar'
              ? 'الصيغ المدعومة: XLSX, CSV, PDF (نصي), DOCX, TXT + PNG/JPG (Gemini Vision OCR). الحد الأقصى 2 ميجابايت/ملف (حتى 25 ملفاً / 25 ميجابايت للمؤسسة ضمن حصة Firebase Spark المجانية — قد يتوقف الرفع مؤقتاً عند بلوغ الحصة اليومية حتى تجددها).'
              : 'Supported formats: XLSX, CSV, PDF (text), DOCX, TXT + PNG/JPG (Gemini Vision OCR). Max 2 MB/file (up to 25 files / 25 MB per org on Firebase Spark free tier — uploads pause temporarily if daily free quota is reached until it resets).'}
          </span>
          <span className="font-semibold text-[var(--siyaj-warning)]">
            {lang === 'ar'
              ? 'ملفات .doc / .xls الثنائية القديمة و .xlsm محظورة.'
              : 'Legacy binary .doc/.xls and macro .xlsm blocked.'}
          </span>
        </div>

        {vaultError && (
          <div className="bg-[var(--siyaj-danger-soft)] border border-[var(--siyaj-danger-border)] rounded-lg px-4 py-2.5 text-xs text-[var(--siyaj-danger)] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{vaultError}</span>
          </div>
        )}

        {/* Drag-and-drop Multi-file Upload Zone */}
        {canUploadAndAnalyze && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ProjectDocumentCategory)}
                className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-xs text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
              >
                {DOC_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c][lang]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={
                  lang === 'ar' ? 'ملاحظات أو وصف الدفعة (اختياري)...' : 'Optional batch note...'
                }
                className="md:col-span-2 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-xs text-[var(--siyaj-ink)] focus:outline-none focus:border-[var(--siyaj-brand)]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--siyaj-ink)] font-medium">
                <input
                  type="checkbox"
                  checked={autoAnalyzeOnUpload}
                  onChange={(e) => setAutoAnalyzeOnUpload(e.target.checked)}
                />
                <span>
                  {lang === 'ar'
                    ? 'تشغيل التحليل التلقائي فور اكتمال رفع الملف (مع بقاء التعديل محكوماً ببوابة الاعتماد البشري)'
                    : 'Auto-analyze immediately upon upload completion (original project data remains locked until human approval)'}
                </span>
              </label>
              <span className="text-[11px] font-mono-nums text-[var(--siyaj-muted)]">
                {autoAnalyzeOnUpload
                  ? lang === 'ar'
                    ? 'التحليل التلقائي: مفعّل'
                    : 'Auto-analyze: ON'
                  : lang === 'ar'
                  ? 'التحليل التلقائي: متوقف (يدوي)'
                  : 'Auto-analyze: OFF (Manual)'}
              </span>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) {
                  handleFilesSelected(e.dataTransfer.files);
                }
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-[var(--siyaj-brand)] bg-[var(--siyaj-brand-soft)]'
                  : 'border-[var(--siyaj-border)] bg-[var(--siyaj-canvas)] hover:border-[var(--siyaj-brand-border)]'
              }`}
            >
              <Upload className="w-7 h-7 text-[var(--siyaj-brand-text)] mx-auto mb-2" />
              <p className="text-sm font-semibold text-[var(--siyaj-ink)]">
                {lang === 'ar'
                  ? 'اسحب وأفلت ملفاً أو عدة ملفات هنا، أو انقر للاختيار'
                  : 'Drag & drop one or multiple files here, or click to browse'}
              </p>
              <p className="text-xs text-[var(--siyaj-muted)] mt-1">
                {lang === 'ar'
                  ? 'يتم الرفع والتحقق من البصمة واستخراج الجداول والمؤشرات تلقائياً دون تعديل الميزانية إلا بعد موافقتك.'
                  : 'Uploads, verifies signatures, and extracts tables/figures without modifying Financial Engine until approved.'}
              </p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.csv,.txt"
                onChange={(e) => {
                  if (e.target.files?.length) handleFilesSelected(e.target.files);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="hidden"
              />
            </div>
          </div>
        )}

        {/* Active Multi-File Upload & Analysis Queue */}
        {queue.length > 0 && (
          <div className="space-y-2 pt-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--siyaj-muted)]">
              {lang === 'ar' ? 'حالة معالجة الملفات' : 'Processing Queue'}
            </h3>
            <div className="space-y-2">
              {queue.map((item) => (
                <div
                  key={item.queueId}
                  className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.status === 'completed' ? (
                      <CheckCircle2 className="w-4 h-4 text-[var(--siyaj-success)] shrink-0" />
                    ) : item.status === 'failed' ? (
                      <XCircle className="w-4 h-4 text-[var(--siyaj-danger)] shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 text-[var(--siyaj-brand-text)] animate-spin shrink-0" />
                    )}
                    <span className="font-medium text-[var(--siyaj-ink)] truncate">
                      {item.fileName}
                    </span>
                    <span className="text-[11px] text-[var(--siyaj-muted)] font-mono-nums">
                      ({formatFileSize(item.sizeBytes)})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {statusBadge(item.status)}
                    {(item.status === 'uploading' ||
                      item.status === 'extracting' ||
                      item.status === 'analyzing') && (
                      <button
                        type="button"
                        onClick={() => handleCancelQueueItem(item)}
                        className="px-2 py-1 text-[11px] font-medium text-[var(--siyaj-danger)] border border-[var(--siyaj-danger-border)] rounded-md cursor-pointer"
                      >
                        {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                      </button>
                    )}
                    {item.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetryQueueItem(item)}
                        className="px-2 py-1 text-[11px] font-medium text-[var(--siyaj-brand-text)] border border-[var(--siyaj-brand-border)] rounded-md cursor-pointer"
                      >
                        {lang === 'ar' ? 'إعادة المحاولة' : 'Retry'}
                      </button>
                    )}
                  </div>
                  {item.error && (
                    <p className="w-full text-[11px] text-[var(--siyaj-danger)] mt-1">
                      {item.error}
                    </p>
                  )}
                  <div className="w-full h-1.5 bg-[var(--siyaj-elevated)] rounded overflow-hidden mt-1">
                    <div
                      className={`h-full transition-all duration-300 ${
                        item.status === 'failed'
                          ? 'bg-[var(--siyaj-danger)]'
                          : item.status === 'completed'
                          ? 'bg-[var(--siyaj-success)]'
                          : 'bg-[var(--siyaj-brand)]'
                      }`}
                      style={{ width: `${statusProgressPct(item.status)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Main Split: Vault File List (left) + Extracted Insights (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Uploaded Documents Vault */}
        <section className="lg:col-span-5 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--siyaj-ink)]">
              {lang === 'ar'
                ? `مستندات المشروع (${documents.length})`
                : `Project Documents (${documents.length})`}
            </h3>
            <span className="text-[11px] text-[var(--siyaj-muted)] font-mono-nums">
              {lang === 'ar' ? `محللة: ${analyses.length}` : `Analyzed: ${analyses.length}`}
            </span>
          </div>

          {documents.length === 0 ? (
            <div className="border border-dashed border-[var(--siyaj-border)] rounded-lg p-6 text-center text-xs text-[var(--siyaj-muted)]">
              {lang === 'ar'
                ? 'لا توجد ملفات مرفوعة لهذا المشروع حتى الآن.'
                : 'No documents uploaded for this project yet.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {documents.map((doc) => {
                const isAnalyzed = analyses.some((a) => a.docId === doc.id);
                const isSelected = activeAnalysis?.docId === doc.id;
                return (
                  <div
                    key={doc.id}
                    onClick={() => setActiveDocId(doc.id)}
                    className={`rounded-lg border p-3 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[var(--siyaj-brand-soft)] border-[var(--siyaj-brand-border)]'
                        : 'bg-[var(--siyaj-canvas)] border-[var(--siyaj-border)] hover:border-[var(--siyaj-brand-border)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <FileText className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)] shrink-0" />
                          <span className="text-xs font-semibold text-[var(--siyaj-ink)] truncate">
                            {doc.originalName}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--siyaj-muted)] mt-1">
                          {CATEGORY_LABELS[doc.category][lang]} ·{' '}
                          <span className="font-mono-nums">{formatFileSize(doc.sizeBytes)}</span> ·{' '}
                          {formatShortDate(doc.uploadedAt, lang)}
                        </p>
                      </div>
                      <span
                        className={`text-[10px] font-semibold shrink-0 ${
                          isAnalyzed
                            ? 'text-[var(--siyaj-brand-text)]'
                            : 'text-[var(--siyaj-warning)]'
                        }`}
                      >
                        {isAnalyzed
                          ? lang === 'ar'
                            ? 'تم الاستخراج'
                            : 'Extracted'
                          : lang === 'ar'
                          ? 'غير محلل'
                          : 'Pending'}
                      </span>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-2 mt-2.5 pt-2 border-t border-[var(--siyaj-border)]"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canUploadAndAnalyze && (
                        <button
                          type="button"
                          onClick={() => void handleManualAnalyzeDoc(doc)}
                          disabled={analyzingDocId === doc.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] rounded-md cursor-pointer disabled:opacity-50"
                        >
                          {analyzingDocId === doc.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Play className="w-3 h-3" />
                          )}
                          <span>
                            {isAnalyzed
                              ? lang === 'ar'
                                ? 'إعادة التحليل'
                                : 'Re-analyze'
                              : lang === 'ar'
                              ? 'تحليل واستخراج'
                              : 'Analyze'}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDownloadDoc(doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[var(--siyaj-ink)] bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded-md cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>{lang === 'ar' ? 'تنزيل' : 'Download'}</span>
                      </button>
                      {canDeleteDocs && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoc(doc.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[var(--siyaj-danger)] hover:bg-[var(--siyaj-danger-soft)] rounded-md cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>{lang === 'ar' ? 'حذف' : 'Delete'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Extracted Intelligence Detail Panel */}
        <section className="lg:col-span-7 bg-[var(--siyaj-surface)] border border-[var(--siyaj-border)] rounded-xl p-5 space-y-4 shadow-xs">
          {!activeAnalysis ? (
            <div className="p-8 text-center text-xs text-[var(--siyaj-muted)] space-y-2">
              <Info className="w-6 h-6 text-[var(--siyaj-brand-text)] mx-auto" />
              <p>
                {lang === 'ar'
                  ? 'اختر مستنداً محللاً من القائمة أو ارفع ملفاً لعرض الملخص التنفيذي والجداول والمخاطر والتوصيات.'
                  : 'Select an analyzed document or upload a file to inspect extracted summary, tables, risks, and recommendations.'}
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[var(--siyaj-border)]">
                <div>
                  <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
                    {activeAnalysis.fileName}
                  </h3>
                  <p className="text-[11px] text-[var(--siyaj-muted)] mt-0.5 font-mono-nums">
                    Parser: {activeAnalysis.parserUsed} ·{' '}
                    {activeAnalysis.aiNarrativeModel ? `AI OCR: ${activeAnalysis.aiNarrativeModel} · ` : ''}
                    {activeAnalysis.extractedCharCount.toLocaleString()} chars ·{' '}
                    {activeAnalysis.tables.length} tables
                  </p>
                </div>
                {activeAnalysis.indicators.detectedCurrency && (
                  <span className="text-xs font-mono-nums font-bold text-[var(--siyaj-brand-text)]">
                    {activeAnalysis.indicators.detectedCurrency}
                  </span>
                )}
              </div>

              <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5 text-xs text-[var(--siyaj-ink)] leading-relaxed">
                {lang === 'ar'
                  ? activeAnalysis.executiveSummaryAr
                  : activeAnalysis.executiveSummaryEn}
              </div>

              {/* Extracted Worksheet Names (Excel) & Extraction Warnings */}
              {activeAnalysis.sheetNames && activeAnalysis.sheetNames.length > 0 && (
                <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--siyaj-ink)]">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" />
                    <span>
                      {lang === 'ar'
                        ? `أوراق العمل المستخرجة من Excel (${activeAnalysis.sheetNames.length})`
                        : `Extracted Excel Worksheets (${activeAnalysis.sheetNames.length})`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeAnalysis.sheetNames.map((sheetName, idx) => (
                      <span
                        key={`${sheetName}_${idx}`}
                        className="px-2 py-0.5 text-[11px] font-mono-nums bg-[var(--siyaj-elevated)] border border-[var(--siyaj-border)] rounded text-[var(--siyaj-ink)]"
                      >
                        {sheetName}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {((lang === 'ar'
                ? activeAnalysis.extractionWarningsAr
                : activeAnalysis.extractionWarningsEn) || []).length > 0 && (
                <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-lg p-3 text-xs space-y-1">
                  <div className="font-semibold text-[var(--siyaj-warning)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {lang === 'ar' ? 'تنبيهات الاستخراج والقراءة' : 'Extraction Warnings'}
                    </span>
                  </div>
                  <ul className="list-disc ps-4 space-y-0.5 text-[var(--siyaj-ink)] text-[11px]">
                    {((lang === 'ar'
                      ? activeAnalysis.extractionWarningsAr
                      : activeAnalysis.extractionWarningsEn) || []).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Financial Indicators Snapshot */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {activeAnalysis.indicators.estimatedOriginalBudget !== undefined && (
                  <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-2.5">
                    <div className="text-[11px] text-[var(--siyaj-muted)]">
                      {lang === 'ar' ? 'إجمالي الميزانية المرصودة' : 'Detected Total Budget'}
                    </div>
                    <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-ink)] mt-0.5">
                      {formatMoney(
                        activeAnalysis.indicators.estimatedOriginalBudget,
                        activeAnalysis.indicators.detectedCurrency || selectedProject?.currency || 'USD',
                        lang
                      )}
                    </div>
                  </div>
                )}
                {activeAnalysis.indicators.estimatedAvailableCeiling !== undefined && (
                  <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-2.5">
                    <div className="text-[11px] text-[var(--siyaj-muted)]">
                      {lang === 'ar' ? 'السقف المتاح المرصود' : 'Detected Ceiling'}
                    </div>
                    <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-brand-text)] mt-0.5">
                      {formatMoney(
                        activeAnalysis.indicators.estimatedAvailableCeiling,
                        activeAnalysis.indicators.detectedCurrency || selectedProject?.currency || 'USD',
                        lang
                      )}
                    </div>
                  </div>
                )}
                {activeAnalysis.indicators.estimatedCostImpact !== undefined && (
                  <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-2.5">
                    <div className="text-[11px] text-[var(--siyaj-muted)]">
                      {lang === 'ar' ? 'أثر مالي / عجز مرصود' : 'Detected Cost Impact'}
                    </div>
                    <div className="text-sm font-bold font-mono-nums text-[var(--siyaj-danger)] mt-0.5">
                      {formatMoney(
                        activeAnalysis.indicators.estimatedCostImpact,
                        activeAnalysis.indicators.detectedCurrency || selectedProject?.currency || 'USD',
                        lang
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Risks / Weaknesses / Uncertain / Missing / Recommendations */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3 space-y-1.5">
                  <div className="font-semibold text-[var(--siyaj-danger)]">
                    {lang === 'ar' ? 'المخاطر ونقاط الضعف' : 'Risks & Weaknesses'}
                  </div>
                  {[
                    ...(lang === 'ar' ? activeAnalysis.risksAr : activeAnalysis.risksEn),
                    ...(lang === 'ar' ? activeAnalysis.weaknessesAr : activeAnalysis.weaknessesEn),
                  ].length === 0 ? (
                    <p className="text-[var(--siyaj-muted)]">
                      {lang === 'ar' ? 'لا توجد مخاطر أو فجوات واضحة.' : 'None flagged.'}
                    </p>
                  ) : (
                    <ul className="list-disc ps-4 space-y-1 text-[var(--siyaj-muted)]">
                      {[
                        ...(lang === 'ar' ? activeAnalysis.risksAr : activeAnalysis.risksEn),
                        ...(lang === 'ar'
                          ? activeAnalysis.weaknessesAr
                          : activeAnalysis.weaknessesEn),
                      ].map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3 space-y-1.5">
                  <div className="font-semibold text-[var(--siyaj-warning)]">
                    {lang === 'ar'
                      ? 'عناصر ناقصة وافتراضات غير مؤكدة'
                      : 'Missing Items & Uncertain Assumptions'}
                  </div>
                  <ul className="list-disc ps-4 space-y-1 text-[var(--siyaj-muted)]">
                    {[
                      ...(lang === 'ar'
                        ? activeAnalysis.missingItemsAr
                        : activeAnalysis.missingItemsEn),
                      ...(lang === 'ar'
                        ? activeAnalysis.uncertainAssumptionsAr
                        : activeAnalysis.uncertainAssumptionsEn),
                    ].map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Tables Preview */}
              {activeAnalysis.tables.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--siyaj-ink)]">
                    <Table2 className="w-3.5 h-3.5 text-[var(--siyaj-brand-text)]" />
                    <span>
                      {lang === 'ar'
                        ? `الجداول المستخرجة (${activeAnalysis.tables.length})`
                        : `Extracted Tables (${activeAnalysis.tables.length})`}
                    </span>
                  </div>
                  {activeAnalysis.tables.slice(0, 2).map((tbl, tIdx) => (
                    <div
                      key={tIdx}
                      className="border border-[var(--siyaj-border)] rounded-lg overflow-x-auto"
                    >
                      <div className="px-3 py-1.5 bg-[var(--siyaj-elevated)] text-[11px] font-semibold text-[var(--siyaj-ink)] border-b border-[var(--siyaj-border)]">
                        {tbl.title} ({tbl.location})
                      </div>
                      <table className="w-full text-[11px]">
                        <thead>
                          <tr className="border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                            {tbl.headers.map((h, hIdx) => (
                              <th key={hIdx} className="px-2.5 py-1.5 text-start font-medium">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--siyaj-border)]">
                          {tbl.rows.slice(0, 8).map((row, rIdx) => (
                            <tr key={rIdx}>
                              {tbl.headers.map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-2.5 py-1.5 text-[var(--siyaj-ink)] whitespace-nowrap"
                                >
                                  {row[cIdx] || '—'}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Cross-File Conflicts, Duplicates & Baseline Alerts */}
      {(reconciliation.conflicts.length > 0 ||
        reconciliation.duplicates.length > 0 ||
        reconciliation.baselineAlertsEn.length > 0) && (
        <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-warning-border)] rounded-xl p-5 space-y-4 shadow-xs">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-[var(--siyaj-warning)]" />
            <h3 className="text-sm font-bold text-[var(--siyaj-ink)]">
              {lang === 'ar'
                ? 'مطابقة المستندات وكشف التعارضات والتكرارات'
                : 'Cross-Document Conflict & Duplicate Detection'}
            </h3>
          </div>

          {reconciliation.baselineAlertsEn.length > 0 && (
            <div className="bg-[var(--siyaj-warning-soft)] border border-[var(--siyaj-warning-border)] rounded-lg p-3 text-xs space-y-1">
              {(lang === 'ar'
                ? reconciliation.baselineAlertsAr
                : reconciliation.baselineAlertsEn
              ).map((msg, i) => (
                <p key={i} className="text-[var(--siyaj-ink)]">
                  • {msg}
                </p>
              ))}
            </div>
          )}

          {reconciliation.conflicts.map((conflict) => (
            <div
              key={conflict.conflictId}
              className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3.5 space-y-2"
            >
              <div className="text-xs font-semibold text-[var(--siyaj-ink)]">
                {lang === 'ar' ? conflict.metricLabelAr : conflict.metricLabelEn} (
                {conflict.unitOrCurrency})
              </div>
              <div className="space-y-1.5">
                {conflict.entries.map((entry) => {
                  const chosen =
                    (conflictChoiceById[conflict.conflictId] || conflict.selectedCandidateId) ===
                    entry.candidateId;
                  return (
                    <label
                      key={entry.candidateId}
                      className={`flex flex-wrap items-center justify-between gap-2 p-2 rounded-md border text-xs cursor-pointer ${
                        chosen
                          ? 'border-[var(--siyaj-brand-border)] bg-[var(--siyaj-brand-soft)]'
                          : 'border-[var(--siyaj-border)]'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={conflict.conflictId}
                          checked={chosen}
                          onChange={() =>
                            setConflictChoiceById((prev) => ({
                              ...prev,
                              [conflict.conflictId]: entry.candidateId,
                            }))
                          }
                        />
                        <span className="font-semibold text-[var(--siyaj-ink)] font-mono-nums">
                          {entry.value.toLocaleString()} {conflict.unitOrCurrency}
                        </span>
                        <span className="text-[var(--siyaj-muted)]">
                          — {entry.fileName} ({entry.location})
                        </span>
                      </span>
                      <span className="text-[11px] text-[var(--siyaj-muted)] truncate max-w-md">
                        {entry.evidenceSnippet}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}

          {reconciliation.duplicates.length > 0 && (
            <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-3 text-xs space-y-1">
              <div className="font-semibold text-[var(--siyaj-ink)]">
                {lang === 'ar'
                  ? `بنود مكررة عبر أكثر من ملف (تم استبعاد التكرار تلقائياً من الاعتماد):`
                  : 'Cross-file duplicates detected (extra occurrences unchecked automatically):'}
              </div>
              {reconciliation.duplicates.map((d) => (
                <p key={d.duplicateId} className="text-[var(--siyaj-muted)]">
                  • {d.normalizedLabel}: {d.numericValue.toLocaleString()} {d.unitOrCurrency} (
                  {d.occurrences.map((o) => o.fileName).join(' , ')})
                </p>
              ))}
            </div>
          )}
        </section>
      )}

      {/* MANDATORY HUMAN REVIEW & APPROVAL GATE */}
      <section className="bg-[var(--siyaj-surface)] border border-[var(--siyaj-brand-border)] rounded-xl p-5 space-y-4 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[var(--siyaj-brand-text)] shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-bold text-[var(--siyaj-ink)]">
                {lang === 'ar'
                  ? 'بوابة المراجعة والاعتماد البشري قبل تحديث المشروع والمحرك المالي'
                  : 'Mandatory Human Review & Approval Gate'}
              </h3>
              <p className="text-xs text-[var(--siyaj-muted)] mt-0.5">
                {lang === 'ar'
                  ? 'لا تدخل أي بيانات مستخرجة إلى محرك الميزانية أو خطة المشروع تلقائياً. راجع المصدر وعدّل القيم والتصنيف ثم اضغط «اعتماد وتطبيق».'
                  : 'No extracted figures enter Financial Engine or Project baseline automatically. Inspect provenance, adjust values/priorities, then click Approve & Apply.'}
              </p>
            </div>
          </div>
          <span className="text-xs font-mono-nums font-semibold text-[var(--siyaj-brand-text)]">
            {editableItems.filter((i) => i.included).length} / {editableItems.length}{' '}
            {lang === 'ar' ? 'مختار' : 'selected'}
          </span>
        </div>

        {editableItems.length === 0 ? (
          <div className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg p-4 text-xs text-[var(--siyaj-muted)]">
            {lang === 'ar'
              ? 'ارفع وحلّل مستنداً واحداً على الأقل لظهور الأرقام والبنود المرشحة للمراجعة والاعتماد.'
              : 'Upload and analyze at least one document to review extracted figures here.'}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto border border-[var(--siyaj-border)] rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-[var(--siyaj-elevated)] border-b border-[var(--siyaj-border)] text-[var(--siyaj-muted)]">
                  <tr>
                    <th className="px-3 py-2 text-start">{lang === 'ar' ? 'اعتماد' : 'Include'}</th>
                    <th className="px-3 py-2 text-start">{lang === 'ar' ? 'البند والنوع' : 'Item & Type'}</th>
                    <th className="px-3 py-2 text-start">{lang === 'ar' ? 'القيمة المعتمدة' : 'Approved Value'}</th>
                    <th className="px-3 py-2 text-start">{lang === 'ar' ? 'فئة الأولوية' : 'Priority Class'}</th>
                    <th className="px-3 py-2 text-start">{lang === 'ar' ? 'المصدر والمرجع' : 'Source Provenance'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--siyaj-border)]">
                  {editableItems.map((item, idx) => (
                    <tr key={item.candidateId} className={item.included ? '' : 'opacity-55'}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={item.included}
                          disabled={!canApproveAndApply}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setEditableItems((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, included: checked } : x))
                            );
                          }}
                        />
                      </td>
                      <td className="px-3 py-2 min-w-[190px]">
                        <input
                          type="text"
                          value={item.label}
                          disabled={!canApproveAndApply}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditableItems((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, label: val } : x))
                            );
                          }}
                          className="w-full bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-md px-2 py-1 text-xs text-[var(--siyaj-ink)]"
                        />
                        <div className="text-[10px] text-[var(--siyaj-muted)] mt-0.5 font-mono-nums">
                          {item.kind}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={item.approvedValue}
                            disabled={!canApproveAndApply}
                            onChange={(e) => {
                              const num = Math.max(0, Number(e.target.value) || 0);
                              setEditableItems((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, approvedValue: num } : x
                                )
                              );
                            }}
                            className="w-28 bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-md px-2 py-1 text-xs font-mono-nums text-[var(--siyaj-ink)]"
                          />
                          <span className="text-[11px] font-mono-nums text-[var(--siyaj-muted)]">
                            {item.unitOrCurrency}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <select
                          value={item.priorityClass}
                          disabled={!canApproveAndApply}
                          onChange={(e) => {
                            const cls = e.target.value as ExpensePriorityClass;
                            setEditableItems((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, priorityClass: cls } : x))
                            );
                          }}
                          className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-md px-2 py-1 text-xs text-[var(--siyaj-ink)]"
                        >
                          <option value="critical">{t.priorityClasses.critical}</option>
                          <option value="flexible">{t.priorityClasses.flexible}</option>
                          <option value="admin">{t.priorityClasses.admin}</option>
                        </select>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-[var(--siyaj-muted)]">
                        <div className="font-medium text-[var(--siyaj-ink)]">{item.fileName}</div>
                        <div>{item.location}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
              <label className="flex items-center gap-2 text-xs text-[var(--siyaj-ink)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={createCrisisIfShock}
                  onChange={(e) => setCreateCrisisIfShock(e.target.checked)}
                />
                <span>
                  {lang === 'ar'
                    ? 'إنشاء سجل أزمة تلقائياً إذا تضمنت البنود المعتمدة أثر تكلفة أو أيام تأخير'
                    : 'Create Crisis record automatically if approved items include cost shock or delay days'}
                </span>
              </label>
              <input
                type="text"
                value={approvalNotes}
                onChange={(e) => setApprovalNotes(e.target.value)}
                placeholder={
                  lang === 'ar'
                    ? 'ملاحظة المراجع المالي على الاعتماد (اختياري)...'
                    : 'Reviewer approval rationale note (optional)...'
                }
                className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-xs text-[var(--siyaj-ink)]"
              />
            </div>

            {approvalFeedback && (
              <div
                className={`rounded-lg px-4 py-2.5 text-xs border ${
                  approvalFeedback.type === 'ok'
                    ? 'bg-[var(--siyaj-success-soft)] border-[var(--siyaj-success-border)] text-[var(--siyaj-success)]'
                    : 'bg-[var(--siyaj-danger-soft)] border-[var(--siyaj-danger-border)] text-[var(--siyaj-danger)]'
                }`}
              >
                {approvalFeedback.text}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-[var(--siyaj-border)]">
              <button
                type="button"
                disabled={!canApproveAndApply || isApplying}
                onClick={() => void handleApproveAndApply()}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-[var(--siyaj-brand-on-primary)] bg-[var(--siyaj-brand)] hover:bg-[var(--siyaj-brand-hover)] rounded-lg cursor-pointer disabled:opacity-50"
              >
                {isApplying ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>
                  {isApplying
                    ? lang === 'ar'
                      ? 'جاري الاعتماد والتحديث...'
                      : 'Approving & Applying...'
                    : lang === 'ar'
                    ? 'اعتماد وتطبيق على المشروع ومحرك الميزانية'
                    : 'Approve & Apply to Project & Financial Engine'}
                </span>
              </button>
            </div>
          </>
        )}

        {/* Approval History Snapshots */}
        {approvals.length > 0 && (
          <div className="pt-3 border-t border-[var(--siyaj-border)] space-y-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--siyaj-muted)]">
              {lang === 'ar' ? 'سجل اعتمادات المستندات الأخيرة' : 'Recent Approved Snapshots'}
            </h4>
            <div className="space-y-1.5">
              {approvals.slice(0, 4).map((snap) => (
                <div
                  key={snap.id}
                  className="bg-[var(--siyaj-canvas)] border border-[var(--siyaj-border)] rounded-lg px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="text-[var(--siyaj-ink)] font-medium">
                    {snap.sourceFileNames.join(', ')} → {snap.appliedItems.length}{' '}
                    {lang === 'ar' ? 'بنداً' : 'items'}
                  </span>
                  <span className="font-mono-nums text-[var(--siyaj-muted)]">
                    {snap.approvedByEmail} · {formatShortDate(snap.approvedAt, lang)} ·{' '}
                    {t.balanceStatuses[snap.impactSummary.balanceStatusAfter]}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
