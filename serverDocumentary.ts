import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { buildSegmentProcessedAudioArgs } from './src/lib/ffmpegBuilder.ts';
import { FFMPEG_PATH, FFPROBE_PATH } from './serverMediaBinaries.ts';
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
  DOCUMENTARY_FPS,
  expandStoryboardToMotionShots,
  finalizeDocumentaryStoryboard,
  parseStoryboardChunkResponse,
  planDocumentaryWindows,
  resolveDocumentaryDimensions,
  resolveEffectiveDocumentaryColorMode,
  summarizeHybridRouting,
} from './src/lib/documentaryPlanner.ts';
import {
  buildFalImagePayload,
  buildLocalOpenAiImagePayload,
  buildLocalWebUiImagePayload,
  buildSiliconFlowImagePayload,
  extractExternalImageFromPayload,
  formatUpstreamProviderError,
  getDocumentaryProviderMeta,
  isAllowedLocalResultImageUrl,
  isSafeExternalImageUrl,
  normalizeApiSecretValue,
  normalizeDocumentaryImageProvider,
  normalizeSiliconFlowBaseUrl,
  resolveLocalImageEndpoints,
} from './src/lib/imageProviders.ts';
import {
  extractNarrationTextFromTranscript,
  getDocumentaryVoiceMeta,
  isAiVoiceMode,
  normalizeDocumentaryVoiceMode,
  resolveClipPreviewWindow,
  splitNarrationIntoTtsChunks,
  trimNarrationForPreview,
} from './src/lib/voiceover.ts';
import {
  buildSegmentIntroPrompt,
  parseSegmentIntroResponse,
} from './src/lib/videoIntro.ts';
import {
  buildTranscriptSegmentsFromChunks,
  computeRateLimitBackoffMs,
  detectGeminiRateLimit,
  DOCUMENTARY_ANALYSIS_CONCURRENCY,
  DOCUMENTARY_AUDIO_SLICE_CONCURRENCY,
  DOCUMENTARY_TRANSCRIBE_CONCURRENCY,
  DOCUMENTARY_TTS_CONCURRENCY,
  GEMINI_IMAGE_TIMEOUT_MS,
  GEMINI_STORYBOARD_TIMEOUT_MS,
  GEMINI_TRANSCRIBE_TIMEOUT_MS,
  GEMINI_TTS_TIMEOUT_MS,
  resolveImageWorkerConcurrency,
  runWithConcurrency,
  withTimeoutSignal,
  type TranscribedAudioChunk,
} from './src/lib/documentaryRuntime.ts';
import type {
  AspectFitMode,
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentaryJobStatusResponse,
  DocumentarySceneItem,
  DocumentaryVoiceMode,
  ExportAspectRatio,
  ExportResult,
  SegmentVideoIntro,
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
  imageProvider: DocumentaryImageProvider;
  voiceMode: DocumentaryVoiceMode;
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
    const { stdout } = await execFileAsync(FFPROBE_PATH, [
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
  imageProvider: DocumentaryImageProvider = 'gemini',
  hooks?: {
    isCancelled?: () => boolean;
    onRateLimitWait?: (waitSeconds: number) => void;
  },
): Promise<DocumentarySceneItem[]> {
  const isCancelled = hooks?.isCancelled ?? (() => false);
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
    '3. visualPrompt 必须用简洁凝练的英文（35～65词）编写写实纪录片摄影画面描述（photorealistic observational/historical documentary photography）：人物镜头优先采用中景/中近景环境人像或1～3名主角在真实场景中的互动与动作（避免无人的空洞远景），交代清楚人物神态、时代服饰、自然东亚面容特征、自然光影与35mm胶片质感；避免密密麻麻远景小人脸，严禁出现画面文字/字幕/水印描述，避免血腥暴力字眼。',
    colorInstruction,
    buildDocumentaryStoryboardPacingInstruction(imageProvider),
    DOCUMENTARY_COMPLIANCE_RULES_ZH,
  ].join('\n');

  let lastErr: unknown;
  let rateLimitWaits = 0;
  const maxRateLimitWaits = 3;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (isCancelled()) {
      return buildFallbackStoryboardWindow(
        chunkStart,
        chunkEnd,
        targetScenes,
        titleHint,
        effectiveColor,
      );
    }
    try {
      const response = await withTimeoutSignal(
        GEMINI_STORYBOARD_TIMEOUT_MS,
        (abortSignal) =>
          ai.models.generateContent({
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
              abortSignal,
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
                        hasHuman: {
                          type: Type.BOOLEAN,
                          description:
                            'true if the visualPrompt contains any human figure, face, hand, soldier, crowd, or silhouette; false for pure scenery, architecture, or objects',
                        },
                      },
                      required: ['start', 'end', 'narrationSummary', 'visualPrompt', 'hasHuman'],
                    },
                  },
                },
                required: ['scenes'],
              },
            },
          }),
        '分镜规划',
      );

      const rawText = (response.text ?? '{"scenes":[]}').trim();
      return parseStoryboardChunkResponse(rawText, chunkStart, chunkEnd, targetScenes, titleHint);
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err)) throw err;
      const rateLimit = detectGeminiRateLimit(err);
      if (rateLimit.isRateLimit && rateLimitWaits < maxRateLimitWaits) {
        rateLimitWaits += 1;
        const waitMs = computeRateLimitBackoffMs(rateLimitWaits, rateLimit.retryAfterMs);
        hooks?.onRateLimitWait?.(Math.ceil(waitMs / 1000));
        await sleepWithCancel(waitMs, isCancelled);
        attempt -= 1;
        continue;
      }
      if (attempt >= 3) {
        break;
      }
      await sleepWithCancel(700 * attempt, isCancelled);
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
  imageProvider: DocumentaryImageProvider = 'gemini',
  hooks?: {
    isCancelled?: () => boolean;
    onRateLimitWait?: (waitSeconds: number) => void;
  },
): Promise<DocumentarySceneItem[] | null> {
  const isCancelled = hooks?.isCancelled ?? (() => false);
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
    '3. visualPrompt 必须用简洁凝练的英文（35～65词）编写写实纪录片摄影画面描述（photorealistic observational/historical documentary photography）：人物镜头优先采用中景/中近景环境人像或1～3名主角在真实场景中的互动与动作（避免无人的空洞远景），交代清楚人物神态、时代服饰、自然东亚面容特征、自然光影与35mm胶片质感；避免密密麻麻远景小人脸，严禁出现画面文字/字幕/水印描述，避免血腥暴力字眼。',
    colorInstruction,
    buildDocumentaryStoryboardPacingInstruction(imageProvider),
    DOCUMENTARY_COMPLIANCE_RULES_ZH,
    '',
    '【带时间戳字幕文本】：',
    transcriptLines,
  ].join('\n');

  let rateLimitWaits = 0;
  const maxRateLimitWaits = 3;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (isCancelled()) return null;
    try {
      const response = await withTimeoutSignal(
        GEMINI_STORYBOARD_TIMEOUT_MS,
        (abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: prompt,
            config: {
              abortSignal,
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
                        hasHuman: {
                          type: Type.BOOLEAN,
                          description:
                            'true if the visualPrompt contains any human figure, face, hand, soldier, crowd, or silhouette; false for pure scenery, architecture, or objects',
                        },
                      },
                      required: ['start', 'end', 'narrationSummary', 'visualPrompt', 'hasHuman'],
                    },
                  },
                },
                required: ['scenes'],
              },
            },
          }),
        '字幕分镜规划',
      );
      const rawText = (response.text ?? '{"scenes":[]}').trim();
      const parsed = parseStoryboardChunkResponse(rawText, 0, totalDuration, targetScenes, titleHint);
      if (parsed.length > 0) return parsed;
    } catch (err) {
      if (isFatalAuthError(err)) throw err;
      const rateLimit = detectGeminiRateLimit(err);
      if (rateLimit.isRateLimit && rateLimitWaits < maxRateLimitWaits) {
        rateLimitWaits += 1;
        const waitMs = computeRateLimitBackoffMs(rateLimitWaits, rateLimit.retryAfterMs);
        hooks?.onRateLimitWait?.(Math.ceil(waitMs / 1000));
        await sleepWithCancel(waitMs, isCancelled);
        attempt -= 1;
        continue;
      }
      await sleepWithCancel(600 * attempt, isCancelled);
    }
  }
  return null;
}

const MAX_EXTERNAL_IMAGE_BYTES = 25 * 1024 * 1024;

export interface ExternalImageProviderSecrets {
  siliconFlowApiKey?: string;
  siliconFlowBaseUrl?: string;
  falKey?: string;
  localImageApiUrl?: string;
  localImageModel?: string;
  localImageApiKey?: string;
}

class FatalProviderError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

class RateLimitProviderError extends Error {
  retryAfterMs?: number;
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs > 0 && secs <= 120) {
    return Math.round(secs * 1000);
  }
  return undefined;
}

async function sleepWithCancel(ms: number, isCancelled: () => boolean): Promise<void> {
  const step = 400;
  let elapsed = 0;
  while (elapsed < ms && !isCancelled()) {
    const wait = Math.min(step, ms - elapsed);
    await new Promise((r) => setTimeout(r, wait));
    elapsed += wait;
  }
}

function extensionFromMime(mime?: string): string {
  const lower = (mime || 'image/png').toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  return '.png';
}

async function downloadVerifiedExternalImage(
  imageUrl: string,
  outBasePathNoExt: string,
  hintMime?: string,
): Promise<string> {
  if (!isSafeExternalImageUrl(imageUrl)) {
    throw new Error('上游生图服务返回了不安全的图片地址');
  }
  const imgRes = await fetch(imageUrl, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
  });
  if (imgRes.status >= 300 && imgRes.status < 400) {
    const loc = imgRes.headers.get('location') || '';
    if (!loc || !isSafeExternalImageUrl(loc)) {
      throw new Error('上游图片重定向地址未通过安全校验');
    }
    const redirected = await fetch(loc, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!redirected.ok) {
      throw new Error(`下载生成图片失败（HTTP ${redirected.status}）`);
    }
    return persistVerifiedImageResponse(redirected, outBasePathNoExt, hintMime);
  }
  if (!imgRes.ok) {
    throw new Error(`下载生成图片失败（HTTP ${imgRes.status}）`);
  }
  return persistVerifiedImageResponse(imgRes, outBasePathNoExt, hintMime);
}

async function persistVerifiedImageResponse(
  res: Response,
  outBasePathNoExt: string,
  hintMime?: string,
): Promise<string> {
  const contentType = (res.headers.get('content-type') || hintMime || '').toLowerCase();
  if (contentType && !contentType.startsWith('image/') && !contentType.includes('octet-stream')) {
    throw new Error(`上游返回了非图片内容（${contentType}）`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_EXTERNAL_IMAGE_BYTES) {
    throw new Error('上游生成的图片体积异常');
  }
  const ext = extensionFromMime(contentType || hintMime);
  const outPath = `${outBasePathNoExt}${ext}`;
  fs.writeFileSync(outPath, buf);
  return outPath;
}

async function generateOpenSourceCloudImage(params: {
  provider: DocumentaryImageProvider;
  prompt: string;
  aspectRatio: ExportAspectRatio;
  outBasePathNoExt: string;
  secrets: ExternalImageProviderSecrets;
}): Promise<string | null> {
  const meta = getDocumentaryProviderMeta(params.provider);

  if (meta.vendor === 'siliconflow') {
    const apiKey = normalizeApiSecretValue(params.secrets.siliconFlowApiKey);
    if (!apiKey) {
      throw new FatalProviderError(
        '未配置 SILICONFLOW_API_KEY，请在 Settings > Secrets 添加硅基流动 API Key 后重试。',
        401,
      );
    }
    const baseUrl = normalizeSiliconFlowBaseUrl(params.secrets.siliconFlowBaseUrl);
    const payload = buildSiliconFlowImagePayload({
      modelId: meta.modelId,
      prompt: params.prompt,
      aspectRatio: params.aspectRatio,
    });
    const res = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45000),
    });

    if (res.status === 401 || res.status === 402 || res.status === 403) {
      const errBody = await res.text().catch(() => '');
      throw new FatalProviderError(
        formatUpstreamProviderError('siliconflow', res.status, errBody),
        res.status,
      );
    }
    if (res.status === 429) {
      const errBody = await res.text().catch(() => '');
      throw new RateLimitProviderError(
        formatUpstreamProviderError('siliconflow', res.status, errBody),
        parseRetryAfterMs(res.headers.get('retry-after')),
      );
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(formatUpstreamProviderError('siliconflow', res.status, errBody));
    }

    const json = (await res.json()) as unknown;
    const extracted = extractExternalImageFromPayload(json);
    if (!extracted) return null;
    if (extracted.base64) {
      const ext = extensionFromMime(extracted.mimeType);
      const outPath = `${params.outBasePathNoExt}${ext}`;
      fs.writeFileSync(outPath, Buffer.from(extracted.base64, 'base64'));
      return outPath;
    }
    if (extracted.url) {
      return downloadVerifiedExternalImage(extracted.url, params.outBasePathNoExt, extracted.mimeType);
    }
    return null;
  }

  if (meta.vendor === 'fal') {
    const falKey = normalizeApiSecretValue(params.secrets.falKey);
    if (!falKey) {
      throw new FatalProviderError(
        '未配置 FAL_KEY，请在 Settings > Secrets 添加 fal.ai API Key 后重试。',
        401,
      );
    }
    const payload = buildFalImagePayload({
      modelId: meta.modelId,
      prompt: params.prompt,
      aspectRatio: params.aspectRatio,
    });
    const res = await fetch(`https://fal.run/${meta.modelId}`, {
      method: 'POST',
      headers: {
        Authorization: `Key ${falKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60000),
    });

    if (res.status === 401 || res.status === 402 || res.status === 403) {
      const errBody = await res.text().catch(() => '');
      throw new FatalProviderError(
        formatUpstreamProviderError('fal', res.status, errBody),
        res.status,
      );
    }
    if (res.status === 429) {
      const errBody = await res.text().catch(() => '');
      throw new RateLimitProviderError(
        formatUpstreamProviderError('fal', res.status, errBody),
        parseRetryAfterMs(res.headers.get('retry-after')),
      );
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(formatUpstreamProviderError('fal', res.status, errBody));
    }

    const json = (await res.json()) as unknown;
    const extracted = extractExternalImageFromPayload(json);
    if (!extracted) return null;
    if (extracted.base64) {
      const ext = extensionFromMime(extracted.mimeType);
      const outPath = `${params.outBasePathNoExt}${ext}`;
      fs.writeFileSync(outPath, Buffer.from(extracted.base64, 'base64'));
      return outPath;
    }
    if (extracted.url) {
      return downloadVerifiedExternalImage(extracted.url, params.outBasePathNoExt, extracted.mimeType);
    }
    return null;
  }

  if (meta.vendor === 'local') {
    const endpoints = resolveLocalImageEndpoints(params.secrets.localImageApiUrl);
    if (!endpoints) {
      throw new FatalProviderError(
        '未配置有效的 LOCAL_IMAGE_API_URL。请在 Settings > Secrets（云端穿透测试填 https://xxx.trycloudflare.com，本地部署填 http://127.0.0.1:1234）中配置后再重试。',
        400,
      );
    }

    const localKey = normalizeApiSecretValue(params.secrets.localImageApiKey);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'VoiceBlurStudio/1.0',
      ...(localKey ? { Authorization: `Bearer ${localKey}` } : {}),
    };

    const describeNetworkErr = (err: unknown): string => {
      const msg = err instanceof Error ? err.message : String(err || '连接失败');
      const isLoopback = /127\.0\.0\.1|localhost/i.test(endpoints.rootUrl);
      if (isLoopback) {
        return `无法连接本地服务 ${endpoints.rootUrl}（${msg}）。若当前在云端网页版预览，云端服务器无法直接访问你电脑的 127.0.0.1，需先运行 cloudflared tunnel --url http://127.0.0.1:1234 并把生成的公网 https 地址填入 Settings > Secrets 的 LOCAL_IMAGE_API_URL；若已在本地运行，请确认已双击 start_server.bat。`;
      }
      return `无法连接本地穿透生图服务 ${endpoints.rootUrl}（${msg}），请确认电脑上 F:\\LLM\\stable-diffusion\\start_server.bat 与内网穿透均在运行中。`;
    };

    // Prefer WebUI /sdapi/v1/txt2img first so flux1-schnell receives explicit steps=4 and cfg_scale=1
    // (avoiding server-side CFG=7 defaults that distort faces), then fallback to OpenAI /v1/images/generations.
    const webUiPayload = buildLocalWebUiImagePayload({
      prompt: params.prompt,
      aspectRatio: params.aspectRatio,
    });

    let res: Response;
    try {
      res = await fetch(endpoints.webuiTxt2ImgUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(webUiPayload),
        signal: AbortSignal.timeout(180000),
      });
    } catch (err) {
      throw new FatalProviderError(describeNetworkErr(err), 502);
    }

    if (res.status === 404 || res.status === 405 || res.status === 501) {
      const openAiPayload = buildLocalOpenAiImagePayload({
        modelId: params.secrets.localImageModel || meta.modelId,
        prompt: params.prompt,
        aspectRatio: params.aspectRatio,
      });
      try {
        res = await fetch(endpoints.openaiImagesUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(openAiPayload),
          signal: AbortSignal.timeout(180000),
        });
      } catch (err) {
        throw new FatalProviderError(describeNetworkErr(err), 502);
      }
    }

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      const errBody = await res.text().catch(() => '');
      throw new FatalProviderError(
        formatUpstreamProviderError('local', res.status, errBody),
        res.status,
      );
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(formatUpstreamProviderError('local', res.status, errBody));
    }

    const json = (await res.json()) as unknown;
    const extracted = extractExternalImageFromPayload(json);
    if (!extracted) return null;
    if (extracted.base64) {
      const ext = extensionFromMime(extracted.mimeType);
      const outPath = `${params.outBasePathNoExt}${ext}`;
      fs.writeFileSync(outPath, Buffer.from(extracted.base64, 'base64'));
      return outPath;
    }
    if (extracted.url) {
      const resolvedUrl = new URL(extracted.url, `${endpoints.rootUrl}/`).toString();
      if (!isAllowedLocalResultImageUrl(resolvedUrl, endpoints.rootUrl)) {
        throw new Error('本地生图服务返回了不安全的图片地址');
      }
      const imgRes = await fetch(resolvedUrl, {
        method: 'GET',
        headers: localKey ? { Authorization: `Bearer ${localKey}` } : undefined,
        signal: AbortSignal.timeout(45000),
      });
      if (!imgRes.ok) {
        throw new Error(`下载本地生图结果失败（HTTP ${imgRes.status}）`);
      }
      return persistVerifiedImageResponse(imgRes, params.outBasePathNoExt, extracted.mimeType);
    }
    return null;
  }

  return null;
}

export async function probeLocalImageServer(
  secrets: ExternalImageProviderSecrets,
): Promise<{ ok: boolean; rootUrl?: string; message: string }> {
  const endpoints = resolveLocalImageEndpoints(secrets.localImageApiUrl);
  if (!endpoints) {
    return {
      ok: false,
      message:
        '未配置有效的 LOCAL_IMAGE_API_URL。云端测试请填入穿透地址（如 https://xxx.trycloudflare.com），本地运行填 http://127.0.0.1:1234。',
    };
  }

  const localKey = normalizeApiSecretValue(secrets.localImageApiKey);
  const headers: Record<string, string> = {
    'User-Agent': 'VoiceBlurStudio/1.0',
    ...(localKey ? { Authorization: `Bearer ${localKey}` } : {}),
  };

  const candidates = [
    endpoints.modelsProbeUrl,
    `${endpoints.rootUrl}/sdapi/v1/sd-models`,
    `${endpoints.rootUrl}/`,
  ];

  let lastStatus = 0;
  let lastNetworkError = '';

  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      });
      lastStatus = res.status;
      if (res.ok) {
        return {
          ok: true,
          rootUrl: endpoints.rootUrl,
          message: `已成功连通本地生图服务（${endpoints.rootUrl}），可以开始出图`,
        };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          rootUrl: endpoints.rootUrl,
          message: `服务已响应但鉴权被拒（HTTP ${res.status}），请检查 LOCAL_IMAGE_API_KEY`,
        };
      }
    } catch (err) {
      lastNetworkError = err instanceof Error ? err.message : String(err || '连接失败');
    }
  }

  const isLoopback = /127\.0\.0\.1|localhost/i.test(endpoints.rootUrl);
  if (lastNetworkError) {
    return {
      ok: false,
      rootUrl: endpoints.rootUrl,
      message: isLoopback
        ? `云端服务器无法直连本机 ${endpoints.rootUrl}（${lastNetworkError}）。请先在本机运行 cloudflared tunnel --url http://127.0.0.1:1234 并把生成的 https 公网地址填到 Secrets 的 LOCAL_IMAGE_API_URL。`
        : `无法连接 ${endpoints.rootUrl}（${lastNetworkError}），请确认本机 start_server.bat 和内网穿透均处于开启状态。`,
    };
  }

  return {
    ok: false,
    rootUrl: endpoints.rootUrl,
    message: `穿透地址 ${endpoints.rootUrl} 返回 HTTP ${lastStatus}，请确认电脑上的 start_server.bat 已启动。`,
  };
}

async function generateSceneImageFile(
  ai: GoogleGenAI,
  prompt: string,
  fallbackPrompt: string,
  apiAspectRatio: '1:1' | '3:4' | '4:3' | '9:16' | '16:9',
  aspectRatio: ExportAspectRatio,
  outBasePathNoExt: string,
  imageProvider: DocumentaryImageProvider,
  providerSecrets: ExternalImageProviderSecrets,
  hooks?: {
    retryPrompt?: string;
    isCancelled?: () => boolean;
    onRateLimitWait?: (waitSeconds: number) => void;
  },
): Promise<{ imagePath: string | null; lastError?: string }> {
  const isCancelled = hooks?.isCancelled ?? (() => false);
  const retryPrompt = hooks?.retryPrompt?.trim() || prompt;
  const attempts = [prompt, retryPrompt, fallbackPrompt];
  let lastError: string | undefined;
  let rateLimitWaits = 0;
  const maxRateLimitWaits = 4;

  for (let i = 0; i < attempts.length; i += 1) {
    if (isCancelled()) return { imagePath: null, lastError };
    try {
      if (imageProvider !== 'gemini') {
        const externalPath = await generateOpenSourceCloudImage({
          provider: imageProvider,
          prompt: attempts[i],
          aspectRatio,
          outBasePathNoExt,
          secrets: providerSecrets,
        });
        if (externalPath) return { imagePath: externalPath };
        lastError = '上游生图服务未返回有效图片数据';
        continue;
      }

      const response = await withTimeoutSignal(
        GEMINI_IMAGE_TIMEOUT_MS,
        (abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-3.1-flash-lite-image',
            contents: {
              parts: [{ text: attempts[i] }],
            },
            config: {
              abortSignal,
              imageConfig: {
                aspectRatio: apiAspectRatio,
              },
            },
          }),
        'Gemini 生图',
      );

      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const ext = extensionFromMime(part.inlineData.mimeType);
          const outPath = `${outBasePathNoExt}${ext}`;
          fs.writeFileSync(outPath, Buffer.from(part.inlineData.data, 'base64'));
          return { imagePath: outPath };
        }
      }
      lastError = 'Gemini 生图未返回图片内容';
    } catch (err) {
      if (err instanceof FatalProviderError || isFatalAuthError(err)) {
        throw err;
      }
      lastError = err instanceof Error ? err.message : String(err || '生图请求失败');
      const geminiRateLimit =
        err instanceof RateLimitProviderError
          ? { isRateLimit: true, retryAfterMs: err.retryAfterMs }
          : detectGeminiRateLimit(err);
      if (geminiRateLimit.isRateLimit && rateLimitWaits < maxRateLimitWaits) {
        rateLimitWaits += 1;
        const waitMs =
          err instanceof RateLimitProviderError
            ? (err.retryAfterMs ?? [12000, 20000, 32000, 45000][rateLimitWaits - 1] ?? 30000)
            : computeRateLimitBackoffMs(rateLimitWaits, geminiRateLimit.retryAfterMs);
        hooks?.onRateLimitWait?.(Math.ceil(waitMs / 1000));
        await sleepWithCancel(waitMs, isCancelled);
        i -= 1; // retry the same prompt after rate-limit cooldown
        continue;
      }
      await sleepWithCancel(800 * (i + 1), isCancelled);
    }
  }
  return { imagePath: null, lastError };
}

const voicePreviewCache = new Map<DocumentaryVoiceMode, Buffer>();

async function synthesizeTtsWavBuffer(
  ttsAi: GoogleGenAI,
  text: string,
  voiceMode: DocumentaryVoiceMode,
  hooks?: {
    isCancelled?: () => boolean;
    onRateLimitWait?: (waitSeconds: number) => void;
  },
): Promise<Buffer> {
  const isCancelled = hooks?.isCancelled ?? (() => false);
  const voiceMeta = getDocumentaryVoiceMeta(voiceMode);
  if (!voiceMeta.isAi || !voiceMeta.prebuiltVoiceName) {
    throw new Error('所选声音模式不是 AI 配音模式');
  }
  const cleanText = text.trim();
  if (!cleanText) {
    throw new Error('配音文本为空');
  }

  let lastErr: unknown;
  let rateLimitWaits = 0;
  const maxRateLimitWaits = 3;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (isCancelled()) {
      throw new Error('任务已取消');
    }
    try {
      const response = await withTimeoutSignal(
        GEMINI_TTS_TIMEOUT_MS,
        (abortSignal) =>
          ttsAi.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: {
                      style: voiceMeta.stylePrompt,
                    },
                  },
                ],
              },
            ],
            config: {
              abortSignal,
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceMeta.prebuiltVoiceName },
                },
              },
            },
          }),
        'AI 配音合成',
      );

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) {
        const wavBuf = Buffer.from(base64Audio, 'base64');
        if (wavBuf.length > 44) return wavBuf;
      }
      lastErr = new Error('AI 语音服务未返回有效音频数据');
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err)) {
        throw err;
      }
      const rateLimit = detectGeminiRateLimit(err);
      if (rateLimit.isRateLimit && rateLimitWaits < maxRateLimitWaits) {
        rateLimitWaits += 1;
        const waitMs = computeRateLimitBackoffMs(rateLimitWaits, rateLimit.retryAfterMs);
        hooks?.onRateLimitWait?.(Math.ceil(waitMs / 1000));
        await sleepWithCancel(waitMs, isCancelled);
        attempt -= 1;
        continue;
      }
      if (attempt >= 3) {
        throw err;
      }
      await sleepWithCancel(900 * attempt, isCancelled);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('AI 配音合成失败');
}

export async function synthesizeDocumentaryVoiceSample(
  ttsAi: GoogleGenAI,
  voiceMode: DocumentaryVoiceMode,
): Promise<Buffer> {
  const normalized = normalizeDocumentaryVoiceMode(voiceMode);
  const meta = getDocumentaryVoiceMeta(normalized);
  if (!meta.isAi || !meta.previewSampleText) {
    throw new Error('当前音色无需 AI 试听');
  }
  const cached = voicePreviewCache.get(normalized);
  if (cached) return cached;

  const wavBuf = await synthesizeTtsWavBuffer(ttsAi, meta.previewSampleText, normalized);
  voicePreviewCache.set(normalized, wavBuf);
  return wavBuf;
}

async function transcribeAudioForVoiceover(params: {
  ai: GoogleGenAI;
  processedAudioPath: string;
  duration: number;
  workDir: string;
  isCancelled: () => boolean;
  onProgress?: (completed: number, total: number) => void;
  onRateLimitWait?: (waitSeconds: number) => void;
}): Promise<{ narrationText: string; segments: TranscriptSegment[] }> {
  const {
    ai,
    processedAudioPath,
    duration,
    workDir,
    isCancelled,
    onProgress,
    onRateLimitWait,
  } = params;
  const chunkSec = 180;
  const totalChunks = Math.max(1, Math.ceil(duration / chunkSec));
  const chunkSpecs = Array.from({ length: totalChunks }, (_, i) => {
    const start = i * chunkSec;
    const span = Math.min(chunkSec, Math.max(0.2, duration - start));
    return {
      index: i,
      start,
      end: Math.min(duration, start + span),
      span,
      slicePath: path.join(workDir, `tts_src_${i}.mp3`),
    };
  });

  // Slice audio chunks concurrently before calling Gemini transcription
  await runWithConcurrency(
    chunkSpecs,
    DOCUMENTARY_AUDIO_SLICE_CONCURRENCY,
    async (spec) => {
      await execFileAsync(
        FFMPEG_PATH,
        [
          '-y',
          '-ss',
          spec.start.toFixed(3),
          '-t',
          spec.span.toFixed(3),
          '-i',
          processedAudioPath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          spec.slicePath,
        ],
        { maxBuffer: 10 * 1024 * 1024 },
      );
      return spec.slicePath;
    },
    isCancelled,
  );

  if (isCancelled()) {
    return { narrationText: '', segments: [] };
  }

  let completed = 0;
  const prompt =
    '请精准完整地转录这段音频的口播内容为流畅的中文旁白文稿，忠实保留全部历史事实、人名、地名与叙述内容，适当加上中文标点并去除无意义的卡顿口头禅；只输出纯文稿正文，不要加时间戳、标题或额外说明。';

  const transcribedChunks = await runWithConcurrency<
    (typeof chunkSpecs)[number],
    TranscribedAudioChunk | null
  >(
    chunkSpecs,
    DOCUMENTARY_TRANSCRIBE_CONCURRENCY,
    async (spec) => {
      if (isCancelled() || !fs.existsSync(spec.slicePath)) return null;
      const bytes = fs.readFileSync(spec.slicePath);
      if (bytes.length === 0) {
        completed += 1;
        onProgress?.(completed, totalChunks);
        return null;
      }
      const b64 = bytes.toString('base64');

      let chunkText = '';
      for (const model of ['gemini-3.5-transcribe', 'gemini-4-hydrogen'] as const) {
        let rateLimitWaits = 0;
        const maxRateLimitWaits = 3;
        while (!isCancelled()) {
          try {
            const res = await withTimeoutSignal(
              GEMINI_TRANSCRIBE_TIMEOUT_MS,
              (abortSignal) =>
                ai.models.generateContent({
                  model,
                  contents: {
                    parts: [
                      { inlineData: { mimeType: 'audio/mp3', data: b64 } },
                      { text: prompt },
                    ],
                  },
                  config: { abortSignal },
                }),
              '音频文稿转录',
            );
            const candidate = (res.text ?? '').trim();
            if (candidate) {
              chunkText = candidate;
            }
            break;
          } catch (err) {
            if (isFatalAuthError(err)) throw err;
            const rateLimit = detectGeminiRateLimit(err);
            if (rateLimit.isRateLimit && rateLimitWaits < maxRateLimitWaits) {
              rateLimitWaits += 1;
              const waitMs = computeRateLimitBackoffMs(rateLimitWaits, rateLimit.retryAfterMs);
              onRateLimitWait?.(Math.ceil(waitMs / 1000));
              await sleepWithCancel(waitMs, isCancelled);
              continue;
            }
            if (model === 'gemini-4-hydrogen') throw err;
            break;
          }
        }
        if (chunkText) break;
      }

      completed += 1;
      onProgress?.(completed, totalChunks);
      return chunkText
        ? { start: spec.start, end: spec.end, text: chunkText }
        : null;
    },
    isCancelled,
  );

  const validChunks = transcribedChunks.filter(
    (item): item is TranscribedAudioChunk => Boolean(item && item.text.trim()),
  );
  return {
    narrationText: validChunks.map((c) => c.text).join('\n').trim(),
    segments: buildTranscriptSegmentsFromChunks(validChunks),
  };
}

async function synthesizeAiVoiceoverTrack(params: {
  ttsAi: GoogleGenAI;
  narrationText: string;
  voiceMode: DocumentaryVoiceMode;
  workDir: string;
  isCancelled: () => boolean;
  onProgress?: (completed: number, total: number) => void;
  onRateLimitWait?: (waitSeconds: number) => void;
}): Promise<{ audioPath: string; duration: number }> {
  const {
    ttsAi,
    narrationText,
    voiceMode,
    workDir,
    isCancelled,
    onProgress,
    onRateLimitWait,
  } = params;
  const chunks = splitNarrationIntoTtsChunks(narrationText, 260);
  if (chunks.length === 0) {
    throw new Error('未能从选段音频中提取出可供 AI 配音的有效语音文稿');
  }

  let completed = 0;
  const wavPaths = await runWithConcurrency(
    chunks,
    DOCUMENTARY_TTS_CONCURRENCY,
    async (chunkText, idx) => {
      const wavBuf = await synthesizeTtsWavBuffer(ttsAi, chunkText, voiceMode, {
        isCancelled,
        onRateLimitWait,
      });
      const wavPath = path.join(workDir, `tts_chunk_${String(idx).padStart(4, '0')}.wav`);
      fs.writeFileSync(wavPath, wavBuf);
      completed += 1;
      onProgress?.(completed, chunks.length);
      return wavPath;
    },
    isCancelled,
  );

  if (isCancelled()) {
    return { audioPath: '', duration: 0 };
  }

  const validWavs = wavPaths.filter((p) => Boolean(p) && fs.existsSync(p));
  if (validWavs.length === 0) {
    throw new Error('AI 配音音频合成失败，未生成有效音轨');
  }

  const ttsConcatPath = path.join(workDir, 'tts_concat.txt');
  const concatLines = validWavs
    .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
    .join('\n');
  fs.writeFileSync(ttsConcatPath, concatLines, 'utf8');

  const outAudioPath = path.join(workDir, 'ai_voiceover.m4a');
  await execFileAsync(
    FFMPEG_PATH,
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      ttsConcatPath,
      '-vn',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      outAudioPath,
    ],
    { maxBuffer: 10 * 1024 * 1024 },
  );

  const voiceDur = await probeDurationSeconds(outAudioPath, 1);
  return { audioPath: outAudioPath, duration: Math.max(0.2, voiceDur) };
}

const clipVoicePreviewCache = new Map<string, { wav: Buffer; start: number; end: number; clamped: boolean }>();

export async function synthesizeSegmentAiVoiceoverTrack(params: {
  ai: GoogleGenAI;
  ttsAi: GoogleGenAI;
  media: DocumentaryRegisteredMedia;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  voiceMode: DocumentaryVoiceMode;
  transcriptSegments?: TranscriptSegment[];
  workDir: string;
}): Promise<{ audioPath: string; duration: number; voiceLabel: string }> {
  const {
    ai,
    ttsAi,
    media,
    regions,
    clipStart,
    clipEnd,
    voiceMode,
    transcriptSegments = [],
    workDir,
  } = params;

  const normalizedVoice = normalizeDocumentaryVoiceMode(voiceMode);
  const voiceMeta = getDocumentaryVoiceMeta(normalizedVoice);
  if (!voiceMeta.isAi) {
    throw new Error('当前未选择 AI 配音音色');
  }

  fs.mkdirSync(workDir, { recursive: true });
  const processedAudioPath = path.join(workDir, 'direct_processed_audio.m4a');
  const audioPlan = buildSegmentProcessedAudioArgs({
    inputPath: media.path,
    outputAudioPath: processedAudioPath,
    duration: media.probe.duration,
    hasAudio: media.probe.hasAudio,
    regions,
    clipStart,
    clipEnd,
  });
  await execFileAsync(FFMPEG_PATH, audioPlan.args, { maxBuffer: 10 * 1024 * 1024 });

  const originalDuration = await probeDurationSeconds(processedAudioPath, audioPlan.outputDuration);
  const effectiveClipStart = clipStart ?? 0;
  const effectiveClipEnd = clipEnd ?? media.probe.duration;

  let narrationScript =
    transcriptSegments.length > 0
      ? extractNarrationTextFromTranscript({
          segments: transcriptSegments,
          clipStart: effectiveClipStart,
          clipEnd: effectiveClipEnd,
          regions,
        })
      : '';

  if (narrationScript.length < 15) {
    const transcribed = await transcribeAudioForVoiceover({
      ai,
      processedAudioPath,
      duration: originalDuration,
      workDir,
      isCancelled: () => false,
    });
    narrationScript = transcribed.narrationText;
  }

  if (!narrationScript.trim()) {
    throw new Error('选段内未识别到清晰人声内容，无法生成 AI 配音，请切回「原声保留」模式。');
  }

  const aiTrack = await synthesizeAiVoiceoverTrack({
    ttsAi,
    narrationText: narrationScript,
    voiceMode: normalizedVoice,
    workDir,
    isCancelled: () => false,
  });

  return {
    audioPath: aiTrack.audioPath,
    duration: aiTrack.duration,
    voiceLabel: voiceMeta.label,
  };
}

export async function synthesizeClipAiVoicePreviewWav(params: {
  ai: GoogleGenAI;
  ttsAi: GoogleGenAI;
  fileId: string;
  media: DocumentaryRegisteredMedia;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  voiceMode: DocumentaryVoiceMode;
  transcriptSegments?: TranscriptSegment[];
  tempRootDir: string;
}): Promise<{ wav: Buffer; start: number; end: number; clamped: boolean }> {
  const {
    ai,
    ttsAi,
    fileId,
    media,
    regions,
    clipStart,
    clipEnd,
    voiceMode,
    transcriptSegments = [],
    tempRootDir,
  } = params;

  const normalizedVoice = normalizeDocumentaryVoiceMode(voiceMode);
  if (!isAiVoiceMode(normalizedVoice)) {
    throw new Error('请先选择一个 AI 旁白音色后再试听本段配音');
  }

  const win = resolveClipPreviewWindow({
    clipStart,
    clipEnd,
    duration: media.probe.duration,
    maxSeconds: 20,
  });

  const regionSig = regions
    .filter((r) => r.mode === 'cut' || r.mode === 'mute')
    .filter((r) => r.end > win.start && r.start < win.end)
    .map((r) => `${r.mode}:${r.start.toFixed(1)}-${r.end.toFixed(1)}`)
    .join(',');
  const cacheKey = `${fileId}|${normalizedVoice}|${win.start.toFixed(1)}-${win.end.toFixed(1)}|${regionSig}`;
  const cached = clipVoicePreviewCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const workDir = path.join(tempRootDir, `voice-preview-${crypto.randomUUID()}`);
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const processedAudioPath = path.join(workDir, 'preview_src.m4a');
    const audioPlan = buildSegmentProcessedAudioArgs({
      inputPath: media.path,
      outputAudioPath: processedAudioPath,
      duration: media.probe.duration,
      hasAudio: media.probe.hasAudio,
      regions,
      clipStart: win.start,
      clipEnd: win.end,
    });
    await execFileAsync(FFMPEG_PATH, audioPlan.args, { maxBuffer: 10 * 1024 * 1024 });

    const sliceDur = await probeDurationSeconds(processedAudioPath, audioPlan.outputDuration);

    let narrationScript =
      transcriptSegments.length > 0
        ? extractNarrationTextFromTranscript({
            segments: transcriptSegments,
            clipStart: win.start,
            clipEnd: win.end,
            regions,
          })
        : '';

    if (narrationScript.length < 10) {
      const transcribed = await transcribeAudioForVoiceover({
        ai,
        processedAudioPath,
        duration: sliceDur,
        workDir,
        isCancelled: () => false,
      });
      narrationScript = transcribed.narrationText;
    }

    const previewText = trimNarrationForPreview(narrationScript, 130);
    if (!previewText) {
      throw new Error('该试听片段内未识别到清晰人声，请调整选段起止点后重试');
    }

    const wav = await synthesizeTtsWavBuffer(ttsAi, previewText, normalizedVoice);
    const entry = { wav, start: win.start, end: win.end, clamped: win.clamped };

    if (clipVoicePreviewCache.size >= 16) {
      const oldestKey = clipVoicePreviewCache.keys().next().value;
      if (oldestKey) clipVoicePreviewCache.delete(oldestKey);
    }
    clipVoicePreviewCache.set(cacheKey, entry);
    return entry;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runDocumentaryJob(params: {
  job: InternalDocumentaryJob;
  ai: GoogleGenAI;
  ttsAi: GoogleGenAI;
  media: DocumentaryRegisteredMedia;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  colorMode: DocumentaryColorMode;
  density: DocumentaryDensity;
  imageProvider: DocumentaryImageProvider;
  voiceMode: DocumentaryVoiceMode;
  providerSecrets: ExternalImageProviderSecrets;
  coverImagePath?: string;
  coverPreviewUrl?: string;
  transcriptSegments?: TranscriptSegment[];
  exportDir: string;
  exportRegistry: Map<string, DocumentaryExportEntry>;
}): Promise<void> {
  const {
    job,
    ai,
    ttsAi,
    media,
    regions,
    clipStart,
    clipEnd,
    aspectRatio,
    aspectFit,
    colorMode,
    density,
    imageProvider,
    voiceMode,
    providerSecrets,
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

    await execFileAsync(FFMPEG_PATH, audioPlan.args, { maxBuffer: 10 * 1024 * 1024 });
    if (job.cancelled) return;

    const originalAudioDuration = await probeDurationSeconds(
      processedAudioPath,
      audioPlan.outputDuration,
    );
    let finalAudioPath = processedAudioPath;
    let actualDuration = originalAudioDuration;
    job.duration = actualDuration;

    const voiceMeta = getDocumentaryVoiceMeta(voiceMode);
    const useAiVoice = isAiVoiceMode(voiceMode);

    // Stage 2: Reuse existing transcript if available (faster & cheaper), else reuse AI voiceover transcript or analyze audio slices
    const targetSceneCount = computeTargetSceneCount(actualDuration, density);
    let effectiveTranscriptSegments: TranscriptSegment[] = transcriptSegments;
    let hasUsableTranscript =
      effectiveTranscriptSegments.length >= 2 &&
      effectiveTranscriptSegments.reduce((sum, s) => sum + s.text.length, 0) >= 30;

    // Optional Stage 1b: Synthesize built-in AI voiceover track when user selects an AI voice
    if (useAiVoice) {
      const effectiveClipStart = clipStart ?? 0;
      const effectiveClipEnd = clipEnd ?? media.probe.duration;
      let narrationScript = hasUsableTranscript
        ? extractNarrationTextFromTranscript({
            segments: effectiveTranscriptSegments,
            clipStart: effectiveClipStart,
            clipEnd: effectiveClipEnd,
            regions,
          })
        : '';

      if (narrationScript.length < 20) {
        job.stage = `正在提取选段口播文稿以准备「${voiceMeta.label}」配音…`;
        job.progressPct = 7;
        const transcribed = await transcribeAudioForVoiceover({
          ai,
          processedAudioPath,
          duration: originalAudioDuration,
          workDir: job.workDir,
          isCancelled: () => job.cancelled,
          onProgress: (done, total) => {
            job.stage = `正在提取选段口播文稿（${done} / ${total}）…`;
            job.progressPct = 7 + Math.round((done / Math.max(1, total)) * 4);
          },
          onRateLimitWait: (waitSeconds) => {
            job.stage = `文稿转录触发限流，等待 ${waitSeconds}s 后自动继续…`;
          },
        });
        if (job.cancelled) return;
        narrationScript = transcribed.narrationText;
        if (transcribed.segments.length >= 1) {
          effectiveTranscriptSegments = transcribed.segments;
          hasUsableTranscript =
            effectiveTranscriptSegments.reduce((sum, s) => sum + s.text.length, 0) >= 20;
        }
      }

      if (!narrationScript.trim()) {
        throw new Error('选段内未识别到清晰人声内容，无法生成 AI 配音，请切回「原声保留」模式。');
      }

      job.stage = `正在使用「${voiceMeta.label}」合成 AI 旁白音轨…`;
      job.progressPct = 11;
      const aiVoiceTrack = await synthesizeAiVoiceoverTrack({
        ttsAi,
        narrationText: narrationScript,
        voiceMode,
        workDir: job.workDir,
        isCancelled: () => job.cancelled,
        onProgress: (done, total) => {
          job.stage = `正在合成「${voiceMeta.label}」配音（${done} / ${total} 段）…`;
          job.progressPct = 11 + Math.round((done / Math.max(1, total)) * 7);
        },
        onRateLimitWait: (waitSeconds) => {
          job.stage = `AI 配音触发限流，等待 ${waitSeconds}s 后自动继续…`;
        },
      });
      if (job.cancelled) return;

      finalAudioPath = aiVoiceTrack.audioPath;
      actualDuration = aiVoiceTrack.duration;
      job.duration = actualDuration;
    }

    let mergedRaw: DocumentarySceneItem[] | null = null;
    if (hasUsableTranscript) {
      job.stage = `正在复用转录文稿快速规划纪录片分镜（计划 ${targetSceneCount} 张高清主图）…`;
      job.progressPct = useAiVoice ? 20 : 14;
      mergedRaw = await analyzeTranscriptStoryboard(
        ai,
        effectiveTranscriptSegments,
        originalAudioDuration,
        targetSceneCount,
        job.title,
        colorMode,
        imageProvider,
        {
          isCancelled: () => job.cancelled,
          onRateLimitWait: (waitSeconds) => {
            job.stage = `分镜规划触发限流，等待 ${waitSeconds}s 后自动继续…`;
          },
        },
      );
      if (job.cancelled) return;
      job.progressPct = 28;
    }

    if (!mergedRaw || mergedRaw.length === 0) {
      const windows = planDocumentaryWindows(originalAudioDuration, density);
      job.stage = `AI 正在倾听选段语音并规划纪录片分镜（共 ${windows.length} 段音频 · 计划 ${targetSceneCount} 张主图）…`;
      job.progressPct = useAiVoice ? 19 : 12;

      const audioSlicePaths = await runWithConcurrency(
        windows,
        DOCUMENTARY_AUDIO_SLICE_CONCURRENCY,
        async (w, i) => {
          const slicePath = path.join(job.workDir, `asr_slice_${i}.mp3`);
          const span = Math.max(0.2, w.end - w.start);
          await execFileAsync(
            FFMPEG_PATH,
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
          return slicePath;
        },
        () => job.cancelled,
      );

      if (job.cancelled) return;

      let analyzedWindows = 0;
      const windowScenes = await runWithConcurrency(
        windows,
        DOCUMENTARY_ANALYSIS_CONCURRENCY,
        async (w, i) => {
          const scenes = await analyzeWindowStoryboard(
            ai,
            audioSlicePaths[i],
            w.start,
            w.end,
            w.targetScenes,
            job.title,
            colorMode,
            imageProvider,
            {
              isCancelled: () => job.cancelled,
              onRateLimitWait: (waitSeconds) => {
                job.stage = `分镜规划触发限流，等待 ${waitSeconds}s 后自动继续（已完成 ${analyzedWindows} / ${windows.length} 段）…`;
              },
            },
          );
          analyzedWindows += 1;
          job.progressPct = Math.min(28, 19 + Math.round((analyzedWindows / windows.length) * 9));
          job.stage = `AI 正在规划纪录片分镜（已完成 ${analyzedWindows} / ${windows.length} 段）…`;
          return scenes;
        },
        () => job.cancelled,
      );

      if (job.cancelled) return;
      mergedRaw = windowScenes.flat();
    }

    // Scale scene timestamps proportionally if AI voiceover pace differs from original audio duration
    const timeScale =
      useAiVoice && originalAudioDuration > 0.2 ? actualDuration / originalAudioDuration : 1;
    const alignedRaw =
      Math.abs(timeScale - 1) > 0.005
        ? mergedRaw.map((scene) => ({
            ...scene,
            start: scene.start * timeScale,
            end: scene.end * timeScale,
          }))
        : mergedRaw;

    const baseStoryboard = finalizeDocumentaryStoryboard(alignedRaw, actualDuration, job.title);
    const storyboard: DocumentarySceneItem[] =
      imageProvider === 'hybrid_gemini_local'
        ? baseStoryboard.map((scene) => ({
            ...scene,
            routeProvider: classifySceneNeedsGeminiPortrait(scene) ? 'gemini' : 'local_sd',
          }))
        : baseStoryboard;
    const motionShots = expandStoryboardToMotionShots(storyboard);
    const effectiveColorMode = resolveEffectiveDocumentaryColorMode(colorMode);
    const isMonochrome = effectiveColorMode === 'bw';
    const toneLabel = isMonochrome ? '黑白纪实' : '写实彩色';
    const providerMeta = getDocumentaryProviderMeta(imageProvider);
    const hybridCounts =
      imageProvider === 'hybrid_gemini_local'
        ? summarizeHybridRouting(storyboard)
        : { geminiCount: 0, localCount: 0 };
    const hybridNote =
      imageProvider === 'hybrid_gemini_local'
        ? `（Gemini 人物 ${hybridCounts.geminiCount} 幕 · 本地空镜 ${hybridCounts.localCount} 幕）`
        : '';

    job.storyboard = storyboard;
    job.totalScenes = storyboard.length;
    job.completedScenes = 0;
    job.progressPct = 30;
    job.stage = `分镜规划完成（共 ${storyboard.length} 幕 · ${toneLabel} · ${providerMeta.shortLabel}${hybridNote}），正在绘制写实纪录片画面…`;

    // Stage 3: Generate realistic documentary images (serial for free Kolors & local GPU)
    const dims = resolveDocumentaryDimensions(aspectRatio);
    const sceneImagePaths: Array<string | null> = new Array(storyboard.length).fill(null);
    let nextSceneIdx = 0;
    let finishedImageCount = 0;
    let lastSceneError: string | undefined;
    const isFreeKolors = providerMeta.modelId === 'Kwai-Kolors/Kolors';
    const maxConcurrency = resolveImageWorkerConcurrency(providerMeta.vendor, isFreeKolors);
    const imageWorkers = Math.min(maxConcurrency, storyboard.length);

    let localGpuChain: Promise<void> = Promise.resolve();
    const runWithLocalGpuLock = async <T>(task: () => Promise<T>): Promise<T> => {
      const prev = localGpuChain;
      let release!: () => void;
      localGpuChain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await task();
      } finally {
        release();
      }
    };

    await Promise.all(
      Array.from({ length: imageWorkers }, async () => {
        while (!job.cancelled) {
          const idx = nextSceneIdx;
          nextSceneIdx += 1;
          if (idx >= storyboard.length) break;
          if (isFreeKolors && idx > 0) {
            await sleepWithCancel(2500, () => job.cancelled);
            if (job.cancelled) break;
          }
          const scene = storyboard[idx];
          const sceneProvider: DocumentaryImageProvider =
            imageProvider === 'hybrid_gemini_local'
              ? scene.routeProvider === 'gemini'
                ? 'gemini'
                : 'local_sd'
              : imageProvider;
          const primaryPrompt =
            sceneProvider === 'gemini'
              ? buildDocumentaryImagePrompt(scene.visualPrompt, job.title, effectiveColorMode)
              : buildDiffusionDocumentaryImagePrompt(scene.visualPrompt, effectiveColorMode);
          const safeRetryPrompt =
            sceneProvider === 'gemini'
              ? buildHumanPreservingRetryPrompt(scene.visualPrompt, effectiveColorMode)
              : primaryPrompt;
          const fallbackPrompt =
            sceneProvider === 'gemini'
              ? buildFallbackDocumentaryPrompt(
                  job.title,
                  idx,
                  effectiveColorMode,
                  scene.hasHuman !== false,
                )
              : buildDiffusionFallbackDocumentaryPrompt(idx, effectiveColorMode);
          const invokeGen = () =>
            generateSceneImageFile(
              ai,
              primaryPrompt,
              fallbackPrompt,
              dims.apiAspectRatio,
              aspectRatio,
              path.join(job.workDir, `scene_${idx}`),
              sceneProvider,
              providerSecrets,
              {
                retryPrompt: safeRetryPrompt,
                isCancelled: () => job.cancelled,
                onRateLimitWait: (waitSeconds) => {
                  job.stage = `${providerMeta.shortLabel} 触发限流，等待 ${waitSeconds}s 后自动继续（已完成 ${finishedImageCount} / ${storyboard.length}）…`;
                },
              },
            );
          const { imagePath: imgPath, lastError } =
            sceneProvider === 'local_sd' ? await runWithLocalGpuLock(invokeGen) : await invokeGen();
          sceneImagePaths[idx] = imgPath;
          if (imgPath) {
            job.storyboard[idx] = { ...job.storyboard[idx], imageGenerated: true };
          } else if (lastError) {
            lastSceneError = lastError;
          }
          finishedImageCount += 1;
          job.completedScenes = finishedImageCount;
          job.progressPct = 30 + Math.round((finishedImageCount / storyboard.length) * 42);
          job.stage = `${providerMeta.shortLabel} 正在绘制${toneLabel}画面（${finishedImageCount} / ${storyboard.length}${hybridNote}）…`;
        }
      }),
    );

    if (job.cancelled) return;

    // Never silently produce an all-gray video if every scene image failed to generate
    const firstValidImage = sceneImagePaths.find((p): p is string => Boolean(p)) ?? null;
    if (!firstValidImage) {
      throw new Error(
        lastSceneError
          ? `${providerMeta.shortLabel} 全部画面生成失败：${lastSceneError}`
          : `${providerMeta.shortLabel} 全部画面生成失败，请切换其他生图引擎后重试。`,
      );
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
    const { coverIntroDur, shots: renderShots } = allocateCoverIntroToMotionShots(
      motionShots,
      Boolean(validCoverPath),
      DOCUMENTARY_COVER_INTRO_SECONDS,
    );

    job.stage = validCoverPath
      ? '正在合成至少 2 秒自定义封面片头与纪录片运镜…'
      : '正在合成纪录片运镜并保持原声无损封装 MP4…';
    job.progressPct = 74;

    const clipPaths: string[] = new Array(renderShots.length);
    let nextClipIdx = 0;
    let renderedClips = 0;
    const renderWorkers = Math.min(3, renderShots.length);

    if (renderWorkers > 0) {
      await Promise.all(
        Array.from({ length: renderWorkers }, async () => {
          while (!job.cancelled) {
            const idx = nextClipIdx;
            nextClipIdx += 1;
            if (idx >= renderShots.length) break;
            const shot = renderShots[idx];
            const shotDur = Math.max(0.2, shot.duration);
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
            await execFileAsync(FFMPEG_PATH, clipArgs, { maxBuffer: 10 * 1024 * 1024 });
            clipPaths[idx] = clipOut;
            renderedClips += 1;
            job.progressPct = 74 + Math.round((renderedClips / renderShots.length) * 20);
            job.stage = `正在渲染写实纪录片镜头（${renderedClips} / ${renderShots.length}）…`;
          }
        }),
      );
    } else {
      job.progressPct = 94;
    }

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
      await execFileAsync(FFMPEG_PATH, coverClipArgs, { maxBuffer: 10 * 1024 * 1024 });
      finalClipPaths.unshift(coverClipOut);
    }

    const audioStageLabel = useAiVoice ? `${voiceMeta.label}配音` : '原声';
    job.stage = validCoverPath
      ? `正在封装${audioStageLabel}、自定义封面与纪录片画面…`
      : `正在封装${audioStageLabel}与纪录片画面…`;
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
      audioPath: finalAudioPath,
      outputPath: outPath,
      coverImagePath: validCoverPath,
    });
    await execFileAsync(FFMPEG_PATH, muxArgs, { maxBuffer: 10 * 1024 * 1024 });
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

    const coverNote = validCoverPath ? ` · 已保留 ${coverIntroDur.toFixed(1).replace(/\.0$/, '')} 秒自定义封面` : '';
    const audioNote = useAiVoice ? `${voiceMeta.label}配音` : '音频原样保留';
    const summary = `已基于选段内容自动生成 ${storyboard.length} 幕${toneLabel}纪录片画面（${providerMeta.shortLabel}${hybridNote} · ${dims.label}${coverNote} · ${audioNote}）`;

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
  ttsAi: GoogleGenAI;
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
  imageProvider?: DocumentaryImageProvider;
  voiceMode?: DocumentaryVoiceMode;
  providerSecrets?: ExternalImageProviderSecrets;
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
  const resolvedDensity: DocumentaryDensity = 'detailed';
  const resolvedProvider: DocumentaryImageProvider = 'gemini';
  const resolvedVoiceMode = normalizeDocumentaryVoiceMode(params.voiceMode);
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
    imageProvider: resolvedProvider,
    voiceMode: resolvedVoiceMode,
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
    ttsAi: params.ttsAi,
    media: params.media,
    regions: params.regions,
    clipStart: params.clipStart,
    clipEnd: params.clipEnd,
    aspectRatio: params.aspectRatio || '9:16',
    aspectFit: params.aspectFit || 'contain',
    colorMode: resolvedColorMode,
    density: resolvedDensity,
    imageProvider: resolvedProvider,
    voiceMode: resolvedVoiceMode,
    providerSecrets: params.providerSecrets || {},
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
    imageProvider: job.imageProvider,
    voiceMode: job.voiceMode,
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

export async function generateSegmentVideoIntro(params: {
  ai: GoogleGenAI;
  media: DocumentaryRegisteredMedia;
  segmentTitle: string;
  clipStart: number;
  clipEnd: number;
  regions: AudioRegion[];
  transcriptSegments?: TranscriptSegment[];
  tempRootDir: string;
}): Promise<SegmentVideoIntro> {
  const {
    ai,
    media,
    segmentTitle,
    clipStart,
    clipEnd,
    regions,
    transcriptSegments = [],
    tempRootDir,
  } = params;

  const safeDur = Math.max(0.2, media.probe.duration || 0.2);
  const start = Math.max(0, Math.min(safeDur - 0.2, Number.isFinite(clipStart) ? clipStart : 0));
  const end = Math.max(start + 0.2, Math.min(safeDur, Number.isFinite(clipEnd) ? clipEnd : safeDur));

  let transcriptExcerpt =
    transcriptSegments.length > 0
      ? extractNarrationTextFromTranscript({
          segments: transcriptSegments,
          clipStart: start,
          clipEnd: end,
          regions,
        })
      : '';

  if (!media.probe.hasAudio && transcriptExcerpt.length < 10) {
    throw new Error('该选段不包含音轨且暂无可用语音文本，无法根据语音生成视频介绍');
  }

  const workDir = path.join(tempRootDir, `segment-intro-${crypto.randomUUID()}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    let inlineAudioBase64: string | null = null;
    let effectiveDuration = Math.max(0.2, end - start);

    if (media.probe.hasAudio) {
      const processedM4a = path.join(workDir, 'seg_audio.m4a');
      const audioPlan = buildSegmentProcessedAudioArgs({
        inputPath: media.path,
        outputAudioPath: processedM4a,
        duration: safeDur,
        hasAudio: true,
        regions,
        clipStart: start,
        clipEnd: end,
      });
      await execFileAsync(FFMPEG_PATH, audioPlan.args, { maxBuffer: 10 * 1024 * 1024 });
      effectiveDuration = await probeDurationSeconds(processedM4a, audioPlan.outputDuration);

      if (effectiveDuration <= 900) {
        const compactMp3 = path.join(workDir, 'seg_audio.mp3');
        await execFileAsync(
          FFMPEG_PATH,
          ['-y', '-i', processedM4a, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '24k', compactMp3],
          { maxBuffer: 10 * 1024 * 1024 },
        );
        const bytes = fs.readFileSync(compactMp3);
        if (bytes.length > 0 && bytes.length <= 15 * 1024 * 1024) {
          inlineAudioBase64 = bytes.toString('base64');
        }
      }

      if (!inlineAudioBase64 && transcriptExcerpt.length < 60) {
        const transcribed = await transcribeAudioForVoiceover({
          ai,
          processedAudioPath: processedM4a,
          duration: effectiveDuration,
          workDir,
          isCancelled: () => false,
        });
        transcriptExcerpt = transcribed.narrationText;
      }
    }

    if (!inlineAudioBase64 && transcriptExcerpt.trim().length < 8) {
      throw new Error('未能从该视频分段提取到有效语音内容，请检查是否整段被静音或剪除');
    }

    const prompt = buildSegmentIntroPrompt({
      segmentTitle,
      durationSeconds: effectiveDuration,
      transcriptExcerpt,
      hasAudioAttachment: Boolean(inlineAudioBase64),
    });

    const parts: Array<
      { inlineData: { mimeType: string; data: string } } | { text: string }
    > = [];
    if (inlineAudioBase64) {
      parts.push({
        inlineData: {
          mimeType: 'audio/mp3',
          data: inlineAudioBase64,
        },
      });
    }
    parts.push({ text: prompt });

    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: {
                  type: Type.STRING,
                  description: 'Concise, compelling Chinese video title (10-24 chars)',
                },
                hook: {
                  type: Type.STRING,
                  description: 'Attention-grabbing 1-2 sentence opening hook (25-60 chars)',
                },
                body: {
                  type: Type.STRING,
                  description:
                    'Moving yet rational 2-3 short paragraphs separated by double newlines (110-220 chars)',
                },
                takeaway: {
                  type: Type.STRING,
                  description: 'Calm, resonant closing reflection sentence (18-48 chars)',
                },
                topics: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '3 to 4 concise Chinese topic keywords without # prefix',
                },
              },
              required: ['title', 'hook', 'body', 'takeaway', 'topics'],
            },
          },
        });

        return parseSegmentIntroResponse(response.text ?? '');
      } catch (err) {
        lastErr = err;
        const status = getApiStatusCode(err);
        if (isFatalAuthError(err) || status === 404 || attempt >= 3) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 700 * attempt));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('生成视频介绍失败');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

