import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ThinkingLevel, type GoogleGenAI } from '@google/genai';
import {
  analyzeStructuredDocument,
  type DocumentStructuredInput,
} from '../src/services/documentAnalysisEngine.ts';
import type { DocumentAnalysisResult, ExtractedTablePreview } from '../src/types/index.ts';
import { DocumentValidationError, type StoredDocumentMeta } from './documentVault.ts';

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MB zip-bomb defense

export async function validateOpenXmlContainer(
  buffer: Buffer,
  expectedType: '.docx' | '.xlsx'
): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new DocumentValidationError(
      'CORRUPT_ARCHIVE',
      `Corrupt or unreadable ${expectedType} archive.`,
      `الملف التالف أو غير القابل للقراءة بصيغة ${expectedType}.`,
      422
    );
  }

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new DocumentValidationError(
      'ZIP_BOMB_DETECTED',
      'Archive contains too many entries and was blocked for safety.',
      'تم حظر الملف لتجاوزه الحد الآمن لعدد العناصر الداخلية.',
      422
    );
  }

  let totalUncompressed = 0;
  let hasRequiredManifest = false;
  for (const entry of entries) {
    const lowName = entry.name.toLowerCase();
    if (lowName.includes('vbaproject.bin') || lowName.includes('vbadata.xml')) {
      throw new DocumentValidationError(
        'MACROS_BLOCKED',
        'Macro-enabled Office documents (VBA macros) are blocked for security.',
        'المستندات المحتوية على وحدات ماكرو (VBA) محظورة لأسباب أمنية.',
        422
      );
    }
    if (expectedType === '.xlsx' && lowName === 'xl/workbook.xml') {
      hasRequiredManifest = true;
    }
    if (expectedType === '.docx' && lowName === 'word/document.xml') {
      hasRequiredManifest = true;
    }
    if (!entry.dir) {
      const data = await entry.async('uint8array');
      totalUncompressed += data.byteLength;
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new DocumentValidationError(
          'ZIP_BOMB_DETECTED',
          'Expanded archive size exceeds the 25 MB safety limit.',
          'حجم المحتوى المفكوك للملف يتجاوز حد الأمان (25 ميجابايت).',
          422
        );
      }
    }
  }

  if (!hasRequiredManifest) {
    throw new DocumentValidationError(
      'INVALID_OPENXML_STRUCTURE',
      `File does not contain a valid ${expectedType} structure.`,
      `بنية الملف لا تطابق مستند ${expectedType} صالحاً.`,
      422
    );
  }
}

export function parseCsvRfc4180(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }
  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);
  return rows;
}

function decodeBasicHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractHtmlTablesFromDocxHtml(html: string): ExtractedTablePreview[] {
  const tables: ExtractedTablePreview[] = [];
  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tableMatch: RegExpExecArray | null;
  let tableIdx = 0;

  while ((tableMatch = tableRegex.exec(html)) !== null) {
    tableIdx += 1;
    const tableBody = tableMatch[1];
    const rowMatches = tableBody.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
    const parsedRows: string[][] = [];

    for (const rowHtml of rowMatches) {
      const cells = rowHtml.match(/<t[hd]\b[^>]*>[\s\S]*?<\/t[hd]>/gi) || [];
      const rowValues = cells.map((cellHtml) =>
        decodeBasicHtmlEntities(cellHtml.replace(/<[^>]+>/g, ' '))
      );
      if (rowValues.some((v) => v.length > 0)) {
        parsedRows.push(rowValues);
      }
    }

    if (parsedRows.length >= 2) {
      tables.push({
        title: `DOCX Table ${tableIdx}`,
        location: `Table ${tableIdx}`,
        headers: parsedRows[0],
        rows: parsedRows.slice(1, 80),
        totalRowCount: parsedRows.length - 1,
      });
    }
  }
  return tables;
}

function cellValueToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return cellValueToString(val.result as ExcelJS.CellValue);
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || '').join('').trim();
    }
  }
  return '';
}

async function parseXlsxBuffer(buffer: Buffer): Promise<{
  pageOrSheetCount: number;
  sheetNames: string[];
  extractionWarningsEn: string[];
  extractionWarningsAr: string[];
  textBlocks: Array<{ location: string; text: string }>;
  tables: ExtractedTablePreview[];
}> {
  await validateOpenXmlContainer(buffer, '.xlsx');
  const workbook = new ExcelJS.Workbook();
  // Cast via unknown to stay clean across @types/node Buffer variants
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const tables: ExtractedTablePreview[] = [];
  const textBlocks: Array<{ location: string; text: string }> = [];
  const sheetNames: string[] = [];
  const extractionWarningsEn: string[] = [];
  const extractionWarningsAr: string[] = [];

  workbook.worksheets.forEach((sheet) => {
    sheetNames.push(sheet.name);
    const rawRows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      const colCount = Math.min(25, row.cellCount || 0);
      for (let c = 1; c <= colCount; c += 1) {
        cells.push(cellValueToString(row.getCell(c).value));
      }
      while (cells.length > 0 && !cells[cells.length - 1]) cells.pop();
      if (cells.some((x) => x.length > 0)) {
        rawRows.push(cells);
      }
    });

    if (rawRows.length === 0) {
      extractionWarningsEn.push(`Worksheet "${sheet.name}" is empty and contains no readable rows.`);
      extractionWarningsAr.push(`ورقة العمل "${sheet.name}" فارغة ولا تحتوي على صفوف قابلة للقراءة.`);
      return;
    }

    // Identify header row (first row with >= 2 non-empty cells)
    const headerIdx = rawRows.findIndex((r) => r.filter(Boolean).length >= 2);
    if (headerIdx >= 0 && headerIdx < rawRows.length - 1) {
      const headers = rawRows[headerIdx];
      const dataRows = rawRows.slice(headerIdx + 1, headerIdx + 101);
      if (rawRows.length - headerIdx - 1 > 100) {
        extractionWarningsEn.push(
          `Worksheet "${sheet.name}" has ${rawRows.length - headerIdx - 1} rows; preview shows the first 100 rows.`
        );
        extractionWarningsAr.push(
          `ورقة العمل "${sheet.name}" تحتوي على ${rawRows.length - headerIdx - 1} صفاً؛ المعاينة تعرض أول 100 صف.`
        );
      }
      tables.push({
        title: sheet.name,
        location: `Sheet: ${sheet.name}`,
        headers,
        rows: dataRows,
        totalRowCount: rawRows.length - headerIdx - 1,
      });
      if (headerIdx > 0) {
        textBlocks.push({
          location: `Sheet: ${sheet.name}`,
          text: rawRows
            .slice(0, headerIdx)
            .map((r) => r.filter(Boolean).join(': '))
            .join('\n'),
        });
      }
    } else {
      textBlocks.push({
        location: `Sheet: ${sheet.name}`,
        text: rawRows.map((r) => r.filter(Boolean).join(': ')).join('\n'),
      });
    }
  });

  if (sheetNames.length === 0) {
    extractionWarningsEn.push('Workbook contains no worksheets.');
    extractionWarningsAr.push('ملف Excel لا يحتوي على أي أوراق عمل.');
  }

  return {
    pageOrSheetCount: Math.max(1, workbook.worksheets.length),
    sheetNames,
    extractionWarningsEn,
    extractionWarningsAr,
    textBlocks,
    tables,
  };
}

async function parsePdfBuffer(buffer: Buffer): Promise<{
  pageOrSheetCount: number;
  textBlocks: Array<{ location: string; text: string }>;
  tables: ExtractedTablePreview[];
}> {
  let pdfDoc: Awaited<ReturnType<typeof getDocument>['promise']>;
  try {
    const loadingTask = getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    const name = err instanceof Error ? err.name : '';
    if (name === 'PasswordException' || msg.includes('password') || msg.includes('encrypted')) {
      throw new DocumentValidationError(
        'ENCRYPTED_PDF_UNSUPPORTED',
        'Password-protected or encrypted PDF files cannot be parsed automatically. Please upload an unlocked PDF.',
        'ملفات PDF المحمية بكلمة مرور أو المشفرة لا يمكن قراءتها تلقائياً. يرجى رفع نسخة غير مقفلة.',
        422
      );
    }
    throw new DocumentValidationError(
      'CORRUPT_PDF',
      'Corrupt or invalid PDF file could not be decoded.',
      'ملف PDF تالف أو غير صالح ولم يتمكن المحلل من قراءته.',
      422
    );
  }

  const textBlocks: Array<{ location: string; text: string }> = [];
  const totalPages = Math.min(pdfDoc.numPages || 0, 40);

  for (let pageNo = 1; pageNo <= totalPages; pageNo += 1) {
    const page = await pdfDoc.getPage(pageNo);
    const content = await page.getTextContent();

    // Group PDF text items into logical lines by Y position
    const linesMap = new Map<number, Array<{ x: number; text: string }>>();
    for (const item of content.items) {
      if (!item || typeof item !== 'object' || !('str' in item)) continue;
      const text = String((item as { str: string }).str || '').trim();
      if (!text) continue;
      const transform = (item as { transform?: number[] }).transform || [1, 0, 0, 1, 0, 0];
      const yBucket = Math.round((transform[5] || 0) / 4) * 4;
      const x = transform[4] || 0;
      const arr = linesMap.get(yBucket) || [];
      arr.push({ x, text });
      linesMap.set(yBucket, arr);
    }

    const sortedY = Array.from(linesMap.keys()).sort((a, b) => b - a);
    const lines = sortedY.map((y) =>
      (linesMap.get(y) || [])
        .sort((a, b) => a.x - b.x)
        .map((chunk) => chunk.text)
        .join(' ')
    );

    if (lines.length > 0) {
      textBlocks.push({
        location: `Page ${pageNo}`,
        text: lines.join('\n'),
      });
    }
  }

  const maybeDestroy = (pdfDoc as unknown as { destroy?: () => Promise<void> }).destroy;
  if (typeof maybeDestroy === 'function') {
    await maybeDestroy.call(pdfDoc);
  }

  return {
    pageOrSheetCount: Math.max(1, pdfDoc.numPages || 1),
    textBlocks,
    tables: [],
  };
}

async function parseDocxBuffer(buffer: Buffer): Promise<{
  pageOrSheetCount: number;
  textBlocks: Array<{ location: string; text: string }>;
  tables: ExtractedTablePreview[];
}> {
  await validateOpenXmlContainer(buffer, '.docx');
  const [rawRes, htmlRes] = await Promise.all([
    mammoth.extractRawText({ buffer }),
    mammoth.convertToHtml({ buffer }),
  ]);

  const tables = extractHtmlTablesFromDocxHtml(htmlRes.value || '');
  const cleanText = String(rawRes.value || '').trim();

  return {
    pageOrSheetCount: 1,
    textBlocks: cleanText ? [{ location: 'DOCX Body', text: cleanText }] : [],
    tables,
  };
}

async function parseImageWithGeminiOcr(params: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  ai: GoogleGenAI | null;
  candidateModels: string[];
}): Promise<{
  ocrText: string;
  modelUsed: string;
}> {
  if (!params.ai) {
    throw new DocumentValidationError(
      'OCR_REQUIRES_GEMINI',
      'Image OCR extraction requires a configured server GEMINI_API_KEY. Please upload CSV, XLSX, DOCX, or text-based PDF, or configure Gemini AI.',
      'استخراج النصوص والأرقام من الصور (OCR) يتطلب تفعيل مفتاح Gemini AI على الخادم. يمكنك حالياً رفع ملفات XLSX أو CSV أو DOCX أو PDF نصية.',
      503
    );
  }

  const prompt = `Perform accurate verbatim OCR extraction on this project/financial image ("${params.fileName}").
Preserve all numbers, currency codes (USD, YER, EUR, SAR, etc.), table rows, and labels in Arabic or English exactly as shown.
Return plain structured lines (for key-value items use "Label: Value", and for tables use pipe-separated rows like "Col1 | Col2 | Col3"). Do NOT invent numbers not visible in the image.`;

  let lastErr: unknown = null;
  for (const model of params.candidateModels) {
    try {
      const supportsThinking = model.startsWith('gemini-3') || model.startsWith('gemini-4');
      const response = await params.ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: params.mimeType,
                  data: params.buffer.toString('base64'),
                },
              },
            ],
          },
        ],
        config: {
          temperature: 0.1,
          ...(supportsThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        },
      });
      const text = (response.text || '').trim();
      if (text) {
        return { ocrText: text, modelUsed: model };
      }
    } catch (err) {
      lastErr = err;
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : 'Gemini OCR failed';
  throw new DocumentValidationError(
    'GEMINI_OCR_FAILED',
    `Image OCR failed: ${msg}`,
    `تعذّر استخراج النص من الصورة عبر Gemini OCR: ${msg}`,
    502
  );
}

const FREE_TIER_OCR_MODELS = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
] as const;
const FREE_TIER_OCR_ALLOWLIST = new Set<string>(FREE_TIER_OCR_MODELS);

export async function extractAndAnalyzeStoredDocument(params: {
  meta: StoredDocumentMeta;
  buffer: Buffer;
  ai: GoogleGenAI | null;
  candidateModels?: string[];
}): Promise<DocumentAnalysisResult> {
  const { meta, buffer, ai } = params;
  const requestedSafe = (params.candidateModels || []).filter((m) =>
    FREE_TIER_OCR_ALLOWLIST.has(m)
  );
  const candidateModels =
    requestedSafe.length > 0 ? requestedSafe : [...FREE_TIER_OCR_MODELS];

  let structuredInput: DocumentStructuredInput;

  if (meta.extension === '.xlsx') {
    const parsed = await parseXlsxBuffer(buffer);
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'exceljs',
      ...parsed,
    };
  } else if (meta.extension === '.csv') {
    const rows = parseCsvRfc4180(buffer.toString('utf8'));
    const tables: ExtractedTablePreview[] =
      rows.length >= 2
        ? [
            {
              title: meta.originalName,
              location: 'CSV Table',
              headers: rows[0],
              rows: rows.slice(1, 150),
              totalRowCount: rows.length - 1,
            },
          ]
        : [];
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'csv_rfc4180',
      pageOrSheetCount: 1,
      textBlocks:
        rows.length < 2
          ? [{ location: 'CSV', text: buffer.toString('utf8') }]
          : [],
      tables,
    };
  } else if (meta.extension === '.txt') {
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'plain_text',
      pageOrSheetCount: 1,
      textBlocks: [{ location: 'Text File', text: buffer.toString('utf8') }],
      tables: [],
    };
  } else if (meta.extension === '.docx') {
    const parsed = await parseDocxBuffer(buffer);
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'mammoth_docx',
      ...parsed,
    };
  } else if (meta.extension === '.pdf') {
    const parsed = await parsePdfBuffer(buffer);
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'pdfjs',
      ...parsed,
    };
  } else if (meta.extension === '.png' || meta.extension === '.jpg' || meta.extension === '.jpeg') {
    const ocr = await parseImageWithGeminiOcr({
      buffer,
      mimeType: meta.mimeType,
      fileName: meta.originalName,
      ai,
      candidateModels,
    });
    structuredInput = {
      docId: meta.id,
      organizationId: meta.organizationId,
      projectId: meta.projectId,
      fileName: meta.originalName,
      extension: meta.extension,
      parserUsed: 'gemini_vision_ocr',
      pageOrSheetCount: 1,
      textBlocks: [{ location: 'Image OCR', text: ocr.ocrText }],
      tables: [],
    };
    const result = analyzeStructuredDocument(structuredInput);
    result.aiNarrativeModel = ocr.modelUsed;
    return result;
  } else {
    throw new DocumentValidationError(
      'UNSUPPORTED_FILE_TYPE',
      'Unsupported file format for parsing.',
      'صيغة الملف غير مدعومة للتحليل.'
    );
  }

  const analysis = analyzeStructuredDocument(structuredInput);

  // Flag scanned/image-only PDF honestly
  if (meta.extension === '.pdf' && analysis.extractedCharCount < 15) {
    analysis.weaknessesEn.unshift(
      'This PDF appears to be scanned/image-only with no embedded text layer. Convert pages to PNG/JPG for Gemini Vision OCR or upload an XLSX/DOCX/text PDF.'
    );
    analysis.weaknessesAr.unshift(
      'يبدو أن ملف PDF عبارة عن صور ممسوحة ضوئياً دون طبقة نصية. قم برفع الصفحات كصور PNG/JPG لتحليلها عبر OCR أو ارفع ملف XLSX/DOCX.'
    );
  }

  return analysis;
}
