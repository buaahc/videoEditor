import { clampRegion, roundTime } from './timelineMath.ts';
import type {
  AspectFitMode,
  AudioRegion,
  EditMode,
  ExportAspectRatio,
  SplitSegmentInput,
  TranscriptSegment,
  VideoProbeInfo,
} from './types.ts';

export const PROJECT_FORMAT_ID = 'voiceblur-project' as const;
export const PROJECT_FORMAT_VERSION = 1 as const;
export const PROJECT_FILE_EXTENSION = '.vbproj';
export const PROJECT_ENVELOPE_MAGIC = 'VBPROJ1';

const INTEGRITY_SALT = 'VoiceBlurStudio#2026!IntegrityKey';

const VALID_EDIT_MODES: ReadonlySet<EditMode> = new Set([
  'muffle',
  'beep',
  'mute',
  'cut',
  'bypass',
]);

const VALID_ASPECT_RATIOS: ReadonlySet<ExportAspectRatio> = new Set([
  'original',
  '9:16',
  '16:9',
  '3:4',
  '4:3',
  '1:1',
]);

export interface ProjectSourceVideoMeta {
  fileId?: string;
  fileName: string;
  /** Detailed video path (user-provided local path, relative path, or filename) */
  filePath: string;
  /** Server-side cached video path for automatic reloading */
  serverPath?: string;
  fileSize: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasVideo?: boolean;
  isDemo?: boolean;
}

export interface ProjectExportSegmentRecord {
  id: string;
  title: string;
  start: number;
  end: number;
  coverName?: string;
  coverMimeType?: string;
  coverDataUrl?: string;
}

export interface VoiceBlurProjectFile {
  format: typeof PROJECT_FORMAT_ID;
  version: typeof PROJECT_FORMAT_VERSION;
  savedAt: string;
  sourceVideo: ProjectSourceVideoMeta;
  regions: AudioRegion[];
  transcript: TranscriptSegment[];
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  exportSegments: ProjectExportSegmentRecord[];
}

export interface SerializeProjectInput {
  probe: VideoProbeInfo;
  regions: AudioRegion[];
  transcript: TranscriptSegment[];
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  exportSegments: SplitSegmentInput[];
  savedAt?: string;
}

export function buildDefaultProjectBaseName(videoFileName: string): string {
  const trimmed = (videoFileName || '未命名视频').trim();
  const base = trimmed.replace(/\.[^./\\]+$/, '') || '未命名视频';
  const safeBase = base.replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名视频';
  return `${safeBase}_工程`;
}

export function buildProjectFileName(videoFileName: string): string {
  return `${buildDefaultProjectBaseName(videoFileName)}${PROJECT_FILE_EXTENSION}`;
}

export function isProjectFileName(fileName: string): boolean {
  return (fileName || '').trim().toLowerCase().endsWith(PROJECT_FILE_EXTENSION);
}

export function normalizeProjectFileName(rawName: string, fallbackVideoName: string): string {
  let cleaned = (rawName || '').trim();
  const lower = cleaned.toLowerCase();
  if (lower.endsWith('.vbproj.json')) {
    cleaned = cleaned.slice(0, -'.vbproj.json'.length);
  } else if (lower.endsWith(PROJECT_FILE_EXTENSION)) {
    cleaned = cleaned.slice(0, -PROJECT_FILE_EXTENSION.length);
  } else if (lower.endsWith('.json')) {
    cleaned = cleaned.slice(0, -'.json'.length);
  }
  cleaned = cleaned.replace(/[\\/:*?"<>|]/g, '_').replace(/\.+$/, '').trim();
  const base = cleaned || buildDefaultProjectBaseName(fallbackVideoName);
  return `${base}${PROJECT_FILE_EXTENSION}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function computeIntegrityTag(payloadBytes: Uint8Array): string {
  const saltBytes = new TextEncoder().encode(INTEGRITY_SALT);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;

  const mix = (byte: number) => {
    h1 ^= byte;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (byte + ((h1 >>> 16) & 0xff)) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
  };

  for (let i = 0; i < saltBytes.length; i++) mix(saltBytes[i]);
  for (let i = 0; i < payloadBytes.length; i++) mix(payloadBytes[i]);
  for (let i = saltBytes.length - 1; i >= 0; i--) mix(saltBytes[i]);

  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function xorWithDerivedKeystream(input: Uint8Array, tagHex: string): Uint8Array {
  const seed = new TextEncoder().encode(`${INTEGRITY_SALT}:${tagHex}`);
  const out = new Uint8Array(input.length);
  let state = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    state = (Math.imul(state ^ seed[i], 0x85ebca6b) + 0xc2b2ae35) >>> 0;
  }
  for (let i = 0; i < input.length; i++) {
    state = (Math.imul(state ^ (i & 0xff), 0x27d4eb2d) + 0x165667b1) >>> 0;
    const keyByte = ((state >>> 24) ^ (state >>> 8) ^ seed[i % seed.length]) & 0xff;
    out[i] = input[i] ^ keyByte;
  }
  return out;
}

export function encodeProjectFile(project: VoiceBlurProjectFile): string {
  const rawBytes = new TextEncoder().encode(JSON.stringify(project));
  const tag = computeIntegrityTag(rawBytes);
  const cipherBytes = xorWithDerivedKeystream(rawBytes, tag);
  return `${PROJECT_ENVELOPE_MAGIC}.${tag}.${bytesToBase64(cipherBytes)}`;
}

export function decodeProjectFile(rawContent: string): VoiceBlurProjectFile {
  const trimmed = (rawContent || '').trim();
  if (!trimmed.startsWith(`${PROJECT_ENVELOPE_MAGIC}.`)) {
    throw new Error(
      `文件校验失败：不是有效的声影局部模糊工程文件（仅支持本应用导出的 ${PROJECT_FILE_EXTENSION} 工程文件，无法直接导入普通 JSON 文件）`,
    );
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || !/^[0-9a-f]{16}$/.test(parts[1]) || !parts[2]) {
    throw new Error('工程文件格式签名异常或已损坏，无法导入');
  }

  const [, expectedTag, encodedPayload] = parts;
  let cipherBytes: Uint8Array;
  try {
    cipherBytes = base64ToBytes(encodedPayload);
  } catch {
    throw new Error('工程文件解码失败：文件内容可能已损坏');
  }

  const plainBytes = xorWithDerivedKeystream(cipherBytes, expectedTag);
  const actualTag = computeIntegrityTag(plainBytes);
  if (actualTag !== expectedTag) {
    throw new Error('工程文件完整性校验未通过：文件可能已被修改或损坏，无法导入');
  }

  let jsonText: string;
  try {
    jsonText = new TextDecoder('utf-8', { fatal: true }).decode(plainBytes);
  } catch {
    throw new Error('工程文件内容编码异常，无法导入');
  }

  return parseProjectFile(jsonText);
}

export function formatProjectVideoPath(meta: ProjectSourceVideoMeta): string {
  const local = (meta.filePath || '').trim();
  if (local) return local;
  const server = (meta.serverPath || '').trim();
  if (server) return server;
  return meta.fileName || '未知视频文件';
}

export function serializeProjectFile(input: SerializeProjectInput): VoiceBlurProjectFile {
  const resolvedLocalPath =
    (input.probe.localPath || '').trim() || input.probe.fileName;
  return {
    format: PROJECT_FORMAT_ID,
    version: PROJECT_FORMAT_VERSION,
    savedAt: input.savedAt ?? new Date().toISOString(),
    sourceVideo: {
      ...(input.probe.fileId ? { fileId: input.probe.fileId } : {}),
      fileName: input.probe.fileName,
      filePath: resolvedLocalPath,
      ...(input.probe.serverPath ? { serverPath: input.probe.serverPath } : {}),
      fileSize: input.probe.fileSize,
      duration: roundTime(input.probe.duration),
      width: input.probe.width,
      height: input.probe.height,
      fps: input.probe.fps,
      ...(input.probe.hasVideo === false ? { hasVideo: false } : {}),
      ...(input.probe.isDemo ? { isDemo: true } : {}),
    },
    regions: input.regions.map((r) => ({
      id: r.id,
      start: roundTime(r.start),
      end: roundTime(r.end),
      mode: r.mode,
      label: r.label,
      intensity: r.intensity,
      fadeMs: r.fadeMs,
      ...(r.source ? { source: r.source } : {}),
    })),
    transcript: input.transcript.map((t) => ({
      id: t.id,
      start: roundTime(t.start),
      end: roundTime(t.end),
      text: t.text,
    })),
    aspectRatio: input.aspectRatio,
    aspectFit: input.aspectFit,
    exportSegments: input.exportSegments.map((s) => ({
      id: s.id,
      title: s.title,
      start: roundTime(s.start),
      end: roundTime(s.end),
      ...(s.coverName ? { coverName: s.coverName } : {}),
      ...(s.coverMimeType ? { coverMimeType: s.coverMimeType } : {}),
      ...(s.coverDataUrl ? { coverDataUrl: s.coverDataUrl } : {}),
    })),
  };
}

export function parseProjectFile(rawJson: string): VoiceBlurProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('工程文件格式无效（不是合法的 JSON 文件）');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('工程文件内容无效');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format !== PROJECT_FORMAT_ID) {
    throw new Error(`不支持的工程文件类型，请选择本应用导出的 ${PROJECT_FILE_EXTENSION} 工程文件`);
  }
  if (obj.version !== PROJECT_FORMAT_VERSION) {
    throw new Error(`不支持的工程文件版本（v${String(obj.version ?? '未知')}）`);
  }

  const src = obj.sourceVideo as Record<string, unknown> | undefined;
  if (!src || typeof src !== 'object' || typeof src.fileName !== 'string') {
    throw new Error('工程文件缺少源视频信息');
  }

  const parsedFileName = src.fileName.trim() || '未知视频.mp4';
  const parsedFilePath =
    typeof src.filePath === 'string' && src.filePath.trim()
      ? src.filePath.trim()
      : parsedFileName;

  const sourceVideo: ProjectSourceVideoMeta = {
    ...(typeof src.fileId === 'string' && src.fileId.trim() ? { fileId: src.fileId.trim() } : {}),
    fileName: parsedFileName,
    filePath: parsedFilePath,
    ...(typeof src.serverPath === 'string' && src.serverPath.trim()
      ? { serverPath: src.serverPath.trim() }
      : {}),
    fileSize: Number.isFinite(Number(src.fileSize)) ? Math.max(0, Number(src.fileSize)) : 0,
    duration: Number.isFinite(Number(src.duration)) ? Math.max(0, Number(src.duration)) : 0,
    width: Number.isFinite(Number(src.width)) ? Math.max(0, Number(src.width)) : 0,
    height: Number.isFinite(Number(src.height)) ? Math.max(0, Number(src.height)) : 0,
    fps: Number.isFinite(Number(src.fps)) && Number(src.fps) > 0 ? Number(src.fps) : 30,
    ...(src.hasVideo === false ? { hasVideo: false } : {}),
    ...(src.isDemo === true ? { isDemo: true } : {}),
  };

  const rawRegions = Array.isArray(obj.regions) ? obj.regions : [];
  const regions: AudioRegion[] = [];
  for (let i = 0; i < rawRegions.length; i++) {
    const item = rawRegions[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const modeCandidate = String(item.mode || 'muffle') as EditMode;
    const mode: EditMode = VALID_EDIT_MODES.has(modeCandidate) ? modeCandidate : 'muffle';
    const intensityNum = Number(item.intensity);
    const fadeNum = Number(item.fadeMs);
    regions.push({
      id: typeof item.id === 'string' && item.id ? item.id : `r-import-${i}`,
      start: Math.max(0, roundTime(start)),
      end: Math.max(0, roundTime(end)),
      mode,
      label: typeof item.label === 'string' ? item.label : '',
      intensity: Number.isFinite(intensityNum)
        ? Math.max(0.1, Math.min(1, intensityNum))
        : 0.85,
      fadeMs: Number.isFinite(fadeNum) ? Math.max(0, Math.min(500, fadeNum)) : 25,
      source: item.source === 'ai' ? 'ai' : 'manual',
    });
  }

  const rawTranscript = Array.isArray(obj.transcript) ? obj.transcript : [];
  const transcript: TranscriptSegment[] = [];
  for (let i = 0; i < rawTranscript.length; i++) {
    const item = rawTranscript[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    transcript.push({
      id: typeof item.id === 'string' && item.id ? item.id : `t-import-${i}`,
      start: Math.max(0, roundTime(start)),
      end: Math.max(0, roundTime(end)),
      text: typeof item.text === 'string' ? item.text : '',
    });
  }

  const ratioCandidate = String(obj.aspectRatio || 'original') as ExportAspectRatio;
  const aspectRatio: ExportAspectRatio = VALID_ASPECT_RATIOS.has(ratioCandidate)
    ? ratioCandidate
    : 'original';
  const aspectFit: AspectFitMode = obj.aspectFit === 'cover' ? 'cover' : 'contain';

  const rawSegments = Array.isArray(obj.exportSegments) ? obj.exportSegments : [];
  const exportSegments: ProjectExportSegmentRecord[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const item = rawSegments[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    exportSegments.push({
      id: typeof item.id === 'string' && item.id ? item.id : `seg-import-${i}`,
      title: typeof item.title === 'string' && item.title.trim() ? item.title : `视频${i}`,
      start: Math.max(0, roundTime(start)),
      end: Math.max(0, roundTime(end)),
      ...(typeof item.coverName === 'string' && item.coverName
        ? { coverName: item.coverName }
        : {}),
      ...(typeof item.coverMimeType === 'string' && item.coverMimeType
        ? { coverMimeType: item.coverMimeType }
        : {}),
      ...(typeof item.coverDataUrl === 'string' &&
      item.coverDataUrl.startsWith('data:image/')
        ? { coverDataUrl: item.coverDataUrl }
        : {}),
    });
  }

  return {
    format: PROJECT_FORMAT_ID,
    version: PROJECT_FORMAT_VERSION,
    savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
    sourceVideo,
    regions,
    transcript,
    aspectRatio,
    aspectFit,
    exportSegments,
  };
}

export interface ReconciledProjectState {
  regions: AudioRegion[];
  transcript: TranscriptSegment[];
  exportSegments: SplitSegmentInput[];
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  durationMismatch: boolean;
}

export function reconcileProjectForDuration(
  project: VoiceBlurProjectFile,
  targetDuration: number,
): ReconciledProjectState {
  const safeDuration = Math.max(0.1, roundTime(targetDuration));
  const durationMismatch =
    project.sourceVideo.duration > 0 &&
    Math.abs(project.sourceVideo.duration - safeDuration) > 0.5;

  const regions: AudioRegion[] = project.regions
    .filter((r) => r.start < safeDuration - 0.05)
    .map((r) => {
      const clamped = clampRegion(r.start, Math.min(r.end, safeDuration), safeDuration, 0.05);
      return {
        ...r,
        start: clamped.start,
        end: clamped.end,
      };
    })
    .sort((a, b) => a.start - b.start);

  const transcript: TranscriptSegment[] = project.transcript
    .filter((t) => t.start < safeDuration - 0.05)
    .map((t) => ({
      ...t,
      start: Math.max(0, roundTime(t.start)),
      end: Math.min(safeDuration, roundTime(t.end)),
    }))
    .filter((t) => t.end > t.start);

  const validSegments: SplitSegmentInput[] = project.exportSegments
    .filter((s) => s.start < safeDuration - 0.05)
    .map((s) => {
      const clamped = clampRegion(s.start, Math.min(s.end, safeDuration), safeDuration, 0.05);
      return {
        id: s.id,
        title: s.title,
        start: clamped.start,
        end: clamped.end,
        coverName: s.coverName,
        coverMimeType: s.coverMimeType,
        coverDataUrl: s.coverDataUrl,
        coverPreviewUrl: s.coverDataUrl,
      };
    });

  const exportSegments: SplitSegmentInput[] =
    validSegments.length > 0
      ? validSegments
      : [
          {
            id: 'seg-default-0',
            title: '视频0',
            start: 0,
            end: safeDuration,
          },
        ];

  return {
    regions,
    transcript,
    exportSegments,
    aspectRatio: project.aspectRatio,
    aspectFit: project.aspectFit,
    durationMismatch,
  };
}
