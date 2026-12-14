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

    const promptText = `Oil & Gas offshore CCU inspection extractor. Extract CCU items from this nameplate, stencil, Load-Out List, or Packing Details sheet into JSON.
RULES:
1. Extract every real cargo row top-to-bottom. NEVER include "TOTAL ..." summary rows. Keep identical-size rows separate when serial numbers differ. Ignore NO./Qty integer columns.
2. If Type + Serial share one cell (e.g. "MINI CONTAINER AME6068"), split into type ("MINI CONTAINER") and serialNumber ("AME6068").
3. Dimensions in cm (1m=100cm, 1mm=0.1cm, 1ft=30.48cm):
   - L|W|H labeled or 3 columns (Col1|Col2|Col3): length=max(Col1,Col2), width=min(Col1,Col2), height=Col3.
   - 2 dimensions: length=max(d1,d2), width=min(d1,d2), height=0.
4. weight in kg (strip commas, 1t=1000kg, 1lb=0.4536kg). Return 0 if not shown.
5. segment/rig: "" unless clearly present in a cargo row column.
6. confidence: "high" | "medium" | "low". Set notes="" when confidence is "high"; otherwise brief ${lang === 'th' ? 'Thai' : 'English'} review note.
7. documentTitle: Full Loadout/Backload/ย้าย title (omit preceding date/OT/QAQC text, join wrapped lines like "... via GS Manisha"), or "".
8. trailerLicense: Printed/handwritten truck plate after ทะเบียน/Plate (e.g. "78-1440 / 78-1460 Bkk"), or "".`;

    const imageParts = [
      {
        inlineData: {
          mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
          data: base64Clean,
        },
      },
      { text: promptText },
    ];

    const responseSchema = {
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
    };

    let response;
    try {
      response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts: imageParts },
        config: {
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
