import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '15mb' }));

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw Object.assign(
      new Error('GEMINI_API_KEY is not configured. Please check your key in Settings > Secrets.'),
      { statusCode: 500 }
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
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
      message: 'API key is invalid or unauthorized. Please verify your key in Settings > Secrets.',
    };
  }
  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'API quota exceeded. Please wait a moment or upgrade your API key in Settings > Secrets.',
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

app.post('/api/extract-ccu', async (req, res) => {
  try {
    const body = (req.body || {}) as ExtractCcuBody;
    const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
    const lang = body.language === 'en' ? 'en' : 'th';
    const scanMode = body.scanMode === 'accurate' ? 'accurate' : 'fast';

    if (!rawBase64) {
      res.status(400).json({ error: 'Missing image data.' });
      return;
    }
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: `Unsupported image format: ${mimeType}` });
      return;
    }

    const base64Clean = rawBase64.replace(/^data:[^;]+;base64,/, '');
    if (base64Clean.length > 14 * 1024 * 1024) {
      res.status(400).json({ error: 'Image size is too large. Please capture a smaller photo.' });
      return;
    }

    const ai = createGeminiClient();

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
      // Reject standalone 9-10 digit Thai mobile/landline phone numbers starting with 0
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

    res.json({
      documentTitle: String(parsed.documentTitle || '').trim().slice(0, 120),
      trailerLicense: sanitizeTrailerLicense(parsed.trailerLicense),
      items,
    });
  } catch (err) {
    console.error('Extract CCU Error:', err);
    const { status, message } = getUpstreamErrorInfo(err);
    res.status(status).json({ error: message });
  }
});

interface AiInsightsBody {
  projectName?: string;
  trailerCapacity?: number;
  trailerWidth?: number;
  trailerLength?: number;
  cargo?: Array<{
    type?: string;
    serialNumber?: string;
    length?: number;
    width?: number;
    weight?: number;
  }>;
  trailerCount?: number;
}

app.post('/api/ai-insights', async (req, res) => {
  try {
    const body = (req.body || {}) as AiInsightsBody;
    const cargo = Array.isArray(body.cargo) ? body.cargo : [];
    if (cargo.length === 0) {
      res.status(400).json({ error: 'Manifest is empty.' });
      return;
    }

    const ai = createGeminiClient();
    const projectName = String(body.projectName || 'DECK_LOAD_PLAN');
    const trailerCapacity = Number(body.trailerCapacity) || 25000;
    const trailerWidth = Number(body.trailerWidth) || 250;
    const trailerLength = Number(body.trailerLength) || 1200;
    const trailerCount = Number(body.trailerCount) || 1;

    const prompt = `You are an expert in Heavy Vehicle Cargo Securement, strictly following SLB (Schlumberger) safety standards. 
Your task is to evaluate the match between a specific cargo and a trailer based on the manifest below and provide a comprehensive, safe loading and securing plan.

PROJECT: "${projectName}"
TRAILER DATA: Capacity ${trailerCapacity}kg per trailer, Dimensions ${trailerWidth}x${trailerLength}cm.
MANIFEST: ${JSON.stringify(cargo.map((i) => ({ type: i.type, sn: i.serialNumber, dim: `${i.length}x${i.width}`, wt: `${i.weight}kg` })))}
CURRENT PLAN: ${trailerCount} trailers utilized.

STRICT SLB SECUREMENT RULES (MANDATORY):
1. WEIGHT & DISTRIBUTION: 
   - CoG (Center of Gravity): Must be on longitudinal centerline and as low as possible. Heavy items at the bottom.
   - 60/50 Rule: Max 60% weight on center 50% of deck length.
   - Overhang: Max 1.5 meters from trailer rear. STRICT RULE: At least 70% of the cargo length must be supported on the trailer deck. Strictly PROHIBITED to place cargo on the Tail Roller.
   - Safety Gap: Maintain a mandatory 3-inch (approx. 7.5cm) gap between all cargo items to ensure safe crane operation and avoid snagging.
   - Blocking: Placing cargo against the front end structure (headboard) or other cargo reduces required tie-down capacity by 50%.
   - Aggregate WLL Calculation: Must calculate and show that Aggregate WLL is at least 50% of the cargo weight.

2. EQUIPMENT & FRICTION:
   - ONLY Ratchet type load binders. 'Break Over' binders are PROHIBITED.
   - Wood Dunnage: Width must ALWAYS be greater than height. Never place wood vertically.
   - Friction Mats: Mandatory under all items. Steel-on-Steel (0.26 CoF) vs Rubber Mats (0.56 CoF). Note: Total securement load is reduced when using rubber mats.
   - Grade 70 chains minimum 3/8" (10mm).

3. SPECIFIC CARGO HANDLING:
   - ISO Containers / CCUs: Use Twist locks (max 12mm horiz/10mm vert play) or X-pattern Direct Tie-down. LOADED units = TOP STRAPPING PROHIBITED.
   - Wheeled Equipment: Direct tie-downs plus wheel blocking (wooden blocks) is mandatory.
   - Round Pipes: Must be on dunnage, aligned (not staggered), pushed against headboard. Double wrap for loose pipes. Secure each layer.
   - Pallets / Big Bags (FIBC): Arrange tightly (bundling). Pyramid stacking (1 unit on top of 4 bottom units). Min 2 straps for front/back rows, 1 strap for middle.

4. SECURING QUANTITIES:
   - Min 2 tie-downs for first 3 meters, plus 1 for every additional 3 meters or fraction.
   - Weight rule: 1 tie-down for every 4,500kg if weight rule > length rule.

5. FORCES (Dynamics): System must withstand: 0.8g Forward (Braking), 0.5g Rearward (Acceleration), 0.5g Lateral (Cornering), 0.2g Upward (Bumps).

OUTPUT FORMAT (Must be in Thai):
1. สรุปความปลอดภัย (Safety Summary): [ปลอดภัย / ต้องแก้ไข / ไม่ปลอดภัย]
2. การจัดวางและการกระจายน้ำหนัก (Positioning & Weight Distribution): วิเคราะห์ CoG, กฎ 60/50 และการยื่นเหลื่อม (Overhang/Tail Roller)
3. การคำนวณ WLL และจำนวนสายรัด (WLL & Tie-down Calculation): แสดงการคำนวณ aggregate WLL 50% และจำนวนสายรัดตามกฎความยาว/น้ำหนัก
4. อุปกรณ์และการจัดการแรงเสียดทาน (Equipment & Friction): เน้นเรื่องแผ่นยางรอง (Friction Mats) และการจัดวางไม้หมอน (Dunnage)
5. วิธีการรัดตรึงเฉพาะทาง (Specific Securing Strategy): เจาะจงตามประเภทสินค้า (ตู้ CCU, ท่อ, รถล้อ) ตามกฎ SLB
6. ข้อควรระวังพิเศษสำหรับ SLB (SLB Critical Precautions)

Keep the technical terminology accurate but the explanation clear for field operators.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
    });

    res.json({ text: response.text ?? '' });
  } catch (err) {
    console.error('AI Insights Error:', err);
    const { status, message } = getUpstreamErrorInfo(err);
    res.status(status).json({ error: message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
