import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDocumentaryCacheKey,
  findGeneratedDocumentaryForRange,
  resolveDocumentaryCoverForRange,
  upsertGeneratedDocumentaryEntry,
  type GeneratedDocumentaryEntry,
} from './documentaryCache.ts';
import type { AudioRegion, ExportResult, SplitSegmentInput } from './types.ts';

function makeResult(id: string): ExportResult & { previewUrl: string } {
  return {
    downloadUrl: `/api/media/download/${id}`,
    previewUrl: `/api/media/export-preview/${id}`,
    fileName: `doc_${id}.mp4`,
    fileSize: 1024 * 1024,
    duration: 120,
    isLosslessVideoCopy: false,
    summary: '已生成写实纪录片',
    storyboard: [
      {
        id: 'sc-1',
        index: 0,
        start: 0,
        end: 120,
        narrationSummary: '旁白段落',
        visualPrompt: 'Documentary realism',
        motion: 'zoom_in',
        imageGenerated: true,
      },
    ],
  };
}

test('left slot and right export segment with synced bounds resolve the exact same generated documentary entry', () => {
  const regions: AudioRegion[] = [];
  let entries: Record<string, GeneratedDocumentaryEntry> = {};

  // User triggers AI Documentary from left slot [10.00, 130.00]
  const upserted = upsertGeneratedDocumentaryEntry(entries, {
    clipStart: 10,
    clipEnd: 130,
    mediaDuration: 600,
    aspectRatio: '16:9',
    regions,
    title: '选段1',
    result: makeResult('v1'),
    storyboard: makeResult('v1').storyboard!,
    generatedAt: 1000,
  });
  entries = upserted.entries;

  // Right export segment (视频0) synced to [10.00, 130.00] finds the exact same entry immediately
  const foundFromRight = findGeneratedDocumentaryForRange(entries, {
    clipStart: 10,
    clipEnd: 130,
    mediaDuration: 600,
    aspectRatio: '16:9',
    regions,
  });
  assert.ok(foundFromRight);
  assert.equal(foundFromRight.result.downloadUrl, '/api/media/download/v1');
  assert.equal(foundFromRight.generationCount, 1);
});

test('regenerating from either side increments generationCount and updates the shared entry for both sides', () => {
  const regions: AudioRegion[] = [];
  let entries: Record<string, GeneratedDocumentaryEntry> = {};

  entries = upsertGeneratedDocumentaryEntry(entries, {
    clipStart: 544.03,
    clipEnd: 1105.05,
    mediaDuration: 5592.89,
    aspectRatio: 'original',
    regions,
    title: '视频0',
    result: makeResult('first'),
    storyboard: makeResult('first').storyboard!,
  }).entries;

  // User clicks regenerate from left slot (选段1) with same synced interval
  entries = upsertGeneratedDocumentaryEntry(entries, {
    clipStart: 544.03,
    clipEnd: 1105.05,
    mediaDuration: 5592.89,
    aspectRatio: 'original',
    regions,
    title: '选段1',
    result: makeResult('second'),
    storyboard: makeResult('second').storyboard!,
  }).entries;

  const found = findGeneratedDocumentaryForRange(entries, {
    clipStart: 544.03,
    clipEnd: 1105.05,
    mediaDuration: 5592.89,
    aspectRatio: 'original',
    regions,
  });
  assert.ok(found);
  assert.equal(found.generationCount, 2);
  assert.equal(found.result.downloadUrl, '/api/media/download/second');
});

test('edits outside segment range do not invalidate cache key, while edits inside or aspect changes do', () => {
  const outsideEdit: AudioRegion = {
    id: 'r1',
    start: 10,
    end: 20,
    mode: 'muffle',
    label: '敏感词',
    intensity: 0.85,
    fadeMs: 25,
  };
  const insideEdit: AudioRegion = {
    id: 'r2',
    start: 120,
    end: 125,
    mode: 'beep',
    label: '敏感词2',
    intensity: 0.85,
    fadeMs: 25,
  };

  const baseKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    regions: [],
  });
  const withOutsideKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    regions: [outsideEdit],
  });
  const withInsideKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    regions: [outsideEdit, insideEdit],
  });
  const changedAspectKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '9:16',
    colorMode: 'bw',
    regions: [],
  });
  const changedColorKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    colorMode: 'color',
    regions: [],
  });
  const changedDensityKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    colorMode: 'bw',
    density: 'economy',
    regions: [],
  });
  const changedCoverKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    colorMode: 'bw',
    density: 'economy',
    coverId: 'cover-123',
    regions: [],
  });
  const changedProviderKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    colorMode: 'bw',
    density: 'economy',
    imageProvider: 'siliconflow_flux_schnell',
    regions: [],
  });
  const changedVoiceModeKey = buildDocumentaryCacheKey({
    clipStart: 100,
    clipEnd: 200,
    aspectRatio: '16:9',
    colorMode: 'bw',
    density: 'economy',
    voiceMode: 'ai_charon',
    regions: [],
  });

  assert.equal(withOutsideKey, baseKey);
  assert.notEqual(withInsideKey, baseKey);
  assert.notEqual(changedAspectKey, baseKey);
  assert.notEqual(changedColorKey, baseKey);
  assert.notEqual(changedDensityKey, baseKey);
  assert.notEqual(changedCoverKey, baseKey);
  assert.notEqual(changedProviderKey, baseKey);
  assert.notEqual(changedVoiceModeKey, baseKey);
});

test('resolveDocumentaryCoverForRange resolves uploaded cover consistently for synced slot and export segment', () => {
  const segments: SplitSegmentInput[] = [
    {
      id: 'seg-0',
      title: '视频0',
      start: 10,
      end: 130,
      coverId: 'cov-abc',
      coverPreviewUrl: '/api/media/cover/cov-abc',
    },
    {
      id: 'seg-1',
      title: '视频1',
      start: 130,
      end: 260,
    },
  ];

  // Direct segment lookup
  const byId = resolveDocumentaryCoverForRange({
    exportSegments: segments,
    clipStart: 10,
    clipEnd: 130,
    preferredSegmentId: 'seg-0',
  });
  assert.equal(byId.coverId, 'cov-abc');

  // Range lookup when triggered from synced selection slot without preferredSegmentId
  const byRange = resolveDocumentaryCoverForRange({
    exportSegments: segments,
    clipStart: 10.02,
    clipEnd: 130.01,
  });
  assert.equal(byRange.coverId, 'cov-abc');
  assert.equal(byRange.coverPreviewUrl, '/api/media/cover/cov-abc');

  // Segment with no cover returns empty object
  const none = resolveDocumentaryCoverForRange({
    exportSegments: segments,
    clipStart: 130,
    clipEnd: 260,
    preferredSegmentId: 'seg-1',
  });
  assert.equal(none.coverId, undefined);
});
