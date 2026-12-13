import { CargoItem, TrailerPlan, PlacedItem } from '../types';

export const SAFETY_GAP = 7.62;
export const MAX_OVERHANG_CM = 150;

export function isBasketItem(item: Pick<CargoItem, 'type' | 'serialNumber'>): boolean {
  const text = `${item.type || ''} ${item.serialNumber || ''}`.toLowerCase();
  return (
    text.includes('basket') ||
    text.includes('bsk') ||
    text.includes('half height') ||
    text.includes('half-height') ||
    text.includes('open top') ||
    text.includes('open-top')
  );
}

export function isToteTankItem(item: Pick<CargoItem, 'type'>): boolean {
  const typeText = (item.type || '').toLowerCase();
  return typeText.includes('tote');
}

export function isLooseToolItem(item: Pick<CargoItem, 'type' | 'length' | 'width'>): boolean {
  const typeText = (item.type || '').toLowerCase();
  if (
    typeText.includes('loose tool') ||
    typeText.includes('loosetool') ||
    typeText.includes('loose_tool') ||
    typeText.includes('tool box') ||
    typeText.includes('toolbox') ||
    typeText.includes('loose') ||
    typeText.includes('hand tool') ||
    typeText.includes('small tool')
  ) {
    return true;
  }

  const narrowerSide = Math.min(item.length || 0, item.width || 0);
  if (
    narrowerSide > 0 &&
    narrowerSide <= 80 &&
    (typeText.includes('pipe') ||
      typeText.includes('skid') ||
      typeText.includes('pallet') ||
      typeText.includes('spool') ||
      typeText.includes('drum'))
  ) {
    return true;
  }

  return false;
}

export interface UnplaceableItemInfo {
  item: CargoItem;
  reason: 'width' | 'length' | 'weight';
}

export function getUnplaceableItems(
  items: CargoItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  trailerCapacity: number
): UnplaceableItemInfo[] {
  const unplaceable: UnplaceableItemInfo[] = [];
  for (const item of items) {
    const al = Math.max(item.length || 0, item.width || 0);
    const aw = Math.min(item.length || 0, item.width || 0);

    if ((item.weight || 0) > trailerCapacity) {
      unplaceable.push({ item, reason: 'weight' });
      continue;
    }
    if (aw > trailerWidth) {
      unplaceable.push({ item, reason: 'width' });
      continue;
    }
    if (!allowOverhang) {
      if (al > trailerLength) {
        unplaceable.push({ item, reason: 'length' });
      }
    } else {
      const maxLenWithOh = trailerLength + MAX_OVERHANG_CM;
      const deckSupportPct = al > 0 ? trailerLength / al : 1;
      if (al > maxLenWithOh || deckSupportPct < 0.7) {
        unplaceable.push({ item, reason: 'length' });
      }
    }
  }
  return unplaceable;
}

function isValidPosition(
  x: number,
  y: number,
  aw: number,
  al: number,
  item: CargoItem,
  placedItems: PlacedItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  allowLooseToolAlongsideBasket: boolean
): boolean {
  // 1. Must fit within width
  if (x < 0 || x + aw > trailerWidth) return false;

  // 2. Must fit within length (considering strict 150cm max overhang)
  let fitsLength = (y + al) <= trailerLength;
  
  if (!fitsLength && allowOverhang) {
    const maxAllowedWithOh = trailerLength + MAX_OVERHANG_CM;
    const startsOnDeck = y < trailerLength;
    const deckSupport = trailerLength - y;
    const supportPct = (deckSupport / al) >= 0.7;
    const withinAbsoluteLimit = (y + al) <= maxAllowedWithOh;
    
    if (startsOnDeck && supportPct && withinAbsoluteLimit) {
      fitsLength = true;
    }
  }
  
  if (!fitsLength) return false;

  // 3. Must not overlap with any already placed items
  for (const p of placedItems) {
    const overlapsP = !(
      x + aw + SAFETY_GAP <= p.x ||
      p.x + p.width + SAFETY_GAP <= x ||
      y + al + SAFETY_GAP <= p.y ||
      p.y + p.length + SAFETY_GAP <= y
    );
    if (overlapsP) return false;
  }

  // 4. Special rule: loose tool alongside basket and centering
  const isLooseTool = isLooseToolItem(item);
  if (isLooseTool) {
    const centerX = (trailerWidth - aw) / 2;
    const isCentered = Math.abs(x - centerX) < 1;
    if (!isCentered) {
      if (!allowLooseToolAlongsideBasket) return false;
      
      // Must be alongside a basket (Y ranges overlap and placed item is a basket)
      const hasOverlappingBasket = placedItems.some(p => {
        const isPBasket = isBasketItem(p);
        const overlapsY = !(y + al <= p.y || p.y + p.length <= y);
        return isPBasket && overlapsY;
      });
      if (!hasOverlappingBasket) return false;
    }
  }

  return true;
}

function findBestPosition(
  item: CargoItem,
  placedItems: PlacedItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  allowLooseToolAlongsideBasket: boolean,
  trailerCapacity: number,
  currentWeight: number,
  maxToteTanksPerTrailer: number = 0
): { x: number; y: number; length: number; width: number } | null {
  const al = Math.max(item.length, item.width);
  const aw = Math.min(item.length, item.width);

  // Enforce max Tote Tanks per trailer (weight/lashing safety limit)
  if (maxToteTanksPerTrailer > 0 && isToteTankItem(item)) {
    const toteCount = placedItems.filter(isToteTankItem).length;
    if (toteCount >= maxToteTanksPerTrailer) {
      return null;
    }
  }

  // Check weight capacity first
  if (currentWeight + (item.weight || 0) > trailerCapacity) {
    return null;
  }

  const isLooseTool = isLooseToolItem(item);

  // Collect candidate Y coordinates
  const yCandidatesSet = new Set<number>([0]);
  for (const p of placedItems) {
    yCandidatesSet.add(p.y);
    yCandidatesSet.add(p.y + p.length + SAFETY_GAP);
  }
  const yCandidates = Array.from(yCandidatesSet).sort((a, b) => a - b);

  // Collect candidate X coordinates
  const xCandidatesSet = new Set<number>();
  if (!isLooseTool) {
    // Non-loose tools must be centered
    xCandidatesSet.add((trailerWidth - aw) / 2);
  } else {
    // Loose tools can be centered, leftmost, rightmost, or adjacent to any placed item
    xCandidatesSet.add(0);
    xCandidatesSet.add(trailerWidth - aw);
    xCandidatesSet.add((trailerWidth - aw) / 2);
    for (const p of placedItems) {
      xCandidatesSet.add(p.x + p.width + SAFETY_GAP);
      xCandidatesSet.add(p.x - aw - SAFETY_GAP);
    }
  }
  
  const xCandidates = Array.from(xCandidatesSet)
    .filter(x => x >= 0 && x + aw <= trailerWidth)
    .sort((a, b) => a - b);

  // Try to find the first candidate (x, y) that is valid
  for (const y of yCandidates) {
    for (const x of xCandidates) {
      if (isValidPosition(x, y, aw, al, item, placedItems, trailerWidth, trailerLength, allowOverhang, allowLooseToolAlongsideBasket)) {
        return { x, y, length: al, width: aw };
      }
    }
  }

  return null;
}

function packLooseToolsInTrailer(
  looseToPack: CargoItem[],
  placedInThisTrailer: PlacedItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  allowLooseToolAlongsideBasket: boolean,
  trailerCapacity: number,
  currentWeight: number
): { placed: PlacedItem[], remainingLoose: CargoItem[], weightAdded: number } {
  let placed = [...placedInThisTrailer];
  let unplaced = [...looseToPack];
  let weightAdded = 0;

  let placedAny = true;
  while (placedAny && unplaced.length > 0) {
    placedAny = false;

    // Get all candidate Y positions
    const yCandidatesSet = new Set<number>([0]);
    for (const p of placed) {
      yCandidatesSet.add(p.y);
      yCandidatesSet.add(p.y + p.length + SAFETY_GAP);
    }
    const yCandidates = Array.from(yCandidatesSet).sort((a, b) => a - b);

    let bestPlacement: {
      k: number,
      y: number,
      positions: { item: CargoItem, x: number, width: number, length: number }[]
    } | null = null;

    for (const y of yCandidates) {
      // 1. Try to pack k items side-by-side in a centered symmetric row with 20cm gap
      for (let k = unplaced.length; k >= 1; k--) {
        const subset = unplaced.slice(0, k);
        const subsetWeight = subset.reduce((sum, item) => sum + (item.weight || 0), 0);
        if (currentWeight + weightAdded + subsetWeight > trailerCapacity) continue;

        const widths = subset.map(item => Math.min(item.length, item.width));
        const lengths = subset.map(item => Math.max(item.length, item.width));
        const W_total = widths.reduce((sum, w) => sum + w, 0) + (k - 1) * 20;

        if (W_total <= trailerWidth) {
          const startX = (trailerWidth - W_total) / 2;
          let ok = true;
          const tempPositions: { item: CargoItem, x: number, width: number, length: number }[] = [];

          for (let i = 0; i < k; i++) {
            const item = subset[i];
            const aw = widths[i];
            const al = lengths[i];
            const x_i = startX + widths.slice(0, i).reduce((sum, w) => sum + w, 0) + i * 20;

            let fitsLength = (y + al) <= trailerLength;
            if (!fitsLength && allowOverhang) {
              const OH_LIMIT = 150;
              const maxAllowedWithOh = trailerLength + OH_LIMIT;
              const startsOnDeck = y < trailerLength;
              const deckSupport = trailerLength - y;
              const supportPct = (deckSupport / al) >= 0.7;
              const withinAbsoluteLimit = (y + al) <= maxAllowedWithOh;
              if (startsOnDeck && supportPct && withinAbsoluteLimit) {
                fitsLength = true;
              }
            }

            if (!fitsLength) {
              ok = false;
              break;
            }

            // Check overlap with placed items
            for (const p of placed) {
              const overlaps = !(
                x_i + aw + SAFETY_GAP <= p.x ||
                p.x + p.width + SAFETY_GAP <= x_i ||
                y + al + SAFETY_GAP <= p.y ||
                p.y + p.length + SAFETY_GAP <= y
              );
              if (overlaps) {
                ok = false;
                break;
              }
            }
            if (!ok) break;

            // Check alongside basket rule if disabled
            if (!allowLooseToolAlongsideBasket) {
              for (const p of placed) {
                const isPBasket = isBasketItem(p);
                const overlapsY = !(y + al + SAFETY_GAP <= p.y || p.y + p.length + SAFETY_GAP <= y);
                if (isPBasket && overlapsY) {
                  ok = false;
                  break;
                }
              }
            }
            if (!ok) break;

            tempPositions.push({ item, x: x_i, width: aw, length: al });
          }

          if (ok) {
            bestPlacement = { k, y, positions: tempPositions };
            break;
          }
        }
      }

      if (bestPlacement) break;

      // 2. If centered row didn't fit at this Y and alongside-basket mode is enabled,
      // try placing a loose tool alongside a basket overlapping this Y.
      if (allowLooseToolAlongsideBasket && unplaced.length > 0) {
        const item = unplaced[0];
        const itemWeight = item.weight || 0;
        if (currentWeight + weightAdded + itemWeight <= trailerCapacity) {
          const aw = Math.min(item.length, item.width);
          const al = Math.max(item.length, item.width);

          let fitsLength = (y + al) <= trailerLength;
          if (!fitsLength && allowOverhang) {
            const OH_LIMIT = 150;
            const maxAllowedWithOh = trailerLength + OH_LIMIT;
            const startsOnDeck = y < trailerLength;
            const deckSupport = trailerLength - y;
            const supportPct = (deckSupport / al) >= 0.7;
            const withinAbsoluteLimit = (y + al) <= maxAllowedWithOh;
            if (startsOnDeck && supportPct && withinAbsoluteLimit) {
              fitsLength = true;
            }
          }

          if (fitsLength) {
            const hasOverlappingBasket = placed.some(p => {
              const isPBasket = isBasketItem(p);
              const overlapsY = !(y + al <= p.y || p.y + p.length <= y);
              return isPBasket && overlapsY;
            });

            if (hasOverlappingBasket) {
              const xCandidatesSet = new Set<number>([0, trailerWidth - aw]);
              for (const p of placed) {
                xCandidatesSet.add(p.x + p.width + SAFETY_GAP);
                xCandidatesSet.add(p.x - aw - SAFETY_GAP);
              }
              const xCandidates = Array.from(xCandidatesSet)
                .filter(x => x >= 0 && x + aw <= trailerWidth)
                .sort((a, b) => a - b);

              for (const x of xCandidates) {
                let ok = true;
                for (const p of placed) {
                  const overlaps = !(
                    x + aw + SAFETY_GAP <= p.x ||
                    p.x + p.width + SAFETY_GAP <= x ||
                    y + al + SAFETY_GAP <= p.y ||
                    p.y + p.length + SAFETY_GAP <= y
                  );
                  if (overlaps) {
                    ok = false;
                    break;
                  }
                }
                if (ok) {
                  bestPlacement = {
                    k: 1,
                    y,
                    positions: [{ item, x, width: aw, length: al }]
                  };
                  break;
                }
              }
            }
          }
        }
      }

      if (bestPlacement) break;
    }

    if (bestPlacement) {
      for (const pos of bestPlacement.positions) {
        placed.push({
          ...pos.item,
          x: pos.x,
          y: bestPlacement.y,
          width: pos.width,
          length: pos.length
        });
        weightAdded += (pos.item.weight || 0);
      }
      const placedIds = new Set(bestPlacement.positions.map(p => p.item.id));
      unplaced = unplaced.filter(item => !placedIds.has(item.id));
      placedAny = true;
    }
  }

  return { placed, remainingLoose: unplaced, weightAdded };
}

function getItemScore(item: CargoItem): number {
  const al = Math.max(item.length || 0, item.width || 0);
  const aw = Math.min(item.length || 0, item.width || 0);
  // Maximize occupied area primarily, with length as tie-breaker
  return (al * aw) * 1000 + al;
}

function findBestFitCombination(
  candidates: CargoItem[],
  basePlaced: PlacedItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  allowLooseToolAlongsideBasket: boolean,
  trailerCapacity: number,
  baseWeight: number,
  maxToteTanksPerTrailer: number = 0
): { items: CargoItem[]; placements: PlacedItem[] } {
  if (candidates.length === 0) return { items: [], placements: [] };

  // Keep only candidates that can individually fit into basePlaced
  const eligible = candidates
    .filter(item =>
      findBestPosition(
        item,
        basePlaced,
        trailerWidth,
        trailerLength,
        allowOverhang,
        allowLooseToolAlongsideBasket,
        trailerCapacity,
        baseWeight,
        maxToteTanksPerTrailer
      ) !== null
    )
    .sort((a, b) => getItemScore(b) - getItemScore(a));

  if (eligible.length === 0) return { items: [], placements: [] };

  let bestScore = 0;
  let bestItems: CargoItem[] = [];
  let bestPlacements: PlacedItem[] = [];

  // Helper to run greedy pass for a given ordering to seed a strong lower bound
  const runGreedy = (ordered: CargoItem[]) => {
    const simPlaced = [...basePlaced];
    let simWeight = baseWeight;
    const chosen: CargoItem[] = [];
    const addedPlacements: PlacedItem[] = [];
    let score = 0;

    for (const item of ordered) {
      const pos = findBestPosition(
        item,
        simPlaced,
        trailerWidth,
        trailerLength,
        allowOverhang,
        allowLooseToolAlongsideBasket,
        trailerCapacity,
        simWeight,
        maxToteTanksPerTrailer
      );
      if (pos) {
        const placedItem: PlacedItem = {
          ...item,
          x: pos.x,
          y: pos.y,
          length: pos.length,
          width: pos.width
        };
        simPlaced.push(placedItem);
        addedPlacements.push(placedItem);
        chosen.push(item);
        simWeight += (item.weight || 0);
        score += getItemScore(item);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestItems = chosen;
      bestPlacements = addedPlacements;
    }
  };

  // Seed with area-descending and length-descending greedy solutions
  runGreedy(eligible);
  runGreedy([...eligible].sort((a, b) => Math.max(b.length, b.width) - Math.max(a.length, a.width)));

  // Suffix score upper bound for branch-and-bound pruning
  const suffixScore = new Array<number>(eligible.length + 1).fill(0);
  for (let i = eligible.length - 1; i >= 0; i--) {
    suffixScore[i] = suffixScore[i + 1] + getItemScore(eligible[i]);
  }

  let nodesVisited = 0;
  const MAX_NODES = 2500;

  const dfs = (
    idx: number,
    curPlaced: PlacedItem[],
    curWeight: number,
    curChosen: CargoItem[],
    curAdded: PlacedItem[],
    curScore: number
  ) => {
    if (curScore > bestScore) {
      bestScore = curScore;
      bestItems = [...curChosen];
      bestPlacements = [...curAdded];
    }

    if (idx >= eligible.length || nodesVisited >= MAX_NODES) return;
    if (curScore + suffixScore[idx] <= bestScore) return;

    nodesVisited++;

    const item = eligible[idx];
    const pos = findBestPosition(
      item,
      curPlaced,
      trailerWidth,
      trailerLength,
      allowOverhang,
      allowLooseToolAlongsideBasket,
      trailerCapacity,
      curWeight,
      maxToteTanksPerTrailer
    );

    if (pos) {
      const placedItem: PlacedItem = {
        ...item,
        x: pos.x,
        y: pos.y,
        length: pos.length,
        width: pos.width
      };
      curChosen.push(item);
      curAdded.push(placedItem);
      curPlaced.push(placedItem);
      dfs(
        idx + 1,
        curPlaced,
        curWeight + (item.weight || 0),
        curChosen,
        curAdded,
        curScore + getItemScore(item)
      );
      curPlaced.pop();
      curAdded.pop();
      curChosen.pop();
    }

    if (nodesVisited < MAX_NODES) {
      dfs(idx + 1, curPlaced, curWeight, curChosen, curAdded, curScore);
    }
  };

  dfs(0, [...basePlaced], baseWeight, [], [], 0);

  return { items: bestItems, placements: bestPlacements };
}

export function packCargo(
  items: CargoItem[],
  trailerWidth: number = 250,
  trailerLength: number = 1200,
  allowOverhang: boolean = false,
  trailerCapacity: number = 25000,
  allowLooseToolAlongsideBasket: boolean = false,
  maxToteTanksPerTrailer: number = 8
): TrailerPlan[] {
  const trailers: TrailerPlan[] = [];
  const unplaceableSet = new Set(
    getUnplaceableItems(items, trailerWidth, trailerLength, allowOverhang, trailerCapacity)
      .filter(u => u.item.manualTrailerIndex === undefined)
      .map(u => u.item.id)
  );
  let unplacedItems = items.filter(item => !unplaceableSet.has(item.id));
  let currentTrailerIdx = 0;

  const maxManualIdx = items.reduce((max, item) => 
    item.manualTrailerIndex !== undefined ? Math.max(max, item.manualTrailerIndex) : max, -1);

  while (unplacedItems.length > 0 || currentTrailerIdx <= maxManualIdx) {
    const trailerId = `Trailer ${currentTrailerIdx + 1}`;
    const placedInThisTrailer: PlacedItem[] = [];
    let currentWeight = 0;

    const manuallyAssignedItems = unplacedItems.filter(item => item.manualTrailerIndex === currentTrailerIdx);
    const manualNonLoose = manuallyAssignedItems.filter(item => !isLooseToolItem(item));
    const manualLoose = manuallyAssignedItems.filter(item => isLooseToolItem(item));

    for (const item of manualNonLoose) {
      const pos = findBestPosition(
        item,
        placedInThisTrailer,
        trailerWidth,
        trailerLength,
        allowOverhang,
        allowLooseToolAlongsideBasket,
        trailerCapacity,
        currentWeight
      );
      
      if (pos) {
        placedInThisTrailer.push({
          ...item,
          x: pos.x,
          y: pos.y,
          length: pos.length,
          width: pos.width
        });
        currentWeight += (item.weight || 0);
        unplacedItems = unplacedItems.filter(ui => ui.id !== item.id);
      } else {
        const al = Math.max(item.length, item.width);
        const aw = Math.min(item.length, item.width);
        const currentY = placedInThisTrailer.reduce((max, p) => Math.max(max, p.y + p.length), 0) + (placedInThisTrailer.length > 0 ? SAFETY_GAP : 0);
        
        placedInThisTrailer.push({
          ...item,
          length: al,
          width: aw,
          x: (trailerWidth - aw) / 2,
          y: currentY
        });
        currentWeight += (item.weight || 0);
        unplacedItems = unplacedItems.filter(ui => ui.id !== item.id);
      }
    }

    const automaticItems = unplacedItems.filter(item => item.manualTrailerIndex === undefined);
    const autoNonLoose = automaticItems.filter(item => !isLooseToolItem(item));
    const autoLoose = automaticItems.filter(item => isLooseToolItem(item));

    // Use Best-Fit subset optimization so remaining space is utilized as fully as possible
    const { items: bestAutoNonLoose, placements: bestAutoPlacements } = findBestFitCombination(
      autoNonLoose,
      placedInThisTrailer,
      trailerWidth,
      trailerLength,
      allowOverhang,
      allowLooseToolAlongsideBasket,
      trailerCapacity,
      currentWeight,
      maxToteTanksPerTrailer
    );

    // Try ordering the chosen items heaviest-first toward the headboard (y = 0) for better CoG & SLB blocking
    let finalAutoPlacements = bestAutoPlacements;
    if (bestAutoNonLoose.length > 1) {
      const heavierFirst = [...bestAutoNonLoose].sort((a, b) => {
        const wDiff = (b.weight || 0) - (a.weight || 0);
        if (wDiff !== 0) return wDiff;
        return getItemScore(b) - getItemScore(a);
      });
      const simPlaced = [...placedInThisTrailer];
      let simWeight = currentWeight;
      const orderedPlacements: PlacedItem[] = [];
      let allFit = true;

      for (const item of heavierFirst) {
        const pos = findBestPosition(
          item,
          simPlaced,
          trailerWidth,
          trailerLength,
          allowOverhang,
          allowLooseToolAlongsideBasket,
          trailerCapacity,
          simWeight,
          maxToteTanksPerTrailer
        );
        if (!pos) {
          allFit = false;
          break;
        }
        const pItem: PlacedItem = { ...item, ...pos };
        simPlaced.push(pItem);
        orderedPlacements.push(pItem);
        simWeight += (item.weight || 0);
      }

      if (allFit && orderedPlacements.length === bestAutoNonLoose.length) {
        finalAutoPlacements = orderedPlacements;
      }
    }

    const chosenAutoIds = new Set(bestAutoNonLoose.map(i => i.id));
    placedInThisTrailer.push(...finalAutoPlacements);
    currentWeight += bestAutoNonLoose.reduce((sum, item) => sum + (item.weight || 0), 0);

    const remainingAutoNonLoose = autoNonLoose.filter(item => !chosenAutoIds.has(item.id));

    const looseToPack = [...manualLoose, ...autoLoose];
    const { placed: placedWithLoose, remainingLoose, weightAdded } = packLooseToolsInTrailer(
      looseToPack,
      placedInThisTrailer,
      trailerWidth,
      trailerLength,
      allowOverhang,
      allowLooseToolAlongsideBasket,
      trailerCapacity,
      currentWeight
    );

    const newPlacedLoose = placedWithLoose.slice(placedInThisTrailer.length);
    placedInThisTrailer.push(...newPlacedLoose);
    currentWeight += weightAdded;

    const placedLooseIds = new Set(newPlacedLoose.map(p => p.id));

    // Safeguard: any manualLoose item assigned to this trailer that didn't fit in 2D packing
    // should still be placed sequentially at the end (matching manualNonLoose behavior) so it is never lost.
    const unplacedManualLoose = manualLoose.filter(item => !placedLooseIds.has(item.id));
    for (const item of unplacedManualLoose) {
      const al = Math.max(item.length, item.width);
      const aw = Math.min(item.length, item.width);
      const currentY = placedInThisTrailer.reduce((max, p) => Math.max(max, p.y + p.length), 0) + (placedInThisTrailer.length > 0 ? 7.62 : 0);
      placedInThisTrailer.push({
        ...item,
        length: al,
        width: aw,
        x: (trailerWidth - aw) / 2,
        y: currentY
      });
      currentWeight += (item.weight || 0);
      placedLooseIds.add(item.id);
    }
    
    const manualForFuture = unplacedItems.filter(item => item.manualTrailerIndex !== undefined && item.manualTrailerIndex > currentTrailerIdx);
    const remainingAutoLoose = autoLoose.filter(item => !placedLooseIds.has(item.id) && remainingLoose.some(rl => rl.id === item.id));
    
    unplacedItems = [...manualForFuture, ...remainingAutoNonLoose, ...remainingAutoLoose];

    if (placedInThisTrailer.length > 0 || (currentTrailerIdx < maxManualIdx)) {
      const usedArea = placedInThisTrailer.reduce((acc, item) => acc + item.length * item.width, 0);
      const totalArea = trailerWidth * trailerLength;

      trailers.push({
        id: trailerId,
        items: placedInThisTrailer,
        width: trailerWidth,
        length: trailerLength,
        fillPercentage: (usedArea / totalArea) * 100,
        totalWeight: currentWeight,
        capacity: trailerCapacity
      });
    }

    currentTrailerIdx++;

    if (currentTrailerIdx > 50) break; 
  }

  return trailers;
}

function compactEmptyTrailers(
  cargo: CargoItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  trailerCapacity: number,
  allowLooseToolAlongsideBasket: boolean,
  maxToteTanksPerTrailer: number = 8
): CargoItem[] {
  const plans = packCargo(
    cargo,
    trailerWidth,
    trailerLength,
    allowOverhang,
    trailerCapacity,
    allowLooseToolAlongsideBasket,
    maxToteTanksPerTrailer
  );
  const nonEmptyPlans = plans.filter(p => p.items.length > 0);
  if (nonEmptyPlans.length === plans.length) return cargo;

  const newIndexById = new Map<string, number>();
  nonEmptyPlans.forEach((plan, newIdx) => {
    plan.items.forEach(item => newIndexById.set(item.id, newIdx));
  });

  return cargo.map(item => {
    if (item.manualTrailerIndex === undefined) return item;
    const newIdx = newIndexById.get(item.id);
    if (newIdx !== undefined && newIdx !== item.manualTrailerIndex) {
      return { ...item, manualTrailerIndex: newIdx };
    }
    return item;
  });
}

export function repackTrailerSpace(
  cargo: CargoItem[],
  targetTrailerIndex: number,
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  trailerCapacity: number,
  allowLooseToolAlongsideBasket: boolean,
  movedOutFrom: Record<string, number[]> = {},
  maxToteTanksPerTrailer: number = 8
): { updatedCargo: CargoItem[]; movedCount: number; pulledItemIds: string[] } {
  const currentTrailers = packCargo(
    cargo,
    trailerWidth,
    trailerLength,
    allowOverhang,
    trailerCapacity,
    allowLooseToolAlongsideBasket,
    maxToteTanksPerTrailer
  );

  if (targetTrailerIndex < 0 || targetTrailerIndex >= currentTrailers.length) {
    return { updatedCargo: cargo, movedCount: 0, pulledItemIds: [] };
  }

  const targetTrailer = currentTrailers[targetTrailerIndex];
  const alreadyPlacedOnTarget = [...targetTrailer.items];
  const baseWeight = targetTrailer.totalWeight;
  const alreadyOnTargetIds = new Set(alreadyPlacedOnTarget.map(i => i.id));

  // Gather candidate items from later trailers (> targetTrailerIndex),
  // excluding items the user explicitly moved OUT of targetTrailerIndex.
  const laterItems: CargoItem[] = [];
  for (let i = targetTrailerIndex + 1; i < currentTrailers.length; i++) {
    for (const placedItem of currentTrailers[i].items) {
      const original = cargo.find(c => c.id === placedItem.id);
      if (original && !(movedOutFrom[original.id]?.includes(targetTrailerIndex))) {
        laterItems.push(original);
      }
    }
  }

  if (laterItems.length === 0) {
    return { updatedCargo: cargo, movedCount: 0, pulledItemIds: [] };
  }

  const nonLooseCandidates = laterItems.filter(item => !isLooseToolItem(item));
  const looseCandidates = laterItems.filter(item => isLooseToolItem(item));

  const { items: chosenNonLoose, placements: nonLoosePlacements } = findBestFitCombination(
    nonLooseCandidates,
    alreadyPlacedOnTarget,
    trailerWidth,
    trailerLength,
    allowOverhang,
    allowLooseToolAlongsideBasket,
    trailerCapacity,
    baseWeight,
    maxToteTanksPerTrailer
  );

  const simulatedPlaced = [...alreadyPlacedOnTarget, ...nonLoosePlacements];
  const simWeight = baseWeight + chosenNonLoose.reduce((sum, i) => sum + (i.weight || 0), 0);

  let chosenLoose: CargoItem[] = [];
  if (looseCandidates.length > 0) {
    const { placed: placedWithLoose } = packLooseToolsInTrailer(
      looseCandidates,
      simulatedPlaced,
      trailerWidth,
      trailerLength,
      allowOverhang,
      allowLooseToolAlongsideBasket,
      trailerCapacity,
      simWeight
    );
    const newlyPlacedLoose = placedWithLoose.slice(simulatedPlaced.length);
    chosenLoose = newlyPlacedLoose.map(p => cargo.find(c => c.id === p.id)!).filter(Boolean);
  }

  const pulledIds = new Set<string>([
    ...chosenNonLoose.map(i => i.id),
    ...chosenLoose.map(i => i.id)
  ]);

  if (pulledIds.size === 0) {
    return { updatedCargo: cargo, movedCount: 0, pulledItemIds: [] };
  }

  let updatedCargo = cargo.map(item => {
    if (alreadyOnTargetIds.has(item.id) || pulledIds.has(item.id)) {
      return { ...item, manualTrailerIndex: targetTrailerIndex };
    }
    return item;
  });

  updatedCargo = compactEmptyTrailers(
    updatedCargo,
    trailerWidth,
    trailerLength,
    allowOverhang,
    trailerCapacity,
    allowLooseToolAlongsideBasket,
    maxToteTanksPerTrailer
  );

  return {
    updatedCargo,
    movedCount: pulledIds.size,
    pulledItemIds: Array.from(pulledIds)
  };
}

export function fillAllTrailerGaps(
  cargo: CargoItem[],
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean,
  trailerCapacity: number,
  allowLooseToolAlongsideBasket: boolean,
  movedOutFrom: Record<string, number[]> = {},
  maxToteTanksPerTrailer: number = 8
): { updatedCargo: CargoItem[]; movedCount: number; pulledItemIds: string[] } {
  let workingCargo = [...cargo];
  let totalMoved = 0;
  const allPulledIds: string[] = [];

  let tIdx = 0;
  while (tIdx < 50) {
    const plans = packCargo(
      workingCargo,
      trailerWidth,
      trailerLength,
      allowOverhang,
      trailerCapacity,
      allowLooseToolAlongsideBasket,
      maxToteTanksPerTrailer
    );
    if (tIdx >= plans.length - 1) break;

    const { updatedCargo, movedCount, pulledItemIds } = repackTrailerSpace(
      workingCargo,
      tIdx,
      trailerWidth,
      trailerLength,
      allowOverhang,
      trailerCapacity,
      allowLooseToolAlongsideBasket,
      movedOutFrom,
      maxToteTanksPerTrailer
    );

    if (movedCount > 0) {
      workingCargo = updatedCargo;
      totalMoved += movedCount;
      allPulledIds.push(...pulledItemIds);
    }

    tIdx++;
  }

  return { updatedCargo: workingCargo, movedCount: totalMoved, pulledItemIds: allPulledIds };
}

export interface TrailerWeightMetrics {
  totalWeight: number;
  center50Weight: number;
  center50Pct: number;
  is6050Violated: boolean;
  cogY: number;
  cogYPct: number;
  isTailHeavy: boolean;
  cogX: number;
  lateralOffsetPct: number;
  isLateralOffCenter: boolean;
}

export function computeTrailerWeightMetrics(
  items: Array<{ x: number; y: number; width: number; length: number; weight: number }>,
  trailerWidth: number,
  trailerLength: number
): TrailerWeightMetrics {
  const totalWeight = items.reduce((sum, it) => sum + (it.weight || 0), 0);
  if (totalWeight <= 0 || trailerLength <= 0 || trailerWidth <= 0) {
    return {
      totalWeight: 0,
      center50Weight: 0,
      center50Pct: 0,
      is6050Violated: false,
      cogY: trailerLength / 2,
      cogYPct: 50,
      isTailHeavy: false,
      cogX: trailerWidth / 2,
      lateralOffsetPct: 0,
      isLateralOffCenter: false
    };
  }

  const centerStart = trailerLength * 0.25;
  const centerEnd = trailerLength * 0.75;

  let center50Weight = 0;
  let momentY = 0;
  let momentX = 0;

  for (const item of items) {
    const wt = item.weight || 0;
    const len = Math.max(1, item.length);
    const overlapStart = Math.max(item.y, centerStart);
    const overlapEnd = Math.min(item.y + len, centerEnd);
    if (overlapEnd > overlapStart) {
      center50Weight += wt * ((overlapEnd - overlapStart) / len);
    }
    momentY += wt * (item.y + len / 2);
    momentX += wt * (item.x + item.width / 2);
  }

  const center50Pct = (center50Weight / totalWeight) * 100;
  const cogY = momentY / totalWeight;
  const cogYPct = (cogY / trailerLength) * 100;
  const cogX = momentX / totalWeight;
  const lateralOffsetPct = (Math.abs(cogX - trailerWidth / 2) / trailerWidth) * 100;

  return {
    totalWeight,
    center50Weight,
    center50Pct,
    is6050Violated: center50Pct > 60.05,
    cogY,
    cogYPct,
    isTailHeavy: cogYPct > 60,
    cogX,
    lateralOffsetPct,
    isLateralOffCenter: lateralOffsetPct > 15
  };
}

export interface DragCollisionResult {
  outOfBounds: boolean;
  overhangViolation: boolean;
  collidingIds: string[];
}

export function checkCargoCollision(
  targetId: string,
  x: number,
  y: number,
  width: number,
  length: number,
  otherItems: Array<{ id: string; x: number; y: number; width: number; length: number }>,
  trailerWidth: number,
  trailerLength: number,
  allowOverhang: boolean
): DragCollisionResult {
  const outOfBounds =
    x < -0.5 ||
    y < -0.5 ||
    x + width > trailerWidth + 0.5 ||
    (!allowOverhang && y + length > trailerLength + 0.5) ||
    (allowOverhang && y + length > trailerLength + MAX_OVERHANG_CM + 0.5);

  let overhangViolation = false;
  if (allowOverhang && y + length > trailerLength) {
    const onDeck = Math.max(0, trailerLength - y);
    const supportPct = length > 0 ? onDeck / length : 1;
    const ohDist = y + length - trailerLength;
    if (supportPct < 0.7 || ohDist > MAX_OVERHANG_CM + 0.5 || y >= trailerLength) {
      overhangViolation = true;
    }
  }

  const collidingIds: string[] = [];
  for (const p of otherItems) {
    if (p.id === targetId) continue;
    const overlaps = !(
      x + width + SAFETY_GAP <= p.x + 0.1 ||
      p.x + p.width + SAFETY_GAP <= x + 0.1 ||
      y + length + SAFETY_GAP <= p.y + 0.1 ||
      p.y + p.length + SAFETY_GAP <= y + 0.1
    );
    if (overlaps) {
      collidingIds.push(p.id);
    }
  }

  return { outOfBounds, overhangViolation, collidingIds };
}


