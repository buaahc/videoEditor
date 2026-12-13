import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateCoverIntroToMotionShots,
  buildCoverIntroClipFfmpegArgs,
  buildDiffusionDocumentaryImagePrompt,
  buildDiffusionFallbackDocumentaryPrompt,
  buildDocumentaryImagePrompt,
  buildDocumentaryMuxArgs,
  buildDocumentaryStoryboardPacingInstruction,
  buildFallbackDocumentaryPrompt,
  buildFallbackStoryboardWindow,
  buildHumanPreservingRetryPrompt,
  buildSceneClipFfmpegArgs,
  classifySceneNeedsGeminiPortrait,
  computeTargetSceneCount,
  DOCUMENTARY_COMPLIANCE_RULES_ZH,
  DOCUMENTARY_COVER_INTRO_SECONDS,
  expandStoryboardToMotionShots,
  finalizeDocumentaryStoryboard,
  parseStoryboardChunkResponse,
  planDocumentaryWindows,
  projectTranscriptForSegment,
  resolveDocumentaryDimensions,
  resolveEffectiveDocumentaryColorMode,
  sanitizeDocumentaryVisualPrompt,
  summarizeHybridRouting,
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

test('buildDiffusionDocumentaryImagePrompt strips compliance distortion tokens and adds positive portrait cues for human subjects', () => {
  const portraitPrompt = buildDiffusionDocumentaryImagePrompt(
    '选段1 Medium documentary shot of two Chinese soldiers discussing maps beside a timber table',
    'bw',
  );
  assert.doesNotMatch(portraitPrompt, /STRICTLY FORBIDDEN|uglification|caricature|grotesque|deformation/i);
  assert.doesNotMatch(portraitPrompt, /Mao Zedong|Xi Jinping/);
  assert.doesNotMatch(portraitPrompt, /[\u4e00-\u9fff]/);
  assert.match(portraitPrompt, /natural facial anatomy/);
  assert.match(portraitPrompt, /black-and-white archival documentary photography/);

  const landscapePrompt = buildDiffusionDocumentaryImagePrompt(
    'Wide misty mountain valley at dawn with stone bridge',
    'color',
  );
  assert.doesNotMatch(landscapePrompt, /natural facial anatomy/);
  assert.match(landscapePrompt, /historical documentary color photography/);

  const fallback = buildDiffusionFallbackDocumentaryPrompt(1, 'bw');
  assert.doesNotMatch(fallback, /STRICTLY FORBIDDEN|[\u4e00-\u9fff]/);
  assert.match(fallback, /black-and-white archival documentary photography/);
});

test('classifySceneNeedsGeminiPortrait routes human scenes to Gemini and pure B-roll to local FLUX safely', () => {
  assert.equal(
    classifySceneNeedsGeminiPortrait({
      visualPrompt: 'Wide mountain ridge shrouded in morning mist',
      hasHuman: true,
    }),
    true,
  );
  // Safety override: even if model sets hasHuman:false, prompt mentioning soldiers/hands/crowds stays on Gemini
  assert.equal(
    classifySceneNeedsGeminiPortrait({
      visualPrompt: 'Medium documentary shot of two Chinese officers studying railway maps',
      hasHuman: false,
    }),
    true,
  );
  assert.equal(
    classifySceneNeedsGeminiPortrait({
      visualPrompt: 'Close-up of a hand writing with a fountain pen on aged paper',
      hasHuman: false,
    }),
    true,
  );
  // Pure landscape / building / object goes to free local FLUX
  assert.equal(
    classifySceneNeedsGeminiPortrait({
      visualPrompt: 'Historic stone railway bridge spanning a misty river valley at dawn',
      hasHuman: false,
    }),
    false,
  );
  assert.equal(
    classifySceneNeedsGeminiPortrait({
      visualPrompt: 'Quiet empty brick courtyard with wooden eaves and afternoon shadows',
    }),
    false,
  );

  const parsedJson = parseStoryboardChunkResponse(
    JSON.stringify({
      scenes: [
        {
          start: 0,
          end: 30,
          narrationSummary: '人物讲话',
          visualPrompt: 'Documentary portrait of an elderly scholar in a study',
          hasHuman: true,
        },
        {
          start: 30,
          end: 60,
          narrationSummary: '古城空镜',
          visualPrompt: 'Quiet ancient city wall and stone gate under overcast sky',
          hasHuman: false,
        },
      ],
    }),
    0,
    60,
    2,
    '历史纪实',
  );
  assert.equal(parsedJson[0].hasHuman, true);
  assert.equal(parsedJson[1].hasHuman, false);

  const counts = summarizeHybridRouting([
    { ...parsedJson[0], routeProvider: 'gemini' },
    { ...parsedJson[1], routeProvider: 'local_sd' },
  ]);
  assert.deepEqual(counts, { geminiCount: 1, localCount: 1 });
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
  assert.ok(DOCUMENTARY_COVER_INTRO_SECONDS >= 2);
  assert.ok(coverIntroArgs.includes('/tmp/cover.jpg'));
  assert.ok(coverIntroArgs.includes('2.000'));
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

test('allocateCoverIntroToMotionShots guarantees at least 2s cover intro and preserves total duration across short or multi-shot sequences', () => {
  // 1. Standard long sequence: deducts 2s from shot 0 cleanly
  const standard = allocateCoverIntroToMotionShots(
    [
      { shotIndex: 0, sceneIndex: 0, start: 0, end: 10, duration: 10, motion: 'zoom_in', isFirstShot: true, isDetailCut: false },
      { shotIndex: 1, sceneIndex: 1, start: 10, end: 22, duration: 12, motion: 'pan_right', isFirstShot: false, isDetailCut: false },
    ],
    true,
  );
  assert.equal(standard.coverIntroDur, 2);
  assert.equal(standard.shots.length, 2);
  assert.equal(standard.shots[0].duration, 8);
  assert.equal(standard.shots[1].duration, 12);
  assert.equal(standard.coverIntroDur + standard.shots.reduce((s, x) => s + x.duration, 0), 22);

  // 2. Short first shot (< 2s): consumes shot 0 and deducts remainder from shot 1 without leaving slivers
  const cascade = allocateCoverIntroToMotionShots(
    [
      { shotIndex: 0, sceneIndex: 0, start: 0, end: 1.5, duration: 1.5, motion: 'zoom_in', isFirstShot: true, isDetailCut: false },
      { shotIndex: 1, sceneIndex: 1, start: 1.5, end: 6, duration: 4.5, motion: 'pan_left', isFirstShot: false, isDetailCut: false },
    ],
    true,
  );
  assert.equal(cascade.coverIntroDur, 2);
  assert.equal(cascade.shots.length, 1);
  assert.equal(cascade.shots[0].sceneIndex, 1);
  assert.equal(cascade.shots[0].isFirstShot, true);
  assert.equal(cascade.shots[0].duration, 4);
  assert.equal(cascade.coverIntroDur + cascade.shots.reduce((s, x) => s + x.duration, 0), 6);

  // 3. First shot slightly above 2s (2.1s): avoids <0.2s sliver by extending cover to 2.1s (>=2s)
  const sliverAvoid = allocateCoverIntroToMotionShots(
    [
      { shotIndex: 0, sceneIndex: 0, start: 0, end: 2.1, duration: 2.1, motion: 'zoom_in', isFirstShot: true, isDetailCut: false },
      { shotIndex: 1, sceneIndex: 1, start: 2.1, end: 10, duration: 7.9, motion: 'pan_left', isFirstShot: false, isDetailCut: false },
    ],
    true,
  );
  assert.ok(sliverAvoid.coverIntroDur >= 2);
  assert.equal(sliverAvoid.coverIntroDur, 2.1);
  assert.equal(sliverAvoid.shots.length, 1);
  assert.equal(sliverAvoid.shots[0].duration, 7.9);

  // 4. Ultra-short clip (<2s): holds cover for full 2.0s minimum with no shots needed
  const ultraShort = allocateCoverIntroToMotionShots(
    [{ shotIndex: 0, sceneIndex: 0, start: 0, end: 1.4, duration: 1.4, motion: 'zoom_in', isFirstShot: true, isDetailCut: false }],
    true,
  );
  assert.ok(ultraShort.coverIntroDur >= 2);
  assert.equal(ultraShort.shots.length, 0);

  // 5. No cover: untouched
  const noCover = allocateCoverIntroToMotionShots(
    [{ shotIndex: 0, sceneIndex: 0, start: 0, end: 5, duration: 5, motion: 'zoom_in', isFirstShot: true, isDetailCut: false }],
    false,
  );
  assert.equal(noCover.coverIntroDur, 0);
  assert.equal(noCover.shots.length, 1);
  assert.equal(noCover.shots[0].duration, 5);
});

test('documentary storyboard pacing, fallback shots, and retry prompts prioritize human subjects where people belong', () => {
  const geminiPacing = buildDocumentaryStoryboardPacingInstruction('gemini');
  assert.match(geminiPacing, /80%～100%/);
  assert.match(geminiPacing, /严禁将涉及人的段落偷换成/);
  assert.doesNotMatch(geminiPacing, /40%～55%/);

  const hybridPacing = buildDocumentaryStoryboardPacingInstruction('hybrid_gemini_local');
  assert.match(hybridPacing, /70%～85%/);

  const fbWindow = buildFallbackStoryboardWindow(0, 120, 4, '人物纪实', 'bw');
  const humanCount = fbWindow.filter((s) => s.hasHuman === true).length;
  assert.ok(humanCount >= 3, `expected >= 3 human fallback scenes, got ${humanCount}`);

  const humanFallback = buildFallbackDocumentaryPrompt('历史回顾', 0, 'bw', true);
  assert.equal(classifySceneNeedsGeminiPortrait({ visualPrompt: humanFallback }), true);

  const sceneryFallback = buildFallbackDocumentaryPrompt('山河地形', 0, 'bw', false);
  assert.match(sceneryFallback, /mountain/i);

  const safeRetry = buildHumanPreservingRetryPrompt(
    'Two officers studying maps beside Mao Zedong in 1940 courtyard',
    'bw',
  );
  assert.doesNotMatch(safeRetry, /Mao Zedong|STRICTLY FORBIDDEN|uglification/i);
  assert.match(safeRetry, /officers/i);
  assert.match(safeRetry, /East Asian faces/i);
});


