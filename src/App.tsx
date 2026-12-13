/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { 
  Truck, 
  RotateCcw, 
  Trash2, 
  FileText, 
  ChevronRight,
  ChevronLeft,
  Info,
  Maximize2,
  Box,
  Printer,
  Download,
  Phone,
  User,
  Hash,
  Sparkles,
  Loader2,
  Shield,
  RefreshCw,
  AlertTriangle,
  Menu,
  X,
  ZoomIn,
  Minimize2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { GoogleGenAI } from "@google/genai";
import { CargoItem, TrailerPlan } from './types';
import {
  packCargo,
  repackTrailerSpace,
  fillAllTrailerGaps,
  getUnplaceableItems,
  computeTrailerWeightMetrics,
  checkCargoCollision,
  isBasketItem,
  isLooseToolItem,
  MAX_OVERHANG_CM
} from './utils/packing';
import { translations, Language } from './translations';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

export default function App() {
  const [projectName, setProjectName] = useState('DECK_LOAD_PLAN');
  const [cargo, setCargo] = useState<CargoItem[]>([]);
  const [trailerWidth, setTrailerWidth] = useState(250);
  const [trailerLength, setTrailerLength] = useState(1200);
  const [trailerCapacity, setTrailerCapacity] = useState(25000);
  const [pasteValue, setPasteValue] = useState('');
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [allowOverhang, setAllowOverhang] = useState(true);
  const [allowLooseToolAlongsideBasket, setAllowLooseToolAlongsideBasket] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [manualPositions, setManualPositions] = useState<Record<string, { x: number, y: number }>>({});
  const [movedOutFrom, setMovedOutFrom] = useState<Record<string, number[]>>({});
  const [repackNotice, setRepackNotice] = useState<string | null>(null);
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [dragCollisionAlert, setDragCollisionAlert] = useState<{
    trailerId: string;
    activeId: string;
    collidingIds: string[];
    outOfBounds: boolean;
    overhangViolation: boolean;
  } | null>(null);
  const [dragResetNonce, setDragResetNonce] = useState<Record<string, number>>({});
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isMobileZoomed, setIsMobileZoomed] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  const [lang, setLang] = useState<Language>('th');
  const t = translations;

  useEffect(() => {
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
      if (window.innerWidth >= 1024) {
        setIsMobileDrawerOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isMobileOrTablet = viewportWidth < 1024;
  const fitDeckScale = useMemo(() => {
    if (!isMobileOrTablet) return 0.8;
    const availablePx = Math.max(250, viewportWidth - 68);
    const effectiveTrailerCm = trailerLength + (allowOverhang ? 150 : 0);
    return Math.min(0.8, Math.max(0.2, availablePx / effectiveTrailerCm));
  }, [isMobileOrTablet, viewportWidth, trailerLength, allowOverhang]);

  const activeDeckScale = isExporting ? 0.8 : (isMobileOrTablet && !isMobileZoomed ? fitDeckScale : 0.8);

  const showNotice = (msg: string) => {
    setRepackNotice(msg);
    setTimeout(() => {
      setRepackNotice(prev => (prev === msg ? null : prev));
    }, 3200);
  };

  const handleSidebarItemDragEnd = (itemId: string, event: any, info: any) => {
    setDraggedItemId(null);
    const x = info.point.x;
    const y = info.point.y;
    
    // Find if we dropped over a trailer card
    const elements = document.elementsFromPoint(x, y);
    const trailerCard = elements.find(el => el.classList.contains('trailer-card'));
    
    if (trailerCard) {
      const trailerId = trailerCard.getAttribute('data-trailer-id');
      if (trailerId) {
        const trailerIndex = trailers.findIndex(t => t.id === trailerId);
        const currentIdx = trailers.findIndex(t => t.items.some(i => i.id === itemId));
        if (trailerIndex !== -1) {
          if (currentIdx !== -1 && currentIdx !== trailerIndex) {
            setMovedOutFrom(prev => {
              const existing = (prev[itemId] || []).filter(idx => idx !== trailerIndex);
              if (!existing.includes(currentIdx)) existing.push(currentIdx);
              return { ...prev, [itemId]: existing };
            });
          }
          const currentTrailerMap = new Map<string, number>();
          trailers.forEach((t, idx) => {
            t.items.forEach(tItem => currentTrailerMap.set(tItem.id, idx));
          });
          setCargo(prev => prev.map(item => {
            if (item.id === itemId) {
              return { ...item, manualTrailerIndex: trailerIndex };
            }
            const assignedIdx = item.manualTrailerIndex ?? currentTrailerMap.get(item.id);
            return assignedIdx !== undefined ? { ...item, manualTrailerIndex: assignedIdx } : item;
          }));
          // Reset position for the newly moved item
          setManualPositions(pos => {
            const newPos = { ...pos };
            delete newPos[itemId];
            return newPos;
          });
        }
      }
    }
  };
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [trailerMetadata, setTrailerMetadata] = useState<Record<string, { license: string, driverName: string, driverPhone: string }>>({});
  const [aiAnalysis, setAiAnalysis] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const reportRef = useRef<HTMLDivElement>(null);

  // Form state for manual entry
  const [newItem, setNewItem] = useState<Partial<CargoItem>>({
    type: '',
    serialNumber: '',
    length: 0,
    width: 0,
    weight: 0,
    rig: 'COSL GIFT',
    segment: 'Testing'
  });

  const unplaceableItems = useMemo(() => {
    return getUnplaceableItems(cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity);
  }, [cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity]);

  const trailers = useMemo(() => {
    return packCargo(cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity, allowLooseToolAlongsideBasket);
  }, [cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity, allowLooseToolAlongsideBasket]);

  const handleAddItem = () => {
    if (newItem.type && newItem.length && newItem.width) {
      setCargo([...cargo, { 
        ...newItem, 
        id: Math.random().toString(36).substr(2, 9),
        weight: newItem.weight || 0
      } as CargoItem]);
      setNewItem({ type: '', serialNumber: '', length: 0, width: 0, weight: 0, rig: 'COSL GIFT', segment: 'Testing' });
    }
  };

  const handleRemoveItem = (id: string) => {
    setCargo(cargo.filter(item => item.id !== id));
  };

  const handleMoveItemToTrailer = (itemId: string, direction: 'prev' | 'next') => {
    const item = cargo.find(i => i.id === itemId);
    if (!item) return;

    let currentIdx = item.manualTrailerIndex;
    if (currentIdx === undefined) {
      currentIdx = trailers.findIndex(t => t.items.some(i => i.id === itemId));
    }

    if (currentIdx === -1) return;

    let nextIdx = direction === 'next' ? currentIdx + 1 : currentIdx - 1;
    if (nextIdx < 0) nextIdx = 0;

    if (nextIdx !== currentIdx) {
      setMovedOutFrom(prev => {
        const existing = (prev[itemId] || []).filter(idx => idx !== nextIdx);
        if (!existing.includes(currentIdx)) existing.push(currentIdx);
        return { ...prev, [itemId]: existing };
      });
    }

    setManualPositions(pos => {
      const newPos = { ...pos };
      delete newPos[itemId];
      return newPos;
    });

    const currentTrailerMap = new Map<string, number>();
    trailers.forEach((t, idx) => {
      t.items.forEach(tItem => currentTrailerMap.set(tItem.id, idx));
    });

    setCargo(prev => prev.map(i => {
      if (i.id === itemId) {
        return { ...i, manualTrailerIndex: nextIdx };
      }
      const assignedIdx = i.manualTrailerIndex ?? currentTrailerMap.get(i.id);
      return assignedIdx !== undefined ? { ...i, manualTrailerIndex: assignedIdx } : i;
    }));
  };

  const handleRepackTrailer = (trailerIndex: number) => {
    const { updatedCargo, movedCount, pulledItemIds } = repackTrailerSpace(
      cargo,
      trailerIndex,
      trailerWidth,
      trailerLength,
      allowOverhang,
      trailerCapacity,
      allowLooseToolAlongsideBasket,
      movedOutFrom
    );

    if (movedCount > 0) {
      setCargo(updatedCargo);
      setManualPositions(prev => {
        const next = { ...prev };
        pulledItemIds.forEach(id => delete next[id]);
        return next;
      });
      showNotice(t[lang].repackedItemsMsg.replace('{count}', String(movedCount)));
    } else {
      showNotice(t[lang].repackedNoFitMsg);
    }
  };

  const handleRepackAll = () => {
    const { updatedCargo, movedCount, pulledItemIds } = fillAllTrailerGaps(
      cargo,
      trailerWidth,
      trailerLength,
      allowOverhang,
      trailerCapacity,
      allowLooseToolAlongsideBasket,
      movedOutFrom
    );

    if (movedCount > 0) {
      setCargo(updatedCargo);
      setManualPositions(prev => {
        const next = { ...prev };
        pulledItemIds.forEach(id => delete next[id]);
        return next;
      });
      showNotice(t[lang].repackedItemsMsg.replace('{count}', String(movedCount)));
    } else {
      showNotice(t[lang].repackedNoFitMsg);
    }
  };

  const handleResetAutoOptimize = () => {
    setCargo(prev => prev.map(({ manualTrailerIndex, ...rest }) => rest));
    setManualPositions({});
    setMovedOutFrom({});
    showNotice(t[lang].resetAutoMsg);
  };

  const hasManualOverrides = useMemo(
    () => cargo.some(c => c.manualTrailerIndex !== undefined) || Object.keys(manualPositions).length > 0,
    [cargo, manualPositions]
  );

  const handleClearAll = () => {
    if (window.confirm(t[lang].confirmClear)) {
      setCargo([]);
      setManualPositions({});
      setMovedOutFrom({});
    }
  };

  const handlePasteData = () => {
    const lines = pasteValue.split('\n').map(l => l.trim()).filter(l => l);
    const newItems: CargoItem[] = [];
    
    lines.forEach(line => {
      // Pre-process line to clean up thousand separator commas in numbers (e.g., 1,230 -> 1230)
      // This ensures that they are not treated as CSV delimiters and are parsed correctly as numeric dimensions.
      const cleanedLine = line.replace(/(\d),(\d{3}(?!\d))/g, '$1$2');

      // Try tab first, then comma, then semicolon
      let parts = cleanedLine.split('\t');
      if (parts.length < 3) parts = cleanedLine.split(',');
      if (parts.length < 3) parts = cleanedLine.split(';');

      if (parts.length >= 3) {
        // Some users might have headers, we skip if it's not numbers
        const potentialL = parseFloat(parts[2]?.replace(/[^\d.]/g, ''));
        const potentialW = parseFloat(parts[3]?.replace(/[^\d.]/g, ''));
        
        if (!isNaN(potentialL) && !isNaN(potentialW)) {
          newItems.push({
            id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
            type: (parts[0] || 'Item').trim(),
            serialNumber: (parts[1] || '-').trim(),
            segment: '-',
            rig: '-',
            length: potentialL,
            width: potentialW,
            weight: parseFloat(parts[4]?.replace(/[^\d.]/g, '')) || 0
          });
        }
      }
    });

    if (newItems.length > 0) {
      setCargo([...cargo, ...newItems]);
      setPasteValue('');
      setShowPasteModal(false);
    }
  };

  const generateAIInsights = async () => {
    if (cargo.length === 0) return;
    setIsAnalyzing(true);
    try {
      // Robust API key detection for both AI Studio and Vercel/Vite environments
      const apiKey = process.env.GEMINI_API_KEY || (import.meta as any).env?.VITE_GEMINI_API_KEY;
      
      if (!apiKey) {
        throw new Error("GEMINI_API_KEY not found in environment variables.");
      }

      const ai = new GoogleGenAI({ apiKey });
      const prompt = `You are an expert in Heavy Vehicle Cargo Securement, strictly following SLB (Schlumberger) safety standards. 
Your task is to evaluate the match between a specific cargo and a trailer based on the manifest below and provide a comprehensive, safe loading and securing plan.

PROJECT: "${projectName}"
TRAILER DATA: Capacity ${trailerCapacity}kg per trailer, Dimensions ${trailerWidth}x${trailerLength}cm.
MANIFEST: ${JSON.stringify(cargo.map(i => ({ type: i.type, sn: i.serialNumber, dim: i.length + 'x' + i.width, wt: i.weight + 'kg' })))}
CURRENT PLAN: ${trailers.length} trailers utilized.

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
        model: "gemini-3-flash-preview",
        contents: prompt
      });
      
      setAiAnalysis(response.text);
    } catch (error: any) {
      console.error("AI Analysis Error:", error);
      setAiAnalysis(`Error: ${error.message || "Failed to generate AI insights."}`);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handlePrint = () => {
    try {
      if (cargo.length === 0) {
        showNotice(t[lang].manifestEmpty);
        return;
      }
      window.print();
    } catch (err) {
      console.error("Print failed:", err);
    }
  };

  const handleDownloadPDF = async () => {
    if (cargo.length === 0 || !reportRef.current) {
        showNotice(t[lang].inventoryEmpty);
        return;
    }

    setIsExporting(true);
    
    try {
      // Allow UI to stabilize
      await new Promise(r => setTimeout(r, 600));
      const pdf = new jsPDF({ orientation: 'l', unit: 'mm', format: 'a4', compress: true });
      const PAGE_W = 297;
      const PAGE_H = 210;
      const MARGIN_X = 10;
      const CONTENT_TOP = 20;
      const BOTTOM_LIMIT = PAGE_H - 9; // 201mm
      const MAX_W = PAGE_W - MARGIN_X * 2; // 277mm
      const MAX_H = BOTTOM_LIMIT - CONTENT_TOP; // 181mm

      // Capture all major report sections
      const sections = reportRef.current.querySelectorAll('.trailer-card, .ai-insights-section, .guidelines-section');
      const sectionsArray = Array.from(sections) as HTMLElement[];

      const capture = async (el: HTMLElement) => {
        const bedEl = el.querySelector('.trailer-bed') as HTMLElement | null;
        const bedWidth = bedEl ? parseFloat(bedEl.style.width || '960') : 960;
        const captureWidth = el.classList.contains('trailer-card')
          ? Math.max(1140, Math.ceil(bedWidth + 220))
          : 1140;

        return await html2canvas(el, {
          scale: 2.2,
          useCORS: true,
          logging: false,
          allowTaint: true,
          backgroundColor: '#FFFFFF',
          windowWidth: captureWidth + 100,
          onclone: (clonedDoc, clonedEl) => {
            clonedEl.style.width = `${captureWidth}px`;
            clonedEl.style.maxWidth = `${captureWidth}px`;
            clonedEl.style.margin = '0';
            clonedEl.style.boxShadow = 'none';

            // Compact the deck preview container so trailer fills the card without excessive blank space
            const deckContainers = clonedEl.querySelectorAll('.overflow-x-auto');
            deckContainers.forEach((dc) => {
              const container = dc as HTMLElement;
              container.style.minHeight = '0';
              container.style.overflow = 'visible';
              container.style.paddingTop = '44px';
              container.style.paddingBottom = '42px';
              container.style.paddingLeft = allowOverhang ? '32px' : '24px';
              container.style.paddingRight = allowOverhang ? '130px' : '24px';
            });

            // Boost card header & metadata readability
            const cardTitles = clonedEl.querySelectorAll('h4');
            cardTitles.forEach((h4) => {
              (h4 as HTMLElement).style.fontSize = '20px';
            });

            const metaRows = clonedEl.querySelectorAll('[class*="text-[10px]"]');
            metaRows.forEach((m) => {
              (m as HTMLElement).style.fontSize = '12px';
            });

            // Boost table readability
            const tables = clonedEl.querySelectorAll('table');
            tables.forEach((tbl) => {
              (tbl as HTMLElement).style.fontSize = '13px';
              tbl.querySelectorAll('th, td').forEach((cell) => {
                const c = cell as HTMLElement;
                c.style.fontSize = '13px';
                c.style.paddingTop = '7px';
                c.style.paddingBottom = '7px';
              });
            });

            // Boost ruler labels (0M, 1M, ...)
            const rulerTexts = clonedEl.querySelectorAll('.trailer-bed-ruler span, .absolute.-top-7 span');
            rulerTexts.forEach((rt) => {
              (rt as HTMLElement).style.fontSize = '11px';
            });

            // Reset any Framer Motion transforms on cargo cards and adapt text size to box size
            const cargoCards = clonedEl.querySelectorAll('.cargo-card');
            cargoCards.forEach((card) => {
              const c = card as HTMLElement;
              c.style.transform = 'none';
              c.style.webkitTransform = 'none';

              const boxW = parseFloat(c.style.width || '0') || c.offsetWidth;
              const boxH = parseFloat(c.style.height || '0') || c.offsetHeight;
              const pTags = c.querySelectorAll('.cargo-text-wrapper p');
              if (pTags.length >= 2) {
                const titleP = pTags[0] as HTMLElement;
                const serialP = pTags[1] as HTMLElement;
                if (boxH >= 90 && boxW >= 120) {
                  titleP.style.fontSize = '15px';
                  serialP.style.fontSize = '13px';
                } else if (boxH >= 50 && boxW >= 70) {
                  titleP.style.fontSize = '12px';
                  serialP.style.fontSize = '10px';
                } else {
                  titleP.style.fontSize = '9.5px';
                  serialP.style.fontSize = '8.5px';
                }
              }
            });

            // Style size and SLB metric badges robustly for html2canvas
            const sizeBadges = clonedEl.querySelectorAll('.trailer-bed-size-badge');
            sizeBadges.forEach((b) => {
              const badge = b as HTMLElement;
              badge.style.display = 'inline-block';
              badge.style.fontSize = '11px';
              badge.style.lineHeight = '1.2';
              badge.style.paddingTop = '4px';
              badge.style.paddingBottom = '4px';
              badge.style.paddingLeft = '9px';
              badge.style.paddingRight = '9px';
              badge.style.verticalAlign = 'middle';
              badge.style.textAlign = 'center';
            });

            // Style overhang badges and their parent containers robustly for html2canvas
            const overhangBadges = clonedEl.querySelectorAll('.overhang-badge');
            overhangBadges.forEach((b) => {
              const badge = b as HTMLElement;
              badge.style.display = 'inline-block';
              badge.style.verticalAlign = 'middle';
              badge.style.textAlign = 'center';
              badge.style.fontSize = '9.5px';
              badge.style.lineHeight = '1.2';
              badge.style.paddingTop = '4px';
              badge.style.paddingBottom = '4px';
              badge.style.paddingLeft = '8px';
              badge.style.paddingRight = '8px';
              badge.style.margin = '0 3px';
              badge.style.float = 'none';
              badge.style.boxSizing = 'border-box';

              const parent = badge.parentElement;
              if (parent) {
                parent.style.display = 'block';
                parent.style.textAlign = 'center';
                parent.style.width = '100%';
                parent.style.margin = '0 auto';
                parent.style.whiteSpace = 'nowrap';

                const grandparent = parent.parentElement;
                if (grandparent) {
                  grandparent.style.display = 'block';
                  grandparent.style.textAlign = 'center';
                  grandparent.style.width = '100%';
                  grandparent.style.left = '0';
                  grandparent.style.right = '0';
                }
              }
            });

            // Fix cargo card text overflows in html2canvas
            const wrappers = clonedEl.querySelectorAll('.cargo-text-wrapper');
            wrappers.forEach((wr) => {
              const wrapper = wr as HTMLElement;
              wrapper.style.overflow = 'visible';
              wrapper.style.height = '100%';
              wrapper.style.maxHeight = 'none';
              wrapper.style.display = 'flex';
              wrapper.style.flexDirection = 'column';
              wrapper.style.alignItems = 'center';
              wrapper.style.justifyContent = 'center';

              const pTags = wrapper.querySelectorAll('p');
              pTags.forEach((p) => {
                p.style.overflow = 'visible';
                p.style.lineHeight = '1.2';
                p.style.display = 'block';
                p.style.whiteSpace = 'normal';
                p.style.maxHeight = 'none';
                p.style.height = 'auto';
                p.style.paddingBottom = '1px';
              });
            });

            const allElements = clonedEl.getElementsByTagName('*');
            for (let j = 0; j < allElements.length; j++) {
              const subEl = allElements[j] as HTMLElement;
              if (subEl.classList.contains('no-print')) subEl.style.display = 'none';
              if (subEl.classList.contains('pdf-desktop-table')) subEl.style.display = 'block';
              if (subEl.classList.contains('pdf-mobile-list')) subEl.style.display = 'none';
              if (subEl.classList.contains('print:flex')) {
                subEl.style.display = 'flex';
                subEl.style.fontSize = '12px';
              }
              if (subEl.classList.contains('print:block')) subEl.style.display = 'block';

              const style = window.getComputedStyle(subEl);
              const isModern = (v: string) => v.includes('oklch') || v.includes('oklab');
              if (isModern(style.color)) subEl.style.color = '#1e293b';
              if (isModern(style.backgroundColor)) subEl.style.backgroundColor = '#ffffff';

              if (subEl instanceof HTMLInputElement && subEl.value) {
                const span = clonedDoc.createElement('span');
                span.innerText = subEl.value;
                span.style.fontSize = '12px';
                span.style.fontWeight = 'bold';
                subEl.parentNode?.replaceChild(span, subEl);
              }
            }
          }
        });
      };

      // Capture all sections first so we can paginate accurately with known totalPages
      const capturedItems: { imgData: string; w: number; h: number }[] = [];
      for (const sec of sectionsArray) {
        const canvas = await capture(sec);
        const imgData = canvas.toDataURL('image/jpeg', 0.9);
        const imgProps = pdf.getImageProperties(imgData);

        let w = MAX_W;
        let h = (imgProps.height * w) / imgProps.width;
        if (h > MAX_H) {
          const factor = MAX_H / h;
          h = MAX_H;
          w *= factor;
        }
        capturedItems.push({ imgData, w, h });
      }

      // Group captured items onto pages
      const pages: { items: { imgData: string; w: number; h: number; y: number }[] }[] = [];
      let currentPageItems: { imgData: string; w: number; h: number; y: number }[] = [];
      let cursorY = CONTENT_TOP;

      for (const item of capturedItems) {
        const gap = currentPageItems.length > 0 ? 6 : 0;
        if (currentPageItems.length > 0 && cursorY + gap + item.h > BOTTOM_LIMIT) {
          pages.push({ items: currentPageItems });
          currentPageItems = [];
          cursorY = CONTENT_TOP;
        }
        const yPos = currentPageItems.length > 0 ? cursorY + 6 : cursorY;
        currentPageItems.push({ ...item, y: yPos });
        cursorY = yPos + item.h;
      }
      if (currentPageItems.length > 0) {
        pages.push({ items: currentPageItems });
      }

      // Render pages
      const totalPages = pages.length;
      pages.forEach((page, pIdx) => {
        if (pIdx > 0) pdf.addPage('a4', 'l');
        pdf.setFontSize(14);
        pdf.setTextColor(30, 41, 59);
        pdf.text(`PROJECT: ${projectName.toUpperCase()}`, MARGIN_X, 11);
        pdf.setFontSize(9.5);
        pdf.setTextColor(100, 116, 139);
        pdf.text(
          `Loading Deck Plan - Page ${pIdx + 1}/${totalPages} | Date: ${new Date().toLocaleDateString()}`,
          MARGIN_X,
          16
        );

        page.items.forEach((item) => {
          const xPos = (PAGE_W - item.w) / 2;
          pdf.addImage(item.imgData, 'JPEG', xPos, item.y, item.w, item.h);
        });
      });

      pdf.save(`${projectName.replace(/\s+/g, '_')}_LOAD_PLAN.pdf`);
    } catch (error: any) {
      console.error('PDF Export Error:', error);
      showNotice('PDF Error: ' + error.message);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="min-h-screen lg:h-screen w-full flex flex-col lg:flex-row overflow-x-hidden lg:overflow-hidden bg-[#F0F2F5]">
      {/* Mobile Compact Top Navigation Bar */}
      <div className="lg:hidden sticky top-0 z-40 bg-slate-900 text-white px-3 py-2 flex items-center justify-between border-b border-white/10 shadow-md no-print">
        <button
          onClick={() => setIsMobileDrawerOpen(true)}
          className="min-h-[40px] px-3 rounded-lg bg-slate-800 border border-slate-700 flex items-center gap-2 text-xs font-bold active:scale-95 transition-transform"
        >
          <Menu size={16} className="text-amber-400" />
          <span>{t[lang].menuManifest}</span>
          {cargo.length > 0 && (
            <span className="bg-amber-500 text-slate-900 px-1.5 py-0.5 rounded text-[10px] font-black">
              {cargo.length}
            </span>
          )}
        </button>

        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-amber-500 rounded flex items-center justify-center font-black text-slate-900 text-xs">TL</div>
          <span className="font-bold text-sm tracking-tight hidden sm:inline">TrailerLoad Elite</span>
        </div>

        <div className="flex gap-1 bg-slate-800 p-0.5 rounded-lg border border-slate-700">
          <button onClick={() => setLang('en')} className={`min-h-[32px] px-2.5 text-[10px] font-black rounded ${lang === 'en' ? 'bg-amber-500 text-slate-900' : 'text-white/50'}`}>EN</button>
          <button onClick={() => setLang('th')} className={`min-h-[32px] px-2.5 text-[10px] font-black rounded ${lang === 'th' ? 'bg-amber-500 text-slate-900' : 'text-white/50'}`}>TH</button>
        </div>
      </div>

      {/* Mobile Drawer Backdrop */}
      {isMobileDrawerOpen && (
        <div
          onClick={() => setIsMobileDrawerOpen(false)}
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-[70] lg:hidden no-print"
        />
      )}

      <aside
        className={`sidebar flex flex-col shrink-0 text-white/90 transition-all duration-300 border-r border-white/5 no-print
          fixed inset-y-0 left-0 z-[80] w-[86vw] max-w-[340px] ${isMobileDrawerOpen ? 'translate-x-0' : '-translate-x-full'}
          lg:static lg:translate-x-0 lg:z-50 ${isSidebarCollapsed ? 'lg:w-16' : 'lg:w-[320px]'}`}
      >
        <button 
          onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          className="hidden lg:flex absolute -right-3 top-10 w-6 h-6 bg-amber-500 rounded-full items-center justify-center text-slate-900 shadow-xl z-50 border-2 border-white"
        >
          {isSidebarCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>

        <div className={`flex flex-col h-full overflow-hidden ${isSidebarCollapsed ? 'lg:items-center lg:py-6 p-4 sm:p-5' : 'p-4 sm:p-6'}`}>
          <div className="flex justify-between items-center mb-4 no-print">
             <div className="flex gap-1 bg-slate-800 p-0.5 rounded-lg border border-slate-700">
                <button onClick={() => setLang('en')} className={`px-2 py-1 text-[9px] font-black rounded ${lang === 'en' ? 'bg-amber-500 text-slate-900' : 'text-white/40'}`}>EN</button>
                <button onClick={() => setLang('th')} className={`px-2 py-1 text-[9px] font-black rounded ${lang === 'th' ? 'bg-amber-500 text-slate-900' : 'text-white/40'}`}>TH</button>
             </div>
             <button
               onClick={() => setIsMobileDrawerOpen(false)}
               className="lg:hidden min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-slate-800 border border-slate-700 text-white/80 hover:text-white"
               aria-label="Close menu"
             >
               <X size={18} />
             </button>
          </div>
          <div className={`flex items-center gap-3 mb-6 lg:mb-8 ${isSidebarCollapsed ? 'lg:opacity-0 lg:h-0 lg:mb-0' : 'opacity-100'}`}>
            <div className="w-10 h-10 bg-amber-500 rounded flex items-center justify-center font-black text-slate-900 shrink-0">TL</div>
            {(!isSidebarCollapsed || isMobileOrTablet) && (
              <div>
                <h1 className="font-bold text-lg leading-tight">TrailerLoad Elite</h1>
                <span className="text-[10px] text-white/40 uppercase font-bold">{t[lang].engineeringEdition}</span>
              </div>
            )}
          </div>

          <div className={`flex-1 overflow-y-auto space-y-6 scrollbar-hide ${isSidebarCollapsed ? 'lg:hidden block' : 'block'}`}>
             <section className="space-y-4">
                <h3 className="text-[10px] text-white/40 uppercase font-bold">{t[lang].projectInformation}</h3>
                <input 
                  placeholder={t[lang].projectNamePlaceholder}
                  className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500"
                  value={projectName}
                  onChange={e => setProjectName(e.target.value)}
                />
                <button 
                  onClick={generateAIInsights}
                  disabled={isAnalyzing || cargo.length === 0}
                  className={`w-full py-2.5 rounded-lg text-[10px] font-black uppercase flex items-center justify-center gap-2 transition-all ${isAnalyzing ? 'bg-slate-700 text-white/50' : 'bg-gradient-to-r from-amber-500 to-orange-600 text-slate-900'}`}
                >
                  {isAnalyzing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                  {isAnalyzing ? t[lang].analyzing : t[lang].getAiInsights}
                </button>
                {aiAnalysis && (
                  <div className="bg-white/5 border border-white/10 rounded-lg p-3 text-[10px] leading-relaxed text-white/70 italic whitespace-pre-wrap">
                    <div className="flex justify-between mb-1 border-b border-white/5 pb-1">
                      <span className="text-amber-500 font-black uppercase">{t[lang].aiInsightsTitle}</span>
                      <button onClick={() => setAiAnalysis(null)} className="opacity-40 hover:opacity-100">✕</button>
                    </div>
                    {aiAnalysis}
                  </div>
                )}
             </section>

             <section className="space-y-3">
                <h3 className="text-[10px] text-white/40 uppercase font-bold">{t[lang].manageManifest}</h3>
                <button
                  onClick={() => {
                    setShowPasteModal(true);
                    setIsMobileDrawerOpen(false);
                  }}
                  className="w-full bg-slate-800 border border-slate-700 hover:border-amber-500 rounded py-2.5 text-xs font-bold flex items-center justify-center gap-2 min-h-[42px]"
                >
                  <FileText size={14} className="text-amber-500" /> {t[lang].importExcel}
                </button>
             </section>

             <section className="space-y-3">
                <h3 className="text-[10px] text-white/40 uppercase font-bold">{t[lang].addIndividualItem}</h3>
                <input placeholder={t[lang].itemType} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500" value={newItem.type} onChange={e => setNewItem({...newItem, type: e.target.value})} />
                <input placeholder={t[lang].serialNumber} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500" value={newItem.serialNumber} onChange={e => setNewItem({...newItem, serialNumber: e.target.value})} />
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" placeholder={t[lang].length} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500" value={newItem.length || ''} onChange={e => setNewItem({...newItem, length: Number(e.target.value)})} />
                  <input type="number" placeholder={t[lang].width} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500" value={newItem.width || ''} onChange={e => setNewItem({...newItem, width: Number(e.target.value)})} />
                </div>
                <input type="number" placeholder={t[lang].weight} className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm outline-none focus:border-amber-500" value={newItem.weight || ''} onChange={e => setNewItem({...newItem, weight: Number(e.target.value)})} />
                <button onClick={handleAddItem} className="w-full bg-amber-500 hover:bg-amber-400 text-slate-900 font-bold py-2.5 rounded text-sm transition-all min-h-[42px]">{t[lang].addToManifest}</button>
             </section>

             <section className="lg:flex-1 lg:overflow-hidden flex flex-col lg:min-h-[200px]">
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-[10px] text-white/40 uppercase font-bold">{t[lang].loadlist} ({cargo.length})</h3>
                  <button onClick={handleClearAll} className="text-[10px] text-white font-bold uppercase px-3 py-1.5 rounded bg-[#a05b19] hover:bg-[#8a4e15] shadow-lg transition-all">{t[lang].clearAll}</button>
                </div>
                <div className="space-y-6 lg:overflow-y-auto lg:flex-1 pr-1 lg:pr-2 scrollbar-hide">
                  {trailers.map((trailer, tIdx) => (
                    <div 
                      key={trailer.id || tIdx} 
                      data-trailer-id={trailer.id} 
                      className={`trailer-card space-y-2 p-1 rounded-xl transition-all ${draggedItemId ? 'bg-slate-800/40 ring-1 ring-amber-500/20 shadow-inner' : ''}`}
                    >
                      <div className="flex items-center gap-2 px-1 py-1">
                        <Truck size={12} className={draggedItemId ? 'text-amber-400 animate-pulse' : 'text-amber-500'} />
                        <h4 className={`text-[10px] uppercase font-black tracking-wider transition-colors ${draggedItemId ? 'text-amber-400' : 'text-amber-500/80'}`}>{t[lang].trailer} {tIdx + 1}</h4>
                        <div className="flex-1 h-px bg-slate-700/50"></div>
                      </div>
                      <div className="space-y-1.5 pl-3 border-l border-slate-800 ml-1">
                        {trailer.items.map(item => (
                    <motion.div 
                      key={item.id} 
                      drag={!isMobileOrTablet}
                      dragSnapToOrigin
                      onDragStart={() => setDraggedItemId(item.id)}
                      onDragEnd={(e, info) => handleSidebarItemDragEnd(item.id, e, info)}
                      className={`rounded-lg p-2.5 border flex justify-between items-center group lg:cursor-grab lg:active:cursor-grabbing z-[60] transition-colors ${draggedItemId === item.id ? 'bg-amber-500/30 border-amber-500 scale-105 shadow-xl ring-2 ring-amber-500/50' : 'bg-slate-800/80 border-slate-700 shadow-sm'}`}
                    >
                      <div className="min-w-0 pr-2 pointer-events-none">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <div className={`w-1.5 h-1.5 rounded-full ${item.weight && item.weight > 10000 ? 'bg-red-500' : 'bg-amber-500'}`}></div>
                          <p className="text-[11px] font-black text-white truncate leading-tight uppercase">{item.type}</p>
                        </div>
                        <p className="text-[9px] text-white/50 leading-tight font-mono tracking-tighter">{item.serialNumber} • {item.length}x{item.width}cm • {item.weight}kg</p>
                      </div>
                      <button onClick={() => handleRemoveItem(item.id)} className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 bg-red-500/20 text-red-400 hover:bg-red-500 hover:text-white p-2 lg:p-1 rounded transition-all relative z-10 shrink-0" aria-label={t[lang].delete}>
                        <Trash2 size={12} className="lg:w-2.5 lg:h-2.5" />
                      </button>
                    </motion.div>
                        ))}
                        {trailer.items.length === 0 && (
                          <p className="text-[9px] text-slate-600 italic py-1 pl-2">{t[lang].emptyDeck}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
             </section>
          </div>
        </div>

        {isSidebarCollapsed && (
          <div className="hidden lg:flex mt-auto p-4 flex-col gap-4 items-center border-t border-white/5">
             <button onClick={() => setShowPasteModal(true)} className="text-white/40 hover:text-white"><FileText size={20} /></button>
             <button onClick={handleClearAll} className="text-white/40 hover:text-red-400"><RotateCcw size={20} /></button>
          </div>
        )}
      </aside>

      <main className="flex-1 flex flex-col bg-[#F0F2F5] px-3 py-4 sm:p-6 lg:p-8 lg:overflow-y-auto min-w-0">
        <header className="flex flex-col xl:flex-row xl:justify-between xl:items-end gap-4 mb-5 lg:mb-8">
           <div className="min-w-0">
              <p className="text-[11px] text-gray-500 uppercase tracking-widest font-bold mb-1 truncate">{t[lang].projectName} {projectName.toUpperCase()}</p>
              <div className="flex flex-col lg:flex-row lg:items-center gap-3 lg:gap-4">
                <h2 className="text-2xl sm:text-3xl font-black text-slate-900 leading-tight">{t[lang].deckMasterPlan}</h2>
                <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-2 bg-white rounded-xl border border-gray-200 p-2 sm:px-3 shadow-sm w-full xl:w-auto">
                   <div className="flex flex-col items-center py-0.5">
                     <span className="text-[9px] text-gray-400 font-bold uppercase">{t[lang].length.split(' ')[0]}</span>
                     <input type="number" value={trailerLength} onChange={(e) => setTrailerLength(Number(e.target.value))} className="bg-transparent font-mono text-sm font-black w-full sm:w-14 text-center outline-none" />
                   </div>
                   <div className="hidden sm:block w-px h-6 bg-gray-100 mx-1"></div>
                   <div className="flex flex-col items-center py-0.5 border-x border-gray-100 sm:border-x-0">
                     <span className="text-[9px] text-gray-400 font-bold uppercase">{t[lang].width.split(' ')[0]}</span>
                     <input type="number" value={trailerWidth} onChange={(e) => setTrailerWidth(Number(e.target.value))} className="bg-transparent font-mono text-sm font-black w-full sm:w-12 text-center outline-none" />
                   </div>
                   <div className="hidden sm:block w-px h-6 bg-gray-100 mx-1"></div>
                   <div className="flex flex-col items-center py-0.5">
                     <span className="text-[9px] text-gray-400 font-bold uppercase">SWL (kg)</span>
                     <input type="number" value={trailerCapacity} onChange={(e) => setTrailerCapacity(Number(e.target.value))} className="bg-transparent font-mono text-sm font-black w-full sm:w-16 text-center outline-none" />
                   </div>
                   <div className="hidden sm:block w-px h-6 bg-gray-100 mx-1"></div>
                   <button 
                     onClick={() => setAllowOverhang(!allowOverhang)}
                     className={`col-span-3 sm:col-span-1 flex sm:flex-col items-center justify-between sm:justify-center px-3 sm:px-2 py-1.5 sm:py-1 rounded-lg transition-colors border sm:border-0 ${allowOverhang ? 'bg-amber-50 border-amber-200' : 'bg-gray-50 border-gray-100'}`}
                   >
                     <span className="text-[9px] sm:text-[8px] text-gray-500 font-bold uppercase">{t[lang].overhang}</span>
                     <span className={`text-[10px] font-black whitespace-nowrap ${allowOverhang ? 'text-amber-600' : 'text-gray-400'}`}>{allowOverhang ? '1.5M / 70% / 3" GAP' : 'OFF'}</span>
                   </button>
                   <div className="hidden sm:block w-px h-6 bg-gray-100 mx-1"></div>
                   <button 
                     onClick={() => setAllowLooseToolAlongsideBasket(!allowLooseToolAlongsideBasket)}
                     className={`col-span-3 sm:col-span-1 flex sm:flex-col items-center justify-between sm:justify-center px-3 sm:px-2 py-1.5 sm:py-1 rounded-lg transition-colors border sm:border-0 ${allowLooseToolAlongsideBasket ? 'bg-blue-50 border-blue-200' : 'bg-gray-50 border-gray-100'}`}
                   >
                     <span className="text-[9px] sm:text-[8px] text-gray-500 font-bold uppercase">{t[lang].alongsideBasket}</span>
                     <span className={`text-[10px] font-black ${allowLooseToolAlongsideBasket ? 'text-blue-600' : 'text-gray-400'}`}>{allowLooseToolAlongsideBasket ? 'ON' : 'OFF'}</span>
                   </button>
                </div>
              </div>
           </div>
           <div className="flex flex-wrap gap-2 no-print items-center w-full xl:w-auto">
              {trailers.length > 1 && (
                <button
                  onClick={handleRepackAll}
                  className="flex-1 sm:flex-none justify-center min-h-[42px] bg-amber-500 hover:bg-amber-400 text-slate-900 px-3.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-black flex items-center gap-1.5 shadow-sm transition-all whitespace-nowrap"
                >
                  <RefreshCw size={15} /> {t[lang].repackAll}
                </button>
              )}
              {hasManualOverrides && (
                <button
                  onClick={handleResetAutoOptimize}
                  title={t[lang].resetAuto}
                  className="flex-1 sm:flex-none justify-center min-h-[42px] bg-white border border-gray-200 hover:border-amber-400 hover:bg-amber-50 text-slate-700 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold flex items-center gap-1.5 transition-all whitespace-nowrap"
                >
                  <RotateCcw size={15} /> {t[lang].resetAuto}
                </button>
              )}
              <button onClick={handlePrint} className="flex-1 sm:flex-none justify-center min-h-[42px] bg-white border border-gray-200 px-4 sm:px-5 py-2 rounded-lg text-xs sm:text-sm font-bold flex items-center gap-1.5 hover:bg-gray-50 whitespace-nowrap"><Printer size={16} /> {t[lang].print}</button>
              <button disabled={isExporting} onClick={handleDownloadPDF} className="flex-1 sm:flex-none justify-center min-h-[42px] bg-blue-600 text-white px-4 sm:px-5 py-2 rounded-lg text-xs sm:text-sm font-bold flex items-center gap-1.5 hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap">
                {isExporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} {t[lang].pdf}
              </button>
           </div>
        </header>

        <div ref={reportRef} className="flex-1 space-y-5 sm:space-y-8 p-0 sm:p-2 lg:p-4 bg-[#F0F2F5] min-w-0">
          <div className="hidden print:block mb-8 border-b-2 border-slate-900 pb-4">
             <div className="flex justify-between items-start">
               <div>
                 <h1 className="text-3xl font-black text-slate-900 uppercase leading-none">{t[lang].deckMasterPlan}</h1>
                 <p className="text-sm font-bold text-slate-500 mt-2">{t[lang].projectName} {projectName || '-'}</p>
               </div>
               <div className="text-right">
                 <p className="text-[10px] font-bold text-slate-400">DATE: {new Date().toLocaleDateString()}</p>
                 <div className="mt-2 text-xs font-black bg-slate-900 text-white px-3 py-1 rounded inline-block">
                    {trailerWidth}cm x {trailerLength}cm BED
                 </div>
               </div>
             </div>
          </div>

          {unplaceableItems.length > 0 && (
            <div className="no-print bg-red-50 border-2 border-red-200 rounded-2xl p-5 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                  <AlertTriangle size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-sm font-black text-red-800 mb-2">
                    {t[lang].unplaceableTitle} ({unplaceableItems.length})
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {unplaceableItems.map(({ item, reason }) => {
                      const reasonLabel =
                        reason === 'width'
                          ? t[lang].reasonWidth
                          : reason === 'length'
                          ? t[lang].reasonLength
                          : t[lang].reasonWeight;
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 bg-white border border-red-200 rounded-lg px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-black text-slate-900 truncate">
                              {item.type} {item.serialNumber ? `(${item.serialNumber})` : ''}
                            </p>
                            <p className="text-[11px] text-red-600 font-bold">
                              {item.length}x{item.width}cm • {item.weight}kg — {reasonLabel}
                            </p>
                          </div>
                          <button
                            onClick={() => handleRemoveItem(item.id)}
                            className="text-red-500 hover:text-white hover:bg-red-600 p-1.5 rounded-md transition-colors shrink-0"
                            title={t[lang].delete}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {trailers.map((trailer, tIdx) => {
            const meta = trailerMetadata[trailer.id] || { license: '', driverName: '', driverPhone: '' };
            const updateMeta = (f: keyof typeof meta, v: string) => setTrailerMetadata(p => ({...p, [trailer.id]: {...meta, [f]: v}}));
            const effectiveItems = trailer.items.map(it => {
              const mPos = manualPositions[it.id];
              return {
                id: it.id,
                x: mPos ? mPos.x : it.x,
                y: mPos ? mPos.y : it.y,
                width: it.width,
                length: it.length,
                weight: it.weight || 0
              };
            });
            const weightMetrics = computeTrailerWeightMetrics(effectiveItems, trailer.width, trailer.length);
            const hasWeightIssue =
              weightMetrics.totalWeight > 0 &&
              (weightMetrics.is6050Violated || weightMetrics.isTailHeavy || weightMetrics.isLateralOffCenter);
            return (
              <div key={trailer.id} data-trailer-id={trailer.id} className={`trailer-card bg-white rounded-2xl border transition-all overflow-hidden flex flex-col ${draggedItemId ? 'ring-2 ring-amber-500/10 border-amber-200 shadow-amber-900/5' : 'border-gray-200 shadow-xl'}`}>
                <div className="px-4 py-4 sm:px-6 lg:px-8 lg:py-5 border-b border-gray-100 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                   <div className="flex items-start sm:items-center gap-3 sm:gap-4 grow min-w-0">
                      <div className="w-10 h-10 sm:w-12 sm:h-12 bg-slate-50 border border-gray-100 rounded-xl flex items-center justify-center text-slate-400 shrink-0"><Truck size={20} className="sm:w-6 sm:h-6" /></div>
                      <div className="flex-1 min-w-0">
                         <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 mb-2">
                            <h4 className="font-black text-slate-900 text-base sm:text-lg shrink-0">{t[lang].trailer} {tIdx + 1}</h4>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 no-print flex-1 max-w-md">
                               <input placeholder={t[lang].license} className="bg-slate-50 border border-gray-200 p-1.5 px-2.5 rounded text-xs w-full min-h-[34px]" value={meta.license} onChange={e => updateMeta('license', e.target.value)} />
                               <input placeholder={t[lang].driver} className="bg-slate-50 border border-gray-200 p-1.5 px-2.5 rounded text-xs w-full min-h-[34px]" value={meta.driverName} onChange={e => updateMeta('driverName', e.target.value)} />
                               <input placeholder={t[lang].phone} className="bg-slate-50 border border-gray-200 p-1.5 px-2.5 rounded text-xs w-full min-h-[34px]" value={meta.driverPhone} onChange={e => updateMeta('driverPhone', e.target.value)} />
                            </div>
                         </div>
                         <div className="hidden print:flex gap-4 text-[10px] text-slate-700 font-bold mb-1.5 p-1.5 bg-slate-50 rounded border border-slate-100">
                           <div className="flex items-center gap-1"><span className="text-slate-400">{t[lang].licenseLabel}</span> {meta.license || '-'}</div>
                           <div className="flex items-center gap-1"><span className="text-slate-400">{t[lang].driverLabel}</span> {meta.driverName || '-'}</div>
                           <div className="flex items-center gap-1"><span className="text-slate-400">{t[lang].phoneLabel}</span> {meta.driverPhone || '-'}</div>
                         </div>
                         <div className="text-[10px] sm:text-[11px] text-slate-500 font-bold flex flex-wrap gap-x-2.5 gap-y-1.5 items-center">
                            <span className="flex items-center gap-1"><Box size={11} className="text-slate-400" /> {trailer.items.length} {t[lang].units}</span>
                            <span className="trailer-bed-size-badge text-slate-900 bg-slate-100 px-2 py-0.5 rounded border border-slate-200 font-black inline-block align-middle text-center">{trailer.width}x{trailer.length} cm {t[lang].bed}</span>
                            <span className="flex items-center gap-1"><Hash size={11} className="text-slate-400" /> {t[lang].payload}: {trailer.totalWeight} / {trailer.capacity} kg</span>
                            {weightMetrics.totalWeight > 0 && (
                              <>
                                <span
                                  className={`trailer-bed-size-badge px-2 py-0.5 rounded border font-black inline-block align-middle text-center ${
                                    weightMetrics.is6050Violated
                                      ? 'bg-red-50 text-red-700 border-red-300'
                                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  }`}
                                >
                                  {t[lang].rule6050}: {weightMetrics.center50Pct.toFixed(0)}%
                                  {weightMetrics.is6050Violated ? ` (${t[lang].rule6050Warn})` : ''}
                                </span>
                                <span
                                  className={`trailer-bed-size-badge px-2 py-0.5 rounded border font-black inline-block align-middle text-center ${
                                    weightMetrics.isTailHeavy || weightMetrics.isLateralOffCenter
                                      ? 'bg-amber-50 text-amber-800 border-amber-300'
                                      : 'bg-slate-50 text-slate-700 border-slate-200'
                                  }`}
                                >
                                  {t[lang].cogLabel}: {weightMetrics.cogYPct.toFixed(0)}%
                                  {weightMetrics.isTailHeavy
                                    ? ` (${t[lang].tailHeavyWarn})`
                                    : weightMetrics.isLateralOffCenter
                                    ? ` (${t[lang].lateralOffCenterWarn})`
                                    : !hasWeightIssue
                                    ? ` • ${t[lang].slbOk}`
                                    : ''}
                                </span>
                              </>
                            )}
                         </div>
                      </div>
                   </div>
                   <div className="flex items-center justify-between lg:justify-end gap-3 sm:gap-4 w-full lg:w-auto pt-3 lg:pt-0 border-t lg:border-t-0 border-gray-100 shrink-0">
                      {tIdx < trailers.length - 1 ? (
                        <button
                          onClick={() => handleRepackTrailer(tIdx)}
                          className="no-print min-h-[38px] bg-amber-50 hover:bg-amber-500 text-amber-700 hover:text-slate-900 border border-amber-200 px-3 py-1.5 rounded-lg text-xs font-black flex items-center gap-1.5 transition-all shadow-xs"
                        >
                          <RefreshCw size={13} /> {t[lang].repackTrailer}
                        </button>
                      ) : <span className="lg:hidden" />}
                      <div className="text-right">
                         <p className="text-[10px] text-gray-400 font-bold uppercase">Efficiency: <span className="text-blue-600">{trailer.fillPercentage.toFixed(1)}%</span></p>
                         <div className="w-28 sm:w-32 h-2 bg-gray-100 rounded-full mt-1 overflow-hidden"><div className="h-full bg-blue-500" style={{width:`${trailer.fillPercentage}%`}}/></div>
                      </div>
                   </div>
                </div>

                {/* Mobile Deck Zoom Control */}
                <div className="lg:hidden no-print flex items-center justify-between px-4 py-2 bg-slate-900/5 border-b border-gray-100">
                  <span className="text-[11px] font-bold text-slate-500">
                    {trailer.length} × {trailer.width} cm
                  </span>
                  <button
                    onClick={() => setIsMobileZoomed(z => !z)}
                    className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white border border-gray-200 text-slate-700 text-[11px] font-bold flex items-center gap-1.5 shadow-2xs"
                  >
                    {isMobileZoomed ? <Minimize2 size={13} /> : <ZoomIn size={13} />}
                    {isMobileZoomed ? t[lang].fitDeck : t[lang].zoomDeck}
                  </button>
                </div>

                <div className={`px-3 pt-10 pb-10 sm:p-8 flex items-center ${isMobileOrTablet && !isMobileZoomed ? 'justify-start sm:justify-center overflow-x-hidden' : 'justify-start xl:justify-center overflow-x-auto'} bg-slate-900/5 relative group min-h-[160px] sm:min-h-[300px] lg:min-h-[400px]`}>
                  <div className="relative shrink-0" style={{width: `${trailer.length * activeDeckScale}px`}}>
                    {/* Ruler / Meter Markers - Moved outside of trailer-bed to prevent clipping when allowOverhang is false */}
                    <div className="absolute -top-6 sm:-top-7 left-0 flex w-full">
                      {Array.from({ length: Math.floor(trailer.length / 100) + 1 }).map((_, idx) => {
                        const showLabel = activeDeckScale >= 0.42 || idx % 2 === 0;
                        return (
                          <div key={idx} className="absolute flex flex-col items-center" style={{ left: `${idx * 100 * activeDeckScale}px` }}>
                            {showLabel && (
                              <span className="text-[8px] sm:text-[9px] font-black text-slate-500 leading-none mb-1 whitespace-nowrap">
                                {idx}M
                              </span>
                            )}
                            <div className={`w-px bg-slate-500/40 ${showLabel ? 'h-2 sm:h-2.5' : 'h-1.5 mt-3'}`}></div>
                          </div>
                        );
                      })}
                    </div>
                    
                    <div
                      className="trailer-bed shadow-2xl relative rounded bg-slate-900 border-2 sm:border-4 border-slate-950 box-content"
                      style={{
                        width: `${trailer.length * activeDeckScale}px`,
                        height: `${trailer.width * activeDeckScale}px`,
                        overflow: allowOverhang ? 'visible' : 'hidden'
                      }}
                    >
                    <div
                      className="absolute inset-0 opacity-5 pointer-events-none"
                      style={{
                        backgroundImage: 'linear-gradient(white 1px, transparent 1px), linear-gradient(90deg, white 1px, transparent 1px)',
                        backgroundSize: `${Math.max(8, 25 * (activeDeckScale / 0.8))}px ${Math.max(8, 25 * (activeDeckScale / 0.8))}px`
                      }}
                    ></div>
                    {trailer.items.map((item) => {
                      const mPos = manualPositions[item.id];
                      const dX = mPos ? mPos.x : item.x;
                      const dY = mPos ? mPos.y : item.y;
                      const isB = isBasketItem(item);
                      const isLT = isLooseToolItem(item);
                      const isR = item.type.toLowerCase().includes('rack');
                      const isC = item.type.toLowerCase().includes('container') || item.type.toLowerCase().includes('ccu');

                      const onDeckLength = Math.max(0, trailer.length - dY);
                      const supportPct = Math.min(100, (onDeckLength / item.length) * 100);
                      const isOverhanging = dY + item.length > trailer.length;
                      const overhangDist = Math.max(0, (dY + item.length) - trailer.length);

                      const isActiveCollision =
                        dragCollisionAlert?.trailerId === trailer.id &&
                        dragCollisionAlert?.activeId === item.id;
                      const isSiblingCollision =
                        dragCollisionAlert?.trailerId === trailer.id &&
                        dragCollisionAlert?.collidingIds.includes(item.id);
                      const hasCollisionHighlight = isActiveCollision || isSiblingCollision;

                      const siblingItems = effectiveItems.filter(ei => ei.id !== item.id);
                      const boxPxW = item.length * activeDeckScale;
                      const boxPxH = item.width * activeDeckScale;
                      const isCompactBox = boxPxW < 55 || boxPxH < 28;

                      return (
                        <motion.div
                          drag
                          dragMomentum={false}
                          dragConstraints={{
                            left: -dY * activeDeckScale,
                            top: -dX * activeDeckScale,
                            right: (trailer.length + (allowOverhang ? Math.min(MAX_OVERHANG_CM, item.length * 0.3) : 0) - item.length - dY) * activeDeckScale,
                            bottom: (trailer.width - item.width - dX) * activeDeckScale
                          }}
                          onDrag={(_, inf) => {
                            const nextX = dX + inf.offset.y / activeDeckScale;
                            const nextY = dY + inf.offset.x / activeDeckScale;
                            const col = checkCargoCollision(
                              item.id,
                              nextX,
                              nextY,
                              item.width,
                              item.length,
                              siblingItems,
                              trailer.width,
                              trailer.length,
                              allowOverhang
                            );
                            if (col.collidingIds.length > 0 || col.outOfBounds || col.overhangViolation) {
                              setDragCollisionAlert({
                                trailerId: trailer.id,
                                activeId: item.id,
                                ...col
                              });
                            } else {
                              setDragCollisionAlert(prev => (prev?.activeId === item.id ? null : prev));
                            }
                          }}
                          onDragEnd={(_, inf) => {
                            setDragCollisionAlert(null);
                            const nextX = dX + inf.offset.y / activeDeckScale;
                            const nextY = dY + inf.offset.x / activeDeckScale;
                            const col = checkCargoCollision(
                              item.id,
                              nextX,
                              nextY,
                              item.width,
                              item.length,
                              siblingItems,
                              trailer.width,
                              trailer.length,
                              allowOverhang
                            );
                            if (col.collidingIds.length > 0 || col.outOfBounds || col.overhangViolation) {
                              setDragResetNonce(prev => ({ ...prev, [item.id]: (prev[item.id] || 0) + 1 }));
                              showNotice(t[lang].dragCollisionWarn);
                              return;
                            }
                            setManualPositions(p => ({ ...p, [item.id]: { x: nextX, y: nextY } }));
                          }}
                          key={`${item.id}-${dragResetNonce[item.id] || 0}-${activeDeckScale}`}
                          className={`cargo-card touch-none absolute border sm:border-2 overflow-visible flex flex-col items-center justify-center p-0.5 cursor-move transition-colors active:scale-95 group/cargo
                            ${hasCollisionHighlight ? '!border-red-600 ring-4 ring-red-500/75 z-50' : ''}
                            ${isB ? 'bg-amber-400 border-amber-600 text-amber-900' : isLT ? 'bg-emerald-500 border-emerald-700 text-white' : isR ? 'bg-orange-500 border-orange-700 text-white' : isC ? 'bg-blue-500 border-blue-700 text-white' : 'bg-slate-400 border-slate-500 text-slate-900'}`}
                          style={{left: `${dY * activeDeckScale}px`, top: `${dX * activeDeckScale}px`, width: `${boxPxW}px`, height: `${boxPxH}px`}}
                        >
                          <div className="cargo-text-wrapper flex flex-col items-center justify-center w-full px-0.5 overflow-hidden text-center pointer-events-none select-none">
                            <p className={`${isCompactBox ? 'text-[6px] leading-tight truncate' : 'text-[8px] sm:text-[11px] leading-normal mb-0.5 break-words'} font-black uppercase w-full text-center`} style={isCompactBox ? undefined : {wordBreak: 'break-all'}}>{item.type}</p>
                            {!isCompactBox && (
                              <p className="text-[7px] sm:text-[9px] font-extrabold opacity-95 break-all w-full text-center leading-normal" style={{wordBreak: 'break-all'}}>{item.serialNumber}</p>
                            )}
                          </div>

                          {isActiveCollision && (
                            <div className="no-print absolute -top-5 left-1/2 -translate-x-1/2 bg-red-600 text-white text-[9px] font-black px-2 py-0.5 rounded shadow-md whitespace-nowrap pointer-events-none z-50">
                              {t[lang].dragGapAlert}
                            </div>
                          )}
                          
                          {isOverhanging && (
                            <div className="absolute -bottom-6 sm:-bottom-7 left-0 w-full flex flex-col items-center gap-0.5 pointer-events-none">
                              <div className="flex gap-1 items-center justify-center">
                                <span className={`overhang-badge text-[6px] sm:text-[7px] font-black px-1 sm:px-1.5 py-0.5 rounded shadow-sm whitespace-nowrap inline-block align-middle text-center ${supportPct < 70 ? 'bg-red-600 text-white animate-pulse' : 'bg-slate-800 text-white'}`}>
                                  {t[lang].support} {supportPct.toFixed(0)}%
                                </span>
                                <span className={`overhang-badge text-[6px] sm:text-[7px] font-black px-1 sm:px-1.5 py-0.5 rounded shadow-sm whitespace-nowrap border inline-block align-middle text-center ${overhangDist > MAX_OVERHANG_CM ? 'bg-red-600 text-white border-red-400 animate-pulse' : 'bg-amber-500 text-slate-900 border-amber-600'}`}>
                                  {t[lang].overhangDist} {(overhangDist/100).toFixed(2)}m
                                </span>
                              </div>
                            </div>
                          )}
                          
                          <div className="hidden sm:flex absolute top-0 right-0 gap-0.5 opacity-0 group-hover/cargo:opacity-100 transition-opacity no-print">
                            <button 
                              onClick={(e) => { e.stopPropagation(); handleMoveItemToTrailer(item.id, 'prev'); }} 
                              className="bg-slate-700 text-white p-0.5 hover:bg-slate-600 rounded-bl"
                              title="Move to Previous Trailer"
                            >
                              <ChevronLeft size={10}/>
                            </button>
                            <button 
                              onClick={(e) => { e.stopPropagation(); handleMoveItemToTrailer(item.id, 'next'); }} 
                              className="bg-slate-700 text-white p-0.5 hover:bg-slate-600"
                              title="Move to Next Trailer"
                            >
                              <ChevronRight size={10}/>
                            </button>
                            <button 
                              onClick={(e) => { e.stopPropagation(); handleRemoveItem(item.id); }} 
                              className="bg-red-600 text-white p-0.5 hover:bg-red-500"
                              title="Delete Item"
                            >
                              <Trash2 size={10}/>
                            </button>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="px-4 sm:px-6 lg:px-8 py-3 sm:py-4 bg-gray-50/50 border-t border-gray-100 text-[10px]">
                  {/* Mobile Card List */}
                  <div className="pdf-mobile-list sm:hidden divide-y divide-gray-200/70 no-print">
                    {trailer.items.map(item => (
                      <div key={item.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-black text-slate-900 truncate">{item.serialNumber || '-'}</p>
                          <p className="text-[11px] text-slate-600 font-semibold truncate">{item.type}</p>
                          <p className="text-[10px] text-slate-400 font-mono tabular-nums mt-0.5">
                            {item.length}x{item.width} cm • {item.weight} kg
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => handleMoveItemToTrailer(item.id, 'prev')}
                            className="min-h-[36px] px-2.5 rounded-lg bg-white border border-gray-200 text-slate-600 font-bold text-[11px] active:bg-gray-100"
                          >
                            {t[lang].prev}
                          </button>
                          <button
                            onClick={() => handleMoveItemToTrailer(item.id, 'next')}
                            className="min-h-[36px] px-2.5 rounded-lg bg-white border border-gray-200 text-slate-600 font-bold text-[11px] active:bg-gray-100"
                          >
                            {t[lang].next}
                          </button>
                          <button
                            onClick={() => handleRemoveItem(item.id)}
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-red-50 border border-red-200 text-red-600 active:bg-red-100"
                            aria-label={t[lang].delete}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Desktop / Print / PDF Table */}
                  <div className="pdf-desktop-table hidden sm:block print:block overflow-x-auto">
                    <table className="w-full text-left">
                      <thead className="text-gray-400 uppercase font-black"><tr className="border-b border-gray-200"><th>{t[lang].series}</th><th>{t[lang].type}</th><th className="text-right">{t[lang].dim}</th><th className="text-right">{t[lang].weight}</th><th className="text-right no-print">{t[lang].action}</th></tr></thead>
                      <tbody>
                        {trailer.items.map(item => (
                          <tr key={item.id} className="border-b border-gray-100 last:border-0 hover:bg-white/50">
                            <td className="py-2 font-black">{item.serialNumber}</td>
                            <td>{item.type}</td>
                            <td className="text-right tabular-nums">{item.length}x{item.width}</td>
                            <td className="text-right tabular-nums">{item.weight}</td>
                            <td className="text-right no-print">
                              <div className="flex justify-end gap-2">
                                <button onClick={() => handleMoveItemToTrailer(item.id, 'prev')} className="text-slate-400 hover:text-slate-600 font-bold">{t[lang].prev}</button>
                                <button onClick={() => handleMoveItemToTrailer(item.id, 'next')} className="text-slate-400 hover:text-slate-600 font-bold">{t[lang].next}</button>
                                <button onClick={() => handleRemoveItem(item.id)} className="text-red-400 hover:text-red-600 font-bold ml-2">{t[lang].delete}</button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })}

          {/* AI Insights Section in PDF/Print */}
          {aiAnalysis && (
            <div className="ai-insights-section bg-white border-2 border-amber-100 rounded-2xl p-4 sm:p-6 shadow-sm print:shadow-none break-inside-avoid mt-6 sm:mt-8">
              <h3 className="text-sm font-black text-amber-600 uppercase mb-4 flex items-center gap-2">
                <Sparkles size={16} /> {t[lang].aiInsightsTitle}
              </h3>
              <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap font-medium border-l-4 border-amber-500 pl-4 py-1">
                {aiAnalysis}
              </div>
            </div>
          )}

          {/* Global Guidelines Section for PDF/Print */}
          <div className="guidelines-section px-4 py-6 sm:px-8 sm:py-8 bg-white border border-gray-200 rounded-2xl shadow-xl mt-6 sm:mt-8">
             <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8">
               <div className="space-y-3">
                  <h5 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-2 border-b border-gray-100 pb-2">
                    <Shield className="text-amber-500" size={14} /> {t[lang].slbGuidelines}
                  </h5>
                  <ul className="text-[10px] text-slate-600 font-bold space-y-2">
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].wllReq}</span></li>
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].weightDistRule}</span></li>
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].minTieDowns}</span></li>
                  </ul>
               </div>
               <div className="space-y-3">
                  <h5 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-2 border-b border-gray-100 pb-2">{t[lang].blockingBracing}</h5>
                  <ul className="text-[10px] text-slate-600 font-bold space-y-2">
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].blockingHeadboard}</span></li>
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].blockingTimber}</span></li>
                  </ul>
               </div>
               <div className="space-y-3">
                  <h5 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-2 border-b border-gray-100 pb-2">{t[lang].overhangRules}</h5>
                  <ul className="text-[10px] text-slate-600 font-bold space-y-2">
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].maxOH}</span></li>
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].flagLights}</span></li>
                  </ul>
               </div>
               <div className="space-y-3">
                  <h5 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-2 border-b border-gray-100 pb-2">{t[lang].liftingOperations}</h5>
                  <ul className="text-[10px] text-slate-600 font-bold space-y-2">
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].safetyGap}</span></li>
                    <li className="flex gap-2"><span>•</span> <span>{t[lang].cranePath}</span></li>
                  </ul>
               </div>
             </div>
          </div>
        </div>
      </main>

      <AnimatePresence>
        {showPasteModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6">
            <motion.div initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} onClick={()=>setShowPasteModal(false)} className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" />
            <motion.div initial={{opacity:0, scale:0.95}} animate={{opacity:1, scale:1}} exit={{opacity:0, scale:0.95}} className="relative w-full max-w-2xl bg-white rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden max-h-[92vh]">
              <div className="px-5 py-4 sm:px-10 sm:py-8 border-b border-gray-100">
                <h2 className="text-lg sm:text-2xl font-black text-slate-900 flex items-center gap-3"><Maximize2 className="text-amber-500 shrink-0" /> {t[lang].spreadsheetImport}</h2>
                <p className="text-xs sm:text-sm text-gray-500 mt-1.5 sm:mt-2">{t[lang].requiredOrder} <span className="font-mono text-blue-600 font-bold text-xs">Type | Serial | Length | Width | Weight</span></p>
              </div>
              <div className="p-4 sm:p-8 overflow-y-auto"><textarea className="w-full h-44 sm:h-64 border-2 border-slate-100 bg-slate-50/50 rounded-xl sm:rounded-2xl p-4 sm:p-6 font-mono text-xs sm:text-sm outline-none focus:border-amber-500 focus:bg-white transition-all shadow-inner" placeholder="Workshop Container	09-009	Testing	COSL GIFT	490	244..." value={pasteValue} onChange={e => setPasteValue(e.target.value)} /></div>
              <div className="px-5 py-4 sm:px-10 sm:py-6 bg-slate-50 flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
                <span className="text-[10px] text-slate-400 font-bold uppercase">{t[lang].units}: {pasteValue.split('\n').filter(l=>l.trim()).length}</span>
                <div className="flex gap-3 justify-end">
                  <button onClick={()=>setShowPasteModal(false)} className="min-h-[40px] px-4 text-sm font-bold text-slate-500">{t[lang].cancel}</button>
                  <button disabled={!pasteValue.trim()} onClick={handlePasteData} className="min-h-[40px] bg-slate-900 text-white rounded-xl px-6 sm:px-10 py-2 text-sm font-bold disabled:opacity-50">{t[lang].importManifest}</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {repackNotice && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className="fixed bottom-4 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 sm:max-w-md z-[110] bg-slate-900 text-white px-4 py-3 rounded-xl shadow-2xl border border-amber-500/40 flex items-center gap-3 text-xs font-bold no-print"
          >
            <RefreshCw size={14} className="text-amber-400 shrink-0" />
            <span>{repackNotice}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
