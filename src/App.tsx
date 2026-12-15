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
  Minimize2,
  Camera,
  Upload,
  CheckCircle2,
  Plus,
  Zap
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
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
  isToteTankItem,
  MAX_OVERHANG_CM
} from './utils/packing';
import { translations, Language } from './translations';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

const isLoadoutOrBackloadTitle = (title: string | null | undefined): boolean => {
  if (!title) return false;
  return /(load\s*-?\s*out|back\s*-?\s*load|ย้าย)/i.test(title);
};

const roundDim1 = (val: number): number => Math.round(val * 10) / 10;

const extractLoadoutTitleFromLine = (text: string): string | null => {
  const match = text.match(/(load\s*-?\s*out|back\s*-?\s*load|ย้าย)/i);
  if (!match || match.index === undefined) return null;
  return text.slice(match.index).replace(/\s+/g, ' ').trim();
};

const splitCombinedTypeAndSerial = (rawText: string): { type: string; serialNumber: string } => {
  const cleaned = rawText.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { type: '', serialNumber: '' };
  const parts = cleaned.split(' ');
  if (parts.length < 2) return { type: cleaned, serialNumber: '' };
  const lastToken = parts[parts.length - 1];
  const isDimensionOrUnit = /^\d+(?:\.\d+)?(?:ft|cm|mm|m|kg|kgs|t|ton|tons|l|ltr|gal)$/i.test(lastToken);
  const looksLikeSerial = !isDimensionOrUnit && /\d/.test(lastToken) && /^[A-Z0-9][A-Z0-9\-_/]*$/i.test(lastToken);
  if (looksLikeSerial) {
    return {
      type: parts.slice(0, -1).join(' ').trim(),
      serialNumber: lastToken
    };
  }
  return { type: cleaned, serialNumber: '' };
};

export default function App() {
  const [projectName, setProjectName] = useState('DECK_LOAD_PLAN');
  const [cargo, setCargo] = useState<CargoItem[]>([]);
  const [trailerWidth, setTrailerWidth] = useState(250);
  const [trailerLength, setTrailerLength] = useState(1200);
  const [trailerCapacity, setTrailerCapacity] = useState(25000);
  const [pasteValue, setPasteValue] = useState('');
  const [pasteDocumentTitle, setPasteDocumentTitle] = useState<string | null>(null);
  const [pasteTrailerLicense, setPasteTrailerLicense] = useState<string | null>(null);
  const [pasteRows, setPasteRows] = useState<Array<{
    id: string;
    type: string;
    serialNumber: string;
    segment?: string;
    rig?: string;
    length: number;
    width: number;
    height?: number;
    weight: number;
  }>>([]);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [allowOverhang, setAllowOverhang] = useState(true);
  const [allowLooseToolAlongsideBasket, setAllowLooseToolAlongsideBasket] = useState(false);
  const [maxToteTanksPerTrailer, setMaxToteTanksPerTrailer] = useState<number>(8);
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
  const [activeDeckDragPos, setActiveDeckDragPos] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const deckDragCleanupRef = useRef<(() => void) | null>(null);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isMobileZoomed, setIsMobileZoomed] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [scanMode, setScanMode] = useState<'fast' | 'accurate'>('fast');
  const [isScanningPhoto, setIsScanningPhoto] = useState(false);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanDocumentTitle, setScanDocumentTitle] = useState<string | null>(null);
  const [scanTrailerLicense, setScanTrailerLicense] = useState<string | null>(null);
  const [scannedItems, setScannedItems] = useState<Array<{
    id: string;
    type: string;
    serialNumber: string;
    segment?: string;
    rig?: string;
    length: number;
    width: number;
    height?: number;
    hasWeight?: boolean;
    weight: number | null;
    confidence: 'high' | 'medium' | 'low';
    needsReview?: boolean;
    reviewReason?: string;
    notes: string;
  }>>([]);
  const lastPhotoFileRef = useRef<File | null>(null);
  const cameraCaptureInputRef = useRef<HTMLInputElement | null>(null);
  const galleryUploadInputRef = useRef<HTMLInputElement | null>(null);
  const [lang, setLang] = useState<Language>('th');
  const t = translations;

  useEffect(() => {
    return () => {
      deckDragCleanupRef.current?.();
    };
  }, []);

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
    return packCargo(cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity, allowLooseToolAlongsideBasket, maxToteTanksPerTrailer);
  }, [cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity, allowLooseToolAlongsideBasket, maxToteTanksPerTrailer]);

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
      movedOutFrom,
      maxToteTanksPerTrailer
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
      movedOutFrom,
      maxToteTanksPerTrailer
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

  const handlePasteTextChange = (text: string) => {
    setPasteValue(text);
    const lines = text.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim().length > 0);
    if (lines.length === 0) {
      setPasteRows([]);
      setPasteDocumentTitle(null);
      setPasteTrailerLicense(null);
      return;
    }

    const splitCols = (line: string): string[] => {
      const cleaned = line.replace(/(\d),(\d{3}(?!\d))/g, '$1$2');
      if (cleaned.includes('\t')) return cleaned.split('\t').map(c => c.trim());
      if (cleaned.includes(',')) return cleaned.split(',').map(c => c.trim());
      if (cleaned.includes(';')) return cleaned.split(';').map(c => c.trim());
      return cleaned.split(/\s{2,}/).map(c => c.trim());
    };

    const isNumericCell = (val: string): boolean => /^\d+(?:\.\d+)?$/.test(val.replace(/,/g, '').trim());
    const parseDimTriple = (val: string): number[] | null => {
      const m = val.trim().match(/^(\d+(?:\.\d+)?)\s*[xX×*]\s*(\d+(?:\.\d+)?)(?:\s*[xX×*]\s*(\d+(?:\.\d+)?))?$/);
      if (!m) return null;
      return [parseFloat(m[1]), parseFloat(m[2]), ...(m[3] ? [parseFloat(m[3])] : [])].filter(n => !isNaN(n));
    };

    let hasWeightHeader = false;
    let hasDimHeader = false;
    let detectedTitle: string | null = null;
    let expectTitleContinuation = false;
    let detectedLicense: string | null = null;
    const dataLines: string[] = [];

    for (const line of lines) {
      const trimmedLine = line.trim();
      const cols = splitCols(line);
      const nonEmptyCols = cols.filter(Boolean);
      const joinedClean = nonEmptyCols.join(' ').trim();
      const joinedLower = joinedClean.toLowerCase();

      // Detect trailer license line (e.g. "ทะเบียน : 78-1440 / 78-1460 Bkk")
      const licenseMatch = trimmedLine.match(/^(?:ทะเบียน(?:\s*รถ)?|license(?:\s*plate)?|truck\s*plate)\s*[:：\-]\s*(.+)$/i);
      if (licenseMatch && licenseMatch[1]) {
        detectedLicense = licenseMatch[1].trim();
        expectTitleContinuation = false;
        continue;
      }

      // Append wrapped continuation line of Loadout/Backload title (e.g. "... via\nGS Manisha")
      const hasDimNumbersAtEnd = cols.filter(c => isNumericCell(c)).length >= 2 && nonEmptyCols.length >= 4;
      if (
        expectTitleContinuation &&
        detectedTitle &&
        nonEmptyCols.length === 1 &&
        !/^[•●▪\-\*]/.test(trimmedLine) &&
        !hasDimNumbersAtEnd &&
        trimmedLine.length <= 60 &&
        !/^(?:via\s*:|activity\s*date\s*:|packing\s*details?|ot\s*ibase|manpower)/i.test(trimmedLine)
      ) {
        detectedTitle = `${detectedTitle} ${trimmedLine}`.replace(/\s+/g, ' ').trim();
        expectTitleContinuation = /(via|to|from|-|:)$/i.test(detectedTitle);
        continue;
      }
      expectTitleContinuation = false;

      // Detect Loadout / Backload document banner lines (strip leading day/date before keyword)
      if (
        !detectedTitle &&
        isLoadoutOrBackloadTitle(joinedClean) &&
        !hasDimNumbersAtEnd &&
        !joinedLower.includes('serial number')
      ) {
        detectedTitle = extractLoadoutTitleFromLine(joinedClean) || joinedClean;
        expectTitleContinuation = /(via|to|from|-|:)$/i.test(detectedTitle);
        continue;
      }

      // Skip email dispatch headers, bulleted summaries, Packing Details banner, L/W/H sub-headers, and TOTAL footer rows
      if (
        /^(?:ot\s*ibase\b|manpower|qaqc\b|packing\s*details?\b|activity\s*date\s*:|via\s*:)/i.test(trimmedLine) ||
        (/^[•●▪\-\*]\s+/.test(trimmedLine) && !hasDimNumbersAtEnd) ||
        /^total\b/i.test(joinedLower) ||
        /^grand\s*total\b/i.test(joinedLower) ||
        (nonEmptyCols.length >= 2 && nonEmptyCols.length <= 4 && nonEmptyCols.every(c => /^[lwh]$/i.test(c)))
      ) {
        continue;
      }

      // Skip Excel / Packing Details header rows
      if (
        joinedLower.includes('package type') ||
        joinedLower.includes('ccu type') ||
        (joinedLower.includes('type') && joinedLower.includes('serial')) ||
        (joinedLower.includes('dimension') && (joinedLower.includes('weight') || joinedLower.includes('serial') || /\bno\.?\b/i.test(joinedLower)))
      ) {
        if (joinedLower.includes('weight') || joinedLower.includes('wt') || joinedLower.includes('kg') || joinedLower.includes('น้ำหนัก')) {
          hasWeightHeader = true;
        }
        if (joinedLower.includes('dimension')) {
          hasDimHeader = true;
        }
        continue;
      }
      dataLines.push(line);
    }

    setPasteDocumentTitle(detectedTitle);
    setPasteTrailerLicense(detectedLicense);

    const parsed = dataLines.map((line, idx) => {
      const rawCols = splitCols(line);
      while (rawCols.length > 0 && rawCols[rawCols.length - 1] === '') {
        rawCols.pop();
      }

      // Drop leading "NO." and optional "Qty" integer columns when followed by non-numeric PACKAGE/CCU type
      let cols = rawCols;
      while (
        cols.length >= 4 &&
        /^\d{1,3}$/.test(cols[0]) &&
        cols[1] &&
        (isNumericCell(cols[1]) ? cols.length >= 5 && cols[2] && !isNumericCell(cols[2]) : !isNumericCell(cols[1]))
      ) {
        cols = cols.slice(1);
      }

      let lengthVal = 0;
      let widthVal = 0;
      let heightVal = 0;
      let weightVal = 0;
      let type = (cols[0] || '').trim();
      let serialNumber = (cols[1] || '').trim();
      let segment = '';
      let rig = '';

      // Check for combined dimension cell (e.g. "125x110" or "125x110x190") from col 1 onwards
      const combinedIdx = cols.findIndex((c, i) => i >= 1 && parseDimTriple(c) !== null);
      if (combinedIdx !== -1) {
        const dims = parseDimTriple(cols[combinedIdx]) || [];
        if (dims.length >= 2) {
          lengthVal = Math.max(dims[0], dims[1]);
          widthVal = Math.min(dims[0], dims[1]);
          heightVal = dims[2] ? roundDim1(dims[2]) : 0;
        }
        const afterDims = cols.slice(combinedIdx + 1).filter(c => isNumericCell(c));
        if (afterDims.length > 0) {
          weightVal = parseFloat(afterDims[0]) || 0;
        }
        if (combinedIdx === 1) {
          const split = splitCombinedTypeAndSerial(cols[0] || '');
          type = split.type;
          serialNumber = split.serialNumber;
        } else {
          const metaCols = cols.slice(2, combinedIdx).filter(Boolean);
          segment = metaCols[0] || '';
          rig = metaCols[1] || '';
        }
      } else {
        // Scan numeric cells from the right (down to col 1 so combined PACKAGE TYPE + SN at col 0 is supported)
        const trailingNums: number[] = [];
        let splitAt = cols.length;
        for (let i = cols.length - 1; i >= 1 && trailingNums.length < 4; i--) {
          const cell = cols[i];
          if (isNumericCell(cell)) {
            trailingNums.unshift(parseFloat(cell));
            splitAt = i;
          } else {
            break;
          }
        }

        if (splitAt === 1) {
          const split = splitCombinedTypeAndSerial(cols[0] || '');
          type = split.type;
          serialNumber = split.serialNumber;
        }

        const metaCols = splitAt > 2 ? cols.slice(2, splitAt).map(c => c.trim()).filter(Boolean) : [];
        segment = metaCols[0] || '';
        rig = metaCols[1] || '';

        if (trailingNums.length >= 4) {
          lengthVal = Math.max(trailingNums[0], trailingNums[1]);
          widthVal = Math.min(trailingNums[0], trailingNums[1]);
          heightVal = roundDim1(trailingNums[2]);
          weightVal = trailingNums[3];
        } else if (trailingNums.length === 3) {
          const looksLikeLoadOutSheet = metaCols.length >= 2 || (hasDimHeader && !hasWeightHeader);
          lengthVal = Math.max(trailingNums[0], trailingNums[1]);
          widthVal = Math.min(trailingNums[0], trailingNums[1]);
          if (looksLikeLoadOutSheet) {
            heightVal = roundDim1(trailingNums[2]);
            weightVal = 0;
          } else {
            heightVal = 0;
            weightVal = trailingNums[2];
          }
        } else if (trailingNums.length === 2) {
          lengthVal = Math.max(trailingNums[0], trailingNums[1]);
          widthVal = Math.min(trailingNums[0], trailingNums[1]);
          weightVal = 0;
        } else if (trailingNums.length === 1) {
          lengthVal = trailingNums[0];
        }
      }

      return {
        id: `paste-${idx}-${Math.random().toString(36).substring(2, 7)}`,
        type,
        serialNumber,
        segment,
        rig,
        length: isNaN(lengthVal) ? 0 : roundDim1(lengthVal),
        width: isNaN(widthVal) ? 0 : roundDim1(widthVal),
        height: isNaN(heightVal) ? 0 : roundDim1(heightVal),
        weight: isNaN(weightVal) ? 0 : Math.round(weightVal)
      };
    });
    setPasteRows(parsed);
  };

  const pasteRowDiagnostics = useMemo(() => {
    const existingSerials = new Set(
      cargo
        .map(c => c.serialNumber.trim().toLowerCase())
        .filter(sn => sn && sn !== '-')
    );
    const pasteSerialCounts = new Map<string, number>();
    pasteRows.forEach(r => {
      const sn = r.serialNumber.trim().toLowerCase();
      if (sn && sn !== '-') {
        pasteSerialCounts.set(sn, (pasteSerialCounts.get(sn) || 0) + 1);
      }
    });

    return pasteRows.map(row => {
      const issues: string[] = [];
      const invalidDim = !row.type.trim() || row.length <= 0 || row.width <= 0;
      if (invalidDim) {
        issues.push(t[lang].pasteInvalidDim);
      } else {
        const checkExceed = getUnplaceableItems(
          [{ id: row.id, type: row.type, serialNumber: row.serialNumber, length: row.length, width: row.width, weight: row.weight, rig: row.rig || '-', segment: row.segment || '-' }],
          trailerWidth,
          trailerLength,
          allowOverhang,
          trailerCapacity
        );
        if (checkExceed.length > 0) {
          issues.push(t[lang].pasteExceedsTrailer);
        }
      }
      const snKey = row.serialNumber.trim().toLowerCase();
      if (snKey && snKey !== '-' && (existingSerials.has(snKey) || (pasteSerialCounts.get(snKey) || 0) > 1)) {
        issues.push(t[lang].pasteDuplicateSn);
      }
      const noWeight = !invalidDim && row.weight <= 0;
      return {
        id: row.id,
        invalidDim,
        noWeight,
        hasWarning: issues.length > 0,
        issues
      };
    });
  }, [pasteRows, cargo, trailerWidth, trailerLength, allowOverhang, trailerCapacity, lang, t]);

  const validPasteRowsCount = useMemo(
    () => pasteRowDiagnostics.filter(d => !d.invalidDim).length,
    [pasteRowDiagnostics]
  );

  const issuePasteRowsCount = useMemo(
    () => pasteRowDiagnostics.filter(d => d.hasWarning).length,
    [pasteRowDiagnostics]
  );

  const zeroWeightPasteRowsCount = useMemo(
    () => pasteRowDiagnostics.filter(d => d.noWeight).length,
    [pasteRowDiagnostics]
  );

  const invalidPasteRowsCount = useMemo(
    () => pasteRowDiagnostics.filter(d => d.invalidDim).length,
    [pasteRowDiagnostics]
  );

  const handleUpdatePasteRow = (
    id: string,
    field: 'type' | 'serialNumber' | 'length' | 'width' | 'height' | 'weight',
    value: string | number
  ) => {
    setPasteRows(prev => prev.map(r => (r.id === id ? { ...r, [field]: value } : r)));
  };

  const handleSwapPasteHeight = (id: string) => {
    setPasteRows(prev =>
      prev.map(r => {
        if (r.id !== id || !r.height || r.height <= 0) return r;
        const nextL = Math.max(r.height, r.width || r.length);
        const nextW = Math.min(r.height, r.width || r.length);
        return {
          ...r,
          length: nextL,
          width: nextW,
          height: r.length
        };
      })
    );
  };

  const handleRemoveInvalidPasteRows = () => {
    const invalidIds = new Set(pasteRowDiagnostics.filter(d => d.invalidDim).map(d => d.id));
    setPasteRows(prev => prev.filter(r => !invalidIds.has(r.id)));
  };

  const handlePasteData = () => {
    const newItems: CargoItem[] = pasteRows
      .filter(r => r.type.trim() && r.length > 0 && r.width > 0)
      .map(r => ({
        id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
        type: r.type.trim(),
        serialNumber: r.serialNumber.trim() || '-',
        segment: r.segment?.trim() || '-',
        rig: r.rig?.trim() || '-',
        length: Number(r.length),
        width: Number(r.width),
        height: r.height && Number(r.height) > 0 ? roundDim1(Number(r.height)) : undefined,
        weight: Number(r.weight) || 0
      }));

    if (newItems.length > 0) {
      if (isLoadoutOrBackloadTitle(pasteDocumentTitle) && pasteDocumentTitle) {
        setProjectName(pasteDocumentTitle);
      }
      if (pasteTrailerLicense) {
        setTrailerMetadata(prev => ({
          ...prev,
          'Trailer 1': {
            license: pasteTrailerLicense,
            driverName: prev['Trailer 1']?.driverName || '',
            driverPhone: prev['Trailer 1']?.driverPhone || ''
          }
        }));
      }
      setCargo(prev => [...prev, ...newItems]);
      showNotice(t[lang].importedItemsMsg.replace('{count}', String(newItems.length)));
      setPasteValue('');
      setPasteRows([]);
      setPasteDocumentTitle(null);
      setPasteTrailerLicense(null);
      setShowPasteModal(false);
    }
  };

  const openPhotoScanner = () => {
    setScanError(null);
    setShowPhotoModal(true);
    setIsMobileDrawerOpen(false);
  };

  const closePhotoScanner = () => {
    setShowPhotoModal(false);
  };

  const compressCanvasSource = (
    source: HTMLImageElement,
    srcW: number,
    srcH: number,
    mode: 'fast' | 'accurate'
  ): { dataUrl: string; base64: string; mimeType: string } => {
    const attemptEncode = (maxDim: number, quality: number) => {
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH, 1));
      const targetW = Math.max(1, Math.round(srcW * scale));
      const targetH = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to initialize image canvas.');
      }
      ctx.drawImage(source, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      return { dataUrl, base64, mimeType: 'image/jpeg' };
    };

    if (mode === 'fast') {
      const MAX_FAST_BASE64 = 1_400_000;
      let result = attemptEncode(1600, 0.8);
      if (result.base64.length > MAX_FAST_BASE64) {
        result = attemptEncode(1360, 0.72);
      }
      return result;
    }

    const MAX_VERCEL_SAFE_BASE64 = 2_800_000;
    let result = attemptEncode(1920, 0.85);
    if (result.base64.length > MAX_VERCEL_SAFE_BASE64) {
      result = attemptEncode(1600, 0.76);
    }
    return result;
  };

  const safeParseApiJson = async (response: Response) => {
    const rawText = await response.text();
    try {
      return rawText ? JSON.parse(rawText) : {};
    } catch {
      if (response.status === 404) {
        throw new Error(
          lang === 'th'
            ? 'ไม่พบ API endpoint บนเซิร์ฟเวอร์ (/api/extract-ccu) กรุณาตรวจสอบการ deploy ไฟล์ในโฟลเดอร์ /api บน Vercel'
            : 'Server API endpoint not found (404). Please verify /api functions are deployed.'
        );
      }
      if (response.status === 413) {
        throw new Error(
          lang === 'th'
            ? 'ขนาดรูปภาพใหญ่เกินขีดจำกัดของเซิร์ฟเวอร์ กรุณาลองถ่ายใกล้ขึ้นหรือเลือกภาพขนาดเล็กลง'
            : 'Image payload exceeds server limit (413). Please try a smaller photo.'
        );
      }
      throw new Error(
        rawText?.slice(0, 180) || `Server returned status ${response.status}`
      );
    }
  };

  const analyzePhotoForCcu = async (
    dataUrl: string,
    base64: string,
    mimeType: string,
    mode: 'fast' | 'accurate' = scanMode
  ) => {
    setPhotoPreviewUrl(dataUrl);
    setScanError(null);
    setScanDocumentTitle(null);
    setScanTrailerLicense(null);
    setIsScanningPhoto(true);
    setScannedItems([]);

    try {
      const response = await fetch('/api/extract-ccu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          language: lang,
          scanMode: mode
        })
      });

      const payload = await safeParseApiJson(response);
      if (!response.ok) {
        throw new Error(payload?.error || 'Failed to analyze CCU photo.');
      }

      if (typeof payload.documentTitle === 'string' && payload.documentTitle.trim()) {
        setScanDocumentTitle(payload.documentTitle.trim());
      }
      if (typeof payload.trailerLicense === 'string' && payload.trailerLicense.trim()) {
        setScanTrailerLicense(payload.trailerLicense.trim());
      }

      const extracted = Array.isArray(payload.items) ? payload.items : [];
      if (extracted.length === 0) {
        setScanError(t[lang].scanNoItemsFound);
        setScannedItems([
          {
            id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
            type: 'Basket',
            serialNumber: '',
            segment: '',
            rig: '',
            length: 0,
            width: 0,
            height: 0,
            hasWeight: false,
            weight: null,
            confidence: 'low',
            needsReview: true,
            reviewReason: t[lang].scanConfidenceLow,
            notes: ''
          }
        ]);
      } else {
        setScannedItems(
          extracted.map((it: any) => {
            const wNum = it.weight === null || it.weight === undefined ? null : Number(it.weight);
            const hasWeight = it.hasWeight !== false && wNum !== null && !isNaN(wNum) && wNum > 0;
            const len = Number(it.length) || 0;
            const wid = Number(it.width) || 0;
            const hei = Number(it.height) || 0;
            const sn = String(it.serialNumber || '').trim();
            const reason = String(it.reviewReason || it.notes || '').trim();
            const needsReview = Boolean(it.needsReview) || !hasWeight || !sn || len <= 0 || wid <= 0 || hei <= 0;
            return {
              id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
              type: String(it.type || 'CCU'),
              serialNumber: sn,
              segment: String(it.segment || ''),
              rig: String(it.rig || ''),
              length: len,
              width: wid,
              height: hei,
              hasWeight,
              weight: hasWeight && wNum !== null ? wNum : null,
              confidence: it.confidence === 'high' || it.confidence === 'medium' ? it.confidence : 'low',
              needsReview,
              reviewReason: reason,
              notes: reason
            };
          })
        );
      }
    } catch (error: any) {
      console.error('Photo CCU Scan Error:', error);
      const rawMsg = String(error?.message || 'Failed to analyze photo.');
      const lowerMsg = rawMsg.toLowerCase();
      if (lowerMsg.includes('high demand') || lowerMsg.includes('unavailable') || lowerMsg.includes('503')) {
        setScanError(
          lang === 'th'
            ? 'ระบบ AI มีผู้ใช้งานจำนวนมากชั่วคราว กรุณากด "ลองสแกนอีกครั้ง" สักครู่ครับ'
            : 'AI server is temporarily busy due to high demand. Please tap Retry Scan in a moment.'
        );
      } else {
        setScanError(rawMsg);
      }
    } finally {
      setIsScanningPhoto(false);
    }
  };

  const processPhotoFile = async (file: File, mode: 'fast' | 'accurate') => {
    setScanError(null);
    try {
      const imgUrl = URL.createObjectURL(file);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not decode selected image.'));
        img.src = imgUrl;
      });
      const { dataUrl, base64, mimeType } = compressCanvasSource(img, img.naturalWidth, img.naturalHeight, mode);
      URL.revokeObjectURL(imgUrl);
      await analyzePhotoForCcu(dataUrl, base64, mimeType, mode);
    } catch (err: any) {
      setScanError(err?.message || 'Failed to process image file.');
    }
  };

  const handlePhotoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    lastPhotoFileRef.current = file;
    await processPhotoFile(file, scanMode);
  };

  useEffect(() => {
    if (!showPhotoModal) return;
    const handleClipboardPaste = (e: ClipboardEvent) => {
      if (isScanningPhoto) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            lastPhotoFileRef.current = file;
            void processPhotoFile(file, scanMode);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handleClipboardPaste);
    return () => window.removeEventListener('paste', handleClipboardPaste);
  }, [showPhotoModal, isScanningPhoto, scanMode]);

  const handleSelectScanMode = async (nextMode: 'fast' | 'accurate') => {
    setScanMode(nextMode);
    if (!isScanningPhoto && lastPhotoFileRef.current && photoPreviewUrl) {
      await processPhotoFile(lastPhotoFileRef.current, nextMode);
    }
  };

  const handleRetryScan = async () => {
    if (!isScanningPhoto && lastPhotoFileRef.current) {
      await processPhotoFile(lastPhotoFileRef.current, scanMode);
    }
  };

  const handleUpdateScannedItem = (
    id: string,
    field: 'type' | 'serialNumber' | 'length' | 'width' | 'height' | 'weight',
    value: string | number | null
  ) => {
    setScannedItems(prev =>
      prev.map(item => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const handleSwapScannedHeight = (id: string) => {
    setScannedItems(prev =>
      prev.map(item => {
        if (item.id !== id || !item.height || item.height <= 0) return item;
        const nextL = Math.max(item.height, item.width || item.length);
        const nextW = Math.min(item.height, item.width || item.length);
        return {
          ...item,
          length: nextL,
          width: nextW,
          height: item.length
        };
      })
    );
  };

  const handleConfirmScannedItems = () => {
    const validItems = scannedItems.filter(it => it.type.trim() && it.length > 0 && it.width > 0);
    if (validItems.length === 0) {
      setScanError(t[lang].scanNoItemsFound);
      return;
    }

    const toAdd: CargoItem[] = validItems.map(it => ({
      id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
      type: it.type.trim(),
      serialNumber: it.serialNumber.trim() || '-',
      length: roundDim1(Number(it.length)),
      width: roundDim1(Number(it.width)),
      height: it.height && Number(it.height) > 0 ? roundDim1(Number(it.height)) : undefined,
      weight: Math.round(Number(it.weight) || 0),
      rig: it.rig?.trim() || 'COSL GIFT',
      segment: it.segment?.trim() || 'Testing'
    }));

    if (isLoadoutOrBackloadTitle(scanDocumentTitle) && scanDocumentTitle) {
      setProjectName(scanDocumentTitle);
    }
    if (scanTrailerLicense) {
      setTrailerMetadata(prev => ({
        ...prev,
        'Trailer 1': {
          license: scanTrailerLicense,
          driverName: prev['Trailer 1']?.driverName || '',
          driverPhone: prev['Trailer 1']?.driverPhone || ''
        }
      }));
    }
    setCargo(prev => [...prev, ...toAdd]);
    showNotice(t[lang].addedFromPhotoMsg.replace('{count}', String(toAdd.length)));
    lastPhotoFileRef.current = null;
    setScannedItems([]);
    setScanDocumentTitle(null);
    setScanTrailerLicense(null);
    setPhotoPreviewUrl(null);
    setScanError(null);
    closePhotoScanner();
  };

  const generateAIInsights = async () => {
    if (cargo.length === 0) return;
    setIsAnalyzing(true);
    try {
      const response = await fetch('/api/ai-insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          trailerCapacity,
          trailerWidth,
          trailerLength,
          trailerCount: trailers.length,
          cargo: cargo.map(i => ({
            type: i.type,
            serialNumber: i.serialNumber,
            length: i.length,
            width: i.width,
            weight: i.weight
          }))
        })
      });

      const data = await safeParseApiJson(response);
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to generate AI insights.');
      }
      setAiAnalysis(data.text || '');
    } catch (error: any) {
      console.error("AI Analysis Error:", error);
      setAiAnalysis(`Error: ${error.message || "Failed to generate AI insights."}`);
    } finally {
      setIsAnalyzing(false);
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

        <div className="flex items-center gap-1.5">
          <button
            onClick={openPhotoScanner}
            className="min-h-[40px] px-2.5 rounded-lg bg-amber-500 text-slate-900 flex items-center gap-1.5 text-xs font-black active:scale-95 transition-transform"
            aria-label={t[lang].scanCcuBtn}
          >
            <Camera size={16} />
            <span className="hidden xs:inline">CCU</span>
          </button>
          <div className="flex gap-1 bg-slate-800 p-0.5 rounded-lg border border-slate-700">
            <button onClick={() => setLang('en')} className={`min-h-[32px] px-2 text-[10px] font-black rounded ${lang === 'en' ? 'bg-amber-500 text-slate-900' : 'text-white/50'}`}>EN</button>
            <button onClick={() => setLang('th')} className={`min-h-[32px] px-2 text-[10px] font-black rounded ${lang === 'th' ? 'bg-amber-500 text-slate-900' : 'text-white/50'}`}>TH</button>
          </div>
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
                  onClick={openPhotoScanner}
                  className="w-full bg-amber-500/15 border border-amber-500/50 hover:bg-amber-500 hover:text-slate-900 text-amber-300 rounded py-2.5 text-xs font-black flex items-center justify-center gap-2 min-h-[42px] transition-colors"
                >
                  <Camera size={15} /> {t[lang].scanCcuBtn}
                </button>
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
                   <div className="hidden sm:block w-px h-6 bg-gray-100 mx-1"></div>
                   <div className="col-span-3 sm:col-span-1 flex sm:flex-col items-center justify-between sm:justify-center px-2 sm:px-1 py-1 sm:py-0.5 rounded-lg bg-slate-50 sm:bg-transparent border border-gray-100 sm:border-0 gap-1">
                     <span className="text-[9px] sm:text-[8px] text-gray-500 font-bold uppercase whitespace-nowrap">{t[lang].toteMaxLabel}</span>
                     <div className="flex items-center gap-0.5 bg-gray-100 p-0.5 rounded-md">
                       {[7, 8, 0].map(limitVal => (
                         <button
                           key={limitVal}
                           type="button"
                           onClick={() => setMaxToteTanksPerTrailer(limitVal)}
                           className={`px-1.5 py-0.5 rounded text-[10px] font-black transition-colors ${
                             maxToteTanksPerTrailer === limitVal
                               ? 'bg-slate-900 text-white shadow-2xs'
                               : 'text-slate-500 hover:text-slate-800'
                           }`}
                         >
                           {limitVal === 0 ? '∞' : limitVal}
                         </button>
                       ))}
                     </div>
                   </div>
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
            const toteTankCount = trailer.items.filter(isToteTankItem).length;
            const isOverToteLimit = maxToteTanksPerTrailer > 0 && toteTankCount > maxToteTanksPerTrailer;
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
                            {toteTankCount > 0 && (
                              <span
                                className={`trailer-bed-size-badge px-2 py-0.5 rounded border font-black inline-block align-middle text-center ${
                                  isOverToteLimit
                                    ? 'bg-red-50 text-red-700 border-red-300'
                                    : 'bg-blue-50 text-blue-700 border-blue-200'
                                }`}
                              >
                                TOTE: {toteTankCount}{maxToteTanksPerTrailer > 0 ? `/${maxToteTanksPerTrailer}` : ''}
                                {isOverToteLimit ? ` (${t[lang].toteOverLimit})` : ''}
                              </span>
                            )}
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
                      const baseX = mPos ? mPos.x : item.x;
                      const baseY = mPos ? mPos.y : item.y;
                      const isDraggingThis = activeDeckDragPos?.id === item.id;
                      const dX = isDraggingThis ? activeDeckDragPos.x : baseX;
                      const dY = isDraggingThis ? activeDeckDragPos.y : baseY;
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

                      const handleDeckItemPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
                        if (e.pointerType === 'mouse' && e.button !== 0) return;
                        if ((e.target as HTMLElement).closest('button')) return;
                        e.preventDefault();
                        e.stopPropagation();

                        deckDragCleanupRef.current?.();

                        const startClientX = e.clientX;
                        const startClientY = e.clientY;
                        const origX = baseX;
                        const origY = baseY;
                        const scale = activeDeckScale;
                        const maxAllowedOh = allowOverhang ? Math.min(MAX_OVERHANG_CM, item.length * 0.3) : 0;
                        const maxX = Math.max(0, trailer.width - item.width);
                        const maxY = Math.max(0, trailer.length + maxAllowedOh - item.length);

                        let latestX = origX;
                        let latestY = origY;
                        let hasMoved = false;

                        setActiveDeckDragPos({ id: item.id, x: origX, y: origY });

                        const computeClamped = (clientX: number, clientY: number) => {
                          const deltaYCm = (clientX - startClientX) / scale;
                          const deltaXCm = (clientY - startClientY) / scale;
                          const nextX = Math.min(maxX, Math.max(0, origX + deltaXCm));
                          const nextY = Math.min(maxY, Math.max(0, origY + deltaYCm));
                          return { nextX, nextY };
                        };

                        const handlePointerMove = (moveEvt: PointerEvent) => {
                          if (!hasMoved && Math.hypot(moveEvt.clientX - startClientX, moveEvt.clientY - startClientY) > 2) {
                            hasMoved = true;
                          }
                          const { nextX, nextY } = computeClamped(moveEvt.clientX, moveEvt.clientY);
                          latestX = nextX;
                          latestY = nextY;
                          setActiveDeckDragPos({ id: item.id, x: nextX, y: nextY });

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
                        };

                        const cleanup = () => {
                          window.removeEventListener('pointermove', handlePointerMove);
                          window.removeEventListener('pointerup', handlePointerUp);
                          window.removeEventListener('pointercancel', handlePointerCancel);
                          deckDragCleanupRef.current = null;
                        };

                        const handlePointerUp = (upEvt: PointerEvent) => {
                          cleanup();
                          setDragCollisionAlert(null);
                          setActiveDeckDragPos(null);

                          if (!hasMoved) return;

                          const { nextX, nextY } = computeClamped(upEvt.clientX, upEvt.clientY);
                          latestX = nextX;
                          latestY = nextY;

                          const col = checkCargoCollision(
                            item.id,
                            latestX,
                            latestY,
                            item.width,
                            item.length,
                            siblingItems,
                            trailer.width,
                            trailer.length,
                            allowOverhang
                          );
                          if (col.collidingIds.length > 0 || col.outOfBounds || col.overhangViolation) {
                            showNotice(t[lang].dragCollisionWarn);
                            return;
                          }
                          setManualPositions(p => ({ ...p, [item.id]: { x: latestX, y: latestY } }));
                        };

                        const handlePointerCancel = () => {
                          cleanup();
                          setDragCollisionAlert(null);
                          setActiveDeckDragPos(null);
                        };

                        window.addEventListener('pointermove', handlePointerMove);
                        window.addEventListener('pointerup', handlePointerUp);
                        window.addEventListener('pointercancel', handlePointerCancel);
                        deckDragCleanupRef.current = cleanup;
                      };

                      return (
                        <div
                          onPointerDown={handleDeckItemPointerDown}
                          key={item.id}
                          className={`cargo-card touch-none select-none absolute border sm:border-2 overflow-visible flex flex-col items-center justify-center p-0.5 cursor-move group/cargo
                            ${isDraggingThis ? 'z-50 shadow-2xl ring-2 ring-white/90' : 'transition-colors'}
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
                        </div>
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
        {showPhotoModal && (
          <div className="fixed inset-0 z-[105] flex items-center justify-center p-3 sm:p-6 no-print">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={closePhotoScanner}
              className="absolute inset-0 bg-slate-900/70 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              onDragOver={(e: React.DragEvent<HTMLDivElement>) => e.preventDefault()}
              onDrop={(e: React.DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                if (isScanningPhoto) return;
                const files = Array.from(e.dataTransfer?.files ?? []) as File[];
                const file = files.find(f => f.type.startsWith('image/'));
                if (file) {
                  lastPhotoFileRef.current = file;
                  void processPhotoFile(file, scanMode);
                }
              }}
              className={`relative w-full ${scannedItems.length > 0 ? 'max-w-4xl' : 'max-w-2xl'} bg-white rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden max-h-[92vh] transition-[max-width] duration-200`}
            >
              <div className="px-4 py-3.5 sm:px-8 sm:py-5 border-b border-gray-100 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base sm:text-xl font-black text-slate-900 flex items-center gap-2">
                    <Camera className="text-amber-500 shrink-0" size={20} />
                    <span>{t[lang].scanModalTitle}</span>
                  </h2>
                  <p className="text-[11px] sm:text-xs text-gray-500 mt-1 leading-relaxed">{t[lang].scanModalDesc}</p>
                </div>
                <button
                  onClick={closePhotoScanner}
                  className="min-h-[36px] min-w-[36px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center shrink-0"
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <input
                ref={cameraCaptureInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoFileSelected}
                className="hidden"
              />
              <input
                ref={galleryUploadInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoFileSelected}
                className="hidden"
              />

              {/* Capture Source Controls (pinned so always reachable on mobile) */}
              <div className="px-3.5 pt-3 pb-2.5 sm:px-6 sm:pt-4 sm:pb-3 bg-slate-50/70 border-b border-gray-100 grid grid-cols-2 gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => cameraCaptureInputRef.current?.click()}
                  className="min-h-[42px] sm:min-h-[46px] px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-900 text-xs sm:text-sm font-black flex items-center justify-center gap-1.5 sm:gap-2 transition-colors shadow-xs"
                >
                  <Camera size={15} className="shrink-0" />
                  <span className="truncate">{t[lang].takePhotoBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => galleryUploadInputRef.current?.click()}
                  className="min-h-[42px] sm:min-h-[46px] px-3 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-slate-700 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-colors"
                >
                  <Upload size={15} className="text-slate-500 shrink-0" />
                  <span className="truncate">{t[lang].uploadPhotoBtn}</span>
                </button>
              </div>

              <div className="p-3.5 sm:p-6 overflow-y-auto space-y-3 sm:space-y-4">

                {/* Speed / Accuracy Mode Toggle + Clipboard Ctrl+V Hint */}
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
                    <button
                      type="button"
                      disabled={isScanningPhoto}
                      onClick={() => handleSelectScanMode('fast')}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        scanMode === 'fast'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      } disabled:opacity-60`}
                    >
                      <Zap size={13} className={scanMode === 'fast' ? 'text-amber-500' : ''} />
                      <span>{t[lang].scanModeFast}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isScanningPhoto}
                      onClick={() => handleSelectScanMode('accurate')}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        scanMode === 'accurate'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      } disabled:opacity-60`}
                    >
                      <Sparkles size={13} className={scanMode === 'accurate' ? 'text-blue-600' : ''} />
                      <span>{t[lang].scanModeAccurate}</span>
                    </button>
                  </div>
                  <p className="hidden sm:flex items-center justify-center gap-1.5 text-[11px] font-semibold text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg py-1.5 px-3">
                    <Info size={13} className="text-slate-400 shrink-0" />
                    <span>{t[lang].pasteImageHint}</span>
                  </p>
                </div>

                {/* Photo Preview & Scanning Status */}
                {photoPreviewUrl && (
                  <div className="relative rounded-2xl overflow-hidden border border-gray-200 bg-slate-950 flex items-center justify-center">
                    <img
                      src={photoPreviewUrl}
                      alt="CCU preview"
                      className="max-h-[165px] sm:max-h-[220px] w-full object-contain"
                    />
                    {isScanningPhoto && (
                      <div className="absolute inset-0 bg-slate-900/75 backdrop-blur-xs flex flex-col items-center justify-center text-white gap-2 p-4 text-center">
                        <Loader2 size={28} className="animate-spin text-amber-400" />
                        <p className="text-xs sm:text-sm font-bold">{t[lang].scanningPhoto}</p>
                      </div>
                    )}
                  </div>
                )}

                {scanError && (
                  <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-xs text-red-700 font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-start sm:items-center gap-2">
                      <AlertTriangle size={15} className="shrink-0 text-red-600 mt-0.5 sm:mt-0" />
                      <span>{scanError}</span>
                    </div>
                    {lastPhotoFileRef.current && !isScanningPhoto && (
                      <button
                        type="button"
                        onClick={handleRetryScan}
                        className="shrink-0 self-end sm:self-center inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold transition-colors"
                      >
                        <RefreshCw size={12} />
                        <span>{t[lang].retryScan}</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Editable Extracted Items Table */}
                {scannedItems.length > 0 && !isScanningPhoto && (() => {
                  const rowChecks = scannedItems.map(item => {
                    const invalidDim = !item.type.trim() || item.length <= 0 || item.width <= 0;
                    const noWeight = item.weight === null || item.weight <= 0;
                    const noSerial = !item.serialNumber.trim();
                    const noHeight = !item.height || item.height <= 0;
                    const reasons: string[] = [];
                    if (invalidDim) reasons.push(t[lang].pasteInvalidDim);
                    if (noWeight) reasons.push(lang === 'th' ? 'ไม่พบน้ำหนัก' : 'No weight');
                    if (noSerial) reasons.push(lang === 'th' ? 'ไม่มีซีเรียล' : 'No serial');
                    if (!invalidDim && noHeight) reasons.push(lang === 'th' ? 'ไม่มีค่าสูง' : 'No H');
                    const reasonText = reasons.length > 0 ? reasons.join(' · ') : (item.reviewReason || item.notes || '');
                    const needsReview = invalidDim || noWeight || noSerial || noHeight || item.confidence !== 'high' || Boolean(reasonText);
                    return { invalidDim, noWeight, needsReview, reasonText };
                  });
                  const readyCount = rowChecks.filter(c => !c.invalidDim).length;
                  const reviewCount = rowChecks.filter(c => c.needsReview).length;
                  return (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <h3 className="font-black text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                              <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                              <span>{t[lang].scanResultTitle} ({scannedItems.length})</span>
                            </h3>
                            <span className="text-emerald-700 font-bold">
                              · {t[lang].scanSummaryReady.replace('{ready}', String(readyCount))}
                            </span>
                            {reviewCount > 0 && (
                              <span className="text-amber-700 font-bold">
                                · {t[lang].scanSummaryReview.replace('{review}', String(reviewCount))}
                              </span>
                            )}
                          </div>
                          {(scanDocumentTitle || scanTrailerLicense) && (
                            <div className="flex flex-wrap gap-1.5">
                              {scanDocumentTitle && (
                                <p className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 inline-block">
                                  {isLoadoutOrBackloadTitle(scanDocumentTitle) ? `${t[lang].autoProjectTitleHint} ` : ''}{scanDocumentTitle}
                                </p>
                              )}
                              {scanTrailerLicense && (
                                <p className="text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-0.5 inline-block">
                                  {t[lang].autoLicenseHint} {scanTrailerLicense}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setScannedItems(prev => [
                              ...prev,
                              {
                                id: crypto.randomUUID?.() || Math.random().toString(36).substring(2, 11),
                                type: 'BASKET',
                                serialNumber: '',
                                segment: '',
                                rig: '',
                                length: 0,
                                width: 0,
                                height: 0,
                                hasWeight: false,
                                weight: null,
                                confidence: 'low',
                                needsReview: true,
                                reviewReason: '',
                                notes: ''
                              }
                            ])
                          }
                          className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1"
                        >
                          <Plus size={14} /> {t[lang].addToManifest}
                        </button>
                      </div>

                      {scannedItems.every(it => (it.weight || 0) <= 0) && (
                        <div className="bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2 text-[11px] text-slate-700 font-semibold flex items-center gap-2">
                          <Info size={14} className="shrink-0 text-slate-500" />
                          <span>{t[lang].scanNoWeightNotice}</span>
                        </div>
                      )}

                      {/* Desktop Verification Table */}
                      <div className="hidden sm:block border border-gray-200 rounded-xl overflow-x-auto bg-white">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-gray-200 text-[10px] uppercase font-black text-slate-500">
                              <th className="py-2.5 px-2.5 w-8 text-center">#</th>
                              <th className="py-2.5 px-2">{t[lang].type}</th>
                              <th className="py-2.5 px-2">{t[lang].series}</th>
                              <th className="py-2.5 px-2 text-right w-20">{t[lang].length}</th>
                              <th className="py-2.5 px-2 text-right w-20">{t[lang].width}</th>
                              <th className="py-2.5 px-2 text-right w-20">{t[lang].heightShort}</th>
                              <th className="py-2.5 px-2 text-right w-24">{t[lang].weight}</th>
                              <th className="py-2.5 px-2 w-44">{t[lang].pasteStatusCol}</th>
                              <th className="py-2.5 px-2 w-9"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {scannedItems.map((item, idx) => {
                              const check = rowChecks[idx];
                              const rowBg = check.invalidDim
                                ? 'bg-red-50/70'
                                : check.needsReview
                                ? 'bg-amber-50/60'
                                : 'hover:bg-slate-50/70';
                              return (
                                <tr key={item.id} className={rowBg}>
                                  <td className="py-1.5 px-2 text-center font-mono text-[11px] text-slate-400 tabular-nums">
                                    {idx + 1}
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      value={item.type}
                                      onChange={e => handleUpdateScannedItem(item.id, 'type', e.target.value)}
                                      className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-bold outline-none focus:border-amber-500"
                                    />
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      value={item.serialNumber}
                                      onChange={e => handleUpdateScannedItem(item.id, 'serialNumber', e.target.value)}
                                      className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono outline-none focus:border-amber-500 ${!item.serialNumber.trim() ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'}`}
                                    />
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      type="number"
                                      value={item.length || ''}
                                      onChange={e => handleUpdateScannedItem(item.id, 'length', Number(e.target.value))}
                                      className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500 ${item.length <= 0 ? 'border-red-400 bg-red-50' : 'border-gray-200'}`}
                                    />
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      type="number"
                                      value={item.width || ''}
                                      onChange={e => handleUpdateScannedItem(item.id, 'width', Number(e.target.value))}
                                      className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500 ${item.width <= 0 ? 'border-red-400 bg-red-50' : 'border-gray-200'}`}
                                    />
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      type="number"
                                      placeholder="0"
                                      value={item.height || ''}
                                      onChange={e => handleUpdateScannedItem(item.id, 'height', Number(e.target.value))}
                                      className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500"
                                    />
                                  </td>
                                  <td className="py-1.5 px-1.5">
                                    <input
                                      type="number"
                                      placeholder="0"
                                      value={item.weight ?? ''}
                                      onChange={e =>
                                        handleUpdateScannedItem(
                                          item.id,
                                          'weight',
                                          e.target.value === '' ? null : Number(e.target.value)
                                        )
                                      }
                                      className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500 ${check.noWeight ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'}`}
                                    />
                                  </td>
                                  <td className="py-1.5 px-2">
                                    <div className="space-y-1">
                                      {check.invalidDim ? (
                                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-red-100 text-red-700 border border-red-200">
                                          <AlertTriangle size={11} className="shrink-0" />
                                          <span>{check.reasonText}</span>
                                        </span>
                                      ) : check.needsReview ? (
                                        <div className="space-y-0.5">
                                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">
                                            <AlertTriangle size={11} className="shrink-0" />
                                            <span>{t[lang].scanNeedsReview}</span>
                                          </span>
                                          {check.reasonText && (
                                            <p className="text-[10px] font-semibold text-amber-800 leading-tight">{check.reasonText}</p>
                                          )}
                                        </div>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                          <CheckCircle2 size={12} className="shrink-0" />
                                          <span>{t[lang].pasteReady}</span>
                                        </span>
                                      )}
                                      {item.height && item.height > 0 ? (
                                        <button
                                          type="button"
                                          onClick={() => handleSwapScannedHeight(item.id)}
                                          className="text-[10px] font-bold text-blue-600 hover:underline block"
                                        >
                                          {t[lang].scanSwapHeight.replace('{h}', String(item.height))}
                                        </button>
                                      ) : null}
                                    </div>
                                  </td>
                                  <td className="py-1.5 px-1.5 text-center">
                                    {scannedItems.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => setScannedItems(prev => prev.filter(x => x.id !== item.id))}
                                        className="text-red-500 hover:text-red-700 p-1"
                                        aria-label={t[lang].delete}
                                      >
                                        <Trash2 size={14} />
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile Editable Cards */}
                      <div className="sm:hidden space-y-2.5">
                        {scannedItems.map((item, idx) => {
                          const check = rowChecks[idx];
                          return (
                            <div
                              key={item.id}
                              className={`border rounded-xl p-3 space-y-2 ${check.invalidDim ? 'bg-red-50/70 border-red-200' : check.needsReview ? 'bg-amber-50/60 border-amber-200' : 'bg-slate-50/70 border-gray-200'}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-[11px] font-bold text-slate-400">#{idx + 1}</span>
                                  {check.invalidDim ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-red-100 text-red-700 border border-red-200">
                                      <AlertTriangle size={11} />
                                      <span>{check.reasonText}</span>
                                    </span>
                                  ) : check.needsReview ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">
                                      <AlertTriangle size={11} />
                                      <span>{t[lang].scanNeedsReview}</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      <CheckCircle2 size={11} />
                                      <span>{t[lang].pasteReady}</span>
                                    </span>
                                  )}
                                  {item.height && item.height > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => handleSwapScannedHeight(item.id)}
                                      className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 transition-colors"
                                    >
                                      {t[lang].scanSwapHeight.replace('{h}', String(item.height))}
                                    </button>
                                  ) : null}
                                </div>
                                {scannedItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => setScannedItems(prev => prev.filter(x => x.id !== item.id))}
                                    className="text-red-500 hover:text-red-700 p-1"
                                    aria-label={t[lang].delete}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </div>

                              {check.needsReview && !check.invalidDim && check.reasonText && (
                                <p className="text-[11px] font-semibold text-amber-800 leading-snug">{check.reasonText}</p>
                              )}

                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].itemType}</label>
                                  <input
                                    value={item.type}
                                    onChange={e => handleUpdateScannedItem(item.id, 'type', e.target.value)}
                                    className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-bold outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].serialNumber}</label>
                                  <input
                                    value={item.serialNumber}
                                    onChange={e => handleUpdateScannedItem(item.id, 'serialNumber', e.target.value)}
                                    className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold outline-none focus:border-amber-500"
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].length}</label>
                                  <input
                                    type="number"
                                    value={item.length || ''}
                                    onChange={e => handleUpdateScannedItem(item.id, 'length', Number(e.target.value))}
                                    className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].width}</label>
                                  <input
                                    type="number"
                                    value={item.width || ''}
                                    onChange={e => handleUpdateScannedItem(item.id, 'width', Number(e.target.value))}
                                    className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].heightShort}</label>
                                  <input
                                    type="number"
                                    placeholder="0"
                                    value={item.height || ''}
                                    onChange={e => handleUpdateScannedItem(item.id, 'height', Number(e.target.value))}
                                    className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold outline-none focus:border-amber-500"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-gray-500 mb-0.5">{t[lang].weight}</label>
                                  <input
                                    type="number"
                                    placeholder="0"
                                    value={item.weight ?? ''}
                                    onChange={e =>
                                      handleUpdateScannedItem(
                                        item.id,
                                        'weight',
                                        e.target.value === '' ? null : Number(e.target.value)
                                      )
                                    }
                                    className={`w-full bg-white border rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold outline-none focus:border-amber-500 ${check.noWeight ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'}`}
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="px-5 py-4 sm:px-8 sm:py-5 bg-slate-50 border-t border-gray-100 flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-2.5">
                {photoPreviewUrl && !isScanningPhoto ? (
                  <button
                    type="button"
                    onClick={() => {
                      lastPhotoFileRef.current = null;
                      setPhotoPreviewUrl(null);
                      setScannedItems([]);
                      setScanDocumentTitle(null);
                      setScanTrailerLicense(null);
                      setScanError(null);
                    }}
                    className="min-h-[42px] px-4 rounded-xl border border-gray-200 bg-white text-slate-600 text-xs font-bold"
                  >
                    {t[lang].retakePhoto}
                  </button>
                ) : <span className="hidden sm:inline" />}
                <div className="flex gap-2.5 justify-end">
                  <button
                    type="button"
                    onClick={closePhotoScanner}
                    className="min-h-[42px] px-4 text-sm font-bold text-slate-500"
                  >
                    {t[lang].cancel}
                  </button>
                  <button
                    type="button"
                    disabled={isScanningPhoto || scannedItems.length === 0}
                    onClick={handleConfirmScannedItems}
                    className="min-h-[42px] bg-amber-500 hover:bg-amber-400 text-slate-900 rounded-xl px-6 py-2 text-sm font-black disabled:opacity-40 transition-colors"
                  >
                    {t[lang].addScannedToList} ({scannedItems.filter(it => it.type.trim() && it.length > 0 && it.width > 0).length})
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showPasteModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-6 no-print">
            <motion.div initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} onClick={()=>setShowPasteModal(false)} className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" />
            <motion.div initial={{opacity:0, scale:0.95}} animate={{opacity:1, scale:1}} exit={{opacity:0, scale:0.95}} className="relative w-full max-w-4xl bg-white rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col overflow-hidden max-h-[92vh]">
              <div className="px-4 py-3.5 sm:px-8 sm:py-6 border-b border-gray-100 flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg sm:text-2xl font-black text-slate-900 flex items-center gap-2.5">
                    <Maximize2 className="text-amber-500 shrink-0" size={20} /> {t[lang].spreadsheetImport}
                  </h2>
                  <p className="text-xs sm:text-sm text-gray-500 mt-1">
                    {t[lang].requiredOrder} <span className="font-mono text-blue-600 font-bold text-xs">{t[lang].pasteFormatHint}</span>
                  </p>
                </div>
                <button
                  onClick={() => setShowPasteModal(false)}
                  className="min-h-[38px] min-w-[38px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center shrink-0"
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-4 sm:p-6 overflow-y-auto space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">
                      Excel / CSV / Load-Out List
                    </span>
                    {(pasteValue || pasteRows.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setPasteValue('');
                          setPasteRows([]);
                          setPasteDocumentTitle(null);
                          setPasteTrailerLicense(null);
                        }}
                        className="text-xs font-bold text-slate-500 hover:text-red-600 transition-colors"
                      >
                        {t[lang].pasteClearText}
                      </button>
                    )}
                  </div>
                  <textarea
                    className={`w-full border-2 border-slate-200 bg-slate-50/60 rounded-xl p-3 sm:p-4 font-mono text-xs sm:text-sm outline-none focus:border-amber-500 focus:bg-white transition-all shadow-inner ${pasteRows.length > 0 ? 'h-24 sm:h-28' : 'h-44 sm:h-52'}`}
                    placeholder={t[lang].pastePlaceholder}
                    value={pasteValue}
                    onChange={e => handlePasteTextChange(e.target.value)}
                  />
                </div>

                {(pasteDocumentTitle || pasteTrailerLicense) && (
                  <div className="flex flex-wrap gap-2">
                    {pasteDocumentTitle && (
                      <div className="bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2 text-xs text-amber-900 font-bold flex items-center gap-2">
                        <Sparkles size={14} className="shrink-0 text-amber-600" />
                        <span>{t[lang].autoProjectTitleHint} {pasteDocumentTitle}</span>
                      </div>
                    )}
                    {pasteTrailerLicense && (
                      <div className="bg-blue-50 border border-blue-200 rounded-xl px-3.5 py-2 text-xs text-blue-900 font-bold flex items-center gap-2">
                        <Truck size={14} className="shrink-0 text-blue-600" />
                        <span>{t[lang].autoLicenseHint} {pasteTrailerLicense}</span>
                      </div>
                    )}
                  </div>
                )}

                {pasteRows.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <h3 className="font-black text-slate-900 uppercase tracking-wide">
                          {t[lang].pastePreviewTitle} ({pasteRows.length})
                        </h3>
                        <span className="text-emerald-700 font-bold">
                          · {t[lang].pasteSummaryValid.replace('{valid}', String(validPasteRowsCount))}
                        </span>
                        {issuePasteRowsCount > 0 && (
                          <span className="text-amber-700 font-bold">
                            · {t[lang].pasteSummaryIssues.replace('{issues}', String(issuePasteRowsCount))}
                          </span>
                        )}
                      </div>
                      {invalidPasteRowsCount > 0 && (
                        <button
                          type="button"
                          onClick={handleRemoveInvalidPasteRows}
                          className="text-xs font-bold text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 px-2.5 py-1 rounded-lg transition-colors"
                        >
                          {t[lang].pasteRemoveInvalid}
                        </button>
                      )}
                    </div>

                    {zeroWeightPasteRowsCount > 0 && (
                      <div className="bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2 text-[11px] text-slate-700 font-semibold flex items-center gap-2">
                        <Info size={14} className="shrink-0 text-slate-500" />
                        <span>{t[lang].pasteNoWeightBanner}</span>
                      </div>
                    )}

                    {/* Desktop Preview Table */}
                    <div className="hidden sm:block border border-gray-200 rounded-xl overflow-x-auto bg-white">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-gray-200 text-[10px] uppercase font-black text-slate-500">
                            <th className="py-2.5 px-2.5 w-8 text-center">#</th>
                            <th className="py-2.5 px-2">{t[lang].type}</th>
                            <th className="py-2.5 px-2">{t[lang].series}</th>
                            <th className="py-2.5 px-2 text-right w-20">{t[lang].length}</th>
                            <th className="py-2.5 px-2 text-right w-20">{t[lang].width}</th>
                            <th className="py-2.5 px-2 text-right w-20">{t[lang].heightShort}</th>
                            <th className="py-2.5 px-2 text-right w-24">{t[lang].weight}</th>
                            <th className="py-2.5 px-2 w-44">{t[lang].pasteStatusCol}</th>
                            <th className="py-2.5 px-2 w-10"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {pasteRows.map((row, idx) => {
                            const diag = pasteRowDiagnostics[idx];
                            const rowBg = diag?.invalidDim
                              ? 'bg-red-50/70'
                              : diag?.hasWarning
                              ? 'bg-amber-50/60'
                              : 'hover:bg-slate-50/70';
                            return (
                              <tr key={row.id} className={rowBg}>
                                <td className="py-1.5 px-2 text-center font-mono text-[11px] text-slate-400 tabular-nums">
                                  {idx + 1}
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    value={row.type}
                                    onChange={e => handleUpdatePasteRow(row.id, 'type', e.target.value)}
                                    className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-bold outline-none focus:border-amber-500"
                                  />
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    value={row.serialNumber}
                                    onChange={e => handleUpdatePasteRow(row.id, 'serialNumber', e.target.value)}
                                    className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-mono outline-none focus:border-amber-500"
                                  />
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    type="number"
                                    value={row.length || ''}
                                    onChange={e => handleUpdatePasteRow(row.id, 'length', Number(e.target.value))}
                                    className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500 ${row.length <= 0 ? 'border-red-400 bg-red-50' : 'border-gray-200'}`}
                                  />
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    type="number"
                                    value={row.width || ''}
                                    onChange={e => handleUpdatePasteRow(row.id, 'width', Number(e.target.value))}
                                    className={`w-full bg-white border rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500 ${row.width <= 0 ? 'border-red-400 bg-red-50' : 'border-gray-200'}`}
                                  />
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    type="number"
                                    placeholder="0"
                                    value={row.height || ''}
                                    onChange={e => handleUpdatePasteRow(row.id, 'height', Number(e.target.value))}
                                    className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500"
                                  />
                                </td>
                                <td className="py-1.5 px-1.5">
                                  <input
                                    type="number"
                                    placeholder="0"
                                    value={row.weight || ''}
                                    onChange={e => handleUpdatePasteRow(row.id, 'weight', Number(e.target.value))}
                                    className="w-full bg-white border border-gray-200 rounded px-2 py-1 text-xs font-mono text-right tabular-nums outline-none focus:border-amber-500"
                                  />
                                </td>
                                <td className="py-1.5 px-2">
                                  <div className="space-y-1">
                                    {diag?.hasWarning ? (
                                      <div className={`flex items-center gap-1 text-[11px] font-bold leading-tight ${diag.invalidDim ? 'text-red-700' : 'text-amber-700'}`}>
                                        <AlertTriangle size={12} className="shrink-0" />
                                        <span>{diag.issues.join(' / ')}</span>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                        <CheckCircle2 size={12} className="shrink-0" />
                                        <span>{t[lang].pasteReady}</span>
                                        {diag?.noWeight && (
                                          <span className="text-[10px] font-semibold text-slate-400">· 0 kg</span>
                                        )}
                                      </div>
                                    )}
                                    {row.height && row.height > 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => handleSwapPasteHeight(row.id)}
                                        className="text-[10px] font-bold text-blue-600 hover:underline block"
                                      >
                                        {t[lang].scanSwapHeight.replace('{h}', String(row.height))}
                                      </button>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="py-1.5 px-1.5 text-center">
                                  <button
                                    type="button"
                                    onClick={() => setPasteRows(prev => prev.filter(r => r.id !== row.id))}
                                    className="text-slate-400 hover:text-red-600 p-1 rounded"
                                    aria-label={t[lang].delete}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Editable Preview Cards */}
                    <div className="sm:hidden space-y-2.5">
                      {pasteRows.map((row, idx) => {
                        const diag = pasteRowDiagnostics[idx];
                        return (
                          <div
                            key={row.id}
                            className={`border rounded-xl p-3 space-y-2 ${diag?.invalidDim ? 'bg-red-50/70 border-red-200' : diag?.hasWarning ? 'bg-amber-50/60 border-amber-200' : 'bg-white border-gray-200'}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-[11px] font-bold text-slate-400">#{idx + 1}</span>
                                {diag?.hasWarning ? (
                                  <span className={`flex items-center gap-1 text-[11px] font-bold truncate ${diag.invalidDim ? 'text-red-700' : 'text-amber-700'}`}>
                                    <AlertTriangle size={12} className="shrink-0" />
                                    <span className="truncate">{diag.issues.join(' / ')}</span>
                                  </span>
                                ) : (
                                  <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                    <CheckCircle2 size={12} className="shrink-0" />
                                    <span>{t[lang].pasteReady}</span>
                                    {diag?.noWeight && (
                                      <span className="text-[10px] font-semibold text-slate-400">· 0 kg</span>
                                    )}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1">
                                {row.height && row.height > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => handleSwapPasteHeight(row.id)}
                                    className="text-[10px] font-bold px-2 py-1 rounded bg-blue-50 text-blue-700 border border-blue-200"
                                  >
                                    H:{row.height}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => setPasteRows(prev => prev.filter(r => r.id !== row.id))}
                                  className="min-h-[32px] min-w-[32px] flex items-center justify-center text-red-500 rounded-lg bg-white border border-gray-200"
                                  aria-label={t[lang].delete}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                placeholder={t[lang].type}
                                value={row.type}
                                onChange={e => handleUpdatePasteRow(row.id, 'type', e.target.value)}
                                className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-bold outline-none focus:border-amber-500"
                              />
                              <input
                                placeholder={t[lang].series}
                                value={row.serialNumber}
                                onChange={e => handleUpdatePasteRow(row.id, 'serialNumber', e.target.value)}
                                className="w-full bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono outline-none focus:border-amber-500"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="number"
                                placeholder={t[lang].length}
                                value={row.length || ''}
                                onChange={e => handleUpdatePasteRow(row.id, 'length', Number(e.target.value))}
                                className={`w-full bg-white border rounded-lg px-2 py-1.5 text-xs font-mono outline-none focus:border-amber-500 ${row.length <= 0 ? 'border-red-400' : 'border-gray-200'}`}
                              />
                              <input
                                type="number"
                                placeholder={t[lang].width}
                                value={row.width || ''}
                                onChange={e => handleUpdatePasteRow(row.id, 'width', Number(e.target.value))}
                                className={`w-full bg-white border rounded-lg px-2 py-1.5 text-xs font-mono outline-none focus:border-amber-500 ${row.width <= 0 ? 'border-red-400' : 'border-gray-200'}`}
                              />
                              <input
                                type="number"
                                placeholder={t[lang].heightShort}
                                value={row.height || ''}
                                onChange={e => handleUpdatePasteRow(row.id, 'height', Number(e.target.value))}
                                className="w-full bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-mono outline-none focus:border-amber-500"
                              />
                              <input
                                type="number"
                                placeholder="0"
                                value={row.weight || ''}
                                onChange={e => handleUpdatePasteRow(row.id, 'weight', Number(e.target.value))}
                                className="w-full bg-white border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-mono outline-none focus:border-amber-500"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="px-4 py-3.5 sm:px-8 sm:py-5 bg-slate-50 border-t border-gray-100 flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
                <span className="text-xs text-slate-600 font-bold">
                  {t[lang].units}: {validPasteRowsCount} / {pasteRows.length}
                </span>
                <div className="flex gap-3 justify-end">
                  <button onClick={()=>setShowPasteModal(false)} className="min-h-[40px] px-4 text-sm font-bold text-slate-500">{t[lang].cancel}</button>
                  <button
                    disabled={validPasteRowsCount === 0}
                    onClick={handlePasteData}
                    className="min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white rounded-xl px-6 sm:px-8 py-2 text-sm font-bold disabled:opacity-40 transition-colors"
                  >
                    {t[lang].importManifest} ({validPasteRowsCount})
                  </button>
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
