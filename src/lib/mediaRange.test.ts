import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MEDIA_CHUNK_BYTES,
  extractExportIdFromUrl,
  parseCappedByteRange,
  resolveQueryChunkSlice,
} from './mediaRange.ts';

test('parseCappedByteRange caps open-ended 50MB video ranges to 4MB slices', () => {
  const fiftyMb = 50 * 1024 * 1024;
  const slice = parseCappedByteRange('bytes=0-', fiftyMb);
  assert.ok(slice);
  assert.equal(slice.start, 0);
  assert.equal(slice.end, DEFAULT_MEDIA_CHUNK_BYTES - 1);
  assert.equal(slice.length, DEFAULT_MEDIA_CHUNK_BYTES);
  assert.equal(slice.totalSize, fiftyMb);
});

test('parseCappedByteRange respects mid-file ranges and suffix ranges', () => {
  const total = 10_000_000;
  const mid = parseCappedByteRange('bytes=2000000-2500000', total);
  assert.deepEqual(mid, {
    start: 2_000_000,
    end: 2_500_000,
    length: 500_001,
    totalSize: total,
  });

  const suffix = parseCappedByteRange('bytes=-4096', total);
  assert.deepEqual(suffix, {
    start: total - 4096,
    end: total - 1,
    length: 4096,
    totalSize: total,
  });

  assert.equal(parseCappedByteRange('bytes=99999999-', total), null);
});

test('resolveQueryChunkSlice validates offsets and clamps final chunk', () => {
  const total = 5_000_000;
  const first = resolveQueryChunkSlice('0', '4194304', total);
  assert.deepEqual(first, {
    start: 0,
    end: 4_194_303,
    length: 4_194_304,
    totalSize: total,
  });

  const second = resolveQueryChunkSlice(4_194_304, 4_194_304, total);
  assert.deepEqual(second, {
    start: 4_194_304,
    end: 4_999_999,
    length: 805_696,
    totalSize: total,
  });

  assert.equal(resolveQueryChunkSlice(total, 1024, total), null);
});

test('extractExportIdFromUrl extracts exportId from download and preview endpoints', () => {
  assert.equal(
    extractExportIdFromUrl('/api/media/download/9612f565-0ca5-4080-b5d1-0172cb2ab654'),
    '9612f565-0ca5-4080-b5d1-0172cb2ab654',
  );
  assert.equal(
    extractExportIdFromUrl('/api/media/export-preview/abc-123'),
    'abc-123',
  );
  assert.equal(extractExportIdFromUrl('/other/path'), null);
});
