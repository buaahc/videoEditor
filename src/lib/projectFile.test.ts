import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultProjectBaseName,
  buildProjectFileName,
  decodeProjectFile,
  encodeProjectFile,
  formatProjectVideoPath,
  isProjectFileName,
  normalizeProjectFileName,
  parseProjectFile,
  PROJECT_ENVELOPE_MAGIC,
  PROJECT_FILE_EXTENSION,
  reconcileProjectForDuration,
  serializeProjectFile,
} from './projectFile.ts';
import type { AudioRegion, SplitSegmentInput, TranscriptSegment, VideoProbeInfo } from './types.ts';

const SAMPLE_PROBE: VideoProbeInfo = {
  fileId: 'file-1',
  fileName: '01_七七事变.mp4',
  localPath: 'D:\\历史视频\\01_七七事变.mp4',
  serverPath: '/tmp/voiceblur-uploads/file-1.mp4',
  fileSize: 15_200_000,
  duration: 12,
  width: 1280,
  height: 720,
  fps: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  hasAudio: true,
  bitrate: 2_000_000,
};

test('buildProjectFileName strips video extension and appends .vbproj suffix', () => {
  assert.equal(PROJECT_FILE_EXTENSION, '.vbproj');
  assert.equal(buildDefaultProjectBaseName('01_历史档案.mp4'), '01_历史档案_工程');
  assert.equal(buildProjectFileName('01_历史档案.mp4'), '01_历史档案_工程.vbproj');
  assert.equal(buildProjectFileName('test/clip:1.mov'), 'test_clip_1_工程.vbproj');
  assert.equal(isProjectFileName('剪辑.vbproj'), true);
  assert.equal(isProjectFileName('剪辑.VBPROJ'), true);
  assert.equal(isProjectFileName('random.json'), false);
  assert.equal(isProjectFileName('video.mp4'), false);
});

test('normalizeProjectFileName sanitizes custom project names and enforces .vbproj suffix', () => {
  assert.equal(normalizeProjectFileName('七七事变_精剪版', '01_七七事变.mp4'), '七七事变_精剪版.vbproj');
  assert.equal(
    normalizeProjectFileName('七七事变_精剪版.vbproj', '01_七七事变.mp4'),
    '七七事变_精剪版.vbproj',
  );
  assert.equal(
    normalizeProjectFileName('七七事变_精剪版.vbproj.json', '01_七七事变.mp4'),
    '七七事变_精剪版.vbproj',
  );
  assert.equal(normalizeProjectFileName('七七事变.json', '01_七七事变.mp4'), '七七事变.vbproj');
  assert.equal(normalizeProjectFileName('a/b:c*d?e', '01_七七事变.mp4'), 'a_b_c_d_e.vbproj');
  assert.equal(normalizeProjectFileName('   ', '01_七七事变.mp4'), '01_七七事变_工程.vbproj');
});

test('encodeProjectFile and decodeProjectFile round-trip full state and reject raw JSON or tampering', () => {
  const regions: AudioRegion[] = [
    {
      id: 'r1',
      start: 4.2,
      end: 5.85,
      mode: 'beep',
      label: '片段一',
      intensity: 0.85,
      fadeMs: 25,
      source: 'manual',
    },
    {
      id: 'r2',
      start: 8.1,
      end: 9.0,
      mode: 'bypass',
      label: '恢复原样',
      intensity: 0.7,
      fadeMs: 25,
      source: 'ai',
    },
  ];
  const transcript: TranscriptSegment[] = [
    { id: 't1', start: 0.5, end: 3.0, text: '示例字幕一' },
  ];
  const exportSegments: SplitSegmentInput[] = [
    {
      id: 's0',
      title: '视频0',
      start: 0,
      end: 6,
      coverName: 'cover0.png',
      coverMimeType: 'image/png',
      coverDataUrl: 'data:image/png;base64,AAAA',
    },
    {
      id: 's1',
      title: '视频1',
      start: 6,
      end: 12,
    },
  ];

  const serialized = serializeProjectFile({
    probe: SAMPLE_PROBE,
    regions,
    transcript,
    aspectRatio: '9:16',
    aspectFit: 'cover',
    exportSegments,
    savedAt: '2026-12-05T00:00:00.000Z',
  });

  const encoded = encodeProjectFile(serialized);
  assert.equal(encoded.startsWith(`${PROJECT_ENVELOPE_MAGIC}.`), true);
  assert.equal(encoded.includes('01_七七事变.mp4'), false);
  assert.equal(encoded.trim().startsWith('{'), false);

  const decoded = decodeProjectFile(encoded);
  assert.equal(decoded.format, 'voiceblur-project');
  assert.equal(decoded.version, 1);
  assert.equal(decoded.sourceVideo.fileId, 'file-1');
  assert.equal(decoded.sourceVideo.fileName, '01_七七事变.mp4');
  assert.equal(decoded.sourceVideo.filePath, 'D:\\历史视频\\01_七七事变.mp4');
  assert.equal(decoded.sourceVideo.serverPath, '/tmp/voiceblur-uploads/file-1.mp4');
  assert.equal(formatProjectVideoPath(decoded.sourceVideo), 'D:\\历史视频\\01_七七事变.mp4');
  assert.equal(decoded.aspectRatio, '9:16');
  assert.equal(decoded.aspectFit, 'cover');
  assert.equal(decoded.regions.length, 2);
  assert.equal(decoded.regions[1].mode, 'bypass');
  assert.equal(decoded.transcript.length, 1);
  assert.equal(decoded.exportSegments.length, 2);
  assert.equal(decoded.exportSegments[0].coverDataUrl, 'data:image/png;base64,AAAA');

  // Reject arbitrary raw JSON (even if it looks like project JSON)
  assert.throws(() => decodeProjectFile(JSON.stringify(serialized)), /文件校验失败/);
  assert.throws(() => decodeProjectFile('{"hello":"world"}'), /文件校验失败/);

  // Reject tampered payload
  const parts = encoded.split('.');
  const flippedChar = parts[2][0] === 'A' ? 'B' : 'A';
  const tampered = `${parts[0]}.${parts[1]}.${flippedChar}${parts[2].slice(1)}`;
  assert.throws(() => decodeProjectFile(tampered), /完整性校验未通过/);
});

test('parseProjectFile rejects invalid JSON or foreign file formats', () => {
  assert.throws(() => parseProjectFile('not json'), /JSON/);
  assert.throws(() => parseProjectFile('{"format":"other","version":1}'), /不支持的工程文件类型/);
  assert.throws(
    () => parseProjectFile('{"format":"voiceblur-project","version":99}'),
    /不支持的工程文件版本/,
  );
});

test('reconcileProjectForDuration clamps intervals safely when target video duration differs', () => {
  const project = serializeProjectFile({
    probe: SAMPLE_PROBE,
    regions: [
      { id: 'r1', start: 2, end: 5, mode: 'muffle', label: 'A', intensity: 0.85, fadeMs: 25 },
      { id: 'r2', start: 9, end: 11.5, mode: 'cut', label: 'B', intensity: 0.85, fadeMs: 25 },
    ],
    transcript: [],
    aspectRatio: '16:9',
    aspectFit: 'contain',
    exportSegments: [
      { id: 's0', title: '视频0', start: 0, end: 6 },
      { id: 's1', title: '视频1', start: 6, end: 12 },
    ],
  });

  const reconciled = reconcileProjectForDuration(project, 8);
  assert.equal(reconciled.durationMismatch, true);
  assert.equal(reconciled.regions.length, 1);
  assert.equal(reconciled.regions[0].end, 5);
  assert.equal(reconciled.exportSegments.length, 2);
  assert.equal(reconciled.exportSegments[1].end, 8);
});
