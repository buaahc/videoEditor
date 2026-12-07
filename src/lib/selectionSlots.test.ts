import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSelectionSlot,
  createDefaultSelectionSlots,
  isSlotRangeValid,
  MAX_SELECTION_SLOTS,
  removeSelectionSlot,
  resolveSlotPlaybackStart,
  resolveSlotTargetSegmentId,
  toggleSlotLockById,
  updateEditableSlotById,
  updateSlotById,
} from './selectionSlots.ts';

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
