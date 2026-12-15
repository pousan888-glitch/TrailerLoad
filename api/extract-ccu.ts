import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

interface ExtractCcuBody {
  imageBase64?: string;
  mimeType?: string;
  language?: 'en' | 'th';
  scanMode?: 'fast' | 'accurate';
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: IncomingMessage & { body?: unknown }): Promise<ExtractCcuBody> {
  if (req.body && typeof req.body === 'object') {
    return req.body as ExtractCcuBody;
  }
  if (typeof req.body === 'string') {
    return (req.body ? JSON.parse(req.body) : {}) as ExtractCcuBody;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as ExtractCcuBody;
}

function extractReadableErrorMessage(rawMessage: string): { statusHint?: number; text: string } {
  const trimmed = rawMessage.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { code?: number; message?: string; status?: string } };
      if (parsed?.error?.message) {
        return { statusHint: parsed.error.code, text: parsed.error.message };
      }
    } catch {
      // ignore non-JSON
    }
  }
  return { text: rawMessage };
}

function isTransientModelError(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const status = e?.statusCode || e?.status;
  const msg = (e?.message || '').toLowerCase();
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    status === 500 ||
    msg.includes('"code":503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('try again later')
  );
}

function getUpstreamErrorInfo(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const extracted = extractReadableErrorMessage(e?.message || 'Gemini API request failed.');
  const status = e?.statusCode || e?.status || extracted.statusHint || 500;
  const rawMessage = extracted.text;

  if (status === 403 || rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('API_KEY_INVALID')) {
    return {
      status: status === 403 ? 403 : 400,
      message: 'API key is invalid or unauthorized. Please verify GEMINI_API_KEY in your environment variables.',
    };
  }
  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'API quota exceeded. Please wait a moment and try again.',
    };
  }
  if (status === 503 || rawMessage.toLowerCase().includes('high demand') || rawMessage.toLowerCase().includes('unavailable')) {
    return {
      status: 503,
      message: 'AI server is temporarily busy due to high demand. Please tap Retry in a moment.',
    };
  }
  return { status, message: rawMessage };
}

export default async function handler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse
) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      sendJson(res, 500, {
        error: 'GEMINI_API_KEY is not configured on the server. Please add GEMINI_API_KEY in Vercel Environment Variables.',
      });
      return;
    }

    const body = await readJsonBody(req);
    const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
    const lang = body.language === 'en' ? 'en' : 'th';
    const scanMode = body.scanMode === 'accurate' ? 'accurate' : 'fast';

    if (!rawBase64) {
      sendJson(res, 400, { error: 'Missing image data.' });
      return;
    }
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      sendJson(res, 400, { error: `Unsupported image format: ${mimeType}` });
      return;
    }

    const base64Clean = rawBase64.replace(/^data:[^;]+;base64,/, '');
    if (base64Clean.length > 14 * 1024 * 1024) {
      sendJson(res, 400, { error: 'Image size is too large. Please capture a smaller photo.' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const systemInstruction = `Extract CCU (Cargo Carrying Units) cargo table rows and document metadata into JSON.

Rules:
1. Extract ONLY cargo/package item rows into items[]. NEVER include TOTAL summary rows (e.g. "TOTAL 1 PACKAGE"), table headers, or handwritten phone numbers/notes outside the table.
2. For each item in items[]:
   - type: Standard English CCU name without serial (e.g. "TOTE TANK", "BASKET", "10 FT HH BASKET", "MINI CONTAINER", "CONTAINER", "PALLET CARRIER", "SPOOLER", "WORKSHOP CONTAINER", "PIPE RACK", "LOOSE TOOL").
   - serialNumber: Pure serial string separated from Package Type (strip "SN:", "SN :", "S/N:", and parentheses "(...)"). Examples: "Basket SN: AORU123108-2" -> type: "BASKET", serialNumber: "AORU123108-2"; "10 ft HH Basket (OEGU144409-4)" -> type: "10 FT HH BASKET", serialNumber: "OEGU144409-4"; "MINI CONTAINER AME6068" -> type: "MINI CONTAINER", serialNumber: "AME6068".
   - segment, rig: Extract from row columns if present (e.g. "CMT", "GSS", "GHTH"), else "".
   - length, width, height: Centimeters (cm). Convert 1m=100cm, 1mm=0.1cm, 1ft=30.48cm. Set length=max(L,W), width=min(L,W), height=H (0 if height column missing).
   - hasWeight: true if the document/row specifies a weight value, false if the document has NO weight column (NEVER guess or invent weight).
   - weight: Numeric weight in kg (strip commas/decimals like 1,610 -> 1610; convert 1t=1000kg, 1lb=0.4536kg), or 0 when hasWeight=false.
   - confidence: "high" | "medium" | "low".
   - needsReview: true if hasWeight=false, weight<=0, serialNumber is empty/blurry, or any of L/W/H is missing.
   - reviewReason: Concise reason in ${lang === 'th' ? 'Thai' : 'English'} when needsReview=true (e.g. "${lang === 'th' ? 'ไม่พบข้อมูลน้ำหนักในเอกสาร' : 'No weight in document'}"), else "".
3. Document metadata (keep brief; never write explanations):
   - documentTitle: Loadout / Load out / Backload heading without date or OT/QAQC prefixes (join wrapped lines like "... via GS Manisha"), or "".
   - trailerLicense: Truck license plate ONLY if explicitly written/labeled with "ทะเบียน" or "Plate" (e.g. "ทะเบียน : 78-1440 / 78-1460 Bkk" -> "78-1440 / 78-1460 Bkk"). NEVER output phone numbers (like 092...), "SLB-Private", or reasoning text. Return "" if no license plate is present.`;

    const imageParts = [
      {
        inlineData: {
          mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
          data: base64Clean,
        },
      },
      { text: 'Extract JSON.' },
    ];

    const responseSchema = {
      type: Type.OBJECT,
      propertyOrdering: ['items', 'documentTitle', 'trailerLicense'],
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            propertyOrdering: [
              'type',
              'serialNumber',
              'segment',
              'rig',
              'length',
              'width',
              'height',
              'hasWeight',
              'weight',
              'confidence',
              'needsReview',
              'reviewReason',
            ],
            properties: {
              type: { type: Type.STRING },
              serialNumber: { type: Type.STRING },
              segment: { type: Type.STRING },
              rig: { type: Type.STRING },
              length: { type: Type.NUMBER },
              width: { type: Type.NUMBER },
              height: { type: Type.NUMBER },
              hasWeight: { type: Type.BOOLEAN },
              weight: { type: Type.NUMBER },
              confidence: { type: Type.STRING },
              needsReview: { type: Type.BOOLEAN },
              reviewReason: { type: Type.STRING },
            },
          },
        },
        documentTitle: {
          type: Type.STRING,
          maxLength: 80,
          description: 'Short Loadout/Backload title without date or OT/QAQC prefix, or empty string.',
        },
        trailerLicense: {
          type: Type.STRING,
          maxLength: 50,
          description: 'Truck plate ONLY if explicitly labeled ทะเบียน/Plate (e.g. 78-1440 / 78-1460 Bkk). Empty string if none. NEVER output phone numbers, notes, or explanations.',
        },
      },
    };

    let response;
    try {
      response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts: imageParts },
        config: {
          systemInstruction,
          thinkingConfig: {
            thinkingLevel: scanMode === 'accurate' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
          },
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
    } catch (primaryErr) {
      if (!isTransientModelError(primaryErr)) {
        throw primaryErr;
      }
      // Automatic fallback to gemini-3.5-flash-lite during 503 high-demand spikes
      try {
        response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: { parts: imageParts },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
      } catch (fallbackErr) {
        if (!isTransientModelError(fallbackErr)) {
          throw fallbackErr;
        }
        await new Promise((r) => setTimeout(r, 800));
        response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: { parts: imageParts },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
      }
    }

    const parsed = JSON.parse((response.text ?? '{"items":[]}').trim()) as {
      documentTitle?: string;
      trailerLicense?: string;
      items?: Array<{
        type?: string;
        serialNumber?: string;
        segment?: string;
        rig?: string;
        length?: number;
        width?: number;
        height?: number;
        hasWeight?: boolean;
        weight?: number | null;
        confidence?: string;
        needsReview?: boolean;
        reviewReason?: string;
      }>;
    };

    const roundDim = (n: unknown) => Math.max(0, Math.round((Number(n) || 0) * 10) / 10);

    const sanitizeTrailerLicense = (raw: unknown): string => {
      const cleaned = String(raw || '')
        .replace(/^(?:ทะเบียน\s*[:：]?\s*|plate\s*[:：]?\s*)/i, '')
        .trim();
      if (!cleaned || cleaned.length > 55) return '';
      const lower = cleaned.toLowerCase();
      if (
        lower.includes('slb-private') ||
        lower.includes('handwritten') ||
        lower.includes('instruction') ||
        lower.includes('not a truck') ||
        lower.includes('empty string')
      ) {
        return '';
      }
      if (/^0[689]\d[\d\s-]{6,10}$/.test(cleaned)) {
        return '';
      }
      return cleaned;
    };

    const items = Array.isArray(parsed.items)
      ? parsed.items.map((it) => {
          const rawL = roundDim(it.length);
          const rawW = roundDim(it.width);
          const rawH = roundDim(it.height);
          const normL = rawL > 0 && rawW > 0 ? Math.max(rawL, rawW) : rawL;
          const normW = rawL > 0 && rawW > 0 ? Math.min(rawL, rawW) : rawW;
          const rawWeight = Math.max(0, Math.round(Number(it.weight) || 0));
          const hasWeight = it.hasWeight !== false && rawWeight > 0;
          const serialNumber = String(it.serialNumber || '').replace(/^(?:sn\s*[:：\-]?\s*)/i, '').replace(/^\((.+)\)$/, '$1').trim();

          const missingReasons: string[] = [];
          if (!hasWeight) {
            missingReasons.push(lang === 'th' ? 'ไม่พบข้อมูลน้ำหนักในเอกสาร' : 'No weight in document');
          }
          if (!serialNumber) {
            missingReasons.push(lang === 'th' ? 'ไม่มีซีเรียล' : 'Missing serial');
          }
          if (normL <= 0 || normW <= 0) {
            missingReasons.push(lang === 'th' ? 'ขนาด ก×ย ไม่ครบ' : 'Missing L×W');
          } else if (rawH <= 0) {
            missingReasons.push(lang === 'th' ? 'ไม่มีค่าสูง (H)' : 'Missing height (H)');
          }

          const modelReason = String(it.reviewReason || '').trim();
          const confidence = it.confidence === 'high' || it.confidence === 'medium' ? it.confidence : 'low';
          const needsReview = Boolean(it.needsReview) || missingReasons.length > 0 || confidence !== 'high';
          const reviewReason = modelReason || missingReasons.join(' · ');

          return {
            type: String(it.type || 'CCU').trim(),
            serialNumber,
            segment: String(it.segment || '').trim(),
            rig: String(it.rig || '').trim(),
            length: normL,
            width: normW,
            height: rawH,
            hasWeight,
            weight: hasWeight ? rawWeight : null,
            confidence,
            needsReview,
            reviewReason,
            notes: reviewReason,
          };
        })
      : [];

    sendJson(res, 200, {
      documentTitle: String(parsed.documentTitle || '').trim().slice(0, 120),
      trailerLicense: sanitizeTrailerLicense(parsed.trailerLicense),
      items,
    });
  } catch (err) {
    console.error('Vercel Extract CCU Error:', err);
    const { status, message } = getUpstreamErrorInfo(err);
    sendJson(res, status, { error: message });
  }
}
