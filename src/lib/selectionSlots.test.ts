import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSelectionSlot,
  createDefaultSelectionSlots,
  duplicateSelectionSlot,
  isSlotRangeValid,
  MAX_SELECTION_SLOTS,
  removeSelectionSlot,
  reorderSelectionSlots,
  resolveSlotPlaybackStart,
  resolveSlotTargetSegmentId,
  syncLinkedRegionRange,
  syncProcessSlotFromRegion,
  toggleSlotLockById,
  unlinkRegionFromSlots,
  updateEditableSlotById,
  updateSlotById,
} from './selectionSlots.ts';
import type { AudioRegion } from './types.ts';

test('createDefaultSelectionSlots initializes independent empty slots with tab-scoped prefixes', () => {
  const exportSlots = createDefaultSelectionSlots(2, 'export');
  const processSlots = createDefaultSelectionSlots(2, 'process');
  assert.equal(exportSlots.length, 2);
  assert.equal(processSlots.length, 2);
  assert.deepEqual(exportSlots[0], {
    id: 'export-1',
    name: '选段1',
    locked: false,
    start: null,
    end: null,
    targetExportSegmentId: null,
    linkedRegionId: null,
  });
  assert.deepEqual(processSlots[0], {
    id: 'process-1',
    name: '选段1',
    locked: false,
    start: null,
    end: null,
    targetExportSegmentId: null,
    linkedRegionId: null,
  });
  assert.notEqual(exportSlots[0].id, processSlots[0].id);
});

test('isSlotRangeValid validates non-null ordered ranges with minimum gap', () => {
  assert.equal(isSlotRangeValid({ start: null, end: 2 }), false);
  assert.equal(isSlotRangeValid({ start: 2, end: null }), false);
  assert.equal(isSlotRangeValid({ start: 2, end: 2.005 }), false);
  assert.equal(isSlotRangeValid({ start: 2, end: 1 }), false);
  assert.equal(isSlotRangeValid({ start: 0.4, end: 3.0 }), true);
});

test('resolveSlotTargetSegmentId maps slot index to matching export segment by default and honors overrides', () => {
  const segments = [{ id: 'seg-0' }, { id: 'seg-1' }];

  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: null }, 0, segments), 'seg-0');
  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: null }, 1, segments), 'seg-1');
  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: null }, 2, segments), 'seg-0');
  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: 'seg-1' }, 0, segments), 'seg-1');
  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: 'deleted' }, 1, segments), 'seg-1');
  assert.equal(resolveSlotTargetSegmentId({ targetExportSegmentId: null }, 0, []), null);
});

test('updateSlotById, appendSelectionSlot, and removeSelectionSlot manage multi-slot editing cleanly', () => {
  let slots = createDefaultSelectionSlots(2);
  slots = updateSlotById(slots, 'slot-1', { start: 0.4, end: 3.0 });
  slots = updateSlotById(slots, 'slot-2', { start: 5.0, end: 8.2 });

  assert.equal(slots[0].start, 0.4);
  assert.equal(slots[0].end, 3.0);
  assert.equal(slots[1].start, 5.0);
  assert.equal(slots[1].end, 8.2);

  const appended = appendSelectionSlot(slots, 'slot-3');
  assert.equal(appended.addedId, 'slot-3');
  assert.equal(appended.slots.length, 3);
  assert.equal(appended.slots[2].name, '选段3');

  const removed = removeSelectionSlot(appended.slots, 'slot-2', 'slot-2');
  assert.equal(removed.slots.length, 2);
  assert.equal(removed.nextActiveId, 'slot-3');
  assert.equal(removed.removedSlot?.id, 'slot-2');

  // Adding another slot skips existing name 选段3 and creates 选段4 or fills gap cleanly
  const appendedAgain = appendSelectionSlot(removed.slots, 'slot-4');
  assert.equal(appendedAgain.slots[2].name, '选段4');

  // Cannot remove last remaining slot
  const oneLeft = removeSelectionSlot([removed.slots[0]], 'slot-1', 'slot-1');
  assert.equal(oneLeft.slots.length, 1);
  assert.equal(oneLeft.removedSlot, null);

  // Enforces max cap
  const maxed = createDefaultSelectionSlots(MAX_SELECTION_SLOTS);
  const blocked = appendSelectionSlot(maxed, 'overflow');
  assert.equal(blocked.addedId, null);
  assert.equal(blocked.slots.length, MAX_SELECTION_SLOTS);
});

test('locked slots block edits to name, start, end, and deletion until unlocked', () => {
  let slots = createDefaultSelectionSlots(2, 'export');
  slots = updateEditableSlotById(slots, 'export-1', {
    name: '关键片段',
    start: 1.2,
    end: 4.8,
  });
  assert.equal(slots[0].name, '关键片段');
  assert.equal(slots[0].start, 1.2);

  slots = toggleSlotLockById(slots, 'export-1');
  assert.equal(slots[0].locked, true);

  // Attempted edits and deletion while locked must be ignored
  const afterEdit = updateEditableSlotById(slots, 'export-1', {
    name: '误改名称',
    start: 9.0,
    end: 10.0,
  });
  assert.equal(afterEdit[0].name, '关键片段');
  assert.equal(afterEdit[0].start, 1.2);
  assert.equal(afterEdit[0].end, 4.8);

  const afterRemove = removeSelectionSlot(afterEdit, 'export-1', 'export-1');
  assert.equal(afterRemove.slots.length, 2);

  // Unlock restores editability
  const unlocked = toggleSlotLockById(afterEdit, 'export-1');
  assert.equal(unlocked[0].locked, false);
  const renamed = updateEditableSlotById(unlocked, 'export-1', { name: '新名称' });
  assert.equal(renamed[0].name, '新名称');
});

test('resolveSlotPlaybackStart resumes from currentTime when inside slot and falls back to slotStart when outside', () => {
  // Inside slot [2.00, 8.00]
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 4.5), 4.5);
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 2.0), 2.0);
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 7.9), 7.9);

  // Outside slot (before start, after end, or sitting right on end boundary)
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 0.5), 2.0);
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 9.2), 2.0);
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 8.0), 2.0);
  assert.equal(resolveSlotPlaybackStart(2.0, 8.0, 7.98), 2.0);
});

test('syncLinkedRegionRange immediately syncs marked region start/end when process slot changes bounds', () => {
  const regions: AudioRegion[] = [
    {
      id: 'reg-1',
      start: 1.0,
      end: 3.0,
      mode: 'muffle',
      label: '选段1',
      intensity: 0.85,
      fadeMs: 25,
      source: 'manual',
    },
    {
      id: 'reg-2',
      start: 5.0,
      end: 7.0,
      mode: 'cut',
      label: '选段2',
      intensity: 0.85,
      fadeMs: 25,
      source: 'manual',
    },
  ];

  // Updating start & end syncs matching region and resorts chronologically
  const movedPastSecond = syncLinkedRegionRange(
    regions,
    { start: 7.5, end: 9.2, locked: false, linkedRegionId: 'reg-1' },
    12.0,
  );
  assert.equal(movedPastSecond[0].id, 'reg-2');
  assert.equal(movedPastSecond[1].id, 'reg-1');
  assert.equal(movedPastSecond[1].start, 7.5);
  assert.equal(movedPastSecond[1].end, 9.2);

  // Invalid temporary range (start > end before user hits 设终点) keeps region untouched
  const tempInvalid = syncLinkedRegionRange(
    regions,
    { start: 4.5, end: 3.0, locked: false, linkedRegionId: 'reg-1' },
    12.0,
  );
  assert.equal(tempInvalid[0].start, 1.0);
  assert.equal(tempInvalid[0].end, 3.0);

  // Locked slot never mutates region
  const lockedNoOp = syncLinkedRegionRange(
    regions,
    { start: 2.0, end: 4.0, locked: true, linkedRegionId: 'reg-1' },
    12.0,
  );
  assert.equal(lockedNoOp[0].start, 1.0);
});

test('syncProcessSlotFromRegion and unlinkRegionFromSlots keep slot links clean', () => {
  let slots = createDefaultSelectionSlots(2, 'process');
  slots = updateSlotById(slots, 'process-1', {
    start: 1.0,
    end: 3.0,
    linkedRegionId: 'reg-1',
  });

  const synced = syncProcessSlotFromRegion(slots, 'reg-1', {
    start: 1.4,
    end: 3.6,
    label: '敏感姓名',
  });
  assert.equal(synced[0].start, 1.4);
  assert.equal(synced[0].end, 3.6);
  assert.equal(synced[0].name, '敏感姓名');

  const unlinked = unlinkRegionFromSlots(synced, 'reg-1');
  assert.equal(unlinked[0].linkedRegionId, null);
});

test('duplicateSelectionSlot clones range right after source with unique name and unlocked state', () => {
  let slots = createDefaultSelectionSlots(2, 'export');
  slots = updateSlotById(slots, 'export-1', {
    name: '开场片段',
    start: 1.5,
    end: 5.2,
    locked: true,
    targetExportSegmentId: 'seg-0',
    linkedRegionId: 'reg-old',
  });

  const dup1 = duplicateSelectionSlot(slots, 'export-1', 'export-dup-1');
  assert.equal(dup1.addedId, 'export-dup-1');
  assert.equal(dup1.slots.length, 3);
  assert.deepEqual(dup1.slots[1], {
    id: 'export-dup-1',
    name: '开场片段 副本',
    locked: false,
    start: 1.5,
    end: 5.2,
    targetExportSegmentId: 'seg-0',
    linkedRegionId: null,
  });
  assert.equal(dup1.slots[2].id, 'export-2');

  // Duplicating again (even from the copy) yields sequential suffix cleanly
  const dup2 = duplicateSelectionSlot(dup1.slots, 'export-dup-1', 'export-dup-2');
  assert.equal(dup2.slots[2].name, '开场片段 副本2');

  // Respects MAX_SELECTION_SLOTS cap
  const maxed = createDefaultSelectionSlots(MAX_SELECTION_SLOTS, 'export');
  const blocked = duplicateSelectionSlot(maxed, 'export-1', 'overflow');
  assert.equal(blocked.addedId, null);
  assert.equal(blocked.slots.length, MAX_SELECTION_SLOTS);
});

test('reorderSelectionSlots moves slots cleanly before or after any target position', () => {
  const slots = createDefaultSelectionSlots(5, 'export');

  // Move 分段1 (index 0) below 分段5 (index 4)
  const movedDown = reorderSelectionSlots(slots, 'export-1', 'export-5', 'after');
  assert.deepEqual(
    movedDown.map((s) => s.name),
    ['选段2', '选段3', '选段4', '选段5', '选段1'],
  );

  // Move 分段1 (now index 4) above 分段3 (index 1)
  const movedUp = reorderSelectionSlots(movedDown, 'export-1', 'export-3', 'before');
  assert.deepEqual(
    movedUp.map((s) => s.name),
    ['选段2', '选段1', '选段3', '选段4', '选段5'],
  );

  // Dropping onto self or equivalent adjacent slot is a no-op
  const same = reorderSelectionSlots(slots, 'export-1', 'export-1', 'after');
  assert.deepEqual(
    same.map((s) => s.id),
    slots.map((s) => s.id),
  );
  const adjacentNoOp = reorderSelectionSlots(slots, 'export-1', 'export-2', 'before');
  assert.deepEqual(
    adjacentNoOp.map((s) => s.id),
    slots.map((s) => s.id),
  );

  // Moving locked slots still reorders without altering lock state or times
  const withLocked = updateSlotById(slots, 'export-1', { locked: true, start: 0.5, end: 2.5 });
  const reorderedLocked = reorderSelectionSlots(withLocked, 'export-1', 'export-5', 'after');
  assert.equal(reorderedLocked[4].id, 'export-1');
  assert.equal(reorderedLocked[4].locked, true);
  assert.equal(reorderedLocked[4].start, 0.5);
  assert.equal(reorderedLocked[4].end, 2.5);
});
