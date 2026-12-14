import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI, Type } from '@google/genai';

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

function getUpstreamErrorInfo(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const status = e?.statusCode || e?.status || 500;
  const rawMessage = e?.message || 'Gemini API request failed.';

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

    const promptText = `You are an Oil & Gas logistics and offshore CCU (Cargo Carrying Unit) inspection engineer.
Analyze this image carefully. The image may show:
1. A metal DNV 2.7-1 / ISO / CSC nameplate, stencil, or cargo tag on a single CCU (Basket, Tote Tank, Pallet Carrier, Half-Height, Container, Skid, Pipe Rack, Tool Box, Drum Rack, etc.).
2. A physical CCU unit with stenciled serial number, dimensions, or weight painted on the frame/door.
3. A printed/Excel Load-Out List or Email Packing Details sheet (e.g. "NO. | CCU type | Serial Number | Segment | Rig | MR | Dimension (CM)" OR "NO. | Qty | PACKAGE TYPE | DIMENSION (CM) [L | W | H] | WEIGHT (KG)").

CRITICAL EXTRACTION RULES:
- Extract EVERY real cargo row from top to bottom. NEVER include "TOTAL ..." / summary footer rows (e.g. "TOTAL 1 PACKAGE") as a cargo item. Do NOT skip rows with identical type/dimensions when serial numbers differ, and ignore leading NO. or Qty integer columns (e.g. "1 | 1 | ...").
- Combined Type + Serial in a single column (e.g. PACKAGE TYPE = "MINI CONTAINER AME6068"):
  * Split cleanly into type ("MINI CONTAINER") and serialNumber ("AME6068")! Separate the trailing serial/unit code from the cargo category name whenever both appear in the same cell or bullet point.
- type: Cargo category name only (e.g. "MINI CONTAINER", "TOTE TANK", "PALLET CARRIER", "BASKET", "CONTAINER", "Workshop Container", "Pipe Rack", "Loose Tool").
- serialNumber: Exact unit ID / Serial Number (e.g. "AME6068", "TXP-TTC-AAA-038", "CHR 00272", "BS0601241", "697988"). Empty string if not visible.
- segment: Segment code if present (e.g. "CMT", "GSS", "Testing"), otherwise "". Note: If header says "(GSS)" or similar in route without a Segment column, leave segment "" unless clearly a cargo row column.
- rig: Rig / vessel / destination / asset name if present in the table (e.g. "GHTH", "COSL GIFT"), otherwise "".
- Dimensions in CENTIMETERS (cm) (convert 1 m = 100 cm, 1 mm = 0.1 cm, 1 ft = 30.48 cm):
  * If DIMENSION (CM) explicitly labels sub-columns as L | W | H (e.g. L=159, W=185.6, H=292.3): return length = max(L, W), width = min(L, W), height = H.
  * If DIMENSION (CM) has 3 unlabeled sub-columns (Col1 | Col2 | Col3): treat Col1 & Col2 as deck footprint (length = max(Col1, Col2), width = min(Col1, Col2)) and Col3 as height.
  * If only 2 dimensions are given, set length = max(d1, d2), width = min(d1, d2), height = 0.
- weight: Gross weight in KILOGRAMS (kg) (strip commas like 1,560.00 -> 1560). Convert tonnes (1 t = 1000 kg) or lbs (1 lb = 0.4536 kg). If no weight is shown in the document, return weight: 0 (do NOT guess).
- confidence: "high", "medium", or "low".
- notes: Very short note in ${lang === 'th' ? 'Thai' : 'English'} ONLY if something needs operator review (e.g. blurry text or unusual dimensions). Otherwise "".
- documentTitle: Extract any dispatch/sheet title containing Loadout / Load out / Backload / Back load / ย้าย (including multi-line wraps like "Loadout from HIB to Ranong Port (GSS) via GS Manisha" — omit preceding date/OT/QAQC text before "Loadout"/"Backload"). Empty string "" if none.
- trailerLicense: If a truck/trailer license plate is written or printed on the document (e.g. handwritten "ทะเบียน : 78-1440 / 78-1460 Bkk"), extract just the plate text ("78-1440 / 78-1460 Bkk"); otherwise "".`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
              data: base64Clean,
            },
          },
          { text: promptText },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            documentTitle: { type: Type.STRING },
            trailerLicense: { type: Type.STRING },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  type: { type: Type.STRING },
                  serialNumber: { type: Type.STRING },
                  segment: { type: Type.STRING },
                  rig: { type: Type.STRING },
                  length: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                  weight: { type: Type.NUMBER },
                  confidence: { type: Type.STRING },
                  notes: { type: Type.STRING },
                },
              },
            },
          },
        },
      },
    });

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
        weight?: number;
        confidence?: string;
        notes?: string;
      }>;
    };

    const roundDim = (n: unknown) => Math.max(0, Math.round((Number(n) || 0) * 10) / 10);

    const items = Array.isArray(parsed.items)
      ? parsed.items.map((it) => {
          const rawL = roundDim(it.length);
          const rawW = roundDim(it.width);
          const rawH = roundDim(it.height);
          const normL = rawL > 0 && rawW > 0 ? Math.max(rawL, rawW) : rawL;
          const normW = rawL > 0 && rawW > 0 ? Math.min(rawL, rawW) : rawW;
          return {
            type: String(it.type || 'CCU').trim(),
            serialNumber: String(it.serialNumber || '').trim(),
            segment: String(it.segment || '').trim(),
            rig: String(it.rig || '').trim(),
            length: normL,
            width: normW,
            height: rawH,
            weight: Math.max(0, Math.round(Number(it.weight) || 0)),
            confidence: it.confidence === 'high' || it.confidence === 'medium' ? it.confidence : 'low',
            notes: String(it.notes || '').trim(),
          };
        })
      : [];

    sendJson(res, 200, {
      documentTitle: String(parsed.documentTitle || '').trim(),
      trailerLicense: String(parsed.trailerLicense || '').trim(),
      items,
    });
  } catch (err) {
    console.error('Vercel Extract CCU Error:', err);
    const { status, message } = getUpstreamErrorInfo(err);
    sendJson(res, status, { error: message });
  }
}
