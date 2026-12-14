import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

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

function getUpstreamErrorInfo(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; statusCode?: number; message?: string };
  const status = e?.statusCode || e?.status || 500;
  const rawMessage = e?.message || 'Gemini API request failed.';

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
}

app.post('/api/extract-ccu', async (req, res) => {
  try {
    const body = (req.body || {}) as ExtractCcuBody;
    const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
    const lang = body.language === 'en' ? 'en' : 'th';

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

    res.json({
      documentTitle: String(parsed.documentTitle || '').trim(),
      trailerLicense: String(parsed.trailerLicense || '').trim(),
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
