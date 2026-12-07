import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { buildSegmentProcessedAudioArgs } from './src/lib/ffmpegBuilder.ts';
import {
  buildCoverIntroClipFfmpegArgs,
  buildDocumentaryImagePrompt,
  buildDocumentaryMuxArgs,
  buildFallbackDocumentaryPrompt,
  buildFallbackStoryboardWindow,
  buildSceneClipFfmpegArgs,
  computeTargetSceneCount,
  DOCUMENTARY_COMPLIANCE_RULES_ZH,
  DOCUMENTARY_COVER_INTRO_SECONDS,
  DOCUMENTARY_FPS,
  expandStoryboardToMotionShots,
  finalizeDocumentaryStoryboard,
  parseStoryboardChunkResponse,
  planDocumentaryWindows,
  resolveDocumentaryDimensions,
  resolveEffectiveDocumentaryColorMode,
} from './src/lib/documentaryPlanner.ts';
import type {
  AspectFitMode,
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryJobStatusResponse,
  DocumentarySceneItem,
  ExportAspectRatio,
  ExportResult,
  TranscriptSegment,
  VideoProbeInfo,
} from './src/lib/types.ts';

const execFileAsync = promisify(execFile);

export interface DocumentaryRegisteredMedia {
  path: string;
  originalName: string;
  probe: VideoProbeInfo;
}

export interface DocumentaryExportEntry {
  path: string;
  fileName: string;
  mimeType: string;
}

interface InternalDocumentaryJob {
  jobId: string;
  fileId: string;
  title: string;
  colorMode: DocumentaryColorMode;
  density: DocumentaryDensity;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string;
  progressPct: number;
  completedScenes: number;
  totalScenes: number;
  duration: number;
  storyboard: DocumentarySceneItem[];
  result?: ExportResult & { previewUrl?: string };
  error?: string;
  workDir: string;
  cancelled: boolean;
  createdAt: number;
}

const documentaryJobs = new Map<string, InternalDocumentaryJob>();

function cleanupStaleDocumentaryJobs(): void {
  const now = Date.now();
  for (const [id, job] of documentaryJobs.entries()) {
    if (job.status !== 'running' && now - job.createdAt > 2 * 60 * 60 * 1000) {
      documentaryJobs.delete(id);
    }
  }
}

async function probeDurationSeconds(filePath: string, fallback: number): Promise<number> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      filePath,
    ]);
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const dur = Number(parsed.format?.duration || 0);
    return Number.isFinite(dur) && dur > 0.1 ? Math.round(dur * 1000) / 1000 : fallback;
  } catch {
    return fallback;
  }
}

function getApiStatusCode(err: unknown): number {
  if (err && typeof err === 'object' && 'status' in err) {
    const code = Number((err as { status?: unknown }).status);
    if (Number.isFinite(code) && code >= 400 && code < 600) return code;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/API_KEY_INVALID|INVALID_ARGUMENT/i.test(msg)) return 400;
  if (/PERMISSION_DENIED|BILLING/i.test(msg)) return 403;
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 429;
  return 500;
}

function isFatalAuthError(err: unknown): boolean {
  const status = getApiStatusCode(err);
  return status === 400 || status === 401 || status === 403;
}

async function analyzeWindowStoryboard(
  ai: GoogleGenAI,
  audioSlicePath: string,
  chunkStart: number,
  chunkEnd: number,
  targetScenes: number,
  titleHint: string,
  colorMode: DocumentaryColorMode,
): Promise<DocumentarySceneItem[]> {
  const effectiveColor = resolveEffectiveDocumentaryColorMode(colorMode);
  const audioBytes = fs.readFileSync(audioSlicePath);
  if (audioBytes.length === 0) {
    return buildFallbackStoryboardWindow(
      chunkStart,
      chunkEnd,
      targetScenes,
      titleHint,
      effectiveColor,
    );
  }
  const base64Audio = audioBytes.toString('base64');
  const windowDuration = Math.max(0.5, Math.round((chunkEnd - chunkStart) * 1000) / 1000);

  const colorInstruction =
    effectiveColor === 'bw'
      ? '4. 画面色彩：严格按照用户所选的「黑白纪实」风格，统一采用经典黑白档案纪录片影调（black-and-white monochrome archival photography, classic grayscale silver-gelatin contrast），不要描述彩色色彩。'
      : '4. 画面色彩：严格按照用户所选的「写实彩色」风格，采用克制自然的写实纪录片彩色影调（muted natural documentary color grading），无论何种题材均保持自然写实彩色。';

  const prompt = [
    `你是一位资深写实纪录片导演与视觉分镜师。请仔细聆听这段时长 ${windowDuration.toFixed(1)} 秒的音频内容（选段主题参考：「${titleHint}」）。`,
    `请根据音频中的讲述内容、人物、地点、历史事件、事物与氛围变化，生成约 ${targetScenes} 个写实纪录片视觉分镜，完整覆盖本段音频从 0 秒到 ${windowDuration.toFixed(1)} 秒的时间线。`,
    '要求：',
    '1. start 和 end 为相对于本段音频开头的秒数，首段从 0 开始，最后一段结束于本段末尾，相邻段落无缝衔接。',
    '2. narrationSummary 用简短中文（10~25字）概括该画面对应的语音主题。',
    '3. visualPrompt 必须用详细英文编写写实纪录片摄影画面描述（photorealistic observational/historical documentary photography），包含真实时代场景、地形风貌、人物远景或背影神态、器物细节、自然光影与天气、35mm胶片质感，严禁出现画面文字/字幕/水印描述，避免血腥暴力字眼。',
    colorInstruction,
    DOCUMENTARY_COMPLIANCE_RULES_ZH,
  ].join('\n');

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/mp3',
                data: base64Audio,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scenes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start: { type: Type.NUMBER, description: 'Start seconds relative to audio slice' },
                    end: { type: Type.NUMBER, description: 'End seconds relative to audio slice' },
                    narrationSummary: { type: Type.STRING, description: 'Concise Chinese summary of narration' },
                    visualPrompt: { type: Type.STRING, description: 'Detailed English realistic documentary photo prompt' },
                  },
                  required: ['start', 'end', 'narrationSummary', 'visualPrompt'],
                },
              },
            },
            required: ['scenes'],
          },
        },
      });

      const rawText = (response.text ?? '{"scenes":[]}').trim();
      return parseStoryboardChunkResponse(rawText, chunkStart, chunkEnd, targetScenes, titleHint);
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err) || attempt >= 3) {
        if (isFatalAuthError(err)) throw err;
        break;
      }
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }

  console.warn('Storyboard chunk fallback used after retries:', lastErr);
  return buildFallbackStoryboardWindow(
    chunkStart,
    chunkEnd,
    targetScenes,
    titleHint,
    effectiveColor,
  );
}

async function analyzeTranscriptStoryboard(
  ai: GoogleGenAI,
  transcriptSegments: TranscriptSegment[],
  totalDuration: number,
  targetScenes: number,
  titleHint: string,
  colorMode: DocumentaryColorMode,
): Promise<DocumentarySceneItem[] | null> {
  const effectiveColor = resolveEffectiveDocumentaryColorMode(colorMode);
  const transcriptLines = transcriptSegments
    .map((seg) => `[${seg.start.toFixed(1)}s - ${seg.end.toFixed(1)}s] ${seg.text}`)
    .join('\n')
    .slice(0, 28000);

  const colorInstruction =
    effectiveColor === 'bw'
      ? '4. 画面色彩：严格按照用户所选的「黑白纪实」风格，统一采用经典黑白档案纪录片影调（black-and-white monochrome archival photography, classic grayscale silver-gelatin contrast），不要描述彩色色彩。'
      : '4. 画面色彩：严格按照用户所选的「写实彩色」风格，采用克制自然的写实纪录片彩色影调（muted natural documentary color grading），无论何种题材均保持自然写实彩色。';

  const prompt = [
    `你是一位资深写实纪录片导演与视觉分镜师。以下是时长 ${totalDuration.toFixed(1)} 秒的完整带时间戳口播字幕（选段主题参考：「${titleHint}」）。`,
    `请根据字幕讲述的核心事件、人物、军队、地点与时代氛围，精炼规划 ${targetScenes} 个高质量写实纪录片核心视觉分镜（少图高清策略，覆盖 0 秒至 ${totalDuration.toFixed(1)} 秒）。`,
    '要求：',
    `1. start 和 end 为秒数，首段从 0 开始，最后一段结束于 ${totalDuration.toFixed(1)} 秒，相邻段落无缝衔接。`,
    '2. narrationSummary 用简短中文（10~25字）概括该画面对应的讲述主题。',
    '3. visualPrompt 必须用详细英文编写写实纪录片摄影画面描述（photorealistic observational/historical documentary photography），构图层次丰富，包含真实时代场景、人物与服饰细节、自然光影与天气、35mm胶片质感，严禁出现画面文字/字幕/水印描述，避免血腥暴力字眼。',
    colorInstruction,
    DOCUMENTARY_COMPLIANCE_RULES_ZH,
    '',
    '【带时间戳字幕文本】：',
    transcriptLines,
  ].join('\n');

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scenes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start: { type: Type.NUMBER, description: 'Start seconds' },
                    end: { type: Type.NUMBER, description: 'End seconds' },
                    narrationSummary: { type: Type.STRING, description: 'Concise Chinese summary' },
                    visualPrompt: { type: Type.STRING, description: 'Detailed English realistic documentary photo prompt' },
                  },
                  required: ['start', 'end', 'narrationSummary', 'visualPrompt'],
                },
              },
            },
            required: ['scenes'],
          },
        },
      });
      const rawText = (response.text ?? '{"scenes":[]}').trim();
      const parsed = parseStoryboardChunkResponse(rawText, 0, totalDuration, targetScenes, titleHint);
      if (parsed.length > 0) return parsed;
    } catch (err) {
      if (isFatalAuthError(err)) throw err;
      await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
  return null;
}

async function generateSceneImageFile(
  ai: GoogleGenAI,
  prompt: string,
  fallbackPrompt: string,
  apiAspectRatio: '1:1' | '3:4' | '4:3' | '9:16' | '16:9',
  outBasePathNoExt: string,
): Promise<string | null> {
  const attempts = [prompt, prompt, fallbackPrompt];
  for (let i = 0; i < attempts.length; i += 1) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-image',
        contents: {
          parts: [{ text: attempts[i] }],
        },
        config: {
          imageConfig: {
            aspectRatio: apiAspectRatio,
          },
        },
      });

      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const mime = (part.inlineData.mimeType || 'image/png').toLowerCase();
          const ext = mime.includes('jpeg') || mime.includes('jpg')
            ? '.jpg'
            : mime.includes('webp')
              ? '.webp'
              : '.png';
          const outPath = `${outBasePathNoExt}${ext}`;
          fs.writeFileSync(outPath, Buffer.from(part.inlineData.data, 'base64'));
          return outPath;
        }
      }
    } catch (err) {
      if (isFatalAuthError(err)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 650 * (i + 1)));
    }
  }
  return null;
}

async function runDocumentaryJob(params: {
  job: InternalDocumentaryJob;
  ai: GoogleGenAI;
  media: DocumentaryRegisteredMedia;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  colorMode: DocumentaryColorMode;
  density: DocumentaryDensity;
  coverImagePath?: string;
  coverPreviewUrl?: string;
  transcriptSegments?: TranscriptSegment[];
  exportDir: string;
  exportRegistry: Map<string, DocumentaryExportEntry>;
}): Promise<void> {
  const {
    job,
    ai,
    media,
    regions,
    clipStart,
    clipEnd,
    aspectRatio,
    aspectFit,
    colorMode,
    density,
    coverImagePath,
    coverPreviewUrl,
    transcriptSegments = [],
    exportDir,
    exportRegistry,
  } = params;

  try {
    // Stage 1: Extract exact processed segment audio (original voice + user blur/beep/mute/cut edits)
    job.stage = '正在提取并保留选段原声（保持全部模糊与剪除设置）…';
    job.progressPct = 5;

    const processedAudioPath = path.join(job.workDir, 'processed_audio.m4a');
    const audioPlan = buildSegmentProcessedAudioArgs({
      inputPath: media.path,
      outputAudioPath: processedAudioPath,
      duration: media.probe.duration,
      hasAudio: media.probe.hasAudio,
      regions,
      clipStart,
      clipEnd,
    });

    await execFileAsync('ffmpeg', audioPlan.args, { maxBuffer: 10 * 1024 * 1024 });
    if (job.cancelled) return;

    const actualDuration = await probeDurationSeconds(processedAudioPath, audioPlan.outputDuration);
    job.duration = actualDuration;

    // Stage 2: Reuse existing transcript if available (faster & cheaper), else analyze audio slices
    const targetSceneCount = computeTargetSceneCount(actualDuration, density);
    const hasUsableTranscript =
      transcriptSegments.length >= 2 &&
      transcriptSegments.reduce((sum, s) => sum + s.text.length, 0) >= 30;

    let mergedRaw: DocumentarySceneItem[] | null = null;
    if (hasUsableTranscript) {
      job.stage = `正在复用已识别字幕快速规划纪录片分镜（计划 ${targetSceneCount} 张高清主图）…`;
      job.progressPct = 14;
      mergedRaw = await analyzeTranscriptStoryboard(
        ai,
        transcriptSegments,
        actualDuration,
        targetSceneCount,
        job.title,
        colorMode,
      );
      if (job.cancelled) return;
      job.progressPct = 28;
    }

    if (!mergedRaw || mergedRaw.length === 0) {
      const windows = planDocumentaryWindows(actualDuration, density);
      job.stage = `AI 正在倾听选段语音并规划纪录片分镜（共 ${windows.length} 段音频 · 计划 ${targetSceneCount} 张主图）…`;
      job.progressPct = 12;

      const audioSlicePaths: string[] = [];
      for (let i = 0; i < windows.length; i += 1) {
        if (job.cancelled) return;
        const w = windows[i];
        const slicePath = path.join(job.workDir, `asr_slice_${i}.mp3`);
        const span = Math.max(0.2, w.end - w.start);
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-ss',
            w.start.toFixed(3),
            '-t',
            span.toFixed(3),
            '-i',
            processedAudioPath,
            '-vn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-b:a',
            '32k',
            slicePath,
          ],
          { maxBuffer: 10 * 1024 * 1024 },
        );
        audioSlicePaths.push(slicePath);
      }

      const windowScenes: DocumentarySceneItem[][] = new Array(windows.length);
      let analyzedWindows = 0;
      let nextWindowIdx = 0;
      const analysisWorkers = Math.min(2, windows.length);

      await Promise.all(
        Array.from({ length: analysisWorkers }, async () => {
          while (!job.cancelled) {
            const i = nextWindowIdx;
            nextWindowIdx += 1;
            if (i >= windows.length) break;
            const w = windows[i];
            windowScenes[i] = await analyzeWindowStoryboard(
              ai,
              audioSlicePaths[i],
              w.start,
              w.end,
              w.targetScenes,
              job.title,
              colorMode,
            );
            analyzedWindows += 1;
            job.progressPct = Math.min(28, 12 + Math.round((analyzedWindows / windows.length) * 16));
          }
        }),
      );

      if (job.cancelled) return;
      mergedRaw = windowScenes.flat();
    }

    const storyboard = finalizeDocumentaryStoryboard(mergedRaw, actualDuration, job.title);
    const motionShots = expandStoryboardToMotionShots(storyboard);
    const effectiveColorMode = resolveEffectiveDocumentaryColorMode(colorMode);
    const isMonochrome = effectiveColorMode === 'bw';
    const toneLabel = isMonochrome ? '黑白纪实' : '写实彩色';

    job.storyboard = storyboard;
    job.totalScenes = storyboard.length;
    job.completedScenes = 0;
    job.progressPct = 30;
    job.stage = `分镜规划完成（共 ${storyboard.length} 幕 · ${toneLabel}），正在绘制写实纪录片画面…`;

    // Stage 3: Generate realistic documentary images in parallel (concurrency 3)
    const dims = resolveDocumentaryDimensions(aspectRatio);
    const sceneImagePaths: Array<string | null> = new Array(storyboard.length).fill(null);
    let nextSceneIdx = 0;
    let finishedImageCount = 0;
    const imageWorkers = Math.min(3, storyboard.length);

    await Promise.all(
      Array.from({ length: imageWorkers }, async () => {
        while (!job.cancelled) {
          const idx = nextSceneIdx;
          nextSceneIdx += 1;
          if (idx >= storyboard.length) break;
          const scene = storyboard[idx];
          const primaryPrompt = buildDocumentaryImagePrompt(
            scene.visualPrompt,
            job.title,
            effectiveColorMode,
          );
          const fallbackPrompt = buildFallbackDocumentaryPrompt(
            job.title,
            idx,
            effectiveColorMode,
          );
          const imgPath = await generateSceneImageFile(
            ai,
            primaryPrompt,
            fallbackPrompt,
            dims.apiAspectRatio,
            path.join(job.workDir, `scene_${idx}`),
          );
          sceneImagePaths[idx] = imgPath;
          if (imgPath) {
            job.storyboard[idx] = { ...job.storyboard[idx], imageGenerated: true };
          }
          finishedImageCount += 1;
          job.completedScenes = finishedImageCount;
          job.progressPct = 30 + Math.round((finishedImageCount / storyboard.length) * 42);
          job.stage = `AI 正在绘制${toneLabel}画面（${finishedImageCount} / ${storyboard.length}）…`;
        }
      }),
    );

    if (job.cancelled) return;

    // Fill any single-scene generation miss with nearest successful frame or solid archival slate
    let firstValidImage = sceneImagePaths.find((p): p is string => Boolean(p)) ?? null;
    if (!firstValidImage) {
      const slatePath = path.join(job.workDir, 'fallback_slate.png');
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=0x161B24:s=${dims.width}x${dims.height}:d=1`,
        '-frames:v',
        '1',
        slatePath,
      ]);
      firstValidImage = slatePath;
    }

    const resolvedImages = sceneImagePaths.map((p, idx) => {
      if (p) return p;
      for (let d = 1; d < sceneImagePaths.length; d += 1) {
        if (idx - d >= 0 && sceneImagePaths[idx - d]) return sceneImagePaths[idx - d]!;
        if (idx + d < sceneImagePaths.length && sceneImagePaths[idx + d]) {
          return sceneImagePaths[idx + d]!;
        }
      }
      return firstValidImage!;
    });

    // Stage 4: Render each Ken Burns documentary motion shot (1:1 per unique image) in parallel
    const validCoverPath =
      coverImagePath && fs.existsSync(coverImagePath) ? coverImagePath : undefined;
    const coverIntroDur =
      validCoverPath && motionShots.length > 0 && motionShots[0].duration > 0.5
        ? DOCUMENTARY_COVER_INTRO_SECONDS
        : 0;

    job.stage = validCoverPath
      ? '正在合成封面帧与纪录片运镜并保持原声无损封装 MP4…'
      : '正在合成纪录片运镜并保持原声无损封装 MP4…';
    job.progressPct = 74;

    const clipPaths: string[] = new Array(motionShots.length);
    let nextClipIdx = 0;
    let renderedClips = 0;
    const renderWorkers = Math.min(3, motionShots.length);

    await Promise.all(
      Array.from({ length: renderWorkers }, async () => {
        while (!job.cancelled) {
          const idx = nextClipIdx;
          nextClipIdx += 1;
          if (idx >= motionShots.length) break;
          const shot = motionShots[idx];
          const shotDur =
            idx === 0 && coverIntroDur > 0
              ? Math.max(0.2, shot.duration - coverIntroDur)
              : Math.max(0.2, shot.duration);
          const clipOut = path.join(job.workDir, `clip_${String(idx).padStart(4, '0')}.mp4`);
          const clipArgs = buildSceneClipFfmpegArgs({
            imagePath: resolvedImages[shot.sceneIndex],
            outputClipPath: clipOut,
            duration: shotDur,
            width: dims.width,
            height: dims.height,
            fps: DOCUMENTARY_FPS,
            motion: shot.motion,
            isFirstScene: shot.isFirstShot,
            monochrome: isMonochrome,
          });
          await execFileAsync('ffmpeg', clipArgs, { maxBuffer: 10 * 1024 * 1024 });
          clipPaths[idx] = clipOut;
          renderedClips += 1;
          job.progressPct = 74 + Math.round((renderedClips / motionShots.length) * 20);
          job.stage = `正在渲染写实纪录片镜头（${renderedClips} / ${motionShots.length}）…`;
        }
      }),
    );

    if (job.cancelled) return;

    const finalClipPaths = [...clipPaths];
    if (validCoverPath && coverIntroDur > 0) {
      const coverClipOut = path.join(job.workDir, 'clip_cover_intro.mp4');
      const coverClipArgs = buildCoverIntroClipFfmpegArgs({
        coverImagePath: validCoverPath,
        outputClipPath: coverClipOut,
        width: dims.width,
        height: dims.height,
        fps: DOCUMENTARY_FPS,
        aspectFit,
        duration: coverIntroDur,
      });
      await execFileAsync('ffmpeg', coverClipArgs, { maxBuffer: 10 * 1024 * 1024 });
      finalClipPaths.unshift(coverClipOut);
    }

    job.stage = validCoverPath
      ? '正在无损封装原声、自定义封面与纪录片画面…'
      : '正在无损封装原声与纪录片画面…';
    job.progressPct = 95;

    const concatListPath = path.join(job.workDir, 'concat.txt');
    const concatContent = finalClipPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(concatListPath, concatContent, 'utf8');

    const exportId = crypto.randomUUID();
    const baseName = path.basename(media.originalName, path.extname(media.originalName));
    const cleanTitle = job.title.replace(/[\\/:*?"<>|]/g, '_').trim() || '纪录片选段';
    const outFileName = `${baseName}_${cleanTitle}_AI纪录片.mp4`;
    const outPath = path.join(exportDir, `${exportId}.mp4`);

    const muxArgs = buildDocumentaryMuxArgs({
      concatListPath,
      audioPath: processedAudioPath,
      outputPath: outPath,
      coverImagePath: validCoverPath,
    });
    await execFileAsync('ffmpeg', muxArgs, { maxBuffer: 10 * 1024 * 1024 });
    if (job.cancelled) {
      fs.rmSync(outPath, { force: true });
      return;
    }

    const stats = fs.statSync(outPath);
    exportRegistry.set(exportId, {
      path: outPath,
      fileName: outFileName,
      mimeType: 'video/mp4',
    });

    const coverNote = validCoverPath ? ' · 已嵌入自定义视频封面' : '';
    const summary = `已基于原声内容自动生成 ${storyboard.length} 幕${toneLabel}纪录片画面（${dims.label}${coverNote} · 音频原样保留）`;

    job.status = 'completed';
    job.stage = '写实纪录片视频生成完成';
    job.progressPct = 100;
    job.result = {
      downloadUrl: `/api/media/download/${exportId}`,
      previewUrl: `/api/media/export-preview/${exportId}`,
      coverPreviewUrl: validCoverPath ? coverPreviewUrl : undefined,
      fileName: outFileName,
      fileSize: stats.size,
      duration: actualDuration,
      isLosslessVideoCopy: false,
      summary,
      mimeType: 'video/mp4',
      isAudioOnly: false,
      storyboard: job.storyboard,
    };
  } catch (err) {
    if (job.cancelled) return;
    const message = err instanceof Error ? err.message : '生成 AI 纪录片视频失败';
    job.status = 'failed';
    job.error = message;
    job.stage = '生成失败';
  } finally {
    fs.rmSync(job.workDir, { recursive: true, force: true });
  }
}

export function startDocumentaryJob(params: {
  ai: GoogleGenAI;
  media: DocumentaryRegisteredMedia;
  fileId: string;
  title?: string;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  aspectRatio?: ExportAspectRatio;
  aspectFit?: AspectFitMode;
  colorMode?: DocumentaryColorMode;
  density?: DocumentaryDensity;
  coverImagePath?: string;
  coverPreviewUrl?: string;
  transcriptSegments?: TranscriptSegment[];
  uploadDir: string;
  exportDir: string;
  exportRegistry: Map<string, DocumentaryExportEntry>;
}): { jobId: string } {
  cleanupStaleDocumentaryJobs();
  const jobId = crypto.randomUUID();
  const workDir = path.join(params.uploadDir, `docjob_${jobId}`);
  fs.mkdirSync(workDir, { recursive: true });

  const cleanTitle = (params.title || '纪录片选段').trim() || '纪录片选段';
  const resolvedColorMode: DocumentaryColorMode =
    params.colorMode === 'color' ? 'color' : 'bw';
  const resolvedDensity: DocumentaryDensity =
    params.density === 'balanced' || params.density === 'detailed' ? params.density : 'economy';
  const estDuration =
    params.clipStart !== undefined && params.clipEnd !== undefined
      ? Math.max(0.1, params.clipEnd - params.clipStart)
      : params.media.probe.duration;

  const job: InternalDocumentaryJob = {
    jobId,
    fileId: params.fileId,
    title: cleanTitle,
    colorMode: resolvedColorMode,
    density: resolvedDensity,
    status: 'running',
    stage: '正在初始化纪录片生成任务…',
    progressPct: 2,
    completedScenes: 0,
    totalScenes: 0,
    duration: estDuration,
    storyboard: [],
    workDir,
    cancelled: false,
    createdAt: Date.now(),
  };

  documentaryJobs.set(jobId, job);

  void runDocumentaryJob({
    job,
    ai: params.ai,
    media: params.media,
    regions: params.regions,
    clipStart: params.clipStart,
    clipEnd: params.clipEnd,
    aspectRatio: params.aspectRatio || '9:16',
    aspectFit: params.aspectFit || 'contain',
    colorMode: resolvedColorMode,
    density: resolvedDensity,
    coverImagePath: params.coverImagePath,
    coverPreviewUrl: params.coverPreviewUrl,
    transcriptSegments: params.transcriptSegments,
    exportDir: params.exportDir,
    exportRegistry: params.exportRegistry,
  });

  return { jobId };
}

export function getDocumentaryJobStatus(jobId: string): DocumentaryJobStatusResponse | null {
  const job = documentaryJobs.get(jobId);
  if (!job) return null;
  return {
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    progressPct: job.progressPct,
    completedScenes: job.completedScenes,
    totalScenes: job.totalScenes,
    duration: job.duration,
    title: job.title,
    colorMode: job.colorMode,
    density: job.density,
    storyboard: job.storyboard,
    result: job.result,
    error: job.error,
  };
}

export function cancelDocumentaryJob(jobId: string): boolean {
  const job = documentaryJobs.get(jobId);
  if (!job) return false;
  if (job.status === 'running') {
    job.cancelled = true;
    job.status = 'cancelled';
    job.stage = '已取消生成';
    fs.rmSync(job.workDir, { recursive: true, force: true });
  }
  return true;
}
