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
3. A printed or Excel Load-Out List / Cargo Manifest / Tally Sheet table (e.g. columns like NO | CCU type | Serial Number | Segment | Rig | MR | Dimension (CM)).

CRITICAL EXTRACTION RULES:
- For tables / Load-Out Lists: Extract EVERY single cargo row completely from top to bottom (including when rows repeat the same CCU type/dimensions, when NO resets across MR groups, or when MR is vertically merged). Do NOT skip or merge rows with different Serial Numbers.
- type: Exact cargo type name (e.g. "TOTE TANK", "PALLET CARRIER", "BASKET", "CONTAINER", "Workshop Container", "Half Height Basket", "Pipe Rack", "Loose Tool").
- serialNumber: Exact unit ID / Serial Number (e.g. "TXP-TTC-AAA-038", "CHR 00272", "BS0601241", "697988"). Empty string if not visible.
- segment: Segment code if present in the table (e.g. "CMT", "GSS", "Testing"), otherwise "".
- rig: Rig / destination / asset name if present (e.g. "GHTH", "COSL GIFT"), otherwise "".
- Dimensions in CENTIMETERS (cm) (convert 1 m = 100 cm, 1 mm = 0.1 cm, 1 ft = 30.48 cm):
  * If a Dimension (CM) column has 3 sub-columns (Col1 | Col2 | Col3, such as 125 | 110 | 190 or 155 | 155 | 120 or 189 | 183 | 146 or 160 | 186 | 287) WITHOUT explicit L/W/H headers on each sub-column, treat Col1 & Col2 as the 2D deck footprint (length & width) and Col3 as height—unless explicit column headers clearly label them otherwise! Return length = max(Col1, Col2), width = min(Col1, Col2), height = Col3.
  * If only 2 dimensions are given, ensure length >= width and set height = 0.
  * Return 0 for any dimension not readable.
- weight: Gross weight (MGW / Gross Wt) in KILOGRAMS (kg). If only Tare + Payload appear separately, sum them if both are shown. Convert tonnes (1 t = 1000 kg) or lbs (1 lb = 0.4536 kg). IMPORTANT: Many Load-Out Lists do NOT include a weight column—if no weight is shown in the photo/document, return weight: 0 (do NOT guess or invent a weight).
- confidence: "high", "medium", or "low".
- notes: Very short note in ${lang === 'th' ? 'Thai' : 'English'} ONLY if something needs operator review (e.g. if height > length so Col3 could be length, or if text is blurry/cutoff). Otherwise empty string "".
- documentTitle: If there is a sheet/document title or header mentioning Load out / Loadout / Backload / Back load / ย้าย (e.g. "Load out list to HD-139 (14 Nov 26)", "Backload from ..."), extract that exact title cleanly; otherwise "".`;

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

    const items = Array.isArray(parsed.items)
      ? parsed.items.map((it) => {
          const rawL = Math.max(0, Math.round(Number(it.length) || 0));
          const rawW = Math.max(0, Math.round(Number(it.width) || 0));
          const rawH = Math.max(0, Math.round(Number(it.height) || 0));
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
      items,
    });
  } catch (err) {
    console.error('Vercel Extract CCU Error:', err);
    const { status, message } = getUpstreamErrorInfo(err);
    sendJson(res, status, { error: message });
  }
}
