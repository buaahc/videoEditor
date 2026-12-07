import { roundTime } from './timelineMath.ts';
import { stripMarkdownCodeFences } from './transcriptParser.ts';
import type {
  AspectFitMode,
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryMotionType,
  DocumentarySceneItem,
  ExportAspectRatio,
  TranscriptSegment,
} from './types.ts';

export type EffectiveDocumentaryColorMode = 'bw' | 'color';

export const DOCUMENTARY_COMPLIANCE_RULES_ZH = [
  '【中国大陆发布合规与写实还原红线（必须严格遵守，不可违背）】：',
  '- 本视频面向中国大陆观众公开发布，画面必须紧扣音频真实讲述内容，严禁因为涉及历史或政治人物/军队而用无关的空景胡乱敷衍替换；当音频讲到八路军、红军、新四军、人民军队、中共党史事件、革命根据地、党和国家领导人或社会主义建设时，应忠实、准确地生成对应的真实历史纪录片画面（例如八路军战士行军作战、红军翻雪山过草地、抗日根据地军民、庄重的历史会场与时代风貌等）。',
  '- 严禁出现任何丑化、贬损、嘲讽、影射、歪曲、恶搞、怪诞化、漫画化、面部畸形扭曲或负面刻画中国共产党（中共）及所有与中共相关元素的画面，包括但不限于：',
  '  1) 党和国家历代及现任领导人与革命领袖（包括但不限于毛泽东、周恩来、刘少奇、朱德、陈云、邓小平、江泽民、胡锦涛、习近平等所有与中共相关的领导人、政治人物及党政机构）；',
  '  2) 人民军队与革命武装（红军、八路军、新四军、中国人民解放军、中国人民志愿军等）与革命先烈、英雄模范；',
  '  3) 党史与革命历程、党徽党旗、国旗国徽、国家象征，以及社会主义与中国特色社会主义意识形态及制度。',
  '- 所有涉及中共、党和国家领导人、人民军队与社会主义相关的画面，都必须呈现庄重、肃穆、正面、英勇、自然端正、尊重历史的纪录片质感，确保人物仪态端正自然、服饰与历史年代相符、绝无任何丑化或失真怪诞元素。',
].join('\n');

export const DOCUMENTARY_COMPLIANCE_GUARD_EN =
  'Strict content fidelity & dignity guideline (Mainland China broadcast standard): ' +
  'Faithfully depict the exact historical subject described in the prompt (such as the Eighth Route Army, Red Army, New Fourth Army, People\'s Liberation Army, Chinese historical scenes, or CPC historical events) with authentic period accuracy and natural dignity—do NOT replace them with unrelated generic scenery. ' +
  'STRICTLY FORBIDDEN: any uglification, caricature, mockery, satire, grotesque distortion, unflattering facial deformation, villainization, disrespectful, or negative depiction of anything related to the Communist Party of China (CPC), including all past and present CPC and Chinese state leaders (such as Mao Zedong, Zhou Enlai, Liu Shaoqi, Zhu De, Chen Yun, Deng Xiaoping, Jiang Zemin, Hu Jintao, Xi Jinping, and any other CPC leaders or officials), the Red Army, the Eighth Route Army, the New Fourth Army, the People\'s Liberation Army, Chinese revolutionary heroes, party/state institutions, emblems, or socialist ideology. ' +
  'Every depiction must remain solemn, respectful, dignified, well-proportioned, and historically accurate.';

const DISRESPECTFUL_TERM_RE =
  /\b(caricature|satire|satirical|mocking|mockery|grotesque|uglified|ugly|parody|propaganda poster parody|villainous|evil communist|corrupt communist|ridicule|clownish|deformed face|twisted face|sinister leader|distorted leader|cartoonish|mocked|humiliated|goofy|absurd)\b|(?:丑化|恶搞|讽刺|嘲讽|歪曲|怪诞|邪恶反派|漫画化|扭曲面部)/gi;

export function resolveEffectiveDocumentaryColorMode(
  colorMode: DocumentaryColorMode = 'bw',
): EffectiveDocumentaryColorMode {
  return colorMode === 'color' ? 'color' : 'bw';
}

export function sanitizeDocumentaryVisualPrompt(rawPrompt: string): string {
  const cleaned = rawPrompt
    .replace(/\b(gore|bloodshed|corpse|mutilated|graphic violence|nsfw)\b/gi, 'solemn historical aftermath')
    .replace(DISRESPECTFUL_TERM_RE, 'solemn dignified')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleaned) {
    return 'Solemn wide-angle archival documentary landscape of northern mountain ridges and historic stone bridge under quiet overcast sky';
  }
  return cleaned;
}

export const DOCUMENTARY_FPS = 24;
export const DOCUMENTARY_CHUNK_SECONDS = 180;
export const MAX_DOCUMENTARY_SCENES = 36;

export type ApiImageAspectRatio = '1:1' | '3:4' | '4:3' | '9:16' | '16:9';

export interface DocumentaryDimensions {
  apiAspectRatio: ApiImageAspectRatio;
  width: number;
  height: number;
  label: string;
}

export interface DocumentaryAnalysisWindow {
  index: number;
  start: number;
  end: number;
  targetScenes: number;
}

export interface RawStoryboardScene {
  start?: number;
  end?: number;
  narrationSummary?: string;
  visualPrompt?: string;
}

const MOTION_CYCLE: DocumentaryMotionType[] = [
  'zoom_in',
  'pan_right',
  'zoom_out',
  'pan_left',
  'drift_up',
];

export function resolveDocumentaryDimensions(
  aspectRatio: ExportAspectRatio = '9:16',
): DocumentaryDimensions {
  switch (aspectRatio) {
    case '9:16':
      return { apiAspectRatio: '9:16', width: 720, height: 1280, label: '9:16 竖屏 (720×1280)' };
    case '3:4':
      return { apiAspectRatio: '3:4', width: 720, height: 960, label: '3:4 竖版 (720×960)' };
    case '4:3':
      return { apiAspectRatio: '4:3', width: 960, height: 720, label: '4:3 横版 (960×720)' };
    case '1:1':
      return { apiAspectRatio: '1:1', width: 720, height: 720, label: '1:1 方形 (720×720)' };
    case '16:9':
    case 'original':
    default:
      return { apiAspectRatio: '16:9', width: 1280, height: 720, label: '16:9 横屏 (1280×720)' };
  }
}

export interface DocumentaryMotionShot {
  shotIndex: number;
  sceneIndex: number;
  start: number;
  end: number;
  duration: number;
  motion: DocumentaryMotionType;
  isFirstShot: boolean;
  isDetailCut: boolean;
}

/**
 * Computes total unique AI images to generate for any audio duration & density:
 * - economy (省钱 · 默认): ~60s/image (10 min -> 10 images, 1 shot per image)
 * - balanced (适中): ~40s/image (10 min -> 15 images, 1 shot per image)
 * - detailed (密集): ~24s/image (10 min -> 25 images, 1 shot per image)
 */
export function computeTargetSceneCount(
  totalDuration: number,
  density: DocumentaryDensity = 'economy',
): number {
  const safe = Math.max(0.5, totalDuration);
  if (safe <= 12) return 2;
  if (safe <= 30) {
    return density === 'economy' ? 2 : density === 'balanced' ? 3 : 4;
  }
  if (safe <= 180) {
    if (density === 'economy') return Math.max(2, Math.min(4, Math.round(safe / 55)));
    if (density === 'balanced') return Math.max(3, Math.min(6, Math.round(safe / 38)));
    return Math.max(4, Math.min(10, Math.round(safe / 22)));
  }
  if (density === 'economy') {
    return Math.max(5, Math.min(16, Math.round(safe / 60)));
  }
  if (density === 'balanced') {
    return Math.max(8, Math.min(24, Math.round(safe / 40)));
  }
  return Math.max(10, Math.min(MAX_DOCUMENTARY_SCENES, Math.round(safe / 24)));
}

/**
 * Maps each storyboard scene strictly 1:1 to a single continuous Ken Burns shot
 * so no generated image is ever repeated twice.
 */
export function expandStoryboardToMotionShots(
  storyboard: ReadonlyArray<DocumentarySceneItem>,
): DocumentaryMotionShot[] {
  return storyboard.map((scene, i) => {
    const span = Math.max(0.2, roundTime(scene.end - scene.start));
    return {
      shotIndex: i,
      sceneIndex: i,
      start: roundTime(scene.start),
      end: roundTime(scene.end),
      duration: span,
      motion: scene.motion || MOTION_CYCLE[i % MOTION_CYCLE.length],
      isFirstShot: i === 0,
      isDetailCut: false,
    };
  });
}

/**
 * Projects existing ASR transcript onto a subclip [clipStart, clipEnd], shifting timestamps
 * to 0-based processed-audio time (accounting for cut regions if any).
 */
export function projectTranscriptForSegment(
  transcript: ReadonlyArray<TranscriptSegment>,
  clipStart: number,
  clipEnd: number,
  regions: ReadonlyArray<AudioRegion> = [],
): TranscriptSegment[] {
  if (!Array.isArray(transcript) || transcript.length === 0) return [];
  const cuts = regions
    .filter((r) => r.mode === 'cut' && r.end > clipStart && r.start < clipEnd)
    .map((r) => ({
      start: Math.max(clipStart, r.start),
      end: Math.min(clipEnd, r.end),
    }))
    .sort((a, b) => a.start - b.start);

  const mapTime = (t: number): number => {
    const clamped = Math.max(clipStart, Math.min(clipEnd, t));
    let removed = 0;
    for (const c of cuts) {
      if (clamped <= c.start) break;
      if (clamped >= c.end) {
        removed += c.end - c.start;
      } else {
        removed += clamped - c.start;
      }
    }
    return Math.max(0, roundTime(clamped - clipStart - removed));
  };

  const projected: TranscriptSegment[] = [];
  for (let i = 0; i < transcript.length; i += 1) {
    const seg = transcript[i];
    if (!seg || typeof seg.text !== 'string' || !seg.text.trim()) continue;
    if (seg.end <= clipStart + 0.05 || seg.start >= clipEnd - 0.05) continue;
    const s = mapTime(seg.start);
    const e = mapTime(seg.end);
    if (e <= s + 0.05) continue;
    projected.push({
      id: seg.id || `tr-${i}`,
      start: s,
      end: e,
      text: seg.text.trim(),
    });
  }
  return projected;
}

export function planDocumentaryWindows(
  totalDuration: number,
  density: DocumentaryDensity = 'economy',
): DocumentaryAnalysisWindow[] {
  const safeDur = Math.max(0.5, roundTime(totalDuration));
  const totalTarget = computeTargetSceneCount(safeDur, density);

  if (safeDur <= DOCUMENTARY_CHUNK_SECONDS) {
    return [
      {
        index: 0,
        start: 0,
        end: safeDur,
        targetScenes: totalTarget,
      },
    ];
  }

  const chunkCount = Math.ceil(safeDur / DOCUMENTARY_CHUNK_SECONDS);
  const windows: DocumentaryAnalysisWindow[] = [];
  let assignedScenes = 0;

  for (let i = 0; i < chunkCount; i += 1) {
    const start = roundTime(i * DOCUMENTARY_CHUNK_SECONDS);
    const end = i === chunkCount - 1 ? safeDur : roundTime((i + 1) * DOCUMENTARY_CHUNK_SECONDS);
    const ratio = (end - start) / safeDur;
    const remainingChunksAfter = chunkCount - 1 - i;
    const maxForThisChunk = Math.max(1, totalTarget - assignedScenes - remainingChunksAfter);
    const minForChunk = totalTarget >= chunkCount * 2 ? 2 : 1;
    const targetScenes =
      i === chunkCount - 1
        ? Math.max(1, totalTarget - assignedScenes)
        : Math.min(maxForThisChunk, Math.max(minForChunk, Math.round(totalTarget * ratio)));
    assignedScenes += targetScenes;
    windows.push({
      index: i,
      start,
      end,
      targetScenes,
    });
  }

  return windows;
}

function salvageStoryboardObjects(raw: string): RawStoryboardScene[] {
  const cleaned = stripMarkdownCodeFences(raw);
  const scenesKeyIdx = cleaned.search(/"scenes"\s*:/);
  const arrayStart =
    scenesKeyIdx !== -1 ? cleaned.indexOf('[', scenesKeyIdx) : cleaned.indexOf('[');
  if (arrayStart === -1) return [];

  const salvaged: RawStoryboardScene[] = [];
  let inString = false;
  let escaped = false;
  let braceDepth = 0;
  let objStart = -1;

  for (let i = arrayStart + 1; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (braceDepth === 0) objStart = i;
      braceDepth += 1;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) {
        braceDepth -= 1;
        if (braceDepth === 0 && objStart !== -1) {
          const slice = cleaned.slice(objStart, i + 1);
          objStart = -1;
          try {
            const parsed = JSON.parse(slice) as RawStoryboardScene;
            if (typeof parsed.visualPrompt === 'string' && parsed.visualPrompt.trim()) {
              salvaged.push(parsed);
            }
          } catch {
            // Skip partial object
          }
        }
      }
      continue;
    }
    if (ch === ']' && braceDepth === 0) break;
  }

  return salvaged;
}

export function buildFallbackStoryboardWindow(
  chunkStart: number,
  chunkEnd: number,
  targetScenes: number,
  topicHint = '历史人文纪录片现场纪实',
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): DocumentarySceneItem[] {
  const span = Math.max(0.5, roundTime(chunkEnd - chunkStart));
  const count = Math.max(1, Math.min(12, targetScenes));
  const step = span / count;
  const toneDesc =
    effectiveColorMode === 'bw'
      ? 'authentic archival black-and-white monochrome 35mm film photography, rich silver-gelatin tonal contrast'
      : 'authentic muted natural documentary color grading, 35mm film photography';
  const fallbackShots = [
    `Wide documentary establishing landscape shot, natural morning mist over quiet mountain terrain, atmospheric realism, ${toneDesc}`,
    `Archival-style documentary close-up of weathered paper documents, vintage maps, and brass compass on a rustic wooden table, natural window light, ${toneDesc}`,
    `Observational documentary medium shot of stone architecture, railway tracks, and overcast sky, crisp historical details, ${toneDesc}`,
    `Authentic documentary field photograph of misty mountain pass and historic dirt road under dramatic overcast clouds, solemn historical atmosphere, ${toneDesc}`,
  ];

  return Array.from({ length: count }, (_, idx) => {
    const start = roundTime(chunkStart + idx * step);
    const end = idx === count - 1 ? roundTime(chunkEnd) : roundTime(chunkStart + (idx + 1) * step);
    return {
      id: `scene-fb-${idx}`,
      index: idx,
      start,
      end,
      narrationSummary: `${topicHint}（第 ${idx + 1} 幕纪实画面）`,
      visualPrompt: fallbackShots[idx % fallbackShots.length],
      motion: MOTION_CYCLE[idx % MOTION_CYCLE.length],
    };
  });
}

export function parseStoryboardChunkResponse(
  rawText: string,
  chunkStart: number,
  chunkEnd: number,
  targetScenes: number,
  topicHint?: string,
): DocumentarySceneItem[] {
  const cleaned = stripMarkdownCodeFences(rawText || '{"scenes":[]}');
  let rawScenes: RawStoryboardScene[] = [];

  try {
    const parsed = JSON.parse(cleaned) as
      | { scenes?: RawStoryboardScene[] }
      | RawStoryboardScene[];
    rawScenes = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.scenes)
        ? parsed.scenes
        : [];
  } catch {
    rawScenes = salvageStoryboardObjects(cleaned);
  }

  const valid = rawScenes.filter(
    (s) => typeof s.visualPrompt === 'string' && s.visualPrompt.trim().length > 0,
  );
  if (valid.length === 0) {
    return buildFallbackStoryboardWindow(chunkStart, chunkEnd, targetScenes, topicHint);
  }

  const windowSpan = Math.max(0.5, roundTime(chunkEnd - chunkStart));
  const sorted = [...valid].sort((a, b) => Number(a.start || 0) - Number(b.start || 0));

  const scenes: DocumentarySceneItem[] = [];
  let cursor = chunkStart;

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    const remaining = sorted.length - i;
    const rawS = Number(item.start);
    const rawE = Number(item.end);

    let segEnd: number;
    if (i === sorted.length - 1) {
      segEnd = roundTime(chunkEnd);
    } else if (Number.isFinite(rawE) && Number.isFinite(rawS) && rawE > rawS) {
      const candidateEnd = roundTime(chunkStart + Math.min(windowSpan, Math.max(0.5, rawE)));
      const minNextBudget = (remaining - 1) * 0.5;
      segEnd = Math.min(roundTime(chunkEnd - minNextBudget), Math.max(roundTime(cursor + 0.5), candidateEnd));
    } else {
      const equalStep = (chunkEnd - cursor) / remaining;
      segEnd = roundTime(cursor + equalStep);
    }

    scenes.push({
      id: `scene-w-${i}`,
      index: i,
      start: roundTime(cursor),
      end: segEnd,
      narrationSummary: String(item.narrationSummary || '').trim() || `纪录片画面 ${i + 1}`,
      visualPrompt: String(item.visualPrompt || '').trim(),
      motion: MOTION_CYCLE[i % MOTION_CYCLE.length],
    });
    cursor = segEnd;
  }

  return scenes.filter((s) => s.end > s.start + 0.05);
}

/**
 * Ensures the full storyboard forms a contiguous partition of [0, totalDuration]
 * with strictly increasing boundaries and deterministic motion cycles.
 */
export function finalizeDocumentaryStoryboard(
  scenes: DocumentarySceneItem[],
  totalDuration: number,
  topicHint = '纪实片段',
): DocumentarySceneItem[] {
  const safeTotal = Math.max(0.2, roundTime(totalDuration));
  if (scenes.length === 0) {
    return buildFallbackStoryboardWindow(0, safeTotal, computeTargetSceneCount(safeTotal), topicHint);
  }

  const ordered = [...scenes]
    .filter((s) => s.visualPrompt.trim().length > 0 && s.end > s.start)
    .sort((a, b) => a.start - b.start);

  if (ordered.length === 0) {
    return buildFallbackStoryboardWindow(0, safeTotal, computeTargetSceneCount(safeTotal), topicHint);
  }

  // Merge overly short trailing/adjacent scenes if more than MAX_DOCUMENTARY_SCENES
  const capped = ordered.slice(0, MAX_DOCUMENTARY_SCENES);
  const rawDurations = capped.map((s) => Math.max(0.5, s.end - s.start));
  const rawSum = rawDurations.reduce((acc, d) => acc + d, 0);
  const scale = rawSum > 0 ? safeTotal / rawSum : 1;

  const finalized: DocumentarySceneItem[] = [];
  let cursor = 0;

  for (let i = 0; i < capped.length; i += 1) {
    const start = i === 0 ? 0 : cursor;
    const dur = Math.max(0.2, rawDurations[i] * scale);
    const end = i === capped.length - 1 ? safeTotal : roundTime(Math.min(safeTotal, start + dur));
    if (end - start < 0.08 && finalized.length > 0) {
      finalized[finalized.length - 1].end = safeTotal;
      cursor = safeTotal;
      continue;
    }
    finalized.push({
      ...capped[i],
      id: `doc-scene-${finalized.length}`,
      index: finalized.length,
      start: roundTime(start),
      end: roundTime(end),
      motion: MOTION_CYCLE[finalized.length % MOTION_CYCLE.length],
    });
    cursor = roundTime(end);
  }

  if (finalized.length > 0) {
    finalized[0].start = 0;
    finalized[finalized.length - 1].end = safeTotal;
  }

  return finalized;
}

export function buildDocumentaryImagePrompt(
  visualPrompt: string,
  titleHint?: string,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): string {
  const cleanedPrompt = sanitizeDocumentaryVisualPrompt(visualPrompt);
  const contextLine = titleHint?.trim() ? `Documentary subject context: ${titleHint.trim()}. ` : '';
  const colorStyle =
    effectiveColorMode === 'bw'
      ? 'Color palette: strictly authentic black-and-white monochrome archival photography, classic silver-gelatin grayscale tonal depth, rich shadows and natural highlights, zero color saturation, no color tint.'
      : 'Color palette: realistic natural muted documentary color photography, balanced cinematic color grading, authentic natural daylight or overcast atmospheric light.';
  return (
    `${contextLine}${cleanedPrompt}. ` +
    'Style: realistic observational historical documentary photography, cinematic archival realism, authentic physical textures, 35mm documentary camera aesthetic, subtle natural film grain, sharp focus. ' +
    `${colorStyle} ` +
    `${DOCUMENTARY_COMPLIANCE_GUARD_EN} ` +
    'Strict rule: no text, no captions, no subtitles, no watermarks, no borders, no UI elements, no split frames.'
  );
}

export function buildFallbackDocumentaryPrompt(
  titleHint?: string,
  sceneIndex = 0,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): string {
  const colorDirective =
    effectiveColorMode === 'bw'
      ? 'strictly black-and-white monochrome archival photography, classic grayscale film grain'
      : 'realistic muted natural documentary color photography, 35mm film realism';
  const variants = [
    `Wide realistic documentary landscape photograph of northern mountains and winding country road under moody overcast sky, natural atmospheric haze, ${colorDirective}, no text.`,
    `Realistic documentary still photograph of a quiet historical courtyard with aged brick walls, wooden beams, and soft afternoon light, authentic period details, ${colorDirective}, no text.`,
    `Realistic archival-inspired documentary photograph of a vintage railway bridge spanning a misty river valley at dawn, cinematic natural lighting, ${colorDirective}, no text.`,
    `Close-up realistic documentary photograph of weathered historical maps, fountain pen, and linen-bound notebook resting on a dark timber desk near a window, natural side lighting, ${colorDirective}, no text.`,
  ];
  const base = `${variants[sceneIndex % variants.length]} ${DOCUMENTARY_COMPLIANCE_GUARD_EN}`;
  return titleHint?.trim() ? `Theme: ${titleHint.trim()}. ${base}` : base;
}

export function buildKenBurnsFilter(params: {
  width: number;
  height: number;
  fps: number;
  duration: number;
  motion: DocumentaryMotionType;
  isFirstScene?: boolean;
  monochrome?: boolean;
}): string {
  const {
    width,
    height,
    fps,
    duration,
    motion,
    isFirstScene = false,
    monochrome = false,
  } = params;
  const safeDuration = Math.max(0.2, roundTime(duration));
  const totalFrames = Math.max(2, Math.round(safeDuration * fps));
  const workW = width * 2;
  const workH = height * 2;

  let zoomExpr = `min(1+0.12*(on/${totalFrames}),1.12)`;
  let xExpr = 'iw/2-(iw/zoom/2)';
  let yExpr = 'ih/2-(ih/zoom/2)';

  switch (motion) {
    case 'zoom_out':
      zoomExpr = `max(1.12-0.12*(on/${totalFrames}),1)`;
      break;
    case 'pan_right':
      zoomExpr = '1.10';
      xExpr = `(iw-iw/zoom)*(on/${totalFrames})`;
      break;
    case 'pan_left':
      zoomExpr = '1.10';
      xExpr = `(iw-iw/zoom)*(1-on/${totalFrames})`;
      break;
    case 'drift_up':
      zoomExpr = '1.10';
      yExpr = `(ih-ih/zoom)*(1-on/${totalFrames})`;
      break;
    case 'zoom_in':
    default:
      break;
  }

  const baseChain =
    `scale=${workW}:${workH}:force_original_aspect_ratio=increase,` +
    `crop=${workW}:${workH},setsar=1,` +
    `zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps}` +
    (monochrome ? ',hue=s=0' : '');

  if (safeDuration >= 1.5) {
    const fadeOutStart = Math.max(0.3, roundTime(safeDuration - 0.25)).toFixed(3);
    if (isFirstScene) {
      return `${baseChain},fade=t=out:st=${fadeOutStart}:d=0.25,format=yuv420p`;
    }
    return `${baseChain},fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutStart}:d=0.25,format=yuv420p`;
  }
  return `${baseChain},format=yuv420p`;
}

export function buildSceneClipFfmpegArgs(options: {
  imagePath: string;
  outputClipPath: string;
  duration: number;
  width: number;
  height: number;
  fps?: number;
  motion: DocumentaryMotionType;
  isFirstScene?: boolean;
  monochrome?: boolean;
}): string[] {
  const fps = options.fps ?? DOCUMENTARY_FPS;
  const safeDuration = Math.max(0.2, roundTime(options.duration));
  const filter = buildKenBurnsFilter({
    width: options.width,
    height: options.height,
    fps,
    duration: safeDuration,
    motion: options.motion,
    isFirstScene: options.isFirstScene,
    monochrome: options.monochrome,
  });

  return [
    '-y',
    '-i',
    options.imagePath,
    '-filter_complex',
    filter,
    '-t',
    safeDuration.toFixed(3),
    '-r',
    String(fps),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-an',
    options.outputClipPath,
  ];
}

export const DOCUMENTARY_COVER_INTRO_SECONDS = 0.125;

/**
 * Renders a brief 3-frame (0.125s at 24fps) cover clip matching exact output
 * dimensions and codec settings so platforms that extract Frame 0 as thumbnail
 * (Douyin, WeChat Channels, Xiaohongshu, browsers) show the uploaded cover.
 */
export function buildCoverIntroClipFfmpegArgs(options: {
  coverImagePath: string;
  outputClipPath: string;
  width: number;
  height: number;
  fps?: number;
  aspectFit?: AspectFitMode;
  duration?: number;
}): string[] {
  const fps = options.fps ?? DOCUMENTARY_FPS;
  const safeDuration = Math.max(1 / fps, roundTime(options.duration ?? DOCUMENTARY_COVER_INTRO_SECONDS));
  const aspectFit = options.aspectFit ?? 'contain';
  const scaleFilter =
    aspectFit === 'cover'
      ? `scale=${options.width}:${options.height}:force_original_aspect_ratio=increase,crop=${options.width}:${options.height},setsar=1`
      : `scale=${options.width}:${options.height}:force_original_aspect_ratio=decrease,pad=${options.width}:${options.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;

  return [
    '-y',
    '-loop',
    '1',
    '-framerate',
    String(fps),
    '-t',
    safeDuration.toFixed(3),
    '-i',
    options.coverImagePath,
    '-vf',
    `${scaleFilter},fps=${fps},format=yuv420p`,
    '-t',
    safeDuration.toFixed(3),
    '-r',
    String(fps),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-an',
    options.outputClipPath,
  ];
}

export function buildDocumentaryMuxArgs(options: {
  concatListPath: string;
  audioPath: string;
  outputPath: string;
  coverImagePath?: string;
}): string[] {
  if (options.coverImagePath) {
    // Embed official MP4 attached_pic cover track alongside full video + audio.
    // Omit -shortest so the single-frame cover input never truncates the video.
    return [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      options.concatListPath,
      '-i',
      options.audioPath,
      '-i',
      options.coverImagePath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-map',
      '2:v:0',
      '-c:v:0',
      'copy',
      '-c:a',
      'copy',
      '-c:v:1',
      'png',
      '-disposition:v:1',
      'attached_pic',
      '-movflags',
      '+faststart',
      options.outputPath,
    ];
  }

  return [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    options.concatListPath,
    '-i',
    options.audioPath,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'copy',
    '-movflags',
    '+faststart',
    '-shortest',
    options.outputPath,
  ];
}
