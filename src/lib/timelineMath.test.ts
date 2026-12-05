import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSplitSegment,
  buildEqualSplitSegments,
  clampRegion,
  computeKeptSegments,
  computeOutputDuration,
  findKeywordMatches,
  formatTimecode,
  frameToTime,
  getActiveRegionAtTime,
  intensityToCutoffHz,
  mergeIntervals,
  parseTimecode,
  projectRegionsToSubrange,
  timeToFrame,
} from './timelineMath.ts';
import type { AudioRegion, TranscriptSegment } from './types.ts';

test('appendSplitSegment creates 视频0/视频1/视频2 cleanly by end time, playhead, or midpoint', () => {
  // Empty -> 视频0 covering full duration
  const init = appendSplitSegment([], 12, 30);
  assert.deepEqual(init, [{ title: '视频0', start: 0, end: 12 }]);

  // Shortened end -> appends 视频1 from shortened end to duration
  const shortened = appendSplitSegment([{ title: '视频0', start: 0, end: 5 }], 12, 30);
  assert.deepEqual(shortened, [
    { title: '视频0', start: 0, end: 5 },
    { title: '视频1', start: 5, end: 12 },
  ]);

  // Playhead inside last segment -> splits at playhead frame
  const atPlayhead = appendSplitSegment([{ title: '视频0', start: 0, end: 12 }], 12, 30, 4.2);
  assert.equal(atPlayhead.length, 2);
  assert.equal(atPlayhead[0].title, '视频0');
  assert.equal(atPlayhead[0].end, 4.2);
  assert.equal(atPlayhead[1].title, '视频1');
  assert.equal(atPlayhead[1].start, 4.2);
  assert.equal(atPlayhead[1].end, 12);

  // Midpoint split when playhead is at 0
  const mid = appendSplitSegment([{ title: '视频0', start: 0, end: 12 }], 12, 30, 0);
  assert.deepEqual(mid, [
    { title: '视频0', start: 0, end: 6 },
    { title: '视频1', start: 6, end: 12 },
  ]);
});

test('buildEqualSplitSegments and projectRegionsToSubrange divide video cleanly', () => {
  const parts = buildEqualSplitSegments(12, 3);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[0], { title: '片段_1', start: 0, end: 4 });
  assert.deepEqual(parts[1], { title: '片段_2', start: 4, end: 8 });
  assert.deepEqual(parts[2], { title: '片段_3', start: 8, end: 12 });

  const regions: AudioRegion[] = [
    { id: '1', start: 3.0, end: 5.5, mode: 'muffle', label: 'A', intensity: 0.85, fadeMs: 25 },
    { id: '2', start: 6.0, end: 7.0, mode: 'bypass', label: 'B', intensity: 0.85, fadeMs: 25 },
  ];
  const projected = projectRegionsToSubrange(regions, 4, 8);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].start, 0);
  assert.equal(projected[0].end, 1.5);
});

test('timeToFrame and frameToTime maintain 1-to-1 correspondence across frame rates', () => {
  assert.equal(timeToFrame(4.2, 25), 105);
  assert.equal(frameToTime(105, 25), 4.2);

  // Non-terminating 30fps / 60fps fractions round-trip cleanly via millisecond precision
  for (const fps of [24, 25, 29.97, 30, 60]) {
    for (const frame of [0, 1, 7, 105, 125, 1843]) {
      const t = frameToTime(frame, fps);
      assert.equal(timeToFrame(t, fps), frame, `round-trip failed at fps=${fps}, frame=${frame}`);
    }
  }
  assert.equal(frameToTime(500, 25, 0, 12), 12);
  assert.equal(frameToTime(1, 25, 0.5, 12), 0.5);
});

test('formatTimecode and parseTimecode handle seconds, minutes, and hours', () => {
  assert.equal(formatTimecode(0), '00:00.00');
  assert.equal(formatTimecode(4.25), '00:04.25');
  assert.equal(formatTimecode(65.5), '01:05.50');
  assert.equal(formatTimecode(3661.05), '1:01:01.05');

  assert.equal(parseTimecode('00:04.25'), 4.25);
  assert.equal(parseTimecode('01:05.50'), 65.5);
  assert.equal(parseTimecode('00：04。25'), 4.25);
  assert.equal(parseTimecode('12.3'), 12.3);
  assert.equal(parseTimecode('invalid'), null);
});

test('clampRegion orders endpoints and stays within media duration', () => {
  assert.deepEqual(clampRegion(6, 3, 12), { start: 3, end: 6 });
  assert.deepEqual(clampRegion(-1, 20, 12), { start: 0, end: 12 });
  assert.deepEqual(clampRegion(5, 5.01, 12, 0.1), { start: 5, end: 5.1 });
});

test('mergeIntervals merges overlapping and nearly adjacent ranges', () => {
  const merged = mergeIntervals([
    { start: 4.0, end: 5.5 },
    { start: 1.0, end: 2.5 },
    { start: 2.505, end: 3.2 },
    { start: 5.0, end: 6.2 },
  ]);
  assert.deepEqual(merged, [
    { start: 1.0, end: 3.2 },
    { start: 4.0, end: 6.2 },
  ]);
});

test('computeKeptSegments returns complement of cut intervals', () => {
  const kept = computeKeptSegments(12, [
    { start: 4.2, end: 5.8 },
    { start: 9.0, end: 10.5 },
  ]);
  assert.deepEqual(kept, [
    { start: 0, end: 4.2 },
    { start: 5.8, end: 9.0 },
    { start: 10.5, end: 12.0 },
  ]);
});

test('computeOutputDuration subtracts cut regions but keeps audio blur durations intact', () => {
  const regions: AudioRegion[] = [
    { id: '1', start: 1, end: 2.5, mode: 'muffle', label: '蒋委员长', intensity: 0.8, fadeMs: 30 },
    { id: '2', start: 4, end: 6, mode: 'cut', label: '冗长停顿', intensity: 0.8, fadeMs: 30 },
  ];
  assert.equal(computeOutputDuration(12, regions), 10);
});

test('findKeywordMatches locates target phrase regardless of whitespace/casing', () => {
  const segments: TranscriptSegment[] = [
    { id: 's1', start: 0.8, end: 3.3, text: '大家好，欢迎来到历史档案第一段。' },
    { id: 's2', start: 4.2, end: 7.4, text: '1943年会议上，蒋委员长审阅了前线报告。' },
    { id: 's3', start: 8.5, end: 10.4, text: '随后委员会确认了秋季日程。' },
  ];
  const matches = findKeywordMatches(segments, '蒋委员长');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 's2');
});

test('getActiveRegionAtTime and intensityToCutoffHz behave deterministically', () => {
  const regions: AudioRegion[] = [
    { id: '0', start: 1.0, end: 2.0, mode: 'bypass', label: '不处理', intensity: 0.9, fadeMs: 30 },
    { id: '1', start: 4.2, end: 5.8, mode: 'muffle', label: '蒋委员长', intensity: 0.9, fadeMs: 30 },
  ];
  assert.equal(getActiveRegionAtTime(1.5, regions), null);
  assert.equal(getActiveRegionAtTime(4.5, regions)?.id, '1');
  assert.equal(getActiveRegionAtTime(3.0, regions), null);
  assert.ok(intensityToCutoffHz(1.0) < intensityToCutoffHz(0.2));
});
