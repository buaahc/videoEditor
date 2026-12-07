import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI, Type } from '@google/genai';
import { buildFfmpegArgs } from './src/lib/ffmpegBuilder.ts';
import type {
  AspectFitMode,
  AudioRegion,
  BatchExportItemResult,
  ExportAspectRatio,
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

const mediaRegistry = new Map<string, RegisteredMedia>();
const exportRegistry = new Map<string, ExportedMedia>();
const coverRegistry = new Map<string, RegisteredCover>();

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
  const { stdout } = await execFileAsync('ffprobe', [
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
    const { fileId, serverPath, fileName, isDemo } = (req.body || {}) as {
      fileId?: unknown;
      serverPath?: unknown;
      fileName?: unknown;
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
          : 'restored_video.mp4';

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
      const resolvedFileId = safeFileId || crypto.randomUUID();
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
      if (!foundFilePath && safeFileId && fs.existsSync(UPLOAD_DIR)) {
        const entries = fs.readdirSync(UPLOAD_DIR);
        const matched = entries.find(
          (entry) => entry.startsWith(`${safeFileId}.`) && !entry.endsWith('_asr.mp3'),
        );
        if (matched) {
          const confined = resolveConfinedUploadPath(path.join(UPLOAD_DIR, matched));
          if (confined) {
            foundFilePath = confined;
          }
        }
      }

      if (!foundFilePath) {
        res.status(404).json({
          error:
            '无法自动读取原视频文件（文件可能已移动、删除或服务端缓存已清理），请根据下方提示路径手动拖入原视频。',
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
      const message = err instanceof Error ? err.message : '自动读取原视频失败';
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

  app.get('/api/media/stream/:fileId', async (req, res) => {
    const fileId = req.params.fileId;
    if (fileId === DEMO_FILE_ID) {
      await ensureDemoRegistered();
    }
    const media = mediaRegistry.get(fileId);
    if (!media || !fs.existsSync(media.path)) {
      res.status(404).json({ error: '找不到该视频资源' });
      return;
    }
    res.sendFile(path.resolve(media.path));
  });

  app.post('/api/media/transcribe', async (req, res) => {
    const { fileId } = req.body as { fileId?: string };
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
          '未检测到 GEMINI_API_KEY。您可以在右上角设置面板配置密钥以启用智能识别，或直接点击波形时间轴手动拖选模糊区间。',
      });
      return;
    }

    const tempAudioPath = path.join(UPLOAD_DIR, `${fileId}_asr.mp3`);
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        media.path,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        tempAudioPath,
      ]);
      const audioBytes = fs.readFileSync(tempAudioPath);
      const base64Audio = audioBytes.toString('base64');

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
              text:
                '请仔细听这段音频，按短句或词组切分并逐段转录语音内容（保留专有名词、人名等原文），给出每段准确的开始秒数(start)与结束秒数(end)。要求时间精准贴合说话起止点。',
            },
          ],
        },
        config: {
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
      const parsed = JSON.parse(rawJson) as {
        segments?: Array<{ start: number; end: number; text: string }>;
      };
      const segments: TranscriptSegment[] = (parsed.segments || [])
        .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
        .map((s, idx) => ({
          id: `asr-${idx}-${Date.now()}`,
          start: Math.max(0, Math.round(s.start * 100) / 100),
          end: Math.min(media.probe.duration, Math.round(s.end * 100) / 100),
          text: String(s.text || '').trim(),
        }));

      res.json({ segments });
    } catch (err) {
      const message = err instanceof Error ? err.message : '语音识别失败';
      res.status(500).json({ error: `语音识别失败：${message}` });
    } finally {
      fs.rmSync(tempAudioPath, { force: true });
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
      await execFileAsync('ffmpeg', [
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
    const item = coverRegistry.get(req.params.coverId);
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).json({ error: '封面图片不存在' });
      return;
    }
    res.setHeader('Content-Type', item.mimeType);
    res.sendFile(path.resolve(item.path));
  });

  app.post('/api/media/export', async (req, res) => {
    const { fileId, regions, aspectRatio, aspectFit, coverId } = req.body as {
      fileId?: string;
      regions?: AudioRegion[];
      aspectRatio?: ExportAspectRatio;
      aspectFit?: AspectFitMode;
      coverId?: string;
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
        res.status(404).json({ error: '找不到原始视频文件，请重新拖入视频' });
        return;
      }

      const validRegions = Array.isArray(regions) ? regions : [];
      const coverRecord = coverId ? coverRegistry.get(coverId) : undefined;
      const coverImagePath =
        coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

      const isAudioOnly = media.probe.hasVideo === false;
      const outExt = '.mp4';
      const outMime = 'video/mp4';

      const exportId = crypto.randomUUID();
      const baseName = path.basename(media.originalName, path.extname(media.originalName));
      const outFileName = `${baseName}_局部处理${outExt}`;
      const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

      const plan = buildFfmpegArgs({
        inputPath: media.path,
        outputPath: outPath,
        duration: media.probe.duration,
        hasVideo: !isAudioOnly,
        hasAudio: media.probe.hasAudio,
        regions: validRegions,
        aspectRatio: aspectRatio || 'original',
        aspectFit: aspectFit || 'contain',
        coverImagePath,
      });

      await execFileAsync('ffmpeg', plan.args, { maxBuffer: 10 * 1024 * 1024 });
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
    }
  });

  app.post('/api/media/export-batch', async (req, res) => {
    const { fileId, regions, aspectRatio, aspectFit, segments } = req.body as {
      fileId?: string;
      regions?: AudioRegion[];
      aspectRatio?: ExportAspectRatio;
      aspectFit?: AspectFitMode;
      segments?: SplitSegmentInput[];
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

    try {
      if (fileId === DEMO_FILE_ID) {
        await ensureDemoRegistered();
      }
      const media = mediaRegistry.get(fileId);
      if (!media || !fs.existsSync(media.path)) {
        res.status(404).json({ error: '找不到原始视频文件，请重新拖入视频' });
        return;
      }

      const isAudioOnly = media.probe.hasVideo === false;
      const outExt = '.mp4';
      const outMime = 'video/mp4';

      const validRegions = Array.isArray(regions) ? regions : [];
      const baseName = path.basename(media.originalName, path.extname(media.originalName));
      const results: BatchExportItemResult[] = [];

      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const cleanTitle =
          (seg.title || `片段_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_').trim() || `片段_${i + 1}`;
        const coverRecord = seg.coverId ? coverRegistry.get(seg.coverId) : undefined;
        const coverImagePath =
          coverRecord && fs.existsSync(coverRecord.path) ? coverRecord.path : undefined;

        const exportId = crypto.randomUUID();
        const outFileName = `${baseName}_${cleanTitle}${outExt}`;
        const outPath = path.join(EXPORT_DIR, `${exportId}${outExt}`);

        const plan = buildFfmpegArgs({
          inputPath: media.path,
          outputPath: outPath,
          duration: media.probe.duration,
          hasVideo: !isAudioOnly,
          hasAudio: media.probe.hasAudio,
          regions: validRegions,
          clipStart: Number(seg.start),
          clipEnd: Number(seg.end),
          aspectRatio: aspectRatio || 'original',
          aspectFit: aspectFit || 'contain',
          coverImagePath,
        });

        await execFileAsync('ffmpeg', plan.args, { maxBuffer: 10 * 1024 * 1024 });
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
    }
  });

  app.get('/api/media/export-preview/:exportId', (req, res) => {
    const item = exportRegistry.get(req.params.exportId);
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).json({ error: '导出文件不存在或已清理' });
      return;
    }
    res.setHeader('Content-Type', item.mimeType || 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.resolve(item.path));
  });

  app.get('/api/media/download/:exportId', (req, res) => {
    const item = exportRegistry.get(req.params.exportId);
    if (!item || !fs.existsSync(item.path)) {
      res.status(404).json({ error: '导出文件不存在或已清理' });
      return;
    }
    res.setHeader('Content-Type', item.mimeType || 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');
    res.download(path.resolve(item.path), item.fileName);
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
