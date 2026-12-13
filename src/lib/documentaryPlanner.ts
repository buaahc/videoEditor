import { roundTime } from './timelineMath.ts';
import { stripMarkdownCodeFences } from './transcriptParser.ts';
import type {
  AspectFitMode,
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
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
  hasHuman?: boolean;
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
  const fallbackShots: Array<{ prompt: string; hasHuman: boolean }> = [
    {
      prompt: `Medium documentary photograph of two thoughtful East Asian figures in classic 20th-century period attire walking along a mountain road in morning mist, natural candid posture and authentic expressions, ${toneDesc}`,
      hasHuman: true,
    },
    {
      prompt: `Observational documentary medium shot inside a rustic room of an elder and a young assistant examining vintage paper documents and maps under soft window light, solemn natural East Asian features, ${toneDesc}`,
      hasHuman: true,
    },
    {
      prompt: `Candid documentary medium-wide shot of ordinary East Asian villagers and workers gathered beside an old stone courtyard, authentic period clothing, natural daylight and atmospheric depth, ${toneDesc}`,
      hasHuman: true,
    },
    {
      prompt: `Wide documentary establishing photograph of a historic stone bridge over a misty river valley at dawn under dramatic overcast sky, ${toneDesc}`,
      hasHuman: false,
    },
  ];

  return Array.from({ length: count }, (_, idx) => {
    const start = roundTime(chunkStart + idx * step);
    const end = idx === count - 1 ? roundTime(chunkEnd) : roundTime(chunkStart + (idx + 1) * step);
    const picked = fallbackShots[idx % fallbackShots.length];
    return {
      id: `scene-fb-${idx}`,
      index: idx,
      start,
      end,
      narrationSummary: `${topicHint}（第 ${idx + 1} 幕纪实画面）`,
      visualPrompt: picked.prompt,
      motion: MOTION_CYCLE[idx % MOTION_CYCLE.length],
      hasHuman: picked.hasHuman,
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
      ...(typeof item.hasHuman === 'boolean' ? { hasHuman: item.hasHuman } : {}),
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

/**
 * Builds rule 5 for documentary storyboard generation so Gemini (default) and other
 * engines consistently render real human characters whenever narration involves
 * people, teams, historical figures, labor, dialogues, or human stories—rather than
 * substituting empty landscapes or unattended props.
 */
export function buildDocumentaryStoryboardPacingInstruction(
  imageProvider: DocumentaryImageProvider = 'gemini',
): string {
  if (imageProvider === 'hybrid_gemini_local') {
    return (
      '5. 人物优先与智能混搭策略（重要）：只要音频讲述到具体人物、工作队、战士、干部、群众、互动交流、劳作或人物回忆，就必须优先安排人物画面（人物镜头应占总分镜 70%～85% 以上，设 hasHuman: true，走 Gemini 精绘人像），严禁把在讲“人做事/行进/回忆”的段落偷换成无人的空山路、空工具或空桌面；仅当旁白纯粹描写无人自然山川、建筑外观或静物特写时，才安排约 15%～30% 的纯环境空镜（设 hasHuman: false）。'
    );
  }

  return (
    '5. 人物主导与以人为本（极其重要）：人物是纪录片表达的核心。只要旁白涉及人物、历史人物、队伍、群众、干部、学者、对话决策、劳动生产、行军经历、时代回忆或任何与人的活动相关的叙述，都必须安排真实人物出镜（如 1～3 名主角的中近景神态、伏案研读、风雪赶路、挥锹劳作、街头交谈或人群欢呼，人物镜头应占总分镜 80%～100%，并设 hasHuman: true）。严禁将涉及人的段落偷换成“no people / 空雪路 / 空铁锹 / 空桌子”等无人空景；只有当整段旁白完全聚焦纯自然风景且没有任何人物活动时，才可最多点缀 1 幕环境空镜（不超过 15%，设 hasHuman: false），否则全片均以有血有肉的人物纪实画面为主。'
  );
}

/**
 * Positive-only retry prompt used when a primary documentary image prompt is rejected
 * (for example by overly sensitive filter keywords or specific political names),
 * preserving the human action & period setting instead of dropping to empty scenery.
 */
export function buildHumanPreservingRetryPrompt(
  visualPrompt: string,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): string {
  const colorDirective =
    effectiveColorMode === 'bw'
      ? 'authentic black-and-white monochrome archival photography, classic grayscale silver-gelatin contrast, 35mm film grain'
      : 'realistic muted natural documentary color photography, 35mm film realism, natural daylight';
  const cleanedSubject = sanitizeDocumentaryVisualPrompt(visualPrompt)
    .replace(
      /\b(Mao Zedong|Zhou Enlai|Liu Shaoqi|Zhu De|Chen Yun|Deng Xiaoping|Jiang Zemin|Hu Jintao|Xi Jinping|Communist Party of China|CPC)\b/gi,
      'solemn Chinese historical leadership',
    )
    .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const subject =
    cleanedSubject ||
    'Medium realistic documentary photograph of dignified East Asian historical figures in classic period attire working together in natural light';
  const hasHuman = HUMAN_SUBJECT_RE.test(subject);
  const humanAnchor = hasHuman
    ? 'dignified natural East Asian faces, balanced proportions, authentic period clothing, '
    : 'including natural East Asian documentary figures in authentic period attire within the scene, ';

  return `${subject}. ${humanAnchor}${colorDirective}, realistic observational documentary photography, no text, no watermarks.`;
}

export function buildFallbackDocumentaryPrompt(
  titleHint?: string,
  sceneIndex = 0,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
  preferHuman = true,
): string {
  const colorDirective =
    effectiveColorMode === 'bw'
      ? 'strictly black-and-white monochrome archival photography, classic grayscale film grain'
      : 'realistic muted natural documentary color photography, 35mm film realism';

  const humanVariants = [
    `Medium realistic documentary photograph of two dignified East Asian elders and scholars in classic 20th-century attire conversing beside a wooden table near a sunlit window, natural candid expressions, ${colorDirective}, no text.`,
    `Realistic observational documentary photograph of three Chinese villagers and workers in simple period jackets walking together along a stone country road in morning mist, natural proportions and authentic expressions, ${colorDirective}, no text.`,
    `Candid realistic archival-style documentary portrait of a calm East Asian researcher in vintage coat reading aged paper maps under soft directional lamp light, dignified demeanor, ${colorDirective}, no text.`,
    `Wide-medium documentary photograph of ordinary Chinese citizens standing in a historic brick courtyard during quiet afternoon light, authentic period atmosphere, ${colorDirective}, no text.`,
  ];

  const sceneryVariants = [
    `Wide realistic documentary landscape photograph of northern mountains and winding country road under moody overcast sky, natural atmospheric haze, ${colorDirective}, no text.`,
    `Realistic documentary still photograph of a quiet historical courtyard with aged brick walls, wooden beams, and soft afternoon light, authentic period details, ${colorDirective}, no text.`,
    `Realistic archival-inspired documentary photograph of a vintage railway bridge spanning a misty river valley at dawn, cinematic natural lighting, ${colorDirective}, no text.`,
    `Close-up realistic documentary photograph of weathered historical maps, fountain pen, and linen-bound notebook resting on a dark timber desk near a window, natural side lighting, ${colorDirective}, no text.`,
  ];

  const pool = preferHuman ? humanVariants : sceneryVariants;
  const base = `${pool[sceneIndex % pool.length]} Solemn, respectful, historically authentic documentary realism.`;
  return titleHint?.trim() ? `Theme: ${titleHint.trim()}. ${base}` : base;
}

const HUMAN_SUBJECT_RE =
  /\b(person|people|man|men|woman|women|boy|boys|girl|girls|child|children|soldier|soldiers|officer|officers|leader|leaders|cadre|cadres|crowd|crowds|villager|villagers|worker|workers|figure|figures|portrait|portraits|face|faces|facial|hand|hands|general|generals|commander|commanders|marshal|marshals|student|students|youth|youths|elder|elders|peasant|peasants|hero|heroes|troop|troops|civilian|civilians|citizen|citizens|artisan|artisans|farmer|farmers|doctor|doctors|nurse|nurses|teacher|teachers|crew|scholar|scholars|researcher|researchers|official|officials|comrade|comrades|historian|historians|speaker|speakers|delegate|delegates|refugee|refugees|sailor|sailors|pilot|pilots|engineer|engineers|reporter|reporters|journalist|journalists|marching|speech|salute|handshake|silhouette|silhouettes)\b/i;

/**
 * Routes scenes in hybrid mode: any scene with human faces, bodies, hands, crowds,
 * or explicit `hasHuman === true` goes to Gemini for faithful portraits; pure landscape,
 * architecture, object, and archive B-roll shots go to local FLUX at 0 cost.
 */
export function classifySceneNeedsGeminiPortrait(scene: {
  visualPrompt: string;
  hasHuman?: boolean;
}): boolean {
  if (scene.hasHuman === true) return true;
  const prompt = (scene.visualPrompt || '').trim();
  if (!prompt) return false;
  return HUMAN_SUBJECT_RE.test(prompt);
}

export function summarizeHybridRouting(
  storyboard: ReadonlyArray<DocumentarySceneItem>,
): { geminiCount: number; localCount: number } {
  let geminiCount = 0;
  let localCount = 0;
  for (const s of storyboard) {
    if (s.routeProvider === 'local_sd') localCount += 1;
    else if (s.routeProvider === 'gemini') geminiCount += 1;
  }
  return { geminiCount, localCount };
}

/**
 * Builds a concise, positive-only photographic prompt tailored for diffusion models
 * (FLUX.1-schnell, Z-Image-Turbo, Kolors, FLUX.2 Klein).
 * Avoids LLM compliance prose, negative/distortion keywords ("uglification", "deformed"),
 * leader name-stuffing, and raw Chinese UI titles that degrade CLIP/T5 portrait quality.
 */
export function buildDiffusionDocumentaryImagePrompt(
  visualPrompt: string,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): string {
  const cleaned = sanitizeDocumentaryVisualPrompt(visualPrompt)
    .replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const subject =
    cleaned ||
    'Medium documentary photograph of historic courtyard with stone walls and morning mist';
  const hasHuman = HUMAN_SUBJECT_RE.test(subject);
  const portraitCue = hasHuman
    ? 'natural facial anatomy, balanced realistic features, natural skin texture, authentic candid expression, natural posture, '
    : '';
  const styleCue =
    effectiveColorMode === 'bw'
      ? 'authentic 35mm black-and-white archival documentary photography, silver-gelatin monochrome contrast, natural daylight, subtle film grain, sharp focus'
      : 'authentic 35mm historical documentary color photography, muted natural film tones, natural daylight, subtle film grain, sharp focus';

  return `${subject}, ${portraitCue}${styleCue}`;
}

export function buildDiffusionFallbackDocumentaryPrompt(
  sceneIndex = 0,
  effectiveColorMode: EffectiveDocumentaryColorMode = 'bw',
): string {
  const styleCue =
    effectiveColorMode === 'bw'
      ? 'authentic 35mm black-and-white archival documentary photography, silver-gelatin monochrome contrast, subtle film grain, sharp focus'
      : 'authentic 35mm historical documentary color photography, muted natural film tones, subtle film grain, sharp focus';
  const variants = [
    `Wide documentary landscape photograph of northern mountain ridges and winding country road under soft morning mist, atmospheric depth, ${styleCue}`,
    `Medium documentary photograph of a quiet historic brick courtyard with timber eaves and soft side window light, period realism, ${styleCue}`,
    `Documentary photograph of an old stone railway bridge spanning a misty river valley at dawn, crisp natural lighting, ${styleCue}`,
    `Still-life documentary photograph of aged linen-bound notebook, brass compass, and paper maps on a dark wooden desk, natural light, ${styleCue}`,
  ];
  return variants[sceneIndex % variants.length];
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

export const DOCUMENTARY_COVER_INTRO_SECONDS = 2;

export interface CoverMotionAllocation {
  coverIntroDur: number;
  shots: DocumentaryMotionShot[];
}

/**
 * Allocates at least `minCoverSeconds` (2s) at the start of the documentary video
 * for the uploaded cover image by trimming the leading Ken Burns shot(s) cleanly
 * so total video length matches the narration without leaving <0.2s sliver clips.
 */
export function allocateCoverIntroToMotionShots(
  motionShots: ReadonlyArray<DocumentaryMotionShot>,
  hasCover: boolean,
  minCoverSeconds: number = DOCUMENTARY_COVER_INTRO_SECONDS,
): CoverMotionAllocation {
  if (!hasCover || motionShots.length === 0) {
    return {
      coverIntroDur: 0,
      shots: motionShots.map((s) => ({ ...s })),
    };
  }

  let coverIntroDur = roundTime(Math.max(2, minCoverSeconds));
  const totalDuration = roundTime(
    motionShots.reduce((sum, s) => sum + Math.max(0.2, s.duration), 0),
  );

  // If the entire audio clip is <= coverIntroDur + 0.2s, hold the cover for at least coverIntroDur
  // (or full clip duration if slightly above coverIntroDur) without producing tiny sliver shots.
  if (totalDuration <= roundTime(coverIntroDur + 0.2)) {
    return {
      coverIntroDur: roundTime(Math.max(coverIntroDur, totalDuration)),
      shots: [],
    };
  }

  const remainingShots: DocumentaryMotionShot[] = [];
  let toDeduct = coverIntroDur;

  for (let i = 0; i < motionShots.length; i += 1) {
    const shot = motionShots[i];
    const dur = roundTime(Math.max(0.2, shot.duration));
    if (toDeduct <= 0.001) {
      remainingShots.push({ ...shot, duration: dur });
      continue;
    }

    if (dur - toDeduct >= 0.2) {
      const nextDur = roundTime(dur - toDeduct);
      const newStart = roundTime(shot.start + toDeduct);
      remainingShots.push({
        ...shot,
        start: newStart,
        end: roundTime(newStart + nextDur),
        duration: nextDur,
      });
      toDeduct = 0;
    } else if (dur > toDeduct) {
      // dur - toDeduct is (0, 0.2): absorb the tiny <0.2s remainder into the cover intro
      // so the cover holds slightly over 2s and the next scene starts cleanly at full length.
      coverIntroDur = roundTime(coverIntroDur + (dur - toDeduct));
      toDeduct = 0;
    } else {
      // Consume this shot completely and deduct the remainder from subsequent shots.
      toDeduct = roundTime(toDeduct - dur);
    }
  }

  return {
    coverIntroDur,
    shots: remainingShots.map((s, idx) => ({
      ...s,
      shotIndex: idx,
      isFirstShot: idx === 0,
    })),
  };
}

/**
 * Renders an opening cover clip (minimum 2.0s = 48 frames at 24fps) matching exact output
 * dimensions and codec settings so platforms that extract Frame 0 as thumbnail
 * (Douyin, WeChat Channels, Xiaohongshu, browsers) display the uploaded cover clearly
 * for at least 2 seconds before transitioning into the documentary scenes.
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
