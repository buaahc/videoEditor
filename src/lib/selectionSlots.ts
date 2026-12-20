import { clampRegion } from './timelineMath.ts';
import type { AudioRegion, SplitSegmentInput } from './types.ts';

export type SelectionSlotTab = 'export' | 'process';

export interface RangeSelectionSlot {
  id: string;
  name: string;
  locked: boolean;
  start: number | null;
  end: number | null;
  targetExportSegmentId: string | null;
  linkedRegionId: string | null;
}

export const MAX_SELECTION_SLOTS = 12;

export function getNextDefaultSlotName(slots: ReadonlyArray<Pick<RangeSelectionSlot, 'name'>>): string {
  let num = slots.length + 1;
  while (slots.some((s) => s.name === `选段${num}`)) {
    num += 1;
  }
  return `选段${num}`;
}

export function createDefaultSelectionSlots(
  count = 2,
  idPrefix = 'slot',
): RangeSelectionSlot[] {
  const safeCount = Math.max(1, Math.min(MAX_SELECTION_SLOTS, Math.floor(count)));
  return Array.from({ length: safeCount }, (_, idx) => ({
    id: `${idPrefix}-${idx + 1}`,
    name: `选段${idx + 1}`,
    locked: false,
    start: null,
    end: null,
    targetExportSegmentId: null,
    linkedRegionId: null,
  }));
}

export function isSlotRangeValid(slot: Pick<RangeSelectionSlot, 'start' | 'end'>): boolean {
  return (
    slot.start !== null &&
    slot.end !== null &&
    Number.isFinite(slot.start) &&
    Number.isFinite(slot.end) &&
    slot.end > slot.start + 0.01
  );
}

/**
 * Determines where range playback should start when clicking a slot's Play button:
 * - If currentTime is inside [slotStart, slotEnd - minRemaining], resume from currentTime.
 * - Otherwise (before start, after end, or at the tail boundary), start from slotStart (首帧).
 */
export function resolveSlotPlaybackStart(
  slotStart: number,
  slotEnd: number,
  currentTime: number,
  minPlayableRemainingSeconds = 0.05,
): number {
  const startBoundaryTolerance = 0.005;
  if (
    Number.isFinite(currentTime) &&
    currentTime >= slotStart - startBoundaryTolerance &&
    currentTime <= slotEnd - minPlayableRemainingSeconds
  ) {
    return Math.max(slotStart, currentTime);
  }
  return slotStart;
}

export function resolveSlotTargetSegmentId(
  slot: Pick<RangeSelectionSlot, 'targetExportSegmentId'>,
  slotIndex: number,
  exportSegments: ReadonlyArray<Pick<SplitSegmentInput, 'id'>>,
): string | null {
  if (exportSegments.length === 0) return null;
  if (
    slot.targetExportSegmentId &&
    exportSegments.some((seg) => seg.id === slot.targetExportSegmentId)
  ) {
    return slot.targetExportSegmentId;
  }
  return exportSegments[slotIndex]?.id ?? exportSegments[0]?.id ?? null;
}

export function updateSlotById(
  slots: ReadonlyArray<RangeSelectionSlot>,
  slotId: string,
  patch: Partial<RangeSelectionSlot>,
): RangeSelectionSlot[] {
  return slots.map((slot) => (slot.id === slotId ? { ...slot, ...patch } : slot));
}

export function updateEditableSlotById(
  slots: ReadonlyArray<RangeSelectionSlot>,
  slotId: string,
  patch: Partial<Pick<RangeSelectionSlot, 'name' | 'start' | 'end'>>,
): RangeSelectionSlot[] {
  return slots.map((slot) => {
    if (slot.id !== slotId || slot.locked) return slot;
    return { ...slot, ...patch };
  });
}

export function toggleSlotLockById(
  slots: ReadonlyArray<RangeSelectionSlot>,
  slotId: string,
): RangeSelectionSlot[] {
  return slots.map((slot) =>
    slot.id === slotId ? { ...slot, locked: !slot.locked } : slot,
  );
}

export function appendSelectionSlot(
  slots: ReadonlyArray<RangeSelectionSlot>,
  nextId: string,
): { slots: RangeSelectionSlot[]; addedId: string | null } {
  if (slots.length >= MAX_SELECTION_SLOTS) {
    return { slots: [...slots], addedId: null };
  }
  const nextSlot: RangeSelectionSlot = {
    id: nextId,
    name: getNextDefaultSlotName(slots),
    locked: false,
    start: null,
    end: null,
    targetExportSegmentId: null,
    linkedRegionId: null,
  };
  return {
    slots: [...slots, nextSlot],
    addedId: nextId,
  };
}

export function removeSelectionSlot(
  slots: ReadonlyArray<RangeSelectionSlot>,
  slotId: string,
  activeSlotId: string,
): {
  slots: RangeSelectionSlot[];
  nextActiveId: string;
  removedSlot: RangeSelectionSlot | null;
} {
  if (slots.length <= 1) {
    return { slots: [...slots], nextActiveId: activeSlotId, removedSlot: null };
  }
  const idx = slots.findIndex((s) => s.id === slotId);
  if (idx === -1 || slots[idx].locked) {
    return { slots: [...slots], nextActiveId: activeSlotId, removedSlot: null };
  }
  const removedSlot = slots[idx];
  const nextSlots = slots.filter((s) => s.id !== slotId);
  const nextActiveId =
    activeSlotId === slotId
      ? nextSlots[Math.min(idx, nextSlots.length - 1)].id
      : activeSlotId;
  return { slots: nextSlots, nextActiveId, removedSlot };
}

export function syncLinkedRegionRange(
  regions: ReadonlyArray<AudioRegion>,
  slot: Pick<RangeSelectionSlot, 'start' | 'end' | 'locked' | 'linkedRegionId'>,
  mediaDuration: number,
  minRegionDuration = 0.08,
): AudioRegion[] {
  if (
    slot.locked ||
    !slot.linkedRegionId ||
    !isSlotRangeValid(slot) ||
    !Number.isFinite(mediaDuration) ||
    mediaDuration <= 0
  ) {
    return [...regions];
  }
  const targetIdx = regions.findIndex((r) => r.id === slot.linkedRegionId);
  if (targetIdx === -1) {
    return [...regions];
  }
  const clamped = clampRegion(slot.start!, slot.end!, mediaDuration, minRegionDuration);
  const existing = regions[targetIdx];
  if (
    Math.abs(existing.start - clamped.start) < 0.001 &&
    Math.abs(existing.end - clamped.end) < 0.001
  ) {
    return [...regions];
  }
  return regions
    .map((r) =>
      r.id === slot.linkedRegionId
        ? { ...r, start: clamped.start, end: clamped.end }
        : r,
    )
    .sort((a, b) => a.start - b.start);
}

export function syncProcessSlotFromRegion(
  slots: ReadonlyArray<RangeSelectionSlot>,
  regionId: string,
  patch: Partial<Pick<AudioRegion, 'start' | 'end' | 'label'>>,
): RangeSelectionSlot[] {
  let changed = false;
  const next = slots.map((slot) => {
    if (slot.linkedRegionId !== regionId || slot.locked) {
      return slot;
    }
    const nextStart = patch.start !== undefined ? patch.start : slot.start;
    const nextEnd = patch.end !== undefined ? patch.end : slot.end;
    const nextName =
      patch.label !== undefined && patch.label.trim().length > 0
        ? patch.label.trim()
        : slot.name;
    if (nextStart === slot.start && nextEnd === slot.end && nextName === slot.name) {
      return slot;
    }
    changed = true;
    return {
      ...slot,
      start: nextStart,
      end: nextEnd,
      name: nextName,
    };
  });
  return changed ? next : [...slots];
}

export function unlinkRegionFromSlots(
  slots: ReadonlyArray<RangeSelectionSlot>,
  regionId: string,
): RangeSelectionSlot[] {
  let changed = false;
  const next = slots.map((slot) => {
    if (slot.linkedRegionId !== regionId) return slot;
    changed = true;
    return { ...slot, linkedRegionId: null };
  });
  return changed ? next : [...slots];
}

function buildDuplicateSlotName(
  sourceName: string,
  slots: ReadonlyArray<Pick<RangeSelectionSlot, 'name'>>,
  fallbackIndex: number,
): string {
  const baseRaw = sourceName.trim() || `选段${fallbackIndex + 1}`;
  // Strip trailing " 副本" or " 副本N" so duplicating a copy produces clean sequential names
  const base = baseRaw.replace(/\s+副本\d*$/, '').trim() || baseRaw;
  const existing = new Set(slots.map((s) => s.name));
  const suffixBase = ' 副本';
  const trimBase = (suffix: string) => {
    const maxBaseLen = Math.max(1, 24 - suffix.length);
    return `${base.slice(0, maxBaseLen)}${suffix}`;
  };

  let candidate = trimBase(suffixBase);
  let num = 2;
  while (existing.has(candidate)) {
    candidate = trimBase(` 副本${num}`);
    num += 1;
  }
  return candidate;
}

export function duplicateSelectionSlot(
  slots: ReadonlyArray<RangeSelectionSlot>,
  sourceSlotId: string,
  nextId: string,
): { slots: RangeSelectionSlot[]; addedId: string | null; duplicatedSlot: RangeSelectionSlot | null } {
  if (slots.length >= MAX_SELECTION_SLOTS) {
    return { slots: [...slots], addedId: null, duplicatedSlot: null };
  }
  const sourceIndex = slots.findIndex((s) => s.id === sourceSlotId);
  if (sourceIndex === -1) {
    return { slots: [...slots], addedId: null, duplicatedSlot: null };
  }
  const source = slots[sourceIndex];
  const duplicatedSlot: RangeSelectionSlot = {
    id: nextId,
    name: buildDuplicateSlotName(source.name, slots, sourceIndex),
    locked: false,
    start: source.start,
    end: source.end,
    targetExportSegmentId: source.targetExportSegmentId,
    linkedRegionId: null,
  };
  const nextSlots = [...slots];
  nextSlots.splice(sourceIndex + 1, 0, duplicatedSlot);
  return {
    slots: nextSlots,
    addedId: nextId,
    duplicatedSlot,
  };
}

export function reorderSelectionSlots(
  slots: ReadonlyArray<RangeSelectionSlot>,
  sourceSlotId: string,
  targetSlotId: string,
  position: 'before' | 'after',
): RangeSelectionSlot[] {
  if (sourceSlotId === targetSlotId) return [...slots];
  const fromIndex = slots.findIndex((s) => s.id === sourceSlotId);
  const toIndex = slots.findIndex((s) => s.id === targetSlotId);
  if (fromIndex === -1 || toIndex === -1) return [...slots];

  let insertIndex = position === 'before' ? toIndex : toIndex + 1;
  if (fromIndex < insertIndex) {
    insertIndex -= 1;
  }
  if (insertIndex === fromIndex) {
    return [...slots];
  }

  const nextSlots = [...slots];
  const [moved] = nextSlots.splice(fromIndex, 1);
  nextSlots.splice(insertIndex, 0, moved);
  return nextSlots;
}
