import type { SplitSegmentInput } from './types.ts';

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
