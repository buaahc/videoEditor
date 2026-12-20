import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultProjectBaseName,
  buildProjectFileName,
  decodeProjectFile,
  encodeProjectFile,
  ensureProjectFileWritePermission,
  formatProjectDisplayName,
  formatProjectVideoPath,
  isProjectFileName,
  isSaveProjectAsShortcut,
  isSaveProjectShortcut,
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
  // Legacy project (no exportSlots/processSlots) reconstructs them from segments & regions
  assert.equal(reconciled.exportSlots.length, 2);
  assert.equal(reconciled.exportSlots[0].start, 0);
  assert.equal(reconciled.exportSlots[0].end, 6);
  assert.equal(reconciled.exportSlots[0].targetExportSegmentId, 's0');
  assert.equal(reconciled.exportSlots[1].start, 6);
  assert.equal(reconciled.exportSlots[1].end, 8);
  assert.equal(reconciled.processSlots.length, 2);
  assert.equal(reconciled.processSlots[0].name, 'A');
  assert.equal(reconciled.processSlots[0].start, 2);
  assert.equal(reconciled.processSlots[0].end, 5);
  assert.equal(reconciled.processSlots[0].linkedRegionId, 'r1');
  assert.equal(reconciled.processSlots[1].start, null);
  assert.equal(reconciled.processSlots[1].end, null);
});

test('exportSlots, processSlots, and activeSlotTab survive encode/decode and reconcile cleanly', () => {
  const project = serializeProjectFile({
    probe: SAMPLE_PROBE,
    regions: [
      { id: 'r1', start: 2.1, end: 3.4, mode: 'cut', label: '剪除段1', intensity: 0.85, fadeMs: 25 },
      { id: 'r2', start: 7.5, end: 8.8, mode: 'muffle', label: '模糊段2', intensity: 0.9, fadeMs: 25 },
    ],
    transcript: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
    exportSegments: [
      { id: 'seg-0', title: '视频0', start: 0, end: 12 },
    ],
    exportSlots: [
      {
        id: 'export-1',
        name: '开场精华',
        locked: true,
        start: 1.25,
        end: 5.5,
        targetExportSegmentId: 'seg-0',
        linkedRegionId: null,
      },
      {
        id: 'export-2',
        name: '未完成选段',
        locked: false,
        start: 6.0,
        end: null,
        targetExportSegmentId: null,
        linkedRegionId: null,
      },
      {
        id: 'export-3',
        name: '空选段3',
        locked: false,
        start: null,
        end: null,
        targetExportSegmentId: 'non-existent-seg',
        linkedRegionId: null,
      },
    ],
    processSlots: [
      {
        id: 'process-1',
        name: '剪除段1',
        locked: true,
        start: 2.1,
        end: 3.4,
        targetExportSegmentId: null,
        linkedRegionId: 'r1',
      },
      {
        id: 'process-2',
        name: '模糊段2',
        locked: false,
        start: 7.5,
        end: 8.8,
        targetExportSegmentId: null,
        linkedRegionId: 'r2',
      },
      {
        id: 'process-3',
        name: '待标记区间',
        locked: false,
        start: 9.2,
        end: 10.4,
        targetExportSegmentId: null,
        linkedRegionId: 'missing-region',
      },
    ],
    activeSlotTab: 'process',
  });

  const decoded = decodeProjectFile(encodeProjectFile(project));
  assert.equal(decoded.activeSlotTab, 'process');
  assert.equal(decoded.exportSlots?.length, 3);
  assert.equal(decoded.processSlots?.length, 3);

  const reconciled = reconcileProjectForDuration(decoded, 12);
  assert.equal(reconciled.activeSlotTab, 'process');
  assert.equal(reconciled.exportSlots.length, 3);
  assert.equal(reconciled.exportSlots[0].name, '开场精华');
  assert.equal(reconciled.exportSlots[0].locked, true);
  assert.equal(reconciled.exportSlots[0].start, 1.25);
  assert.equal(reconciled.exportSlots[0].end, 5.5);
  assert.equal(reconciled.exportSlots[0].targetExportSegmentId, 'seg-0');
  assert.equal(reconciled.exportSlots[1].start, 6);
  assert.equal(reconciled.exportSlots[1].end, null);
  assert.equal(reconciled.exportSlots[2].targetExportSegmentId, null);

  assert.equal(reconciled.processSlots.length, 3);
  assert.equal(reconciled.processSlots[0].locked, true);
  assert.equal(reconciled.processSlots[0].linkedRegionId, 'r1');
  assert.equal(reconciled.processSlots[1].linkedRegionId, 'r2');
  assert.equal(reconciled.processSlots[2].start, 9.2);
  assert.equal(reconciled.processSlots[2].end, 10.4);
  assert.equal(reconciled.processSlots[2].linkedRegionId, null);
});

test('legacy .vbproj without exportSlots/processSlots reconstructs all 4 regions into processSlots', () => {
  const legacyProject = serializeProjectFile({
    probe: { ...SAMPLE_PROBE, duration: 561 },
    regions: [
      { id: 'r1', start: 140.39, end: 147.25, mode: 'cut', label: '选段1', intensity: 0.85, fadeMs: 25 },
      { id: 'r2', start: 484.42, end: 484.83, mode: 'muffle', label: '选段2', intensity: 0.85, fadeMs: 25 },
      { id: 'r3', start: 500.1, end: 502.4, mode: 'muffle', label: '选段3', intensity: 0.85, fadeMs: 25 },
      { id: 'r4', start: 510.0, end: 515.5, mode: 'cut', label: '选段4', intensity: 0.85, fadeMs: 25 },
    ],
    transcript: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
    exportSegments: [{ id: 'seg-0', title: '视频0', start: 0, end: 561 }],
  });

  const decoded = decodeProjectFile(encodeProjectFile(legacyProject));
  assert.equal(decoded.exportSlots, undefined);
  assert.equal(decoded.processSlots, undefined);

  const reconciled = reconcileProjectForDuration(decoded, 561);
  assert.equal(reconciled.processSlots.length, 4);
  assert.equal(reconciled.processSlots[0].name, '选段1');
  assert.equal(reconciled.processSlots[0].start, 140.39);
  assert.equal(reconciled.processSlots[0].end, 147.25);
  assert.equal(reconciled.processSlots[0].linkedRegionId, 'r1');
  assert.equal(reconciled.processSlots[1].name, '选段2');
  assert.equal(reconciled.processSlots[1].start, 484.42);
  assert.equal(reconciled.processSlots[1].end, 484.83);
  assert.equal(reconciled.processSlots[1].linkedRegionId, 'r2');
  assert.equal(reconciled.processSlots[3].linkedRegionId, 'r4');

  assert.equal(reconciled.exportSlots.length, 2);
  assert.equal(reconciled.exportSlots[0].name, '视频0');
  assert.equal(reconciled.exportSlots[0].start, 0);
  assert.equal(reconciled.exportSlots[0].end, 561);
  assert.equal(reconciled.exportSlots[0].targetExportSegmentId, 'seg-0');
  assert.equal(reconciled.exportSlots[1].start, null);
});

test('segment videoIntro survives .vbproj encode/decode and duration reconciliation', () => {
  const project = serializeProjectFile({
    probe: SAMPLE_PROBE,
    regions: [],
    transcript: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
    exportSegments: [
      {
        id: 'seg-0',
        title: '视频0',
        start: 0,
        end: 6,
        videoIntro: {
          title: '沉默档案里的清醒分寸',
          hook: '当所有人都匆忙离去，为什么有人却愿意多留十分钟？',
          body: '第一段交代事实背景。\n\n第二段给出克制理性的思考。',
          takeaway: '真实的力量，往往藏在冷静与守诺之中。',
          topics: ['历史档案', '理性观察'],
          generatedAt: '2026-12-12T00:00:00.000Z',
        },
      },
    ],
  });

  const decoded = decodeProjectFile(encodeProjectFile(project));
  assert.equal(decoded.exportSegments[0].videoIntro?.title, '沉默档案里的清醒分寸');
  assert.deepEqual(decoded.exportSegments[0].videoIntro?.topics, ['历史档案', '理性观察']);

  const reconciled = reconcileProjectForDuration(decoded, 12);
  assert.equal(reconciled.exportSegments[0].videoIntro?.hook, '当所有人都匆忙离去，为什么有人却愿意多留十分钟？');
  assert.equal(
    reconciled.exportSegments[0].videoIntro?.body,
    '第一段交代事实背景。\n\n第二段给出克制理性的思考。',
  );
});

test('isSaveProjectShortcut matches Ctrl+S and Cmd+S while ignoring extra modifiers or other keys', () => {
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, code: 'KeyS', key: 's' }),
    true,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, code: 'KeyS', key: 'S' }),
    true,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 's' }),
    true,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, code: 'KeyS', key: 'S' }),
    false,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: true, metaKey: false, altKey: true, shiftKey: false, code: 'KeyS', key: 's' }),
    false,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, code: 'KeyS', key: 's' }),
    false,
  );
  assert.equal(
    isSaveProjectShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, code: 'KeyA', key: 'a' }),
    false,
  );
});

test('isSaveProjectAsShortcut matches Ctrl+Shift+S and Cmd+Shift+S only', () => {
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, code: 'KeyS', key: 'S' }),
    true,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: false, metaKey: true, altKey: false, shiftKey: true, code: 'KeyS', key: 's' }),
    true,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, key: 'S' }),
    true,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, code: 'KeyS', key: 's' }),
    false,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: true, metaKey: false, altKey: true, shiftKey: true, code: 'KeyS', key: 'S' }),
    false,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: true, code: 'KeyS', key: 'S' }),
    false,
  );
  assert.equal(
    isSaveProjectAsShortcut({ ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, code: 'KeyA', key: 'A' }),
    false,
  );
});

test('formatProjectDisplayName strips .vbproj extension and falls back to 未命名', () => {
  assert.equal(formatProjectDisplayName(null), '未命名');
  assert.equal(formatProjectDisplayName(undefined), '未命名');
  assert.equal(formatProjectDisplayName(''), '未命名');
  assert.equal(formatProjectDisplayName('   '), '未命名');
  assert.equal(formatProjectDisplayName('.vbproj'), '未命名');
  assert.equal(formatProjectDisplayName('历史档案_第1集.vbproj'), '历史档案_第1集');
  assert.equal(formatProjectDisplayName('my_project.VBPROJ'), 'my_project');
  assert.equal(formatProjectDisplayName('  抗战史_剪辑  '), '抗战史_剪辑');
});

test('ensureProjectFileWritePermission handles granted, prompt, denied, and basic handles', async () => {
  const noopWritable = async () => ({ write: async () => {}, close: async () => {} });

  let requested = 0;
  const alreadyGranted = {
    createWritable: noopWritable,
    queryPermission: async () => 'granted' as PermissionState,
    requestPermission: async () => {
      requested += 1;
      return 'granted' as PermissionState;
    },
  };
  assert.equal(await ensureProjectFileWritePermission(alreadyGranted), true);
  assert.equal(requested, 0);

  const promptThenGranted = {
    createWritable: noopWritable,
    queryPermission: async () => 'prompt' as PermissionState,
    requestPermission: async () => 'granted' as PermissionState,
  };
  assert.equal(await ensureProjectFileWritePermission(promptThenGranted), true);

  const promptThenDenied = {
    createWritable: noopWritable,
    queryPermission: async () => 'prompt' as PermissionState,
    requestPermission: async () => 'denied' as PermissionState,
  };
  assert.equal(await ensureProjectFileWritePermission(promptThenDenied), false);

  const legacyHandle = { createWritable: noopWritable };
  assert.equal(await ensureProjectFileWritePermission(legacyHandle), true);
});

test('optional projectFilePath survives .vbproj encode/decode round-trip', () => {
  const project = serializeProjectFile({
    probe: SAMPLE_PROBE,
    regions: [],
    transcript: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
    exportSegments: [{ id: 'seg-0', title: '视频0', start: 0, end: 10 }],
    projectFilePath: 'D:\\历史剪辑\\抗战史_第1集.vbproj',
  });
  const decoded = decodeProjectFile(encodeProjectFile(project));
  assert.equal(decoded.projectFilePath, 'D:\\历史剪辑\\抗战史_第1集.vbproj');
});


