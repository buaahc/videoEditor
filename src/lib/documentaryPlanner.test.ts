import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCoverIntroClipFfmpegArgs,
  buildDocumentaryImagePrompt,
  buildDocumentaryMuxArgs,
  buildSceneClipFfmpegArgs,
  computeTargetSceneCount,
  DOCUMENTARY_COMPLIANCE_RULES_ZH,
  expandStoryboardToMotionShots,
  finalizeDocumentaryStoryboard,
  parseStoryboardChunkResponse,
  planDocumentaryWindows,
  projectTranscriptForSegment,
  resolveDocumentaryDimensions,
  resolveEffectiveDocumentaryColorMode,
  sanitizeDocumentaryVisualPrompt,
} from './documentaryPlanner.ts';

test('resolveDocumentaryDimensions defaults to 9:16 and maps all supported aspect ratios to valid dimensions', () => {
  const defaultDims = resolveDocumentaryDimensions();
  assert.equal(defaultDims.apiAspectRatio, '9:16');
  assert.equal(defaultDims.width, 720);
  assert.equal(defaultDims.height, 1280);

  const orig = resolveDocumentaryDimensions('original');
  assert.equal(orig.apiAspectRatio, '16:9');
  assert.equal(orig.width, 1280);
  assert.equal(orig.height, 720);

  const vert = resolveDocumentaryDimensions('9:16');
  assert.equal(vert.apiAspectRatio, '9:16');
  assert.equal(vert.width, 720);
  assert.equal(vert.height, 1280);

  const square = resolveDocumentaryDimensions('1:1');
  assert.equal(square.apiAspectRatio, '1:1');
  assert.equal(square.width, 720);
  assert.equal(square.height, 720);
});

test('computeTargetSceneCount and planDocumentaryWindows enforce economy, balanced, and detailed image budgets', () => {
  assert.equal(computeTargetSceneCount(600, 'economy'), 10);
  assert.equal(computeTargetSceneCount(600, 'balanced'), 15);
  assert.equal(computeTargetSceneCount(600, 'detailed'), 25);

  const economyWin = planDocumentaryWindows(600, 'economy');
  assert.equal(economyWin.length, 4);
  assert.equal(economyWin[0].start, 0);
  assert.equal(economyWin[economyWin.length - 1].end, 600);
  for (let i = 1; i < economyWin.length; i += 1) {
    assert.equal(economyWin[i].start, economyWin[i - 1].end);
  }
  assert.equal(
    economyWin.reduce((sum, w) => sum + w.targetScenes, 0),
    10,
  );

  const shortWin = planDocumentaryWindows(12, 'economy');
  assert.equal(shortWin.length, 1);
  assert.equal(shortWin[0].targetScenes, 2);
});

test('expandStoryboardToMotionShots maps every generated scene strictly 1:1 with zero repeated images', () => {
  const scenes = [
    {
      id: 's0',
      index: 0,
      start: 0,
      end: 60,
      narrationSummary: '八路军太行山行军',
      visualPrompt: 'Eighth Route Army soldiers marching along Taihang mountain ridge',
      motion: 'zoom_in' as const,
    },
    {
      id: 's1',
      index: 1,
      start: 60,
      end: 120,
      narrationSummary: '敌后根据地夜话',
      visualPrompt: 'Historic northern village courtyard at dusk',
      motion: 'pan_right' as const,
    },
  ];

  const shots = expandStoryboardToMotionShots(scenes);
  assert.equal(shots.length, 2);
  assert.equal(shots[0].sceneIndex, 0);
  assert.equal(shots[1].sceneIndex, 1);
  assert.equal(shots[0].isDetailCut, false);
  assert.equal(shots[1].isDetailCut, false);
  assert.equal(shots[0].duration, 60);
  assert.equal(shots[1].duration, 60);
  assert.equal(shots[1].end, 120);
});

test('projectTranscriptForSegment slices and shifts transcript timestamps accounting for cut regions', () => {
  const transcript = [
    { id: 't0', start: 5, end: 15, text: '片头之外' },
    { id: 't1', start: 100, end: 120, text: '讲到八路军在华北抗战' },
    { id: 't2', start: 125, end: 140, text: '被剪除的口误' },
    { id: 't3', start: 145, end: 165, text: '继续讲述平型关大捷' },
  ];
  const projected = projectTranscriptForSegment(transcript, 100, 170, [
    { id: 'c1', start: 125, end: 140, mode: 'cut', label: '剪除', intensity: 1, fadeMs: 25 },
  ]);
  assert.equal(projected.length, 2);
  assert.equal(projected[0].start, 0);
  assert.equal(projected[0].end, 20);
  assert.equal(projected[1].start, 30);
  assert.equal(projected[1].end, 50);
});

test('parseStoryboardChunkResponse recovers scenes from truncated JSON without crashing', () => {
  const truncated =
    '{"scenes":[{"start":0,"end":18,"narrationSummary":"介绍华北地形","visualPrompt":"Wide misty mountain pass in northern China, 35mm documentary film"},{"start":18,"end":36,"narrationSummary":"破晓列车","visualPrompt":"Vintage steam locomotive crossing iron bridge';
  const parsed = parseStoryboardChunkResponse(truncated, 180, 360, 4, '抗战历史');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].start, 180);
  assert.equal(parsed[0].end, 360);
  assert.match(parsed[0].visualPrompt, /misty mountain pass/);
});

test('finalizeDocumentaryStoryboard builds gapless contiguous timeline from 0 to totalDuration', () => {
  const raw = [
    {
      id: 'a',
      index: 0,
      start: 2,
      end: 20,
      narrationSummary: '第一幕',
      visualPrompt: 'Documentary rural road at dawn',
      motion: 'zoom_in' as const,
    },
    {
      id: 'b',
      index: 1,
      start: 25,
      end: 65,
      narrationSummary: '第二幕',
      visualPrompt: 'Archival railway station in mist',
      motion: 'pan_right' as const,
    },
  ];
  const final = finalizeDocumentaryStoryboard(raw, 300, '纪录片选段');
  assert.equal(final.length, 2);
  assert.equal(final[0].start, 0);
  assert.equal(final[0].end, final[1].start);
  assert.equal(final[final.length - 1].end, 300);
});

test('resolveEffectiveDocumentaryColorMode strictly follows the user-chosen style without topic overrides', () => {
  assert.equal(resolveEffectiveDocumentaryColorMode('bw'), 'bw');
  assert.equal(resolveEffectiveDocumentaryColorMode('color'), 'color');
});

test('buildDocumentaryImagePrompt and sanitizeDocumentaryVisualPrompt keep Eighth Route Army / CPC subjects faithful while stripping uglification', () => {
  const bwPrompt = buildDocumentaryImagePrompt(
    'Eighth Route Army soldiers marching along Taihang mountain trail in 1938',
    '抗日战争',
    'bw',
  );
  assert.match(bwPrompt, /Eighth Route Army soldiers/);
  assert.match(bwPrompt, /black-and-white monochrome/i);
  assert.match(bwPrompt, /Faithfully depict the exact historical subject/i);
  assert.match(
    bwPrompt,
    /STRICTLY FORBIDDEN.*Communist Party of China.*Mao Zedong.*Zhou Enlai.*Liu Shaoqi.*Xi Jinping/i,
  );
  assert.match(DOCUMENTARY_COMPLIANCE_RULES_ZH, /毛泽东.*周恩来.*刘少奇.*习近平/);
  assert.match(DOCUMENTARY_COMPLIANCE_RULES_ZH, /严禁因为涉及历史或政治人物\/军队而用无关的空景胡乱敷衍替换/);

  const colorPrompt = buildDocumentaryImagePrompt('Red Army crossing snowy mountain pass', '长征', 'color');
  assert.match(colorPrompt, /Red Army crossing snowy mountain pass/);
  assert.match(colorPrompt, /natural muted documentary color/i);

  const cleanedEighth = sanitizeDocumentaryVisualPrompt(
    'caricature mocking Eighth Route Army soldiers and Zhou Enlai',
  );
  assert.doesNotMatch(cleanedEighth, /caricature|mocking/i);
  assert.match(cleanedEighth, /Eighth Route Army/);
  assert.match(cleanedEighth, /Zhou Enlai/);
  assert.match(cleanedEighth, /solemn dignified/i);
});

test('buildSceneClipFfmpegArgs enforces grayscale hue=s=0 in monochrome mode and natural color otherwise', () => {
  const bwArgs = buildSceneClipFfmpegArgs({
    imagePath: '/tmp/scene_0.png',
    outputClipPath: '/tmp/scene_0.mp4',
    duration: 24.5,
    width: 720,
    height: 1280,
    motion: 'pan_right',
    isFirstScene: false,
    monochrome: true,
  });
  assert.ok(bwArgs.includes('-t'));
  assert.ok(bwArgs.includes('24.500'));
  assert.ok(bwArgs.includes('-an'));
  const bwFc = bwArgs[bwArgs.indexOf('-filter_complex') + 1];
  assert.match(bwFc, /z='1\.10'/);
  assert.match(bwFc, /hue=s=0/);

  const colorArgs = buildSceneClipFfmpegArgs({
    imagePath: '/tmp/scene_1.png',
    outputClipPath: '/tmp/scene_1.mp4',
    duration: 12,
    width: 720,
    height: 1280,
    motion: 'drift_up',
    isFirstScene: false,
    monochrome: false,
  });
  const colorFc = colorArgs[colorArgs.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(colorFc, /hue=s=0/);
  assert.match(colorFc, /z='1\.10'/);

  const muxArgs = buildDocumentaryMuxArgs({
    concatListPath: '/tmp/concat.txt',
    audioPath: '/tmp/processed_audio.m4a',
    outputPath: '/tmp/out.mp4',
  });
  assert.ok(muxArgs.includes('-c:v'));
  assert.ok(muxArgs.includes('copy'));
  assert.ok(muxArgs.includes('-c:a'));
  assert.ok(muxArgs.includes('-shortest'));

  const coverIntroArgs = buildCoverIntroClipFfmpegArgs({
    coverImagePath: '/tmp/cover.jpg',
    outputClipPath: '/tmp/cover_intro.mp4',
    width: 720,
    height: 1280,
    aspectFit: 'cover',
  });
  assert.ok(coverIntroArgs.includes('/tmp/cover.jpg'));
  assert.ok(coverIntroArgs.includes('0.125'));
  assert.ok(coverIntroArgs.includes('-an'));
  const coverVf = coverIntroArgs[coverIntroArgs.indexOf('-vf') + 1];
  assert.match(coverVf, /crop=720:1280/);

  const coverMuxArgs = buildDocumentaryMuxArgs({
    concatListPath: '/tmp/concat.txt',
    audioPath: '/tmp/processed_audio.m4a',
    outputPath: '/tmp/out_cover.mp4',
    coverImagePath: '/tmp/cover.jpg',
  });
  assert.ok(coverMuxArgs.includes('/tmp/cover.jpg'));
  assert.ok(coverMuxArgs.includes('attached_pic'));
  assert.ok(coverMuxArgs.includes('-c:v:1'));
  assert.ok(!coverMuxArgs.includes('-shortest'));
});
