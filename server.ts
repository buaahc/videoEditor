import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { buildFfmpegArgs } from './src/lib/ffmpegBuilder.ts';
import { FFMPEG_PATH, FFPROBE_PATH } from './serverMediaBinaries.ts';
import {
  computeBatchOverallProgress,
  parseFfmpegProgressLine,
} from './src/lib/exportProgress.ts';
import {
  mergeTranscriptSegments,
  parseTranscriptJsonResponse,
  TRANSCRIBE_CHUNK_SECONDS,
} from './src/lib/transcriptParser.ts';
import {
  cancelDocumentaryJob,
  generateSegmentVideoIntro,
  getDocumentaryJobStatus,
  probeLocalImageServer,
  startDocumentaryJob,
  synthesizeClipAiVoicePreviewWav,
  synthesizeDocumentaryVoiceSample,
  synthesizeSegmentAiVoiceoverTrack,
} from './serverDocumentary.ts';
import {
  DEFAULT_MEDIA_CHUNK_BYTES,
  parseCappedByteRange,
  resolveQueryChunkSlice,
} from './src/lib/mediaRange.ts';
import {
  buildProviderStatusList,
  getDocumentaryProviderMeta,
  normalizeDocumentaryImageProvider,
  resolveEffectiveLocalImageApiUrl,
  resolveLocalImageEndpoints,
} from './src/lib/imageProviders.ts';
import {
  getDocumentaryVoiceMeta,
  isAiVoiceMode,
  normalizeDocumentaryVoiceMode,
} from './src/lib/voiceover.ts';
import {
  computeWaveformPeaksFromFloat32,
  DEFAULT_WAVEFORM_BARS,
  resolveMediaMimeType,
} from './src/lib/waveformPeaks.ts';
import type {
  AspectFitMode,
  AudioRegion,
  BatchExportItemResult,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentaryVoiceMode,
  ExportAspectRatio,
  ExportJobStatusResponse,
  ExportResult,
  SplitSegmentInput,
  TranscriptSegment,
  VideoProbeInfo,
} from './src/lib/types.ts';

const execFileAsync = promisify(execFile);

function resolvePort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  if (process.env.NODE_ENV === 'production') {
    return Number(process.env.PORT || 3000);
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  return Number(process.env.DEFAULT_APP_PORT || 3000);
}

const PORT = resolvePort();
const UPLOAD_DIR = '/tmp/voiceblur-uploads';
const EXPORT_DIR = '/tmp/voiceblur-exports';
const COVER_DIR = '/tmp/voiceblur-covers';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(EXPORT_DIR, { recursive: true });
fs.mkdirSync(COVER_DIR, { recursive: true });

interface RegisteredMedia {
  path: string;
  originalName: string;
  probe: VideoProbeInfo;
}

interface ExportedMedia {
  path: string;
  fileName: string;
  mimeType: string;
}

interface RegisteredCover {
  path: string;
  mimeType: string;
  originalName: string;
}

interface TranscribeChunkItem {
  index: number;
  filePath: string;
  start: number;
  end: number;
}

interface TranscribeChunkSet {
  chunkSetId: string;
  fileId: string;
  dirPath: string;
  chunks: TranscribeChunkItem[];
  createdAt: number;
}

const mediaRegistry = new Map<string, RegisteredMedia>();
const exportRegistry = new Map<string, ExportedMedia>();
const coverRegistry = new Map<string, RegisteredCover>();
const transcribeChunkRegistry = new Map<string, TranscribeChunkSet>();
const waveformCache = new Map<string, { peaks: number[]; duration: number; hasAudio: boolean }>();

function cleanupTranscribeChunkSet(chunkSetId: string): void {
  const existing = transcribeChunkRegistry.get(chunkSetId);
  if (!existing) return;
  transcribeChunkRegistry.delete(chunkSetId);
  fs.rmSync(existing.dirPath, { recursive: true, force: true });
}

function cleanupStaleTranscribeChunkSets(): void {
  const now = Date.now();
  for (const [id, item] of transcribeChunkRegistry.entries()) {
    if (now - item.createdAt > 30 * 60 * 1000) {
      cleanupTranscribeChunkSet(id);
    }
  }
}

async function probeAudioDuration(filePath: string): Promise<number> {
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
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
}

async function createTranscribeChunkSet(media: RegisteredMedia): Promise<TranscribeChunkSet> {
  cleanupStaleTranscribeChunkSets();
  const chunkSetId = crypto.randomUUID();
  const dirPath = path.join(UPLOAD_DIR, `${media.probe.fileId}_asr_${chunkSetId}`);
  fs.mkdirSync(dirPath, { recursive: true });

  const pattern = path.join(dirPath, 'chunk_%04d.mp3');
  try {
    await execFileAsync(
      FFMPEG_PATH,
      [
        '-y',
        '-i',
        media.path,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '32k',
        '-f',
        'segment',
        '-segment_time',
        String(TRANSCRIBE_CHUNK_SECONDS),
        '-reset_timestamps',
        '1',
        pattern,
      ],
      { maxBuffer: 10 * 1024 * 1024 },
    );

    const files = fs
      .readdirSync(dirPath)
      .filter((name) => name.endsWith('.mp3'))
      .sort();

    if (files.length === 0) {
      throw new Error('音频分片提取失败，未生成有效的音频切片');
    }

    const chunks: TranscribeChunkItem[] = [];
    let offset = 0;
    for (let i = 0; i < files.length; i += 1) {
      const filePath = path.join(dirPath, files[i]);
      const dur = await probeAudioDuration(filePath);
      const effectiveDur = dur > 0 ? dur : Math.max(0, media.probe.duration - offset);
      const start = Math.round(offset * 1000) / 1000;
      const end = Math.min(
        media.probe.duration > 0 ? media.probe.duration : offset + effectiveDur,
        Math.round((offset + effectiveDur) * 1000) / 1000,
      );
      chunks.push({ index: i, filePath, start, end });
      offset += effectiveDur;
    }

    const chunkSet: TranscribeChunkSet = {
      chunkSetId,
      fileId: media.probe.fileId,
      dirPath,
      chunks,
      createdAt: Date.now(),
    };
    transcribeChunkRegistry.set(chunkSetId, chunkSet);
    return chunkSet;
  } catch (err) {
    fs.rmSync(dirPath, { recursive: true, force: true });
    throw err;
  }
}

function getApiErrorStatus(err: unknown): number {
  if (err && typeof err === 'object' && 'status' in err) {
    const status = Number((err as { status?: unknown }).status);
    if (Number.isFinite(status) && status >= 400 && status < 600) {
      return status;
    }
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/API_KEY_INVALID|INVALID_ARGUMENT/i.test(msg)) return 400;
  if (/PERMISSION_DENIED/i.test(msg)) return 403;
  if (/NOT_FOUND/i.test(msg)) return 404;
  if (/RESOURCE_EXHAUSTED|429/i.test(msg)) return 429;
  return 500;
}

function isRetryableTranscribeError(err: unknown): boolean {
  const status = getApiErrorStatus(err);
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return false;
  }
  if (status === 429 || status >= 500) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /timeout|timed out|ECONNRESET|EAI_AGAIN|fetch|network|JSON/i.test(msg);
}

async function transcribeChunkAudio(
  ai: GoogleGenAI,
  chunk: TranscribeChunkItem,
  totalDuration: number,
  keywordHint?: string,
): Promise<TranscriptSegment[]> {
  const audioBytes = fs.readFileSync(chunk.filePath);
  if (audioBytes.length === 0) {
    return [];
  }
  const base64Audio = audioBytes.toString('base64');
  const cleanHint = typeof keywordHint === 'string' ? keywordHint.trim().slice(0, 80) : '';
  const promptText = [
    '请仔细听这段音频，按完整自然短句（每段约 5～20 秒）分段转录语音内容，保留专有名词、人名、历史词汇等原文，给出每段相对于本段音频开头的开始秒数(start)与结束秒数(end)。要求时间精准贴合说话起止点；若段内无清晰人声则返回空数组。',
    cleanHint ? `特别注意准确拼写与识别以下关键词：${cleanHint}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let lastError: unknown;
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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
            {
              text: promptText,
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start: { type: Type.NUMBER, description: 'Segment start time in seconds' },
                    end: { type: Type.NUMBER, description: 'Segment end time in seconds' },
                    text: { type: Type.STRING, description: 'Spoken text in this segment' },
                  },
                  required: ['start', 'end', 'text'],
                },
              },
            },
            required: ['segments'],
          },
        },
      });

      const rawJson = (response.text ?? '{"segments":[]}').trim();
      const maxEnd = totalDuration > 0 ? totalDuration : chunk.end;
      const parsed = parseTranscriptJsonResponse(
        rawJson,
        chunk.start,
        maxEnd,
        `asr-c${chunk.index}`,
      );
      return parsed.segments;
    } catch (err) {
      lastError = err;
      if (!isRetryableTranscribeError(err) || attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    }
  }
  throw lastError;
}

let cachedTtsAi: GoogleGenAI | null = null;
let cachedTtsApiKey = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getGeminiTtsClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedTtsAi || cachedTtsApiKey !== apiKey) {
    cachedTtsApiKey = apiKey;
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsAi;
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw) return 30;
  if (raw.includes('/')) {
    const [num, den] = raw.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

async function probeVideoFile(
  filePath: string,
  fileId: string,
  originalName: string,
  isDemo = false,
): Promise<VideoProbeInfo> {
  const stats = fs.statSync(filePath);
  const { stdout } = await execFileAsync(FFPROBE_PATH, [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      disposition?: { attached_pic?: number };
    }>;
  };

  // Ignore embedded album art (attached_pic) in MP3/M4A files when checking for a real video stream
  const videoStream = parsed.streams?.find(
    (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1,
  );
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');

  if (!videoStream && !audioStream) {
    throw new Error(
      '该文件不包含有效的音视频流，请上传有效的视频或音频文件（MP4 / MOV / MKV / WebM / MP3 / WAV / M4A）',
    );
  }

  return {
    fileId,
    fileName: originalName,
    serverPath: path.resolve(filePath),
    fileSize: stats.size,
    duration: Number(parsed.format?.duration || 0),
    width: Number(videoStream?.width || 0),
    height: Number(videoStream?.height || 0),
    fps: videoStream ? parseFrameRate(videoStream.r_frame_rate) : 25,
    videoCodec: videoStream?.codec_name || 'none',
    audioCodec: audioStream?.codec_name || null,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    bitrate: Number(parsed.format?.bit_rate || 0),
    isDemo,
  };
}

const SAFE_FILE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function resolveConfinedUploadPath(candidate: string): string | null {
  const resolvedBase = path.resolve(UPLOAD_DIR);
  const resolvedCandidate = path.resolve(candidate);
  if (!resolvedCandidate.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolvedCandidate)) {
    return null;
  }
  try {
    const realBase = fs.realpathSync(resolvedBase);
    const realCandidate = fs.realpathSync(resolvedCandidate);
    if (!realCandidate.startsWith(realBase + path.sep)) {
      return null;
    }
    if (!fs.statSync(realCandidate).isFile()) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

function findUploadedMediaPathById(fileId: string): string | null {
  if (!SAFE_FILE_ID_RE.test(fileId) || !fs.existsSync(UPLOAD_DIR)) {
    return null;
  }
  const entries = fs.readdirSync(UPLOAD_DIR);
  const matched = entries.find(
    (entry) => entry.startsWith(`${fileId}.`) && !entry.endsWith('_asr.mp3'),
  );
  if (!matched) return null;
  return resolveConfinedUploadPath(path.join(UPLOAD_DIR, matched));
}

function resolveCoverRecord(coverId?: string): RegisteredCover | undefined {
  if (!coverId || typeof coverId !== 'string') return undefined;
  const trimmed = coverId.trim();
  if (!SAFE_FILE_ID_RE.test(trimmed)) return undefined;

  const existing = coverRegistry.get(trimmed);
  if (existing && fs.existsSync(existing.path)) {
    return existing;
  }
  if (!fs.existsSync(COVER_DIR)) return undefined;

  const resolvedBase = path.resolve(COVER_DIR);
  const entries = fs.readdirSync(COVER_DIR);
  const matched = entries.find((entry) => entry.startsWith(`${trimmed}.`));
  if (!matched) return undefined;

  const candidate = path.resolve(COVER_DIR, matched);
  if (!candidate.startsWith(resolvedBase + path.sep) || !fs.existsSync(candidate)) {
    return undefined;
  }
  const lower = matched.toLowerCase();
  const mimeType =
    lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
  const record: RegisteredCover = {
    path: candidate,
    mimeType,
    originalName: matched,
  };
  coverRegistry.set(trimmed, record);
  return record;
}

async function findUploadedMediaPathByMetadata(
  fileName: string,
  expectedFileSize: number,
  expectedDuration: number,
): Promise<{ path: string; fileId: string } | null> {
  if (!fs.existsSync(UPLOAD_DIR)) return null;
  const safeSize = Number.isFinite(expectedFileSize) && expectedFileSize > 0 ? Math.round(expectedFileSize) : 0;
  if (safeSize <= 0) return null;
  const targetExt = path.extname((fileName || '').trim()).toLowerCase();

  const candidates: Array<{ fullPath: string; fileId: string; mtimeMs: number }> = [];
  for (const entry of fs.readdirSync(UPLOAD_DIR)) {
    if (entry.endsWith('_asr.mp3')) continue;
    const ext = path.extname(entry).toLowerCase();
    if (targetExt && ext !== targetExt) continue;
    const confined = resolveConfinedUploadPath(path.join(UPLOAD_DIR, entry));
    if (!confined) continue;
    try {
      const stats = fs.statSync(confined);
      if (!stats.isFile() || stats.size !== safeSize) continue;
      const stem = path.basename(entry, ext);
      if (!SAFE_FILE_ID_RE.test(stem)) continue;
      candidates.push({ fullPath: confined, fileId: stem, mtimeMs: stats.mtimeMs });
    } catch {
      // skip unreadable entry
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const candidate of candidates) {
    if (expectedDuration > 0) {
      try {
        const dur = await probeAudioDuration(candidate.fullPath);
        if (dur > 0 && Math.abs(dur - expectedDuration) > 0.6) {
          continue;
        }
      } catch {
        continue;
      }
    }
    return { path: candidate.fullPath, fileId: candidate.fileId };
  }
  return null;
}

async function extractServerWaveformPeaks(
  filePath: string,
  targetBars = DEFAULT_WAVEFORM_BARS,
): Promise<{ peaks: number[]; duration: number; hasAudio: boolean }> {
  const stats = fs.statSync(filePath);
  const cacheKey = `${filePath}:${stats.size}:${stats.mtimeMs}:${targetBars}`;
  const cached = waveformCache.get(cacheKey);
  if (cached) return cached;

  const duration = await probeAudioDuration(filePath).catch(() => 0);
  const pcmBuffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalLen = 0;
    const child = spawn(
      FFMPEG_PATH,
      [
        '-v',
        'error',
        '-i',
        filePath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '2000',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      totalLen += chunk.length;
    });

    let errText = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errText += chunk.toString('utf8');
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks, totalLen));
      } else {
        reject(new Error(errText.trim() || `ffmpeg waveform exited with ${code}`));
      }
    });
  });

  const sampleCount = Math.floor(pcmBuffer.byteLength / 4);
  if (sampleCount <= 0) {
    const empty = {
      peaks: new Array(targetBars).fill(0.08),
      duration,
      hasAudio: false,
    };
    waveformCache.set(cacheKey, empty);
    return empty;
  }

  const samples = new Float32Array(
    pcmBuffer.buffer,
    pcmBuffer.byteOffset,
    sampleCount,
  );
  const peaks = computeWaveformPeaksFromFloat32(samples, targetBars);
  const result = {
    peaks,
    duration: duration > 0 ? duration : sampleCount / 2000,
    hasAudio: true,
  };
  if (waveformCache.size > 40) {
    const oldestKey = waveformCache.keys().next().value;
    if (oldestKey) waveformCache.delete(oldestKey);
  }
  waveformCache.set(cacheKey, result);
  return result;
}

const DEMO_FILE_ID = 'demo-reel-04';
const DEMO_VIDEO_PATH = path.resolve(process.cwd(), 'public', 'sample-demo.mp4');

const DEMO_TRANSCRIPT: TranscriptSegment[] = [
  {
    id: 'demo-seg-1',
    start: 0.8,
    end: 3.36,
    text: '欢迎收看历史档案影像第一段（Welcome to the documentary archive segment one.）',
  },
  {
    id: 'demo-seg-2',
    start: 4.2,
    end: 5.85,
    text: '相关负责人（The committee director）',
  },
  {
    id: 'demo-seg-3',
    start: 5.85,
    end: 7.36,
    text: '审阅了前线工作报告（reviewed the field report.）',
  },
  {
    id: 'demo-seg-4',
    start: 8.5,
    end: 10.38,
    text: '委员会随后确认了秋季日程（The committee confirmed the autumn schedule.）',
  },
];

async function ensureDemoRegistered(): Promise<RegisteredMedia> {
  const existing = mediaRegistry.get(DEMO_FILE_ID);
  if (existing && fs.existsSync(existing.path)) {
    return existing;
  }
  if (!fs.existsSync(DEMO_VIDEO_PATH)) {
    throw new Error('示例视频文件缺失');
  }
  const probe = await probeVideoFile(DEMO_VIDEO_PATH, DEMO_FILE_ID, '历史档案片段_示例.mp4', true);
  const record: RegisteredMedia = {
    path: DEMO_VIDEO_PATH,
    originalName: '历史档案片段_示例.mp4',
    probe,
  };
  mediaRegistry.set(DEMO_FILE_ID, record);
  return record;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.mp4';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: {
    fileSize: 600 * 1024 * 1024, // 600MB max
  },
});

const uploadCover = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, COVER_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.png';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB max cover image
  },
});

interface UploadSession {
  uploadId: string;
  filePath: string;
  originalName: string;
  receivedBytes: number;
}

const uploadSessions = new Map<string, UploadSession>();

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.post('/api/media/probe-demo', async (_req, res) => {
    try {
      const record = await ensureDemoRegistered();
      res.json({
        probe: record.probe,
        videoUrl: '/sample-demo.mp4',
        transcript: DEMO_TRANSCRIPT,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '加载示例视频失败';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/media/restore-source', async (req, res) => {
    const { fileId, serverPath, fileName, fileSize, duration, hasVideo, isDemo } = (req.body || {}) as {
      fileId?: unknown;
      serverPath?: unknown;
      fileName?: unknown;
      fileSize?: unknown;
      duration?: unknown;
      hasVideo?: unknown;
      isDemo?: unknown;
    };

    try {
      const safeFileId =
        typeof fileId === 'string' && SAFE_FILE_ID_RE.test(fileId.trim())
          ? fileId.trim()
          : null;
      const safeOriginalName =
        typeof fileName === 'string' && fileName.trim()
          ? path.basename(fileName.trim())
          : 'restored_media.mp4';
      const expectedSize = Number.isFinite(Number(fileSize)) ? Math.max(0, Number(fileSize)) : 0;
      const expectedDuration = Number.isFinite(Number(duration)) ? Math.max(0, Number(duration)) : 0;
      const mediaNoun =
        hasVideo === false || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(safeOriginalName)
          ? '原音频'
          : '原视频';

      if (isDemo === true || safeFileId === DEMO_FILE_ID) {
        const record = await ensureDemoRegistered();
        res.json({
          probe: record.probe,
          videoUrl: '/sample-demo.mp4',
          transcript: DEMO_TRANSCRIPT,
        });
        return;
      }

      let foundFilePath: string | null = null;
      let resolvedFileId = safeFileId || crypto.randomUUID();
      let resolvedOriginalName = safeOriginalName;

      // 1. Check in-memory registry using validated fileId
      if (safeFileId) {
        const registered = mediaRegistry.get(safeFileId);
        if (registered) {
          const confined = resolveConfinedUploadPath(registered.path);
          if (confined) {
            foundFilePath = confined;
            resolvedOriginalName = registered.originalName || safeOriginalName;
          }
        }
      }

      // 2. Check confined serverPath strictly inside UPLOAD_DIR (or exact DEMO_VIDEO_PATH)
      if (!foundFilePath && typeof serverPath === 'string' && serverPath.trim()) {
        const candidate = serverPath.trim();
        if (
          path.resolve(candidate) === path.resolve(DEMO_VIDEO_PATH) &&
          fs.existsSync(DEMO_VIDEO_PATH)
        ) {
          const record = await ensureDemoRegistered();
          res.json({
            probe: record.probe,
            videoUrl: '/sample-demo.mp4',
            transcript: DEMO_TRANSCRIPT,
          });
          return;
        }
        const confined = resolveConfinedUploadPath(candidate);
        if (confined) {
          foundFilePath = confined;
        }
      }

      // 3. Scan UPLOAD_DIR for cached file matching `${safeFileId}.*`
      if (!foundFilePath && safeFileId) {
        foundFilePath = findUploadedMediaPathById(safeFileId);
      }

      // 4. Fallback: match another cached upload in UPLOAD_DIR with identical extension, fileSize, and duration
      if (!foundFilePath && expectedSize > 0) {
        const matched = await findUploadedMediaPathByMetadata(
          safeOriginalName,
          expectedSize,
          expectedDuration,
        );
        if (matched) {
          foundFilePath = matched.path;
          resolvedFileId = matched.fileId;
        }
      }

      if (!foundFilePath) {
        res.status(404).json({
          error: `云端临时缓存中已找不到该${mediaNoun}（网页版受浏览器安全限制无法直接读取电脑本地硬盘，服务器重启或缓存过期后需手动重新拖入下方提示的${mediaNoun}即可无损恢复全部编辑）。`,
        });
        return;
      }

      const probe = await probeVideoFile(
        foundFilePath,
        resolvedFileId,
        resolvedOriginalName,
        false,
      );
      mediaRegistry.set(resolvedFileId, {
        path: foundFilePath,
        originalName: resolvedOriginalName,
        probe,
      });

      res.json({
        probe,
        videoUrl: `/api/media/stream/${resolvedFileId}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '自动读取原文件失败';
      res.status(500).json({ error: message });
    }
  });

  // Chunked upload endpoints (supports large files past 32MB proxy body limits)
  app.post('/api/media/upload/init', (req, res) => {
    const { fileName } = req.body as { fileName?: string };
    const safeName = (fileName || 'video.mp4').trim() || 'video.mp4';
    const ext = path.extname(safeName) || '.mp4';
    const uploadId = crypto.randomUUID();
    const filePath = path.join(UPLOAD_DIR, `${uploadId}${ext}`);
    fs.writeFileSync(filePath, Buffer.alloc(0));
    uploadSessions.set(uploadId, {
      uploadId,
      filePath,
      originalName: safeName,
      receivedBytes: 0,
    });
    res.json({ uploadId });
  });

  app.post(
    '/api/media/upload/chunk/:uploadId',
    express.raw({ type: 'application/octet-stream', limit: '8mb' }),
    (req, res) => {
      const session = uploadSessions.get(req.params.uploadId);
      if (!session) {
        res.status(404).json({ error: '上传会话不存在或已过期' });
        return;
      }
      const chunk = req.body;
      if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
        res.status(400).json({ error: '收到空分片数据' });
        return;
      }
      fs.appendFileSync(session.filePath, chunk);
      session.receivedBytes += chunk.length;
      res.json({ receivedBytes: session.receivedBytes });
    },
  );

  app.post('/api/media/upload/finish/:uploadId', async (req, res) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      res.status(404).json({ error: '上传会话不存在或已过期' });
      return;
    }
    uploadSessions.delete(req.params.uploadId);
    const fileId = session.uploadId;
    try {
      const probe = await probeVideoFile(session.filePath, fileId, session.originalName, false);
      mediaRegistry.set(fileId, {
        path: session.filePath,
        originalName: session.originalName,
        probe,
      });
      res.json({
        probe,
        videoUrl: `/api/media/stream/${fileId}`,
      });
    } catch (err) {
      fs.rmSync(session.filePath, { force: true });
      const message = err instanceof Error ? err.message : '解析视频信息失败';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/media/upload', upload.single('video'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '未收到视频文件' });
      return;
    }
    const fileId = crypto.randomUUID();
    const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    try {
      const probe = await probeVideoFile(req.file.path, fileId, originalName, false);
      mediaRegistry.set(fileId, {
        path: req.file.path,
        originalName,
        probe,
      });
      res.json({
        probe,
        videoUrl: `/api/media/stream/${fileId}`,
      });
    } catch (err) {
      fs.rmSync(req.file.path, { force: true });
      const message = err instanceof Error ? err.message : '解析视频信息失败';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/media/waveform/:fileId', async (req, res) => {
    const fileId = req.params.fileId;
    if (fileId === DEMO_FILE_ID) {
      await ensureDemoRegistered();
    }
    const media = mediaRegistry.get(fileId);
    let targetPath = media && fs.existsSync(media.path) ? path.resolve(media.path) : null;
    if (!targetPath) {
      targetPath = findUploadedMediaPathById(fileId);
    }
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: '找不到该音视频资源，无法解析波形' });
      return;
    }
    const requestedBars = Number(req.query.bars);
    const targetBars =
      Number.isFinite(requestedBars) && requestedBars >= 64 && requestedBars <= 2000
        ? Math.round(requestedBars)
        : DEFAULT_WAVEFORM_BARS;
    try {
      const waveform = await extractServerWaveformPeaks(targetPath, targetBars);
      res.json(waveform);
    } catch (err) {
      const message = err instanceof Error ? err.message : '解析音频波形失败';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/media/stream/:fileId', async (req, res) => {
    const fileId = req.params.fileId;
    if (fileId === DEMO_FILE_ID) {
      await ensureDemoRegistered();
    }
    const media = mediaRegistry.get(fileId);
    let targetPath = media && fs.existsSync(media.path) ? path.resolve(media.path) : null;
    if (!targetPath) {
      targetPath = findUploadedMediaPathById(fileId);
    }
    if (!targetPath || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: '找不到该音视频资源，请重新导入原文件' });
      return;
    }

    const totalSize = fs.statSync(targetPath).size;
    const mimeType = resolveMediaMimeType(targetPath);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(totalSize));
      res.status(200).end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const slice = parseCappedByteRange(rangeHeader, totalSize, DEFAULT_MEDIA_CHUNK_BYTES);
      if (!slice) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${slice.start}-${slice.end}/${slice.totalSize}`);
      res.setHeader('Content-Length', String(slice.length));
      fs.createReadStream(targetPath, { start: slice.start, end: slice.end }).pipe(res);
      return;
    }

    // Even for non-Range requests on very large media files, cap response safely via 206 if > 24MB
    if (totalSize > 24 * 1024 * 1024) {
      const end = Math.min(totalSize - 1, DEFAULT_MEDIA_CHUNK_BYTES - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes 0-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(end + 1));
      fs.createReadStream(targetPath, { start: 0, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(targetPath).pipe(res);
  });

  app.post('/api/media/transcribe/prepare', async (req, res) => {
    const { fileId } = (req.body || {}) as { fileId?: string };
    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }
    if (fileId === DEMO_FILE_ID) {
      res.json({
        chunkSetId: DEMO_FILE_ID,
        totalChunks: 1,
        chunks: [{ index: 0, start: 0, end: 12 }],
        immediateSegments: DEMO_TRANSCRIPT,
      });
      return;
    }

    const media = mediaRegistry.get(fileId);
    if (!media || !fs.existsSync(media.path)) {
      res.status(404).json({ error: '视频会话已过期，请重新拖入音视频文件' });
      return;
    }
    if (!media.probe.hasAudio) {
      res.status(400).json({ error: '该文件不包含音轨，无法进行语音识别' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(400).json({
        error:
          '未检测到 GEMINI_API_KEY。请检查环境变量配置，或直接点击波形时间轴手动拖选模糊区间。',
      });
      return;
    }

    try {
      const chunkSet = await createTranscribeChunkSet(media);
      res.json({
        chunkSetId: chunkSet.chunkSetId,
        totalChunks: chunkSet.chunks.length,
        chunks: chunkSet.chunks.map((c) => ({
          index: c.index,
          start: c.start,
          end: c.end,
        })),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '准备语音识别分段失败';
      res.status(500).json({ error: `语音识别失败：${message}` });
    }
  });

  app.post('/api/media/transcribe/chunk', async (req, res) => {
    const { fileId, chunkSetId, chunkIndex, keywordHint } = (req.body || {}) as {
      fileId?: string;
      chunkSetId?: string;
      chunkIndex?: number;
      keywordHint?: string;
    };
    if (!fileId || !chunkSetId || typeof chunkIndex !== 'number') {
      res.status(400).json({ error: '缺少必要分片参数' });
      return;
    }

    const media = mediaRegistry.get(fileId);
    const chunkSet = transcribeChunkRegistry.get(chunkSetId);
    if (!media || !chunkSet || chunkSet.fileId !== fileId) {
      res.status(404).json({ error: '语音识别分片会话已过期，请重新发起识别' });
      return;
    }

    const chunk = chunkSet.chunks[chunkIndex];
    if (!chunk || !fs.existsSync(chunk.filePath)) {
      res.status(404).json({ error: `找不到第 ${chunkIndex + 1} 段音频切片` });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(400).json({
        error:
          '未检测到 GEMINI_API_KEY。请检查环境变量配置，或直接点击波形时间轴手动拖选模糊区间。',
      });
      return;
    }

    try {
      const segments = await transcribeChunkAudio(
        ai,
        chunk,
        media.probe.duration,
        keywordHint,
      );
      res.json({ segments });
    } catch (err) {
      const status = getApiErrorStatus(err);
      const message = err instanceof Error ? err.message : '语音识别失败';
      res.status(status >= 400 && status < 500 ? status : 500).json({
        error: `语音识别失败：${message}`,
      });
    }
  });

  app.post('/api/media/transcribe/cleanup', (req, res) => {
    const { chunkSetId } = (req.body || {}) as { chunkSetId?: string };
    if (chunkSetId && chunkSetId !== DEMO_FILE_ID) {
      cleanupTranscribeChunkSet(chunkSetId);
    }
    res.json({ ok: true });
  });

  app.post('/api/media/transcribe', async (req, res) => {
    const { fileId, keywordHint } = (req.body || {}) as {
      fileId?: string;
      keywordHint?: string;
    };
    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }
    if (fileId === DEMO_FILE_ID) {
      res.json({ segments: DEMO_TRANSCRIPT });
      return;
    }

    const media = mediaRegistry.get(fileId);
    if (!media || !fs.existsSync(media.path)) {
      res.status(404).json({ error: '视频会话已过期，请重新拖入视频' });
      return;
    }
    if (!media.probe.hasAudio) {
      res.status(400).json({ error: '该视频不包含音轨，无法进行语音识别' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(400).json({
        error:
          '未检测到 GEMINI_API_KEY。请检查环境变量配置，或直接点击波形时间轴手动拖选模糊区间。',
      });
      return;
    }

    let chunkSet: TranscribeChunkSet | null = null;
    try {
      chunkSet = await createTranscribeChunkSet(media);
      let merged: TranscriptSegment[] = [];
      let nextIdx = 0;
      const concurrency = Math.min(3, chunkSet.chunks.length);
      const runWorker = async () => {
        while (nextIdx < chunkSet!.chunks.length) {
          const idx = nextIdx;
          nextIdx += 1;
          const chunk = chunkSet!.chunks[idx];
          const chunkSegments = await transcribeChunkAudio(
            ai,
            chunk,
            media.probe.duration,
            keywordHint,
          );
          merged = mergeTranscriptSegments(merged, chunkSegments);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      res.json({ segments: merged });
    } catch (err) {
      const status = getApiErrorStatus(err);
      const message = err instanceof Error ? err.message : '语音识别失败';
      res.status(status >= 400 && status < 500 ? status : 500).json({
        error: `语音识别失败：${message}`,
      });
    } finally {
      if (chunkSet) {
        cleanupTranscribeChunkSet(chunkSet.chunkSetId);
      }
    }
  });

  app.post('/api/media/upload-cover', uploadCover.single('cover'), (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: '未收到封面图片文件' });
      return;
    }
    const coverId = crypto.randomUUID();
    const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    coverRegistry.set(coverId, {
      path: req.file.path,
      mimeType: req.file.mimetype || 'image/png',
      originalName,
    });
    res.json({
      coverId,
      coverName: originalName,
      coverPreviewUrl: `/api/media/cover/${coverId}`,
    });
  });

  app.post('/api/media/upload-cover-json', express.json({ limit: '20mb' }), (req, res) => {
    const { fileName, mimeType, dataBase64 } = req.body as {
      fileName?: string;
      mimeType?: string;
      dataBase64?: string;
    };
    if (!dataBase64 || typeof dataBase64 !== 'string') {
      res.status(400).json({ error: '未收到有效的封面图片数据' });
      return;
    }

    const cleanedBase64 = dataBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buffer = Buffer.from(cleanedBase64, 'base64');
    if (buffer.length === 0) {
      res.status(400).json({ error: '封面图片内容为空' });
      return;
    }

    const safeMime =
      mimeType === 'image/jpeg' || mimeType === 'image/jpg'
        ? 'image/jpeg'
        : mimeType === 'image/webp'
          ? 'image/webp'
          : 'image/png';
    const ext =
      safeMime === 'image/jpeg' ? '.jpg' : safeMime === 'image/webp' ? '.webp' : '.png';

    const coverId = crypto.randomUUID();
    const coverPath = path.join(COVER_DIR, `${coverId}${ext}`);
    fs.writeFileSync(coverPath, buffer);

    const safeName = (fileName || `cover${ext}`).trim() || `cover${ext}`;
    coverRegistry.set(coverId, {
      path: coverPath,
      mimeType: safeMime,
      originalName: safeName,
    });

    res.json({
      coverId,
      coverName: safeName,
      coverPreviewUrl: `/api/media/cover/${coverId}`,
    });
  });

  app.post('/api/media/capture-cover', async (req, res) => {
    const { fileId, timestamp } = req.body as {
      fileId?: string;
      timestamp?: number;
    };
    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }
    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到媒体文件' });
        return;
      }
      if (media.probe.hasVideo === false) {
        res.status(400).json({ error: '纯音频文件无法截取视频帧，请上传自定义封面图' });
        return;
      }
      const safeTs = Math.max(
        0,
        Math.min(Math.max(0, media.probe.duration - 0.05), Number(timestamp || 0)),
      );
      const coverId = crypto.randomUUID();
      const coverPath = path.join(COVER_DIR, `${coverId}.png`);
      await execFileAsync(FFMPEG_PATH, [
        '-y',
        '-ss',
        safeTs.toFixed(3),
        '-i',
        media.path,
        '-frames:v',
        '1',
        coverPath,
      ]);
      coverRegistry.set(coverId, {
        path: coverPath,
        mimeType: 'image/png',
        originalName: `视频截帧_${safeTs.toFixed(2)}s.png`,
      });
      res.json({
        coverId,
        coverName: `视频截帧 (${safeTs.toFixed(2)}s)`,
        coverPreviewUrl: `/api/media/cover/${coverId}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '截取视频封面帧失败';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/media/cover/:coverId', (req, res) => {
    const item = resolveCoverRecord(req.params.coverId);
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).json({ error: '封面图片不存在' });
      return;
    }
    res.setHeader('Content-Type', item.mimeType);
    if (req.query.download === '1') {
      const ext =
        item.mimeType === 'image/jpeg'
          ? '.jpg'
          : item.mimeType === 'image/webp'
            ? '.webp'
            : '.png';
      const requestedName =
        typeof req.query.name === 'string' && req.query.name.trim()
          ? req.query.name.trim()
          : item.originalName || `cover${ext}`;
      const finalName = /\.(png|jpe?g|webp)$/i.test(requestedName)
        ? requestedName
        : `${requestedName}${ext}`;
      const asciiFallback = finalName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || `cover${ext}`;
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(finalName)}`,
      );
    }
    res.sendFile(path.resolve(item.path));
  });

  app.post('/api/media/export', async (req, res) => {
    const { fileId, regions, aspectRatio, aspectFit, coverId, voiceMode, transcriptSegments } =
      req.body as {
        fileId?: string;
        regions?: AudioRegion[];
        aspectRatio?: ExportAspectRatio;
        aspectFit?: AspectFitMode;
        coverId?: string;
        voiceMode?: DocumentaryVoiceMode;
        transcriptSegments?: TranscriptSegment[];
      };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }

    let voiceWorkDir: string | null = null;
    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始视频文件，请重新拖入视频' });
        return;
      }

      const validRegions = Array.isArray(regions) ? regions : [];
      const validTranscript = Array.isArray(transcriptSegments) ? transcriptSegments : [];
      const normalizedVoiceMode = normalizeDocumentaryVoiceMode(voiceMode);
      const useAiVoice = isAiVoiceMode(normalizedVoiceMode);

      const coverRecord = resolveCoverRecord(coverId);
      const coverImagePath =
        coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

      let replacementAudioPath: string | undefined;
      let replacementAudioDuration: number | undefined;
      let voiceModeLabel: string | undefined;

      if (useAiVoice) {
        const ai = getGeminiClient();
        const ttsAi = getGeminiTtsClient();
        if (!ai || !ttsAi) {
          res.status(503).json({
            error: '未检测到内置 Gemini 语音服务密钥，暂时无法合成 AI 配音，请先切回「原声保留」。',
          });
          return;
        }
        voiceWorkDir = path.join(EXPORT_DIR, `ai-voice-export-${crypto.randomUUID()}`);
        const aiTrack = await synthesizeSegmentAiVoiceoverTrack({
          ai,
          ttsAi,
          media,
          regions: validRegions,
          voiceMode: normalizedVoiceMode,
          transcriptSegments: validTranscript,
          workDir: voiceWorkDir,
        });
        replacementAudioPath = aiTrack.audioPath;
        replacementAudioDuration = aiTrack.duration;
        voiceModeLabel = aiTrack.voiceLabel;
      }

      const isAudioOnly = media.probe.hasVideo === false;
      const outExt = '.mp4';
      const outMime = 'video/mp4';

      const exportId = crypto.randomUUID();
      const baseName = path.basename(media.originalName, path.extname(media.originalName));
      const voiceSuffix = useAiVoice ? `_AI配音` : '_局部处理';
      const outFileName = `${baseName}${voiceSuffix}${outExt}`;
      const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

      const plan = buildFfmpegArgs({
        inputPath: media.path,
        outputPath: outPath,
        duration: media.probe.duration,
        sourceWidth: media.probe.width,
        sourceHeight: media.probe.height,
        hasVideo: !isAudioOnly,
        hasAudio: media.probe.hasAudio,
        regions: validRegions,
        aspectRatio: aspectRatio || 'original',
        aspectFit: aspectFit || 'contain',
        coverImagePath,
        replacementAudioPath,
        replacementAudioDuration,
        voiceModeLabel,
      });

      await execFileAsync(FFMPEG_PATH, plan.args, { maxBuffer: 10 * 1024 * 1024 });
      const stats = fs.statSync(outPath);

      exportRegistry.set(exportId, {
        path: outPath,
        fileName: outFileName,
        mimeType: outMime,
      });

      res.json({
        exportId,
        downloadUrl: `/api/media/download/${exportId}`,
        previewUrl: `/api/media/export-preview/${exportId}`,
        fileName: outFileName,
        fileSize: stats.size,
        duration: plan.outputDuration,
        isLosslessVideoCopy: plan.isLosslessVideoCopy,
        summary: plan.summary,
        mimeType: outMime,
        isAudioOnly: false,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : '导出处理失败';
      res.status(500).json({ error: message });
    } finally {
      if (voiceWorkDir) {
        fs.rmSync(voiceWorkDir, { recursive: true, force: true });
      }
    }
  });

  app.post('/api/media/export-batch', async (req, res) => {
    const { fileId, regions, aspectRatio, aspectFit, segments, voiceMode, transcriptSegments } =
      req.body as {
        fileId?: string;
        regions?: AudioRegion[];
        aspectRatio?: ExportAspectRatio;
        aspectFit?: AspectFitMode;
        segments?: SplitSegmentInput[];
        voiceMode?: DocumentaryVoiceMode;
        transcriptSegments?: TranscriptSegment[];
      };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }
    if (!Array.isArray(segments) || segments.length === 0) {
      res.status(400).json({ error: '请至少设置一个导出分段' });
      return;
    }
    if (segments.length > 20) {
      res.status(400).json({ error: '单次最多支持分割导出 20 个视频' });
      return;
    }

    const tempWorkDirs: string[] = [];
    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始视频文件，请重新拖入视频' });
        return;
      }

      const normalizedVoiceMode = normalizeDocumentaryVoiceMode(voiceMode);
      const useAiVoice = isAiVoiceMode(normalizedVoiceMode);
      let ai: GoogleGenAI | null = null;
      let ttsAi: GoogleGenAI | null = null;
      if (useAiVoice) {
        ai = getGeminiClient();
        ttsAi = getGeminiTtsClient();
        if (!ai || !ttsAi) {
          res.status(503).json({
            error: '未检测到内置 Gemini 语音服务密钥，暂时无法合成 AI 配音，请先切回「原声保留」。',
          });
          return;
        }
      }

      const isAudioOnly = media.probe.hasVideo === false;
      const outExt = '.mp4';
      const outMime = 'video/mp4';

      const validRegions = Array.isArray(regions) ? regions : [];
      const validTranscript = Array.isArray(transcriptSegments) ? transcriptSegments : [];
      const baseName = path.basename(media.originalName, path.extname(media.originalName));
      const results: BatchExportItemResult[] = [];

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const cleanTitle =
          (seg.title || `片段_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_').trim() || `片段_${i + 1}`;
        const coverRecord = resolveCoverRecord(seg.coverId);
        const coverImagePath =
          coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

        let replacementAudioPath: string | undefined;
        let replacementAudioDuration: number | undefined;
        let voiceModeLabel: string | undefined;

        if (useAiVoice && ai && ttsAi) {
          const segWorkDir = path.join(EXPORT_DIR, `ai-voice-seg-${crypto.randomUUID()}`);
          tempWorkDirs.push(segWorkDir);
          const aiTrack = await synthesizeSegmentAiVoiceoverTrack({
            ai,
            ttsAi,
            media,
            regions: validRegions,
            clipStart: Number(seg.start),
            clipEnd: Number(seg.end),
            voiceMode: normalizedVoiceMode,
            transcriptSegments: validTranscript,
            workDir: segWorkDir,
          });
          replacementAudioPath = aiTrack.audioPath;
          replacementAudioDuration = aiTrack.duration;
          voiceModeLabel = aiTrack.voiceLabel;
        }

        const exportId = crypto.randomUUID();
        const voiceSuffix = useAiVoice ? `_AI配音` : '';
        const outFileName = `${baseName}_${cleanTitle}${voiceSuffix}${outExt}`;
        const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

        const plan = buildFfmpegArgs({
          inputPath: media.path,
          outputPath: outPath,
          duration: media.probe.duration,
          sourceWidth: media.probe.width,
          sourceHeight: media.probe.height,
          hasVideo: !isAudioOnly,
          hasAudio: media.probe.hasAudio,
          regions: validRegions,
          clipStart: Number(seg.start),
          clipEnd: Number(seg.end),
          aspectRatio: aspectRatio || 'original',
          aspectFit: aspectFit || 'contain',
          coverImagePath,
          replacementAudioPath,
          replacementAudioDuration,
          voiceModeLabel,
        });

        await execFileAsync(FFMPEG_PATH, plan.args, { maxBuffer: 10 * 1024 * 1024 });
        const stats = fs.statSync(outPath);

        exportRegistry.set(exportId, {
          path: outPath,
          fileName: outFileName,
          mimeType: outMime,
        });

        results.push({
          id: seg.id || `seg-${i}`,
          title: cleanTitle,
          downloadUrl: `/api/media/download/${exportId}`,
          previewUrl: `/api/media/export-preview/${exportId}`,
          coverPreviewUrl: coverRecord ? `/api/media/cover/${seg.coverId}` : undefined,
          fileName: outFileName,
          fileSize: stats.size,
          duration: plan.outputDuration,
          isLosslessVideoCopy: plan.isLosslessVideoCopy,
          summary: plan.summary,
          mimeType: outMime,
          isAudioOnly: false,
        });
      }

      res.json({ items: results });
    } catch (err) {
      const message = err instanceof Error ? err.message : '批量分割导出失败';
      res.status(500).json({ error: message });
    } finally {
      for (const dir of tempWorkDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  // ── Async Background Export Jobs (prevents reverse-proxy timeout & streams live FFmpeg progress) ──
  interface InternalExportJob {
    jobId: string;
    mode: 'single' | 'batch';
    status: 'running' | 'completed' | 'failed' | 'cancelled';
    stage: string;
    progressPct: number;
    completedItems: number;
    totalItems: number;
    currentItemTitle?: string;
    result?: ExportResult & { previewUrl?: string };
    items?: BatchExportItemResult[];
    error?: string;
    cancelled: boolean;
    activeChild?: ChildProcess | null;
    createdAt: number;
  }

  const exportJobs = new Map<string, InternalExportJob>();

  function cleanupStaleExportJobs(): void {
    const now = Date.now();
    for (const [id, job] of exportJobs.entries()) {
      if (job.status !== 'running' && now - job.createdAt > 2 * 60 * 60 * 1000) {
        exportJobs.delete(id);
      }
    }
  }

  function runFfmpegWithProgress(params: {
    args: string[];
    targetDurationSec: number;
    onProgress: (pct: number) => void;
    onChild: (child: ChildProcess | null) => void;
    isCancelled: () => boolean;
  }): Promise<void> {
    return new Promise((resolve, reject) => {
      if (params.isCancelled()) {
        reject(new Error('导出已取消'));
        return;
      }
      const child = spawn(FFMPEG_PATH, ['-progress', 'pipe:1', '-nostats', ...params.args], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      params.onChild(child);

      let stdoutBuf = '';
      let stderrTail = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let newlineIdx = stdoutBuf.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = stdoutBuf.slice(0, newlineIdx);
          stdoutBuf = stdoutBuf.slice(newlineIdx + 1);
          const pct = parseFfmpegProgressLine(line, params.targetDurationSec);
          if (pct !== null) {
            params.onProgress(pct);
          }
          newlineIdx = stdoutBuf.indexOf('\n');
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
      });

      child.on('error', (err) => {
        params.onChild(null);
        reject(err);
      });

      child.on('close', (code) => {
        params.onChild(null);
        if (params.isCancelled()) {
          reject(new Error('导出已取消'));
          return;
        }
        if (code === 0) {
          params.onProgress(100);
          resolve();
        } else {
          const cleanTail = stderrTail.trim().split('\n').slice(-4).join(' | ');
          reject(new Error(cleanTail ? `视频编码失败：${cleanTail}` : `FFmpeg 导出失败（退出码 ${code}）`));
        }
      });
    });
  }

  app.post('/api/media/export/start', async (req, res) => {
    const {
      mode,
      fileId,
      regions,
      aspectRatio,
      aspectFit,
      coverId,
      segments,
      voiceMode,
      transcriptSegments,
    } = (req.body || {}) as {
      mode?: 'single' | 'batch';
      fileId?: string;
      regions?: AudioRegion[];
      aspectRatio?: ExportAspectRatio;
      aspectFit?: AspectFitMode;
      coverId?: string;
      segments?: SplitSegmentInput[];
      voiceMode?: DocumentaryVoiceMode;
      transcriptSegments?: TranscriptSegment[];
    };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }

    const resolvedMode: 'single' | 'batch' = mode === 'batch' ? 'batch' : 'single';
    if (resolvedMode === 'batch') {
      if (!Array.isArray(segments) || segments.length === 0) {
        res.status(400).json({ error: '请至少设置一个导出分段' });
        return;
      }
      if (segments.length > 20) {
        res.status(400).json({ error: '单次最多支持分割导出 20 个视频' });
        return;
      }
    }

    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始视频文件，请重新拖入视频' });
        return;
      }

      const normalizedVoiceMode = normalizeDocumentaryVoiceMode(voiceMode);
      const useAiVoice = isAiVoiceMode(normalizedVoiceMode);
      let ai: GoogleGenAI | null = null;
      let ttsAi: GoogleGenAI | null = null;
      if (useAiVoice) {
        ai = getGeminiClient();
        ttsAi = getGeminiTtsClient();
        if (!ai || !ttsAi) {
          res.status(503).json({
            error: '未检测到内置 Gemini 语音服务密钥，暂时无法合成 AI 配音，请先切回「原声保留」。',
          });
          return;
        }
      }

      cleanupStaleExportJobs();
      const jobId = crypto.randomUUID();
      const totalItems = resolvedMode === 'batch' ? segments!.length : 1;
      const job: InternalExportJob = {
        jobId,
        mode: resolvedMode,
        status: 'running',
        stage:
          resolvedMode === 'batch'
            ? `正在准备批量导出（共 ${totalItems} 个视频）…`
            : '正在准备处理并封装视频…',
        progressPct: 1,
        completedItems: 0,
        totalItems,
        cancelled: false,
        activeChild: null,
        createdAt: Date.now(),
      };
      exportJobs.set(jobId, job);

      // Respond immediately so reverse proxies never time out
      res.json({ jobId });

      // Execute FFmpeg / AI voiceover in background
      void (async () => {
        const tempWorkDirs: string[] = [];
        const isAudioOnly = media.probe.hasVideo === false;
        const outExt = '.mp4';
        const outMime = 'video/mp4';
        const validRegions = Array.isArray(regions) ? regions : [];
        const validTranscript = Array.isArray(transcriptSegments) ? transcriptSegments : [];
        const baseName = path.basename(media.originalName, path.extname(media.originalName));

        try {
          if (resolvedMode === 'single') {
            const coverRecord = resolveCoverRecord(coverId);
            const coverImagePath =
              coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

            let replacementAudioPath: string | undefined;
            let replacementAudioDuration: number | undefined;
            let voiceModeLabel: string | undefined;

            if (useAiVoice && ai && ttsAi) {
              const voiceWorkDir = path.join(EXPORT_DIR, `ai-voice-export-${crypto.randomUUID()}`);
              tempWorkDirs.push(voiceWorkDir);
              job.stage = '正在合成 AI 旁白配音…';
              job.progressPct = 5;
              const aiTrack = await synthesizeSegmentAiVoiceoverTrack({
                ai,
                ttsAi,
                media,
                regions: validRegions,
                voiceMode: normalizedVoiceMode,
                transcriptSegments: validTranscript,
                workDir: voiceWorkDir,
              });
              if (job.cancelled) return;
              replacementAudioPath = aiTrack.audioPath;
              replacementAudioDuration = aiTrack.duration;
              voiceModeLabel = aiTrack.voiceLabel;
              job.progressPct = 30;
            }

            const exportId = crypto.randomUUID();
            const voiceSuffix = useAiVoice ? `_AI配音` : '_局部处理';
            const outFileName = `${baseName}${voiceSuffix}${outExt}`;
            const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

            const plan = buildFfmpegArgs({
              inputPath: media.path,
              outputPath: outPath,
              duration: media.probe.duration,
              sourceWidth: media.probe.width,
              sourceHeight: media.probe.height,
              hasVideo: !isAudioOnly,
              hasAudio: media.probe.hasAudio,
              regions: validRegions,
              aspectRatio: aspectRatio || 'original',
              aspectFit: aspectFit || 'contain',
              coverImagePath,
              replacementAudioPath,
              replacementAudioDuration,
              voiceModeLabel,
            });

            const basePct = useAiVoice ? 30 : 2;
            const spanPct = 98 - basePct;
            job.stage = plan.isLosslessVideoCopy
              ? '正在无损封装输出 MP4…'
              : '正在编码并封装输出 MP4…';
            job.progressPct = Math.max(job.progressPct, basePct);

            try {
              await runFfmpegWithProgress({
                args: plan.args,
                targetDurationSec: plan.outputDuration,
                onProgress: (pct) => {
                  job.progressPct = Math.min(99, basePct + Math.round((pct / 100) * spanPct));
                  job.stage = plan.isLosslessVideoCopy
                    ? `正在无损封装输出 MP4（${pct}%）…`
                    : `正在编码并封装输出 MP4（${pct}%）…`;
                },
                onChild: (child) => {
                  job.activeChild = child;
                },
                isCancelled: () => job.cancelled,
              });
            } catch (ffErr) {
              fs.rmSync(outPath, { force: true });
              throw ffErr;
            }

            if (job.cancelled) {
              fs.rmSync(outPath, { force: true });
              return;
            }

            const stats = fs.statSync(outPath);
            exportRegistry.set(exportId, {
              path: outPath,
              fileName: outFileName,
              mimeType: outMime,
            });

            job.completedItems = 1;
            job.progressPct = 100;
            job.status = 'completed';
            job.stage = '导出完成';
            job.result = {
              downloadUrl: `/api/media/download/${exportId}`,
              previewUrl: `/api/media/export-preview/${exportId}`,
              coverPreviewUrl: coverImagePath && coverId ? `/api/media/cover/${coverId}` : undefined,
              fileName: outFileName,
              fileSize: stats.size,
              duration: plan.outputDuration,
              isLosslessVideoCopy: plan.isLosslessVideoCopy,
              summary: plan.summary,
              mimeType: outMime,
              isAudioOnly: false,
            };
          } else {
            const results: BatchExportItemResult[] = [];
            const batchSegs = segments!;

            for (let i = 0; i < batchSegs.length; i += 1) {
              if (job.cancelled) return;
              const seg = batchSegs[i];
              const cleanTitle =
                (seg.title || `片段_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_').trim() ||
                `片段_${i + 1}`;
              job.currentItemTitle = cleanTitle;

              const coverRecord = resolveCoverRecord(seg.coverId);
              const coverImagePath =
                coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

              let replacementAudioPath: string | undefined;
              let replacementAudioDuration: number | undefined;
              let voiceModeLabel: string | undefined;

              if (useAiVoice && ai && ttsAi) {
                const segWorkDir = path.join(EXPORT_DIR, `ai-voice-seg-${crypto.randomUUID()}`);
                tempWorkDirs.push(segWorkDir);
                job.stage = `正在为「${cleanTitle}」合成 AI 配音（${i + 1} / ${batchSegs.length}）…`;
                job.progressPct = computeBatchOverallProgress(i, batchSegs.length, 5);
                const aiTrack = await synthesizeSegmentAiVoiceoverTrack({
                  ai,
                  ttsAi,
                  media,
                  regions: validRegions,
                  clipStart: Number(seg.start),
                  clipEnd: Number(seg.end),
                  voiceMode: normalizedVoiceMode,
                  transcriptSegments: validTranscript,
                  workDir: segWorkDir,
                });
                if (job.cancelled) return;
                replacementAudioPath = aiTrack.audioPath;
                replacementAudioDuration = aiTrack.duration;
                voiceModeLabel = aiTrack.voiceLabel;
              }

              const exportId = crypto.randomUUID();
              const voiceSuffix = useAiVoice ? `_AI配音` : '';
              const outFileName = `${baseName}_${cleanTitle}${voiceSuffix}${outExt}`;
              const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

              const plan = buildFfmpegArgs({
                inputPath: media.path,
                outputPath: outPath,
                duration: media.probe.duration,
                sourceWidth: media.probe.width,
                sourceHeight: media.probe.height,
                hasVideo: !isAudioOnly,
                hasAudio: media.probe.hasAudio,
                regions: validRegions,
                clipStart: Number(seg.start),
                clipEnd: Number(seg.end),
                aspectRatio: aspectRatio || 'original',
                aspectFit: aspectFit || 'contain',
                coverImagePath,
                replacementAudioPath,
                replacementAudioDuration,
                voiceModeLabel,
              });

              job.stage = `正在导出「${cleanTitle}」（第 ${i + 1} / ${batchSegs.length} 个视频）…`;
              job.progressPct = computeBatchOverallProgress(
                i,
                batchSegs.length,
                useAiVoice ? 25 : 2,
              );

              try {
                await runFfmpegWithProgress({
                  args: plan.args,
                  targetDurationSec: plan.outputDuration,
                  onProgress: (pct) => {
                    const itemPct = useAiVoice ? 25 + Math.round(pct * 0.75) : pct;
                    job.progressPct = computeBatchOverallProgress(i, batchSegs.length, itemPct);
                    job.stage = `正在导出「${cleanTitle}」（第 ${i + 1} / ${batchSegs.length} 个 · ${pct}%）…`;
                  },
                  onChild: (child) => {
                    job.activeChild = child;
                  },
                  isCancelled: () => job.cancelled,
                });
              } catch (ffErr) {
                fs.rmSync(outPath, { force: true });
                throw ffErr;
              }

              if (job.cancelled) {
                fs.rmSync(outPath, { force: true });
                return;
              }

              const stats = fs.statSync(outPath);
              exportRegistry.set(exportId, {
                path: outPath,
                fileName: outFileName,
                mimeType: outMime,
              });

              results.push({
                id: seg.id || `seg-${i}`,
                title: cleanTitle,
                downloadUrl: `/api/media/download/${exportId}`,
                previewUrl: `/api/media/export-preview/${exportId}`,
                coverPreviewUrl: coverRecord ? `/api/media/cover/${seg.coverId}` : undefined,
                fileName: outFileName,
                fileSize: stats.size,
                duration: plan.outputDuration,
                isLosslessVideoCopy: plan.isLosslessVideoCopy,
                summary: plan.summary,
                mimeType: outMime,
                isAudioOnly: false,
              });

              job.completedItems = i + 1;
              job.progressPct = Math.min(99, Math.round(((i + 1) / batchSegs.length) * 100));
            }

            if (job.cancelled) return;
            job.status = 'completed';
            job.progressPct = 100;
            job.stage = `全部 ${results.length} 个视频导出完成`;
            job.items = results;
          }
        } catch (err) {
          if (job.cancelled) {
            job.status = 'cancelled';
            job.stage = '已取消导出';
            return;
          }
          job.status = 'failed';
          job.error = err instanceof Error ? err.message : '导出处理失败';
          job.stage = '导出失败';
        } finally {
          job.activeChild = null;
          for (const dir of tempWorkDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        }
      })();
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动导出任务失败';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/media/export/status/:jobId', (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: '导出任务不存在或已过期，请重新点击导出' });
      return;
    }
    const payload: ExportJobStatusResponse = {
      jobId: job.jobId,
      mode: job.mode,
      status: job.status,
      stage: job.stage,
      progressPct: job.progressPct,
      completedItems: job.completedItems,
      totalItems: job.totalItems,
      currentItemTitle: job.currentItemTitle,
      result: job.result,
      items: job.items,
      error: job.error,
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  });

  app.post('/api/media/export/cancel/:jobId', (req, res) => {
    const job = exportJobs.get(req.params.jobId);
    if (job && job.status === 'running') {
      job.cancelled = true;
      job.status = 'cancelled';
      job.stage = '已取消导出';
      if (job.activeChild && !job.activeChild.killed) {
        try {
          job.activeChild.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
    res.json({ ok: true });
  });

  app.post('/api/media/preview-ai-voiceover', async (req, res) => {
    const { fileId, voiceMode, clipStart, clipEnd, regions, transcriptSegments } = req.body as {
      fileId?: string;
      voiceMode?: DocumentaryVoiceMode;
      clipStart?: number;
      clipEnd?: number;
      regions?: AudioRegion[];
      transcriptSegments?: TranscriptSegment[];
    };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }

    const normalizedVoiceMode = normalizeDocumentaryVoiceMode(voiceMode);
    if (!isAiVoiceMode(normalizedVoiceMode)) {
      res.status(400).json({ error: '请先选择一种 AI 旁白声音后再试听' });
      return;
    }

    const ai = getGeminiClient();
    const ttsAi = getGeminiTtsClient();
    if (!ai || !ttsAi) {
      res.status(503).json({
        error: '未检测到内置 Gemini 语音服务密钥，暂时无法试听本段 AI 配音。',
      });
      return;
    }

    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始音视频文件，请重新拖入文件' });
        return;
      }

      const preview = await synthesizeClipAiVoicePreviewWav({
        ai,
        ttsAi,
        fileId,
        media,
        regions: Array.isArray(regions) ? regions : [],
        clipStart: typeof clipStart === 'number' && Number.isFinite(clipStart) ? clipStart : undefined,
        clipEnd: typeof clipEnd === 'number' && Number.isFinite(clipEnd) ? clipEnd : undefined,
        voiceMode: normalizedVoiceMode,
        transcriptSegments: Array.isArray(transcriptSegments) ? transcriptSegments : [],
        tempRootDir: EXPORT_DIR,
      });

      const voiceMeta = getDocumentaryVoiceMeta(normalizedVoiceMode);
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Preview-Start', String(preview.start));
      res.setHeader('X-Preview-End', String(preview.end));
      res.setHeader('X-Preview-Clamped', preview.clamped ? '1' : '0');
      res.setHeader('X-Voice-Label', encodeURIComponent(voiceMeta.label));
      res.send(preview.wav);
    } catch (err) {
      const message = err instanceof Error ? err.message : '生成本段 AI 配音试听失败';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/media/segment-intro', async (req, res) => {
    const { fileId, segmentTitle, start, end, regions, transcriptSegments } = (req.body || {}) as {
      fileId?: string;
      segmentTitle?: string;
      start?: number;
      end?: number;
      regions?: AudioRegion[];
      transcriptSegments?: TranscriptSegment[];
    };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(400).json({
        error: '未检测到 GEMINI_API_KEY，请先配置密钥后再使用 AI 一键生成视频介绍。',
      });
      return;
    }

    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始音视频文件，请重新拖入文件' });
        return;
      }

      const intro = await generateSegmentVideoIntro({
        ai,
        media,
        segmentTitle: typeof segmentTitle === 'string' && segmentTitle.trim() ? segmentTitle.trim() : '当前视频片段',
        clipStart: typeof start === 'number' && Number.isFinite(start) ? start : 0,
        clipEnd:
          typeof end === 'number' && Number.isFinite(end) ? end : media.probe.duration,
        regions: Array.isArray(regions) ? regions : [],
        transcriptSegments: Array.isArray(transcriptSegments) ? transcriptSegments : [],
        tempRootDir: EXPORT_DIR,
      });

      res.json({ intro });
    } catch (err) {
      const status = getApiErrorStatus(err);
      const message = err instanceof Error ? err.message : '生成视频介绍失败';
      res.status(status >= 400 && status < 500 ? status : 500).json({ error: message });
    }
  });

  app.get('/api/media/documentary-providers', (_req, res) => {
    const geminiConfigured = Boolean((process.env.GEMINI_API_KEY || '').trim());
    const siliconFlowConfigured = Boolean((process.env.SILICONFLOW_API_KEY || '').trim());
    const falConfigured = Boolean((process.env.FAL_KEY || '').trim());
    const localConfigured = Boolean(resolveLocalImageEndpoints(process.env.LOCAL_IMAGE_API_URL));
    res.json({
      providers: buildProviderStatusList({
        gemini: geminiConfigured,
        siliconflow: siliconFlowConfigured,
        fal: falConfigured,
        local: localConfigured,
      }),
    });
  });

  app.post('/api/media/test-local-image-provider', async (req, res) => {
    const clientOverrideUrl =
      req.body && typeof (req.body as { localImageApiUrl?: unknown }).localImageApiUrl === 'string'
        ? (req.body as { localImageApiUrl: string }).localImageApiUrl
        : undefined;
    const resolution = resolveEffectiveLocalImageApiUrl({
      envUrl: process.env.LOCAL_IMAGE_API_URL,
      clientOverrideUrl,
    });
    if (!resolution.ok || !resolution.url) {
      res.status(400).json({
        ok: false,
        message: resolution.error || '未配置有效的本地生图或内网穿透地址',
      });
      return;
    }
    const result = await probeLocalImageServer({
      localImageApiUrl: resolution.url,
      localImageModel: (process.env.LOCAL_IMAGE_MODEL || '').trim(),
      localImageApiKey: (process.env.LOCAL_IMAGE_API_KEY || '').trim(),
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.get('/api/media/documentary-voice-preview/:voiceMode', async (req, res) => {
    const voiceMode = normalizeDocumentaryVoiceMode(req.params.voiceMode);
    if (!isAiVoiceMode(voiceMode)) {
      res.status(400).json({ error: '原声模式无需 AI 试听' });
      return;
    }
    const ttsAi = getGeminiTtsClient();
    if (!ttsAi) {
      res.status(400).json({ error: '未检测到有效的 GEMINI_API_KEY，无法试听 AI 配音' });
      return;
    }
    try {
      const wavBuf = await synthesizeDocumentaryVoiceSample(ttsAi, voiceMode);
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuf.length));
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(wavBuf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 音色试听生成失败';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/media/generate-documentary/start', async (req, res) => {
    const {
      fileId,
      title,
      regions,
      clipStart,
      clipEnd,
      aspectRatio,
      aspectFit,
      colorMode,
      density,
      imageProvider,
      voiceMode,
      coverId,
      transcriptSegments,
      localImageApiUrl: clientLocalImageApiUrl,
    } = (req.body || {}) as {
      fileId?: string;
      title?: string;
      regions?: AudioRegion[];
      clipStart?: number;
      clipEnd?: number;
      aspectRatio?: ExportAspectRatio;
      aspectFit?: AspectFitMode;
      colorMode?: DocumentaryColorMode;
      density?: DocumentaryDensity;
      imageProvider?: DocumentaryImageProvider;
      voiceMode?: DocumentaryVoiceMode;
      coverId?: string;
      transcriptSegments?: TranscriptSegment[];
      localImageApiUrl?: string;
    };

    if (!fileId) {
      res.status(400).json({ error: '缺少 fileId 参数' });
      return;
    }

    const ai = getGeminiClient();
    const ttsAi = getGeminiTtsClient();
    if (!ai || !ttsAi) {
      res.status(400).json({
        error: '未检测到有效的 GEMINI_API_KEY，请在上方或环境变量中完成计费 API Key 配置后重试。',
      });
      return;
    }

    const resolvedProvider: DocumentaryImageProvider = 'gemini';
    const resolvedVoiceMode = normalizeDocumentaryVoiceMode(voiceMode);

    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始音视频文件，请重新拖入文件后再试' });
        return;
      }
      if (!media.probe.hasAudio) {
        res.status(400).json({ error: '该文件不包含有效音轨，无法根据语音内容生成纪录片画面' });
        return;
      }

      const validRegions = Array.isArray(regions) ? regions : [];
      const hasBounds = clipStart !== undefined && clipEnd !== undefined;
      if (hasBounds) {
        const span = Number(clipEnd) - Number(clipStart);
        if (!Number.isFinite(span) || span < 0.2) {
          res.status(400).json({ error: '选段时长过短（至少需 0.2 秒）' });
          return;
        }
      }

      const resolvedColorMode: DocumentaryColorMode =
        colorMode === 'color' ? 'color' : 'bw';
      const resolvedDensity: DocumentaryDensity = 'detailed';
      const coverRecord = resolveCoverRecord(coverId);
      const coverImagePath =
        coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;
      const coverPreviewUrl = coverImagePath && coverId ? `/api/media/cover/${coverId}` : undefined;
      const validTranscript = Array.isArray(transcriptSegments)
        ? transcriptSegments.filter(
            (s): s is TranscriptSegment =>
              Boolean(s) &&
              typeof s.text === 'string' &&
              s.text.trim().length > 0 &&
              Number.isFinite(Number(s.start)) &&
              Number.isFinite(Number(s.end)),
          )
        : [];

      const { jobId } = startDocumentaryJob({
        ai,
        ttsAi,
        media,
        fileId,
        title,
        regions: validRegions,
        clipStart: hasBounds ? Number(clipStart) : undefined,
        clipEnd: hasBounds ? Number(clipEnd) : undefined,
        aspectRatio: aspectRatio || '9:16',
        aspectFit: aspectFit || 'contain',
        colorMode: resolvedColorMode,
        density: resolvedDensity,
        imageProvider: resolvedProvider,
        voiceMode: resolvedVoiceMode,
        providerSecrets: {},
        coverImagePath,
        coverPreviewUrl,
        transcriptSegments: validTranscript,
        uploadDir: UPLOAD_DIR,
        exportDir: EXPORT_DIR,
        exportRegistry,
      });

      res.json({ jobId });
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动 AI 纪录片生成失败';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/media/generate-documentary/status/:jobId', (req, res) => {
    const status = getDocumentaryJobStatus(req.params.jobId);
    if (!status) {
      res.status(404).json({ error: '生成任务不存在或已清理' });
      return;
    }
    res.json(status);
  });

  app.post('/api/media/generate-documentary/cancel/:jobId', (req, res) => {
    const ok = cancelDocumentaryJob(req.params.jobId);
    res.json({ ok });
  });

  const resolveExportedMedia = (exportId: string): ExportedMedia | null => {
    const existing = exportRegistry.get(exportId);
    if (existing && fs.existsSync(existing.path)) {
      return existing;
    }
    if (!SAFE_FILE_ID_RE.test(exportId)) {
      return null;
    }
    const fallbackMp4 = path.join(EXPORT_DIR, `${exportId}.mp4`);
    if (fs.existsSync(fallbackMp4) && fs.statSync(fallbackMp4).isFile()) {
      return {
        path: fallbackMp4,
        fileName: `${exportId}.mp4`,
        mimeType: 'video/mp4',
      };
    }
    return null;
  };

  app.get('/api/media/export-preview/:exportId', (req, res) => {
    const item = resolveExportedMedia(req.params.exportId);
    if (!item) {
      res.status(404).json({ error: '导出文件不存在或已清理' });
      return;
    }

    const absPath = path.resolve(item.path);
    const stats = fs.statSync(absPath);
    const totalSize = stats.size;
    const mimeType = item.mimeType || 'video/mp4';

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(totalSize));
      res.status(200).end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const slice = parseCappedByteRange(rangeHeader, totalSize, DEFAULT_MEDIA_CHUNK_BYTES);
      if (!slice) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${slice.start}-${slice.end}/${slice.totalSize}`);
      res.setHeader('Content-Length', String(slice.length));
      fs.createReadStream(absPath, { start: slice.start, end: slice.end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(absPath).pipe(res);
  });

  app.get('/api/media/export-chunk/:exportId', (req, res) => {
    const item = resolveExportedMedia(req.params.exportId);
    if (!item) {
      res.status(404).json({ error: '导出文件不存在或已清理' });
      return;
    }

    const absPath = path.resolve(item.path);
    const totalSize = fs.statSync(absPath).size;
    const slice = resolveQueryChunkSlice(
      req.query.start,
      req.query.length,
      totalSize,
      DEFAULT_MEDIA_CHUNK_BYTES,
    );
    if (!slice) {
      res.status(416).json({ error: '请求的分片偏移超出文件范围' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(slice.length));
    res.setHeader('X-Total-Size', String(slice.totalSize));
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(absPath, { start: slice.start, end: slice.end }).pipe(res);
  });

  app.get('/api/media/download/:exportId', (req, res) => {
    const item = resolveExportedMedia(req.params.exportId);
    if (!item) {
      res.status(404).json({ error: '导出文件不存在或已清理' });
      return;
    }

    const absPath = path.resolve(item.path);
    const totalSize = fs.statSync(absPath).size;
    const asciiFallback = item.fileName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || 'export.mp4';
    const encodedName = encodeURIComponent(item.fileName);

    res.setHeader('Content-Type', item.mimeType || 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
    );

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const slice = parseCappedByteRange(rangeHeader, totalSize, DEFAULT_MEDIA_CHUNK_BYTES);
      if (!slice) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${slice.start}-${slice.end}/${slice.totalSize}`);
      res.setHeader('Content-Length', String(slice.length));
      fs.createReadStream(absPath, { start: slice.start, end: slice.end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(absPath).pipe(res);
  });

  // Ensure unmatched /api/* routes and Express errors always return JSON (never HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '请求的接口不存在' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (req.path.startsWith('/api')) {
        const message = err instanceof Error ? err.message : '服务器处理请求时出错';
        res.status(400).json({ error: message });
        return;
      }
      next(err);
    },
  );

  // Serve public assets (including /sample-demo.mp4)
  app.use(express.static(path.resolve(process.cwd(), 'public')));

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
