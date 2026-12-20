import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { DropzoneView } from './components/DropzoneView.tsx';
import {
  ExportModal,
  type BatchExportRequest,
  type SingleExportRequest,
} from './components/ExportModal.tsx';
import { ExportSegmentsPanel } from './components/ExportSegmentsPanel.tsx';
import { InspectorPanel } from './components/InspectorPanel.tsx';
import { SaveProjectModal, type SaveProjectResultInfo } from './components/SaveProjectModal.tsx';
import { TimelinePanel } from './components/TimelinePanel.tsx';
import { TopBar } from './components/TopBar.tsx';
import { TranscriptPanel } from './components/TranscriptPanel.tsx';
import { VideoIntroModal } from './components/VideoIntroModal.tsx';
import { VideoMonitor } from './components/VideoMonitor.tsx';
import {
  getAttachedAudioContextState,
  isAudioGraphAttached,
  unlockProcessedAudio,
  useProcessedAudio,
  type RangePlaybackContext,
} from './hooks/useProcessedAudio.ts';
import {
  describePlaybackStall,
  needsAudioGraphProcessing,
  needsMediaTimeSeek,
  shouldFallbackToNativePlayback,
  type PlaybackStallInfo,
} from './lib/audioPlayback.ts';
import {
  buildProjectFileName,
  decodeProjectFile,
  encodeProjectFile,
  ensureProjectFileWritePermission,
  formatProjectVideoPath,
  isProjectFileName,
  isSaveProjectAsShortcut,
  isSaveProjectShortcut,
  normalizeProjectFileName,
  PROJECT_FILE_EXTENSION,
  reconcileProjectForDuration,
  serializeProjectFile,
  type ProjectFileHandle,
  type VoiceBlurProjectFile,
} from './lib/projectFile.ts';
import {
  checkOrRequestMediaReadPermission,
  findRememberedMediaHandle,
  formatProjectSavedNotice,
  loadProjectPathMemo,
  removeRememberedMediaHandle,
  saveProjectPathMemo,
  saveRememberedMediaHandle,
  type RememberedMediaEntry,
} from './lib/mediaHandleStore.ts';
import {
  appendSelectionSlot,
  createDefaultSelectionSlots,
  duplicateSelectionSlot,
  isSlotRangeValid,
  MAX_SELECTION_SLOTS,
  removeSelectionSlot,
  reorderSelectionSlots,
  resolveSlotPlaybackStart,
  resolveSlotTargetSegmentId,
  syncLinkedRegionRange,
  syncProcessSlotFromRegion,
  toggleSlotLockById,
  unlinkRegionFromSlots,
  updateEditableSlotById,
  updateSlotById,
  type RangeSelectionSlot,
  type SelectionSlotTab,
} from './lib/selectionSlots.ts';
import {
  findGeneratedDocumentaryForRange,
  normalizeDocumentaryRange,
  resolveDocumentaryCoverForRange,
  upsertGeneratedDocumentaryEntry,
  type GeneratedDocumentaryEntry,
} from './lib/documentaryCache.ts';
import { projectTranscriptForSegment } from './lib/documentaryPlanner.ts';
import {
  appendSplitSegment,
  applyRangeToSegmentBounds,
  clampRegion,
  resolveCutPlaybackAction,
  roundTime,
} from './lib/timelineMath.ts';
import { mergeTranscriptSegments } from './lib/transcriptParser.ts';
import type {
  AspectFitMode,
  AudioRegion,
  BatchExportItemResult,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentaryJobStatusResponse,
  DocumentaryVoiceMode,
  EditMode,
  ExportAspectRatio,
  ExportJobStatusResponse,
  ExportResult,
  SegmentVideoIntro,
  SplitSegmentInput,
  TranscriptSegment,
  VideoProbeInfo,
} from './lib/types.ts';
import { computeNextPollDelayMs, isTransientPollStatus } from './lib/exportProgress.ts';
import { extractWaveformFromUrl, fetchServerWaveform } from './lib/waveform.ts';

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function parseJsonSafe<T>(res: Response, fallbackMsg: string): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (res.status === 413) {
      throw new Error('单次请求体积超出限制（HTTP 413），请重试');
    }
    throw new Error(`${fallbackMsg}（HTTP ${res.status}）`);
  }
}

async function encodeCoverImageToJson(file: File): Promise<{
  fileName: string;
  mimeType: string;
  dataBase64: string;
}> {
  if (
    file.size <= 1.8 * 1024 * 1024 &&
    (file.type === 'image/png' || file.type === 'image/jpeg')
  ) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取封面图片失败'));
      reader.readAsDataURL(file);
    });
    return {
      fileName: file.name,
      mimeType: file.type,
      dataBase64: dataUrl,
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取该图片文件，请选择有效的 PNG/JPG/WebP 图片'));
      el.src = objectUrl;
    });

    const maxEdge = 1920;
    const scale = Math.min(1, maxEdge / Math.max(1, img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('浏览器画布初始化失败');
    }
    ctx.drawImage(img, 0, 0, width, height);

    let outMime = 'image/png';
    let dataUrl = canvas.toDataURL('image/png');
    if (dataUrl.length > 2.5 * 1024 * 1024) {
      outMime = 'image/jpeg';
      dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    }

    return {
      fileName: file.name,
      mimeType: outMime,
      dataBase64: dataUrl,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchImageUrlAsDataUrl(
  url: string,
): Promise<{ dataUrl: string; mimeType: string } | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取封面图片失败'));
      reader.readAsDataURL(blob);
    });
    return { dataUrl, mimeType: blob.type || 'image/png' };
  } catch {
    return null;
  }
}

const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024; // 2MB per chunk (well under 32MB proxy limit)

export default function App() {
  const videoRef = useRef<HTMLMediaElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const pendingResumeRef = useRef<{ time: number; autoPlay: boolean } | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const pendingProjectRef = useRef<VoiceBlurProjectFile | null>(null);
  const savedProjectHandleRef = useRef<ProjectFileHandle | null>(null);
  const isSavingProjectRef = useRef(false);

  const [probe, setProbe] = useState<VideoProbeInfo | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [transcript, setTranscript] = useState<TranscriptSegment[]>([]);
  const [regions, setRegions] = useState<AudioRegion[]>([]);
  const [history, setHistory] = useState<AudioRegion[][]>([]);
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [draftRange, setDraftRange] = useState<{ start: number; end: number } | null>(null);
  const [activeSlotTab, setActiveSlotTab] = useState<SelectionSlotTab>('export');
  const [exportSlots, setExportSlots] = useState<RangeSelectionSlot[]>(() =>
    createDefaultSelectionSlots(2, 'export'),
  );
  const [activeExportSlotId, setActiveExportSlotId] = useState<string>('export-1');
  const [processSlots, setProcessSlots] = useState<RangeSelectionSlot[]>(() =>
    createDefaultSelectionSlots(2, 'process'),
  );
  const [activeProcessSlotId, setActiveProcessSlotId] = useState<string>('process-1');
  const [playingSlotId, setPlayingSlotId] = useState<string | null>(null);

  const rangePlaybackRef = useRef<RangePlaybackContext | null>(null);
  const [isRangePlaying, setIsRangePlaying] = useState(false);

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [previewProcessed, setPreviewProcessed] = useState(true);

  const [isLoadingMedia, setIsLoadingMedia] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [bypassWebAudio, setBypassWebAudio] = useState(false);
  const [mediaMountNonce, setMediaMountNonce] = useState(0);
  const [stallNotice, setStallNotice] = useState<PlaybackStallInfo | null>(null);

  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcribeProgress, setTranscribeProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<
    (ExportResult & { previewUrl?: string }) | null
  >(null);
  const [batchResults, setBatchResults] = useState<BatchExportItemResult[] | null>(null);
  const [exportJobProgress, setExportJobProgress] = useState<ExportJobStatusResponse | null>(null);
  const [aiJobProgress, setAiJobProgress] = useState<DocumentaryJobStatusResponse | null>(null);
  const [generatedDocumentaries, setGeneratedDocumentaries] = useState<
    Record<string, GeneratedDocumentaryEntry>
  >({});
  const generatedDocsRef = useRef<Record<string, GeneratedDocumentaryEntry>>({});
  generatedDocsRef.current = generatedDocumentaries;
  const [docModalMeta, setDocModalMeta] = useState<{
    generationCount: number;
    isCached: boolean;
  }>({ generationCount: 1, isCached: false });
  const aiPollTimerRef = useRef<number | null>(null);
  const exportPollTimerRef = useRef<number | null>(null);
  const activeExportJobIdRef = useRef<string | null>(null);
  const lastDocumentaryReqRef = useRef<{
    title: string;
    clipStart?: number;
    clipEnd?: number;
    preferredSegmentId?: string | null;
  } | null>(null);

  // Main-UI multi-video split & cover configuration (defaults to 1 video: 视频0)
  const [exportSegments, setExportSegments] = useState<SplitSegmentInput[]>([]);
  const [selectedExportSegmentId, setSelectedExportSegmentId] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<ExportAspectRatio>('9:16');
  const [aspectFit, setAspectFit] = useState<AspectFitMode>('contain');
  const [documentaryColorMode, setDocumentaryColorMode] = useState<DocumentaryColorMode>('bw');
  const documentaryDensity: DocumentaryDensity = 'detailed';
  const documentaryImageProvider: DocumentaryImageProvider = 'gemini';
  const [documentaryVoiceMode, setDocumentaryVoiceMode] =
    useState<DocumentaryVoiceMode>('original');
  const [coverBusyId, setCoverBusyId] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [introBusySegmentId, setIntroBusySegmentId] = useState<string | null>(null);
  const [introError, setIntroError] = useState<string | null>(null);
  const [introModalSegmentId, setIntroModalSegmentId] = useState<string | null>(null);

  // Project save/load state
  const [currentProjectName, setCurrentProjectName] = useState<string | null>(null);
  const [currentProjectPath, setCurrentProjectPath] = useState<string>('');
  const [rememberedMediaEntry, setRememberedMediaEntry] =
    useState<RememberedMediaEntry | null>(null);
  const [pendingProject, setPendingProject] = useState<VoiceBlurProjectFile | null>(null);
  const [pendingVideoLoadError, setPendingVideoLoadError] = useState<string | null>(null);
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [isSaveProjectOpen, setIsSaveProjectOpen] = useState(false);
  const [saveFallbackReason, setSaveFallbackReason] = useState<string | null>(null);
  const [projectNotice, setProjectNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  pendingProjectRef.current = pendingProject;

  useEffect(() => {
    if (!projectNotice) return;
    const timer = window.setTimeout(() => setProjectNotice(null), 5500);
    return () => window.clearTimeout(timer);
  }, [projectNotice]);

  const { audioBlocked, resumeAudio } = useProcessedAudio(
    videoRef,
    videoUrl,
    regions,
    previewProcessed,
    isPlaying,
    rangePlaybackRef,
    bypassWebAudio,
  );

  const commitRegions = useCallback(
    (updater: (prev: AudioRegion[]) => AudioRegion[]) => {
      setRegions((prev) => {
        setHistory((h) => [...h.slice(-24), prev]);
        return updater(prev);
      });
    },
    [],
  );

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const previous = h[h.length - 1];
      setRegions(previous);
      const last = previous[previous.length - 1] ?? null;
      setSelectedRegionId(last?.id ?? null);
      setDraftRange(null);
      return h.slice(0, -1);
    });
  }, []);

  const stopRangePlayback = useCallback(() => {
    rangePlaybackRef.current = null;
    setIsRangePlaying(false);
    setPlayingSlotId(null);
  }, []);

  const resetProjectState = useCallback(
    (options?: { preserveProjectName?: boolean; preserveProjectHandle?: boolean }) => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    rangePlaybackRef.current = null;
    setIsRangePlaying(false);
    setPlayingSlotId(null);
    setRegions([]);
    setHistory([]);
    setTranscript([]);
    setSelectedRegionId(null);
    setDraftRange(null);
    const freshExportSlots = createDefaultSelectionSlots(2, 'export');
    const freshProcessSlots = createDefaultSelectionSlots(2, 'process');
    setActiveSlotTab('export');
    setExportSlots(freshExportSlots);
    setActiveExportSlotId(freshExportSlots[0].id);
    setProcessSlots(freshProcessSlots);
    setActiveProcessSlotId(freshProcessSlots[0].id);
    if (transcribeAbortRef.current) {
      transcribeAbortRef.current.abort();
      transcribeAbortRef.current = null;
    }
    setCurrentTime(0);
    setIsPlaying(false);
    setPlaybackError(null);
    setBypassWebAudio(false);
    setMediaMountNonce(0);
    setStallNotice(null);
    pendingResumeRef.current = null;
    setIsTranscribing(false);
    setTranscribeProgress(null);
    setTranscribeError(null);
    if (aiPollTimerRef.current !== null) {
      window.clearTimeout(aiPollTimerRef.current);
      aiPollTimerRef.current = null;
    }
    if (exportPollTimerRef.current !== null) {
      window.clearTimeout(exportPollTimerRef.current);
      exportPollTimerRef.current = null;
    }
    if (activeExportJobIdRef.current) {
      fetch(`/api/media/export/cancel/${activeExportJobIdRef.current}`, {
        method: 'POST',
      }).catch(() => {});
      activeExportJobIdRef.current = null;
    }
    lastDocumentaryReqRef.current = null;
    setAiJobProgress(null);
    setExportJobProgress(null);
    generatedDocsRef.current = {};
    setGeneratedDocumentaries({});
    setDocModalMeta({ generationCount: 1, isCached: false });
    setExportError(null);
    setExportResult(null);
    setBatchResults(null);
    setExportSegments([]);
    setAspectRatio('9:16');
    setCoverBusyId(null);
    setCoverError(null);
    setIntroBusySegmentId(null);
    setIntroError(null);
    setIntroModalSegmentId(null);
    if (!options?.preserveProjectHandle) {
      savedProjectHandleRef.current = null;
    }
    if (!options?.preserveProjectName) {
      setCurrentProjectName(null);
      setCurrentProjectPath('');
    }
    if (!options?.preserveProjectHandle) {
      setRememberedMediaEntry(null);
    }
  }, []);

  const rehydrateSegmentCovers = useCallback(async (segments: SplitSegmentInput[]) => {
    const withEmbedded = segments.filter((s) => s.coverDataUrl && !s.coverId);
    if (withEmbedded.length === 0) return;

    for (const seg of withEmbedded) {
      if (!seg.coverDataUrl) continue;
      try {
        const res = await fetch('/api/media/upload-cover-json', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            fileName: seg.coverName || `${seg.title}_cover.png`,
            mimeType: seg.coverMimeType || 'image/png',
            dataBase64: seg.coverDataUrl,
          }),
        });
        const data = await parseJsonSafe<{
          coverId?: string;
          coverName?: string;
          coverPreviewUrl?: string;
          error?: string;
        }>(res, '恢复封面图失败');
        if (res.ok && data.coverId && data.coverPreviewUrl) {
          setExportSegments((prev) =>
            prev.map((item) =>
              item.id === seg.id
                ? {
                    ...item,
                    coverId: data.coverId,
                    coverPreviewUrl: data.coverPreviewUrl,
                    coverName: data.coverName || item.coverName,
                  }
                : item,
            ),
          );
        }
      } catch {
        // Keep coverDataUrl preview intact even if re-upload fails transiently
      }
    }
  }, []);

  const applyProjectToLoadedVideo = useCallback(
    (
      project: VoiceBlurProjectFile,
      targetProbe: VideoProbeInfo,
      fallbackTranscript?: TranscriptSegment[],
      autoLoadedVideo = false,
    ) => {
      const reconciled = reconcileProjectForDuration(project, targetProbe.duration);
      setRegions(reconciled.regions);
      setHistory([]);
      if (reconciled.transcript.length > 0) {
        setTranscript(reconciled.transcript);
      } else if (fallbackTranscript) {
        setTranscript(fallbackTranscript);
      }
      setAspectRatio(reconciled.aspectRatio);
      setAspectFit(reconciled.aspectFit);
      setExportSegments(reconciled.exportSegments);
      setExportSlots(reconciled.exportSlots);
      setActiveExportSlotId(reconciled.exportSlots[0]?.id ?? 'export-1');
      setProcessSlots(reconciled.processSlots);
      setActiveProcessSlotId(reconciled.processSlots[0]?.id ?? 'process-1');
      setActiveSlotTab(reconciled.activeSlotTab);
      setDraftRange(null);

      const firstRegion = reconciled.regions[0] ?? null;
      setSelectedRegionId(firstRegion?.id ?? null);

      void rehydrateSegmentCovers(reconciled.exportSegments);

      const mismatchNote = reconciled.durationMismatch
        ? '（检测到当前视频与工程记录时长略有差异，已自动校准时间范围）'
        : '';
      const prefix = autoLoadedVideo ? '已自动读取原视频并导入工程' : '已导入工程';
      setProjectNotice({
        kind: 'success',
        text: `${prefix}：恢复 ${reconciled.regions.length} 处语音标记、${reconciled.exportSegments.length} 个导出分段${mismatchNote}`,
      });
    },
    [rehydrateSegmentCovers],
  );

  const handleLoadDemo = useCallback(
    async (projectToApply?: VoiceBlurProjectFile) => {
      setIsLoadingMedia(true);
      setLoadingMessage('正在加载示例视频并解析音频波形…');
      setMediaError(null);
      const keepProject = Boolean(projectToApply ?? pendingProjectRef.current);
      resetProjectState({
        preserveProjectName: keepProject,
        preserveProjectHandle: keepProject,
      });

      try {
        const res = await fetch('/api/media/probe-demo', { method: 'POST' });
        const data = await parseJsonSafe<{
          probe?: VideoProbeInfo;
          videoUrl?: string;
          transcript?: TranscriptSegment[];
          error?: string;
        }>(res, '加载示例视频失败');
        if (!res.ok || !data.probe || !data.videoUrl) {
          throw new Error(data.error || '加载示例视频失败');
        }

        const wave = await extractWaveformFromUrl(data.videoUrl);
        const activeProject = projectToApply ?? pendingProjectRef.current;
        const resolvedProbe: VideoProbeInfo = {
          ...data.probe,
          localPath:
            activeProject?.sourceVideo.filePath || data.probe.localPath || data.probe.fileName,
        };
        setProbe(resolvedProbe);
        setVideoUrl(data.videoUrl);
        setPeaks(wave.peaks);

        if (activeProject) {
          setPendingProject(null);
          setPendingVideoLoadError(null);
          applyProjectToLoadedVideo(
            activeProject,
            resolvedProbe,
            data.transcript || [],
            Boolean(projectToApply),
          );
        } else {
          setTranscript(data.transcript || []);
          setExportSegments([
            {
              id: createId(),
              title: '视频0',
              start: 0,
              end: Math.max(0.1, roundTime(data.probe.duration)),
            },
          ]);
        }
      } catch (err) {
        setMediaError(err instanceof Error ? err.message : '加载示例视频失败');
      } finally {
        setIsLoadingMedia(false);
      }
    },
    [applyProjectToLoadedVideo, resetProjectState],
  );

  const handleFileSelected = useCallback(
    async (file: File, fileHandle?: ProjectFileHandle | null) => {
      setIsLoadingMedia(true);
      setLoadingMessage(`正在准备上传「${file.name}」…`);
      setMediaError(null);
      setProbe(null);
      setVideoUrl(null);
      const keepProject = Boolean(pendingProjectRef.current);
      resetProjectState({
        preserveProjectName: keepProject,
        preserveProjectHandle: keepProject,
      });

      const localUrl = URL.createObjectURL(file);
      objectUrlRef.current = localUrl;

      try {
        const waveformPromise = extractWaveformFromUrl(localUrl);

        // 1. Initialize chunked upload session
        const initRes = await fetch('/api/media/upload/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: file.name, fileSize: file.size }),
        });
        const initData = await parseJsonSafe<{ uploadId?: string; error?: string }>(
          initRes,
          '初始化上传失败',
        );
        if (!initRes.ok || !initData.uploadId) {
          throw new Error(initData.error || '初始化上传失败');
        }

        // 2. Upload 2MB raw chunks sequentially (avoids 32MB Nginx/Cloud Run request limit)
        const uploadId = initData.uploadId;
        const totalBytes = Math.max(1, file.size);
        let offset = 0;
        while (offset < file.size) {
          const end = Math.min(file.size, offset + UPLOAD_CHUNK_BYTES);
          const chunk = file.slice(offset, end);
          const pct = Math.min(99, Math.round((end / totalBytes) * 100));
          setLoadingMessage(`正在上传「${file.name}」(${pct}%)…`);

          const chunkRes = await fetch(`/api/media/upload/chunk/${uploadId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chunk,
          });
          const chunkData = await parseJsonSafe<{ receivedBytes?: number; error?: string }>(
            chunkRes,
            '分片上传失败',
          );
          if (!chunkRes.ok) {
            throw new Error(chunkData.error || '分片上传失败');
          }
          offset = end;
        }

        // 3. Finalize & ffprobe video
        setLoadingMessage(`正在解析「${file.name}」音视频流…`);
        const finishRes = await fetch(`/api/media/upload/finish/${uploadId}`, {
          method: 'POST',
        });
        const data = await parseJsonSafe<{
          probe?: VideoProbeInfo;
          videoUrl?: string;
          error?: string;
        }>(finishRes, '解析视频信息失败');

        if (!finishRes.ok || !data.probe) {
          throw new Error(data.error || '视频解析失败');
        }

        const wave = await waveformPromise;
        const activePending = pendingProjectRef.current;
        const detectedPath =
          (file as File & { path?: string }).path || file.webkitRelativePath || file.name;
        const pendingHasDetailedPath =
          Boolean(activePending?.sourceVideo.filePath) &&
          (/[\\/]/.test(activePending!.sourceVideo.filePath) ||
            activePending!.sourceVideo.filePath !== activePending!.sourceVideo.fileName);
        const resolvedLocalPath =
          pendingHasDetailedPath && detectedPath === file.name
            ? activePending!.sourceVideo.filePath
            : detectedPath;

        const enrichedProbe: VideoProbeInfo = {
          ...data.probe,
          localPath: resolvedLocalPath,
        };
        setProbe(enrichedProbe);
        setVideoUrl(localUrl);
        setPeaks(wave.peaks);
        setRememberedMediaEntry(null);

        if (fileHandle) {
          void saveRememberedMediaHandle(
            { fileName: enrichedProbe.fileName, fileSize: enrichedProbe.fileSize },
            fileHandle,
          );
        }

        if (activePending) {
          setPendingProject(null);
          setPendingVideoLoadError(null);
          applyProjectToLoadedVideo(activePending, enrichedProbe);
        } else {
          setExportSegments([
            {
              id: createId(),
              title: '视频0',
              start: 0,
              end: Math.max(0.1, roundTime(data.probe.duration)),
            },
          ]);
        }
      } catch (err) {
        URL.revokeObjectURL(localUrl);
        objectUrlRef.current = null;
        setProbe(null);
        setVideoUrl(null);
        setMediaError(err instanceof Error ? err.message : '导入视频失败');
      } finally {
        setIsLoadingMedia(false);
      }
    },
    [applyProjectToLoadedVideo, resetProjectState],
  );

  const handleTriggerSelectMedia = useCallback(
    async (fallbackInput: HTMLInputElement | null) => {
      type OpenPickerWindow = Window & {
        showOpenFilePicker?: (options?: {
          multiple?: boolean;
          types?: Array<{
            description?: string;
            accept: Record<string, string[]>;
          }>;
        }) => Promise<ProjectFileHandle[]>;
      };

      const fsWindow = window as OpenPickerWindow;
      if (typeof fsWindow.showOpenFilePicker === 'function') {
        try {
          const [handle] = await fsWindow.showOpenFilePicker({
            multiple: false,
            types: [
              {
                description: '音视频文件 (MP4/MOV/MKV/WebM/MP3/WAV/M4A)',
                accept: {
                  'video/*': ['.mp4', '.mov', '.mkv', '.webm', '.avi'],
                  'audio/*': ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'],
                },
              },
            ],
          });
          if (handle && typeof handle.getFile === 'function') {
            const file = await handle.getFile();
            await handleFileSelected(file, handle);
            return;
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
        }
      }

      fallbackInput?.click();
    },
    [handleFileSelected],
  );

  const handleRestoreRememberedMedia = useCallback(async () => {
    if (!rememberedMediaEntry) return;
    try {
      const perm = await checkOrRequestMediaReadPermission(rememberedMediaEntry.handle, true);
      if (perm !== 'granted') {
        setProjectNotice({
          kind: 'error',
          text: '未获得原文件读取权限，请手动拖入原音视频文件',
        });
        return;
      }
      if (typeof rememberedMediaEntry.handle.getFile !== 'function') {
        throw new Error('当前浏览器无法读取已保存的文件句柄');
      }
      const file = await rememberedMediaEntry.handle.getFile();
      await handleFileSelected(file, rememberedMediaEntry.handle);
    } catch {
      await removeRememberedMediaHandle({
        fileName: rememberedMediaEntry.fileName,
        fileSize: rememberedMediaEntry.fileSize,
      });
      setRememberedMediaEntry(null);
      setProjectNotice({
        kind: 'error',
        text: '原文件可能已被移动或删除，请手动拖入原音视频文件',
      });
    }
  }, [handleFileSelected, rememberedMediaEntry]);

  // Support ?autostart=1 for immediate demo studio launch
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      void handleLoadDemo();
    }
    return () => {
      if (aiPollTimerRef.current !== null) {
        window.clearTimeout(aiPollTimerRef.current);
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, [handleLoadDemo]);

  const seekTo = useCallback(
    (time: number) => {
      stopRangePlayback();
      const clamped = Math.max(0, Math.min(probe?.duration || 0, time));
      if (videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
      setCurrentTime(clamped);
    },
    [probe?.duration, stopRangePlayback],
  );

  const describePlaybackFailure = useCallback(
    (err?: unknown, mediaErr?: MediaError | null): string => {
      if (mediaErr && (mediaErr.code === 3 || mediaErr.code === 4)) {
        return '当前音视频解码失败或文件流已失效，请重新拖入原文件（建议使用标准 MP4/MP3）';
      }
      if (mediaErr && mediaErr.code === 2) {
        return '音视频加载中断，请刷新页面或重新导入原文件';
      }
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return '浏览器拦截了音频播放，请再次点击「播放」按钮';
      }
      if (err instanceof DOMException && err.name === 'NotSupportedError') {
        return '浏览器不支持当前音视频编码或资源已失效，请重新导入原文件';
      }
      return err instanceof Error && err.message
        ? `播放失败：${err.message}`
        : '无法启动播放，请检查文件后重试';
    },
    [],
  );

  const handleFallbackNativePlayback = useCallback(
    (autoPlay = true) => {
      const mediaEl = videoRef.current;
      const resumeTime = mediaEl ? mediaEl.currentTime : currentTime;
      pendingResumeRef.current = {
        time: Number.isFinite(resumeTime) ? resumeTime : 0,
        autoPlay,
      };
      setBypassWebAudio(true);
      setStallNotice(null);
      setPlaybackError(null);
      setMediaMountNonce((n) => n + 1);
    },
    [currentTime],
  );

  const handleRetryProcessedAudio = useCallback(() => {
    const mediaEl = videoRef.current;
    const resumeTime = mediaEl ? mediaEl.currentTime : currentTime;
    const wasPlaying = Boolean(mediaEl && !mediaEl.paused);
    pendingResumeRef.current = {
      time: Number.isFinite(resumeTime) ? resumeTime : 0,
      autoPlay: wasPlaying,
    };
    setBypassWebAudio(false);
    setStallNotice(null);
    setPlaybackError(null);
    setMediaMountNonce((n) => n + 1);
  }, [currentTime]);

  const handleRetryPlayback = useCallback(() => {
    const mediaEl = videoRef.current;
    if (!mediaEl) return;
    setStallNotice(null);
    setPlaybackError(null);
    if (mediaEl.muted) {
      mediaEl.muted = false;
    }
    if (mediaEl.volume <= 0) {
      mediaEl.volume = 1;
    }
    if (mediaEl.error || mediaEl.readyState === 0) {
      mediaEl.load();
    }
    mediaEl.play().catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = describePlaybackFailure(err, mediaEl.error);
      setPlaybackError(msg);
      setProjectNotice({ kind: 'error', text: msg });
    });
  }, [describePlaybackFailure]);

  const togglePlay = useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    stopRangePlayback();
    if (videoEl.paused) {
      if (videoEl.muted) {
        videoEl.muted = false;
      }
      unlockProcessedAudio(
        videoEl,
        !bypassWebAudio && needsAudioGraphProcessing(regions, previewProcessed),
      );
      if (videoEl.error) {
        const msg = describePlaybackFailure(undefined, videoEl.error);
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
        return;
      }
      const mediaDur = Number.isFinite(videoEl.duration) && videoEl.duration > 0
        ? videoEl.duration
        : probe?.duration || 0;
      const action = resolveCutPlaybackAction({
        currentTime: videoEl.currentTime,
        duration: mediaDur,
        regions,
        previewProcessed,
        disableCutSkip: false,
        isInitialPlay: true,
        ended: videoEl.ended,
      });
      if (action.type === 'pause') {
        const msg = '当前整段内容均已标记为「剪辑删除」，请取消部分剪除或切换为「原声对比」后再试听';
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
        return;
      }
      if (action.type === 'seek' && needsMediaTimeSeek(videoEl.currentTime, action.targetTime)) {
        videoEl.currentTime = action.targetTime;
        setCurrentTime(action.targetTime);
      }
      setStallNotice(null);
      setPlaybackError(null);
      videoEl.play().catch((err) => {
        setStallNotice(null);
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = describePlaybackFailure(err, videoEl.error);
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
      });
    } else {
      videoEl.pause();
    }
  }, [
    bypassWebAudio,
    describePlaybackFailure,
    previewProcessed,
    probe?.duration,
    regions,
    stopRangePlayback,
  ]);

  const stepTime = useCallback(
    (delta: number) => {
      const current = videoRef.current ? videoRef.current.currentTime : currentTime;
      seekTo(current + delta);
    },
    [currentTime, seekTo],
  );

  const playRange = useCallback(
    (
      rawStart: number,
      rawEnd: number,
      options?: { boundStart?: number; boundEnd?: number; allowCutAudio?: boolean },
    ) => {
      const videoEl = videoRef.current;
      if (!videoEl || !probe) return;
      if (videoEl.muted) {
        videoEl.muted = false;
      }
      unlockProcessedAudio(
        videoEl,
        !bypassWebAudio && needsAudioGraphProcessing(regions, previewProcessed),
      );
      if (videoEl.error) {
        const msg = describePlaybackFailure(undefined, videoEl.error);
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
        return;
      }
      const { start, end } = clampRegion(rawStart, rawEnd, probe.duration, 0.05);
      const boundStart =
        options?.boundStart !== undefined
          ? Math.max(0, Math.min(start, options.boundStart))
          : start;
      const boundEnd =
        options?.boundEnd !== undefined
          ? Math.min(probe.duration, Math.max(end, options.boundEnd))
          : end;
      const allowCutAudio = Boolean(options?.allowCutAudio);
      const mediaDur =
        Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : probe.duration;

      const action = resolveCutPlaybackAction({
        currentTime: start,
        duration: mediaDur,
        regions,
        previewProcessed,
        disableCutSkip: allowCutAudio,
        isInitialPlay: true,
        ended: false,
        rangeStart: boundStart,
        rangeEnd: boundEnd,
      });

      if (action.type === 'pause') {
        stopRangePlayback();
        const msg =
          '当前选段区间已全部标记为「剪辑删除」，请取消部分剪除或切换为「对比原声」后再试听';
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
        return;
      }

      const initialTime = action.type === 'seek' ? action.targetTime : start;
      rangePlaybackRef.current = { start: boundStart, end: boundEnd, allowCutAudio };
      setIsRangePlaying(true);
      setPlaybackError(null);
      videoEl.playbackRate = playbackRate;
      if (needsMediaTimeSeek(videoEl.currentTime, initialTime)) {
        videoEl.currentTime = initialTime;
      }
      setCurrentTime(initialTime);
      setStallNotice(null);
      videoEl.play().catch((err) => {
        setStallNotice(null);
        rangePlaybackRef.current = null;
        setIsRangePlaying(false);
        setPlayingSlotId(null);
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = describePlaybackFailure(err, videoEl.error);
        setPlaybackError(msg);
        setProjectNotice({ kind: 'error', text: msg });
      });
    },
    [
      bypassWebAudio,
      describePlaybackFailure,
      playbackRate,
      previewProcessed,
      probe,
      regions,
      stopRangePlayback,
    ],
  );

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, videoUrl]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastCheckedTime = videoRef.current?.currentTime ?? 0;
    let stalledSinceMs = performance.now();

    const tickPlayback = () => {
      const videoEl = videoRef.current;
      if (!videoEl) return;

      const nowMs = performance.now();
      const nowTime = videoEl.currentTime;
      const range = rangePlaybackRef.current;

      if (
        range &&
        !videoEl.seeking &&
        (nowTime >= range.end - 0.015 || (videoEl.ended && nowTime >= range.start))
      ) {
        videoEl.pause();
        videoEl.currentTime = range.end;
        setCurrentTime(range.end);
        rangePlaybackRef.current = null;
        setIsRangePlaying(false);
        setPlayingSlotId(null);
        return;
      }

      if (Math.abs(nowTime - lastCheckedTime) >= 0.02 || videoEl.seeking) {
        lastCheckedTime = nowTime;
        stalledSinceMs = nowMs;
        setStallNotice((prev) => (prev ? null : prev));
      } else {
        const elapsedMs = nowMs - stalledSinceMs;
        const graphAttached = !bypassWebAudio && isAudioGraphAttached(videoEl);
        const audioContextState = getAttachedAudioContextState(videoEl);
        if (
          shouldFallbackToNativePlayback({
            isPlaying: true,
            paused: videoEl.paused,
            seeking: videoEl.seeking,
            ended: videoEl.ended,
            graphAttached,
            audioContextState,
            elapsedMs,
            startTime: lastCheckedTime,
            currentTime: nowTime,
          })
        ) {
          handleFallbackNativePlayback(true);
          return;
        }
        if (elapsedMs >= 2200 && !videoEl.paused && !videoEl.ended) {
          let bufferedAheadSeconds = 0;
          for (let i = 0; i < videoEl.buffered.length; i += 1) {
            const bStart = videoEl.buffered.start(i);
            const bEnd = videoEl.buffered.end(i);
            if (nowTime >= bStart - 0.1 && nowTime <= bEnd) {
              bufferedAheadSeconds = Math.max(0, bEnd - nowTime);
              break;
            }
          }
          const nextNotice = describePlaybackStall({
            readyState: videoEl.readyState,
            networkState: videoEl.networkState,
            bufferedAheadSeconds,
            audioContextState,
            graphAttached,
          });
          setStallNotice((prev) =>
            prev && prev.kind === nextNotice.kind && prev.message === nextNotice.message
              ? prev
              : nextNotice,
          );
        }
      }

      setCurrentTime(nowTime);
      rafId = requestAnimationFrame(tickPlayback);
    };

    rafId = requestAnimationFrame(tickPlayback);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [bypassWebAudio, handleFallbackNativePlayback, isPlaying, isRangePlaying]);

  const selectedRegion = useMemo(
    () => regions.find((r) => r.id === selectedRegionId) ?? null,
    [regions, selectedRegionId],
  );

  const addRegion = useCallback(
    (
      rawStart: number,
      rawEnd: number,
      mode: EditMode,
      label?: string,
      source: 'manual' | 'ai' = 'manual',
    ): string | null => {
      if (!probe) return null;
      const { start, end } = clampRegion(rawStart, rawEnd, probe.duration, 0.08);
      const defaultLabel =
        mode === 'cut'
          ? '剪除片段'
          : mode === 'beep'
            ? '哔声消音'
            : mode === 'mute'
              ? '局部静音'
              : mode === 'bypass'
                ? '原样保留'
                : '模糊语音';
      const newRegion: AudioRegion = {
        id: createId(),
        start,
        end,
        mode,
        label: label || defaultLabel,
        intensity: 0.85,
        fadeMs: 25,
        source,
      };
      commitRegions((prev) => [...prev, newRegion].sort((a, b) => a.start - b.start));
      setSelectedRegionId(newRegion.id);
      return newRegion.id;
    },
    [commitRegions, probe],
  );

  const handleUpdateRegion = useCallback(
    (id: string, patch: Partial<AudioRegion>) => {
      setRegions((prev) =>
        prev.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      );
      if (
        patch.start !== undefined ||
        patch.end !== undefined ||
        patch.label !== undefined
      ) {
        setProcessSlots((prev) => syncProcessSlotFromRegion(prev, id, patch));
      }
    },
    [],
  );

  const handleSelectRegion = useCallback((id: string | null) => {
    setSelectedRegionId(id);
  }, []);

  const handleDeleteRegion = useCallback(
    (id: string) => {
      commitRegions((prev) => prev.filter((r) => r.id !== id));
      setProcessSlots((prev) => unlinkRegionFromSlots(prev, id));
      if (selectedRegionId === id) {
        setSelectedRegionId(null);
      }
    },
    [commitRegions, selectedRegionId],
  );

  const currentSlots = activeSlotTab === 'export' ? exportSlots : processSlots;
  const currentActiveSlotId =
    activeSlotTab === 'export' ? activeExportSlotId : activeProcessSlotId;

  const activeSlot = useMemo(
    () => currentSlots.find((s) => s.id === currentActiveSlotId) ?? currentSlots[0],
    [currentActiveSlotId, currentSlots],
  );

  const activeExportSlot = useMemo(
    () => exportSlots.find((s) => s.id === activeExportSlotId) ?? exportSlots[0],
    [activeExportSlotId, exportSlots],
  );

  const syncDraftForSlot = useCallback(
    (slot: Pick<RangeSelectionSlot, 'start' | 'end'>) => {
      if (probe && isSlotRangeValid(slot)) {
        setDraftRange(clampRegion(slot.start!, slot.end!, probe.duration, 0.05));
      } else {
        setDraftRange(null);
      }
    },
    [probe],
  );

  const handleChangeSlotTab = useCallback(
    (tab: SelectionSlotTab) => {
      setActiveSlotTab(tab);
      const targetSlots = tab === 'export' ? exportSlots : processSlots;
      const targetActiveId = tab === 'export' ? activeExportSlotId : activeProcessSlotId;
      const targetSlot = targetSlots.find((s) => s.id === targetActiveId) ?? targetSlots[0];
      if (targetSlot) {
        syncDraftForSlot(targetSlot);
      } else {
        setDraftRange(null);
      }
    },
    [activeExportSlotId, activeProcessSlotId, exportSlots, processSlots, syncDraftForSlot],
  );

  const setActiveSlotIdForCurrentTab = useCallback(
    (slotId: string) => {
      if (activeSlotTab === 'export') {
        setActiveExportSlotId(slotId);
      } else {
        setActiveProcessSlotId(slotId);
      }
    },
    [activeSlotTab],
  );

  const handleSelectSlot = useCallback(
    (slotId: string) => {
      setActiveSlotIdForCurrentTab(slotId);
      const found = currentSlots.find((s) => s.id === slotId);
      if (found) {
        syncDraftForSlot(found);
        if (
          activeSlotTab === 'process' &&
          found.linkedRegionId &&
          regions.some((r) => r.id === found.linkedRegionId)
        ) {
          setSelectedRegionId(found.linkedRegionId);
        }
      }
    },
    [activeSlotTab, currentSlots, regions, setActiveSlotIdForCurrentTab, syncDraftForSlot],
  );

  const handleAddSlot = useCallback(() => {
    if (currentSlots.length >= MAX_SELECTION_SLOTS) return;
    const nextId = `${activeSlotTab}-${createId()}`;
    const res = appendSelectionSlot(currentSlots, nextId);
    if (!res.addedId) return;
    if (activeSlotTab === 'export') {
      setExportSlots(res.slots);
      setActiveExportSlotId(nextId);
    } else {
      setProcessSlots(res.slots);
      setActiveProcessSlotId(nextId);
    }
    setDraftRange(null);
  }, [activeSlotTab, currentSlots]);

  const handleDuplicateSlot = useCallback(
    (slotId: string) => {
      if (activeSlotTab !== 'export' || exportSlots.length >= MAX_SELECTION_SLOTS) return;
      const nextId = `export-${createId()}`;
      const res = duplicateSelectionSlot(exportSlots, slotId, nextId);
      if (!res.addedId || !res.duplicatedSlot) return;
      setExportSlots(res.slots);
      setActiveExportSlotId(nextId);
      syncDraftForSlot(res.duplicatedSlot);
    },
    [activeSlotTab, exportSlots, syncDraftForSlot],
  );

  const handleReorderSlot = useCallback(
    (sourceSlotId: string, targetSlotId: string, position: 'before' | 'after') => {
      if (activeSlotTab !== 'export') return;
      setExportSlots((prev) =>
        reorderSelectionSlots(prev, sourceSlotId, targetSlotId, position),
      );
    },
    [activeSlotTab],
  );

  const handleRemoveSlot = useCallback(
    (slotId: string) => {
      const res = removeSelectionSlot(currentSlots, slotId, currentActiveSlotId);
      if (!res.removedSlot) return;

      if (activeSlotTab === 'export') {
        setExportSlots(res.slots);
      } else {
        setProcessSlots(res.slots);
        const linkedId = res.removedSlot.linkedRegionId;
        if (linkedId) {
          commitRegions((prev) => prev.filter((r) => r.id !== linkedId));
          if (selectedRegionId === linkedId) {
            setSelectedRegionId(null);
          }
        }
      }

      if (res.nextActiveId !== currentActiveSlotId) {
        setActiveSlotIdForCurrentTab(res.nextActiveId);
        const nextActive = res.slots.find((s) => s.id === res.nextActiveId);
        if (nextActive) {
          syncDraftForSlot(nextActive);
        }
      }
      if (playingSlotId === slotId) {
        stopRangePlayback();
      }
    },
    [
      activeSlotTab,
      commitRegions,
      currentActiveSlotId,
      currentSlots,
      playingSlotId,
      selectedRegionId,
      setActiveSlotIdForCurrentTab,
      stopRangePlayback,
      syncDraftForSlot,
    ],
  );

  const updateCurrentTabSlots = useCallback(
    (updater: (prev: RangeSelectionSlot[]) => RangeSelectionSlot[]) => {
      if (activeSlotTab === 'export') {
        setExportSlots(updater);
      } else {
        setProcessSlots(updater);
      }
    },
    [activeSlotTab],
  );

  const handleToggleSlotLock = useCallback(
    (slotId: string) => {
      setActiveSlotIdForCurrentTab(slotId);
      updateCurrentTabSlots((prev) => toggleSlotLockById(prev, slotId));
    },
    [setActiveSlotIdForCurrentTab, updateCurrentTabSlots],
  );

  const handleRenameSlot = useCallback(
    (slotId: string, nextName: string) => {
      const target = currentSlots.find((s) => s.id === slotId);
      if (!target || target.locked) return;
      const next = updateEditableSlotById(currentSlots, slotId, { name: nextName });
      updateCurrentTabSlots(() => next);
      if (
        activeSlotTab === 'process' &&
        target.linkedRegionId &&
        nextName.trim().length > 0
      ) {
        const trimmed = nextName.trim();
        setRegions((prev) =>
          prev.map((r) => (r.id === target.linkedRegionId ? { ...r, label: trimmed } : r)),
        );
      }
    },
    [activeSlotTab, currentSlots, updateCurrentTabSlots],
  );

  const syncLinkedRegionAfterSlotEdit = useCallback(
    (nextSlot: RangeSelectionSlot) => {
      if (
        activeSlotTab !== 'process' ||
        !probe ||
        nextSlot.locked ||
        !nextSlot.linkedRegionId ||
        !isSlotRangeValid(nextSlot)
      ) {
        return;
      }
      setRegions((prev) => syncLinkedRegionRange(prev, nextSlot, probe.duration));
      setSelectedRegionId(nextSlot.linkedRegionId);
    },
    [activeSlotTab, probe],
  );

  const handleSetSlotInPoint = useCallback(
    (slotId: string) => {
      const target = currentSlots.find((s) => s.id === slotId);
      if (!target || target.locked) return;
      const liveTime = videoRef.current ? videoRef.current.currentTime : currentTime;
      const t = Math.round(liveTime * 100) / 100;
      setActiveSlotIdForCurrentTab(slotId);
      const nextSlot: RangeSelectionSlot = { ...target, start: t };
      updateCurrentTabSlots((prev) =>
        updateEditableSlotById(prev, slotId, { start: t }),
      );
      syncDraftForSlot(nextSlot);
      syncLinkedRegionAfterSlotEdit(nextSlot);
    },
    [
      currentSlots,
      currentTime,
      setActiveSlotIdForCurrentTab,
      syncDraftForSlot,
      syncLinkedRegionAfterSlotEdit,
      updateCurrentTabSlots,
    ],
  );

  const handleSetSlotOutPoint = useCallback(
    (slotId: string) => {
      const target = currentSlots.find((s) => s.id === slotId);
      if (!target || target.locked) return;
      const liveTime = videoRef.current ? videoRef.current.currentTime : currentTime;
      const t = Math.round(liveTime * 100) / 100;
      setActiveSlotIdForCurrentTab(slotId);
      const nextSlot: RangeSelectionSlot = { ...target, end: t };
      updateCurrentTabSlots((prev) =>
        updateEditableSlotById(prev, slotId, { end: t }),
      );
      syncDraftForSlot(nextSlot);
      syncLinkedRegionAfterSlotEdit(nextSlot);
    },
    [
      currentSlots,
      currentTime,
      setActiveSlotIdForCurrentTab,
      syncDraftForSlot,
      syncLinkedRegionAfterSlotEdit,
      updateCurrentTabSlots,
    ],
  );

  const handleChangeSlotInPoint = useCallback(
    (slotId: string, nextVal: number | null) => {
      const target = currentSlots.find((s) => s.id === slotId);
      if (!target || target.locked) return;
      setActiveSlotIdForCurrentTab(slotId);
      if (nextVal !== null) {
        seekTo(nextVal);
      }
      const nextSlot: RangeSelectionSlot = { ...target, start: nextVal };
      updateCurrentTabSlots((prev) =>
        updateEditableSlotById(prev, slotId, { start: nextVal }),
      );
      syncDraftForSlot(nextSlot);
      syncLinkedRegionAfterSlotEdit(nextSlot);
    },
    [
      currentSlots,
      seekTo,
      setActiveSlotIdForCurrentTab,
      syncDraftForSlot,
      syncLinkedRegionAfterSlotEdit,
      updateCurrentTabSlots,
    ],
  );

  const handleChangeSlotOutPoint = useCallback(
    (slotId: string, nextVal: number | null) => {
      const target = currentSlots.find((s) => s.id === slotId);
      if (!target || target.locked) return;
      setActiveSlotIdForCurrentTab(slotId);
      if (nextVal !== null) {
        seekTo(nextVal);
      }
      const nextSlot: RangeSelectionSlot = { ...target, end: nextVal };
      updateCurrentTabSlots((prev) =>
        updateEditableSlotById(prev, slotId, { end: nextVal }),
      );
      syncDraftForSlot(nextSlot);
      syncLinkedRegionAfterSlotEdit(nextSlot);
    },
    [
      currentSlots,
      seekTo,
      setActiveSlotIdForCurrentTab,
      syncDraftForSlot,
      syncLinkedRegionAfterSlotEdit,
      updateCurrentTabSlots,
    ],
  );

  const handleTimelineDraftRange = useCallback(
    (range: { start: number; end: number } | null) => {
      setDraftRange(range);
    },
    [],
  );

  const handlePlaySlotRange = useCallback(
    (slotId: string) => {
      if (isRangePlaying && playingSlotId === slotId) {
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
        }
        stopRangePlayback();
        return;
      }
      if (!probe) return;
      const slot = currentSlots.find((s) => s.id === slotId);
      if (!slot || !isSlotRangeValid(slot)) return;
      setActiveSlotIdForCurrentTab(slotId);
      syncDraftForSlot(slot);
      const playheadTime = videoRef.current ? videoRef.current.currentTime : currentTime;
      const { start: clampedStart, end: clampedEnd } = clampRegion(
        slot.start!,
        slot.end!,
        probe.duration,
        0.05,
      );
      const playbackStart = resolveSlotPlaybackStart(clampedStart, clampedEnd, playheadTime);
      setPlayingSlotId(slotId);
      playRange(playbackStart, clampedEnd, {
        boundStart: clampedStart,
        boundEnd: clampedEnd,
      });
    },
    [
      currentSlots,
      currentTime,
      isRangePlaying,
      playRange,
      playingSlotId,
      probe,
      setActiveSlotIdForCurrentTab,
      stopRangePlayback,
      syncDraftForSlot,
    ],
  );

  const handleReplaySlotRange = useCallback(
    (slotId: string) => {
      if (!probe) return;
      const slot = currentSlots.find((s) => s.id === slotId);
      if (!slot || !isSlotRangeValid(slot)) return;
      setActiveSlotIdForCurrentTab(slotId);
      syncDraftForSlot(slot);
      const { start: clampedStart, end: clampedEnd } = clampRegion(
        slot.start!,
        slot.end!,
        probe.duration,
        0.05,
      );
      setPlayingSlotId(slotId);
      playRange(clampedStart, clampedEnd, {
        boundStart: clampedStart,
        boundEnd: clampedEnd,
      });
    },
    [currentSlots, playRange, probe, setActiveSlotIdForCurrentTab, syncDraftForSlot],
  );

  const handleSelectSlotTargetExportSegment = useCallback(
    (slotId: string, segmentId: string) => {
      setActiveExportSlotId(slotId);
      setExportSlots((prev) =>
        updateSlotById(prev, slotId, { targetExportSegmentId: segmentId }),
      );
      setSelectedExportSegmentId(segmentId);
    },
    [],
  );

  const handleMarkSlotRange = useCallback(
    (slotId: string, mode: EditMode) => {
      if (!probe) return;
      setActiveProcessSlotId(slotId);
      const slotIndex = processSlots.findIndex((s) => s.id === slotId);
      const slot = slotIndex >= 0 ? processSlots[slotIndex] : undefined;
      const hasValid = Boolean(slot && isSlotRangeValid(slot));
      const rawStart = hasValid ? slot!.start! : Math.max(0, currentTime);
      const rawEnd = hasValid ? slot!.end! : Math.min(probe.duration, rawStart + 1.5);
      const clamped = clampRegion(rawStart, rawEnd, probe.duration, 0.08);
      const resolvedLabel =
        slot?.name.trim() ||
        (slotIndex >= 0 ? `选段${slotIndex + 1}` : mode === 'cut' ? '剪除片段' : '模糊语音');

      const existingRegion = slot?.linkedRegionId
        ? regions.find((r) => r.id === slot.linkedRegionId)
        : undefined;

      if (existingRegion) {
        const nextStart = hasValid ? clamped.start : existingRegion.start;
        const nextEnd = hasValid ? clamped.end : existingRegion.end;
        const changed =
          existingRegion.mode !== mode ||
          existingRegion.label !== resolvedLabel ||
          Math.abs(existingRegion.start - nextStart) > 0.005 ||
          Math.abs(existingRegion.end - nextEnd) > 0.005;

        if (changed) {
          commitRegions((prev) =>
            prev
              .map((r) =>
                r.id === existingRegion.id
                  ? {
                      ...r,
                      mode,
                      start: nextStart,
                      end: nextEnd,
                      label: resolvedLabel,
                    }
                  : r,
              )
              .sort((a, b) => a.start - b.start),
          );
        }
        setSelectedRegionId(existingRegion.id);
        return;
      }

      const createdId = addRegion(clamped.start, clamped.end, mode, resolvedLabel, 'manual');
      if (createdId) {
        setProcessSlots((prev) =>
          updateSlotById(prev, slotId, { linkedRegionId: createdId }),
        );
      }
    },
    [addRegion, commitRegions, currentTime, probe, processSlots, regions],
  );

  const handleRunTranscribe = useCallback(
    async (keywordHint?: string) => {
      if (!probe) return;
      if (transcribeAbortRef.current) {
        transcribeAbortRef.current.abort();
      }
      const controller = new AbortController();
      transcribeAbortRef.current = controller;

      setIsTranscribing(true);
      setTranscribeError(null);
      setTranscribeProgress(null);
      setTranscript([]);

      let chunkSetId: string | null = null;
      try {
        const prepRes = await fetch('/api/media/transcribe/prepare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId: probe.fileId }),
          signal: controller.signal,
        });
        const prep = await parseJsonSafe<{
          chunkSetId?: string;
          totalChunks?: number;
          chunks?: Array<{ index: number; start: number; end: number }>;
          immediateSegments?: TranscriptSegment[];
          error?: string;
        }>(prepRes, '准备语音识别分段失败');

        if (!prepRes.ok) {
          throw new Error(prep.error || '语音识别失败');
        }

        if (Array.isArray(prep.immediateSegments)) {
          if (!controller.signal.aborted) {
            setTranscript(prep.immediateSegments);
          }
          return;
        }

        chunkSetId = prep.chunkSetId || null;
        const chunks = Array.isArray(prep.chunks) ? prep.chunks : [];
        if (!chunkSetId || chunks.length === 0) {
          return;
        }

        setTranscribeProgress({ completed: 0, total: chunks.length });

        let nextIdx = 0;
        let completed = 0;
        let succeeded = 0;
        let failedCount = 0;
        let fatalError: Error | null = null;
        let firstChunkError: Error | null = null;

        const runWorker = async () => {
          while (!controller.signal.aborted && !fatalError) {
            const i = nextIdx;
            nextIdx += 1;
            if (i >= chunks.length) break;

            const chunk = chunks[i];
            try {
              const chunkRes = await fetch('/api/media/transcribe/chunk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  fileId: probe.fileId,
                  chunkSetId,
                  chunkIndex: chunk.index,
                  keywordHint,
                }),
                signal: controller.signal,
              });
              const chunkData = await parseJsonSafe<{
                segments?: TranscriptSegment[];
                error?: string;
              }>(chunkRes, '语音识别失败');

              if (!chunkRes.ok) {
                const err = new Error(chunkData.error || '语音识别失败');
                if (
                  chunkRes.status === 400 ||
                  chunkRes.status === 401 ||
                  chunkRes.status === 403 ||
                  chunkRes.status === 404
                ) {
                  fatalError = err;
                  controller.abort();
                  break;
                }
                failedCount += 1;
                if (!firstChunkError) firstChunkError = err;
              } else {
                succeeded += 1;
                const incoming = chunkData.segments || [];
                if (!controller.signal.aborted && incoming.length > 0) {
                  setTranscript((prev) => mergeTranscriptSegments(prev, incoming));
                }
              }
            } catch (err) {
              if (controller.signal.aborted) break;
              failedCount += 1;
              if (!firstChunkError) {
                firstChunkError = err instanceof Error ? err : new Error('语音识别失败');
              }
            } finally {
              completed += 1;
              if (!controller.signal.aborted) {
                setTranscribeProgress({ completed, total: chunks.length });
              }
            }
          }
        };

        const workerCount = Math.min(3, chunks.length);
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

        if (fatalError) {
          throw fatalError;
        }
        if (controller.signal.aborted) {
          return;
        }
        if (succeeded === 0 && failedCount > 0 && firstChunkError) {
          throw firstChunkError;
        }
        if (failedCount > 0) {
          setTranscribeError(
            `部分时段（${failedCount} 段）识别超时或失败，其余段落已保留并可正常搜索。`,
          );
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setTranscribeError(err instanceof Error ? err.message : '语音识别失败');
        }
      } finally {
        if (chunkSetId) {
          fetch('/api/media/transcribe/cleanup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chunkSetId }),
            keepalive: true,
          }).catch(() => {});
        }
        if (transcribeAbortRef.current === controller) {
          transcribeAbortRef.current = null;
          setIsTranscribing(false);
          setTranscribeProgress(null);
        }
      }
    },
    [probe],
  );

  const handleAddRegionFromSegment = useCallback(
    (seg: TranscriptSegment, mode: EditMode) => {
      const cleanLabel = seg.text.split('（')[0].trim().slice(0, 24) || seg.text.slice(0, 24);
      addRegion(seg.start, seg.end, mode, cleanLabel, 'ai');
      seekTo(seg.start);
    },
    [addRegion, seekTo],
  );

  const handleAddAllMatches = useCallback(
    (matches: TranscriptSegment[], mode: EditMode, label: string) => {
      if (!probe || matches.length === 0) return;
      const additions: AudioRegion[] = matches.map((seg) => {
        const clamped = clampRegion(seg.start, seg.end, probe.duration, 0.08);
        return {
          id: createId(),
          start: clamped.start,
          end: clamped.end,
          mode,
          label,
          intensity: 0.85,
          fadeMs: 25,
          source: 'ai',
        };
      });
      commitRegions((prev) => [...prev, ...additions].sort((a, b) => a.start - b.start));
      setSelectedRegionId(additions[0].id);
      seekTo(additions[0].start);
    },
    [commitRegions, probe, seekTo],
  );

  const stopExportPolling = useCallback((cancelRemote = false) => {
    if (exportPollTimerRef.current !== null) {
      window.clearTimeout(exportPollTimerRef.current);
      exportPollTimerRef.current = null;
    }
    const prevJobId = activeExportJobIdRef.current;
    activeExportJobIdRef.current = null;
    if (cancelRemote && prevJobId) {
      fetch(`/api/media/export/cancel/${prevJobId}`, { method: 'POST' }).catch(() => {});
    }
  }, []);

  const runAsyncExportJob = useCallback(
    async (
      mode: 'single' | 'batch',
      payload: Record<string, unknown>,
      initialStage: string,
      totalItems: number,
    ) => {
      stopExportPolling(true);
      setIsExporting(true);
      setExportError(null);
      setExportResult(null);
      setBatchResults(null);
      setExportJobProgress({
        jobId: '',
        mode,
        status: 'running',
        stage: initialStage,
        progressPct: 1,
        completedItems: 0,
        totalItems,
      });

      try {
        const startRes = await fetch('/api/media/export/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode, ...payload }),
        });
        const startData = await parseJsonSafe<{ jobId?: string; error?: string }>(
          startRes,
          mode === 'batch' ? '启动批量分割导出失败' : '启动导出任务失败',
        );
        if (!startRes.ok || !startData.jobId) {
          throw new Error(startData.error || '启动导出任务失败');
        }

        const jobId = startData.jobId;
        activeExportJobIdRef.current = jobId;
        let consecutivePollErrors = 0;

        const pollOnce = async () => {
          if (activeExportJobIdRef.current !== jobId) return;
          try {
            const statusRes = await fetch(`/api/media/export/status/${jobId}`, {
              cache: 'no-store',
            });
            if (isTransientPollStatus(statusRes.status)) {
              consecutivePollErrors += 1;
              const decision = computeNextPollDelayMs({
                baseIntervalMs: 2500,
                httpStatus: statusRes.status,
                retryAfterHeader: statusRes.headers.get('Retry-After'),
                consecutiveRetries: consecutivePollErrors,
              });
              if (!decision.shouldAbort && activeExportJobIdRef.current === jobId) {
                if (decision.isRateLimited) {
                  setExportJobProgress((prev) =>
                    prev
                      ? {
                          ...prev,
                          stage: prev.stage.includes('后台仍在继续处理')
                            ? prev.stage
                            : `${prev.stage}（进度同步稍慢，后台仍在继续处理…）`,
                        }
                      : prev,
                  );
                }
                exportPollTimerRef.current = window.setTimeout(() => {
                  void pollOnce();
                }, decision.delayMs);
                return;
              }
            }

            const statusData = await parseJsonSafe<ExportJobStatusResponse & { error?: string }>(
              statusRes,
              '查询导出进度失败',
            );
            if (!statusRes.ok) {
              throw new Error(statusData.error || '查询导出进度失败');
            }
            consecutivePollErrors = 0;
            if (activeExportJobIdRef.current !== jobId) return;

            setExportJobProgress(statusData);
            if (statusData.status === 'completed') {
              activeExportJobIdRef.current = null;
              if (statusData.mode === 'batch' && statusData.items) {
                setBatchResults(statusData.items);
              } else if (statusData.result) {
                setExportResult(statusData.result);
              }
              setIsExporting(false);
              setExportJobProgress(null);
              return;
            }
            if (statusData.status === 'failed') {
              activeExportJobIdRef.current = null;
              setExportError(statusData.error || '导出处理失败');
              setIsExporting(false);
              setExportJobProgress(null);
              return;
            }
            if (statusData.status === 'cancelled') {
              activeExportJobIdRef.current = null;
              setIsExporting(false);
              setExportJobProgress(null);
              return;
            }

            exportPollTimerRef.current = window.setTimeout(() => {
              void pollOnce();
            }, 2500);
          } catch (pollErr) {
            consecutivePollErrors += 1;
            const decision = computeNextPollDelayMs({
              baseIntervalMs: 2500,
              httpStatus: 0,
              consecutiveRetries: consecutivePollErrors,
            });
            if (!decision.shouldAbort && activeExportJobIdRef.current === jobId) {
              exportPollTimerRef.current = window.setTimeout(() => {
                void pollOnce();
              }, decision.delayMs);
              return;
            }
            activeExportJobIdRef.current = null;
            setExportError(pollErr instanceof Error ? pollErr.message : '导出进度查询异常');
            setIsExporting(false);
            setExportJobProgress(null);
          }
        };

        exportPollTimerRef.current = window.setTimeout(() => {
          void pollOnce();
        }, 1200);
      } catch (err) {
        activeExportJobIdRef.current = null;
        setExportError(err instanceof Error ? err.message : '导出失败');
        setIsExporting(false);
        setExportJobProgress(null);
      }
    },
    [stopExportPolling],
  );

  const handleStartExport = useCallback(
    async (options: SingleExportRequest) => {
      if (!probe) return;
      await runAsyncExportJob(
        'single',
        {
          fileId: probe.fileId,
          regions,
          aspectRatio: options.aspectRatio,
          aspectFit: options.aspectFit,
          coverId: options.coverId,
          voiceMode: documentaryVoiceMode,
          transcriptSegments: transcript,
        },
        '正在准备处理并封装视频…',
        1,
      );
    },
    [documentaryVoiceMode, probe, regions, runAsyncExportJob, transcript],
  );

  const handleStartBatchExport = useCallback(
    async (options: BatchExportRequest) => {
      if (!probe) return;
      await runAsyncExportJob(
        'batch',
        {
          fileId: probe.fileId,
          regions,
          aspectRatio: options.aspectRatio,
          aspectFit: options.aspectFit,
          segments: options.segments,
          voiceMode: documentaryVoiceMode,
          transcriptSegments: transcript,
        },
        `正在准备批量导出（共 ${options.segments.length} 个视频）…`,
        options.segments.length,
      );
    },
    [documentaryVoiceMode, probe, regions, runAsyncExportJob, transcript],
  );

  const handleCancelRegularExport = useCallback(() => {
    stopExportPolling(true);
    setIsExporting(false);
    setExportJobProgress(null);
    setIsExportOpen(false);
  }, [stopExportPolling]);

  const stopAiPolling = useCallback(() => {
    if (aiPollTimerRef.current !== null) {
      window.clearTimeout(aiPollTimerRef.current);
      aiPollTimerRef.current = null;
    }
  }, []);

  const handleStartDocumentaryGeneration = useCallback(
    async (req: {
      title: string;
      clipStart?: number;
      clipEnd?: number;
      preferredSegmentId?: string | null;
      forceRegenerate?: boolean;
    }) => {
      if (!probe) return;
      const rawStart = req.clipStart ?? 0;
      const rawEnd = req.clipEnd ?? probe.duration;
      const { start, end } = normalizeDocumentaryRange(rawStart, rawEnd, probe.duration);
      const resolvedCover = resolveDocumentaryCoverForRange({
        exportSegments,
        clipStart: start,
        clipEnd: end,
        preferredSegmentId: req.preferredSegmentId,
      });
      const activeCoverId = resolvedCover.coverId;

      if (!req.forceRegenerate) {
        const existing = findGeneratedDocumentaryForRange(generatedDocsRef.current, {
          clipStart: start,
          clipEnd: end,
          mediaDuration: probe.duration,
          aspectRatio,
          colorMode: documentaryColorMode,
          density: documentaryDensity,
          imageProvider: documentaryImageProvider,
          voiceMode: documentaryVoiceMode,
          coverId: activeCoverId,
          regions,
        });
        if (existing) {
          stopAiPolling();
          stopExportPolling(true);
          setExportJobProgress(null);
          lastDocumentaryReqRef.current = {
            title: req.title,
            clipStart: start,
            clipEnd: end,
            preferredSegmentId: req.preferredSegmentId,
          };
          setIsExporting(false);
          setExportError(null);
          setBatchResults(null);
          setAiJobProgress({
            jobId: '',
            status: 'completed',
            stage: '区段视频已经生成',
            progressPct: 100,
            completedScenes: existing.storyboard.length,
            totalScenes: existing.storyboard.length,
            duration: existing.result.duration,
            title: req.title,
            colorMode: existing.colorMode,
            density: existing.density,
            imageProvider: existing.imageProvider,
            voiceMode: existing.voiceMode,
            storyboard: existing.storyboard,
            result: existing.result,
          });
          setExportResult(existing.result);
          setDocModalMeta({
            generationCount: existing.generationCount,
            isCached: true,
          });
          setIsExportOpen(true);
          setProjectNotice({
            kind: 'success',
            text: `区段视频已经生成（第 ${existing.generationCount} 版），已为您直接打开（如需新版可点击「重新生成视频」）`,
          });
          return;
        }
      }

      stopAiPolling();
      stopExportPolling(true);
      setExportJobProgress(null);
      lastDocumentaryReqRef.current = {
        title: req.title,
        clipStart: start,
        clipEnd: end,
        preferredSegmentId: req.preferredSegmentId,
      };
      setIsExportOpen(true);
      setIsExporting(true);
      setExportError(null);
      setExportResult(null);
      setBatchResults(null);
      const estDur = Math.max(0.2, end - start);
      const activeColorMode = documentaryColorMode;
      const activeDensity = documentaryDensity;
      const activeImageProvider = documentaryImageProvider;
      const activeVoiceMode = documentaryVoiceMode;
      const projectedTranscript = projectTranscriptForSegment(transcript, start, end, regions);
      setAiJobProgress({
        jobId: '',
        status: 'running',
        stage: req.forceRegenerate
          ? activeVoiceMode === 'original'
            ? '正在重新生成写实纪录片视频并保留原声…'
            : '正在重新生成写实纪录片视频与 AI 配音…'
          : '正在准备语音轨道与写实纪录片生成任务…',
        progressPct: 2,
        completedScenes: 0,
        totalScenes: 0,
        duration: estDur,
        title: req.title,
        colorMode: activeColorMode,
        density: activeDensity,
        imageProvider: activeImageProvider,
        voiceMode: activeVoiceMode,
        storyboard: [],
      });

      try {
        const startRes = await fetch('/api/media/generate-documentary/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileId: probe.fileId,
            title: req.title,
            regions,
            clipStart: start,
            clipEnd: end,
            aspectRatio,
            aspectFit,
            colorMode: activeColorMode,
            density: activeDensity,
            imageProvider: activeImageProvider,
            voiceMode: activeVoiceMode,
            coverId: activeCoverId,
            transcriptSegments: projectedTranscript,
          }),
        });
        const startData = await parseJsonSafe<{ jobId?: string; error?: string }>(
          startRes,
          '启动 AI 纪录片生成失败',
        );
        if (!startRes.ok || !startData.jobId) {
          throw new Error(startData.error || '启动 AI 纪录片生成失败');
        }

        const jobId = startData.jobId;
        let consecutiveAiPollErrors = 0;
        const pollOnce = async () => {
          try {
            const statusRes = await fetch(`/api/media/generate-documentary/status/${jobId}`, {
              cache: 'no-store',
            });
            if (isTransientPollStatus(statusRes.status)) {
              consecutiveAiPollErrors += 1;
              const decision = computeNextPollDelayMs({
                baseIntervalMs: 2500,
                httpStatus: statusRes.status,
                retryAfterHeader: statusRes.headers.get('Retry-After'),
                consecutiveRetries: consecutiveAiPollErrors,
              });
              if (!decision.shouldAbort) {
                aiPollTimerRef.current = window.setTimeout(() => {
                  void pollOnce();
                }, decision.delayMs);
                return;
              }
            }
            const statusData = await parseJsonSafe<
              DocumentaryJobStatusResponse & { error?: string }
            >(statusRes, '查询纪录片生成进度失败');
            if (!statusRes.ok) {
              throw new Error(statusData.error || '查询纪录片生成进度失败');
            }
            consecutiveAiPollErrors = 0;

            setAiJobProgress(statusData);
            if (statusData.status === 'completed' && statusData.result) {
              const { entries: nextEntries, entry: savedEntry } = upsertGeneratedDocumentaryEntry(
                generatedDocsRef.current,
                {
                  clipStart: start,
                  clipEnd: end,
                  mediaDuration: probe.duration,
                  aspectRatio,
                  colorMode: activeColorMode,
                  density: activeDensity,
                  imageProvider: activeImageProvider,
                  voiceMode: activeVoiceMode,
                  coverId: activeCoverId,
                  regions,
                  title: req.title,
                  result: statusData.result,
                  storyboard: statusData.storyboard || statusData.result.storyboard || [],
                },
              );
              generatedDocsRef.current = nextEntries;
              setGeneratedDocumentaries(nextEntries);
              setDocModalMeta({
                generationCount: savedEntry.generationCount,
                isCached: false,
              });
              setExportResult(statusData.result);
              setIsExporting(false);
              setProjectNotice({
                kind: 'success',
                text: req.forceRegenerate
                  ? `第 ${savedEntry.generationCount} 版视频已重新生成，并已同步至选段与导出分段`
                  : `视频已经生成（第 ${savedEntry.generationCount} 版），并已同步至选段与导出分段`,
              });
              return;
            }
            if (statusData.status === 'failed') {
              throw new Error(statusData.error || 'AI 纪录片生成失败');
            }
            if (statusData.status === 'cancelled') {
              setIsExporting(false);
              setAiJobProgress(null);
              return;
            }

            aiPollTimerRef.current = window.setTimeout(() => {
              void pollOnce();
            }, 2500);
          } catch (pollErr) {
            consecutiveAiPollErrors += 1;
            const decision = computeNextPollDelayMs({
              baseIntervalMs: 2500,
              httpStatus: 0,
              consecutiveRetries: consecutiveAiPollErrors,
            });
            if (!decision.shouldAbort) {
              aiPollTimerRef.current = window.setTimeout(() => {
                void pollOnce();
              }, decision.delayMs);
              return;
            }
            setExportError(pollErr instanceof Error ? pollErr.message : '生成进度查询异常');
            setIsExporting(false);
          }
        };

        aiPollTimerRef.current = window.setTimeout(() => {
          void pollOnce();
        }, 1200);
      } catch (err) {
        setExportError(err instanceof Error ? err.message : '生成写实纪录片视频失败');
        setIsExporting(false);
      }
    },
    [
      aspectFit,
      aspectRatio,
      documentaryColorMode,
      documentaryVoiceMode,
      exportSegments,
      probe,
      regions,
      stopAiPolling,
      stopExportPolling,
      transcript,
    ],
  );

  const handleGenerateDocumentaryForSlot = useCallback(
    (slotId: string, forceRegenerate = false) => {
      if (!probe) return;
      const slotIdx = exportSlots.findIndex((s) => s.id === slotId);
      const slot = slotIdx >= 0 ? exportSlots[slotIdx] : undefined;
      if (!slot || !isSlotRangeValid(slot)) return;
      const { start, end } = normalizeDocumentaryRange(slot.start!, slot.end!, probe.duration);
      const targetSegId = resolveSlotTargetSegmentId(slot, slotIdx, exportSegments);
      void handleStartDocumentaryGeneration({
        title: slot.name.trim() || '纪录片选段',
        clipStart: start,
        clipEnd: end,
        preferredSegmentId: targetSegId,
        forceRegenerate,
      });
    },
    [exportSegments, exportSlots, handleStartDocumentaryGeneration, probe],
  );

  const handleGenerateDocumentaryForSegment = useCallback(
    (segmentId: string, forceRegenerate = false) => {
      if (!probe) return;
      const seg = exportSegments.find((s) => s.id === segmentId);
      if (!seg) return;
      const { start, end } = normalizeDocumentaryRange(seg.start, seg.end, probe.duration);
      void handleStartDocumentaryGeneration({
        title: seg.title.trim() || '纪录片选段',
        clipStart: start,
        clipEnd: end,
        preferredSegmentId: seg.id,
        forceRegenerate,
      });
    },
    [exportSegments, handleStartDocumentaryGeneration, probe],
  );

  const handleCancelDocumentaryGeneration = useCallback(() => {
    stopAiPolling();
    const activeJobId = aiJobProgress?.jobId;
    if (activeJobId) {
      fetch(`/api/media/generate-documentary/cancel/${activeJobId}`, {
        method: 'POST',
      }).catch(() => {});
    }
    setIsExporting(false);
    setAiJobProgress(null);
    setIsExportOpen(false);
  }, [aiJobProgress?.jobId, stopAiPolling]);

  const resolvedTargetExportSegmentId = useMemo(() => {
    if (
      selectedExportSegmentId &&
      exportSegments.some((seg) => seg.id === selectedExportSegmentId)
    ) {
      return selectedExportSegmentId;
    }
    return exportSegments[0]?.id ?? null;
  }, [exportSegments, selectedExportSegmentId]);

  const activeOrFirstValidExportSlot = useMemo(() => {
    if (activeExportSlot && isSlotRangeValid(activeExportSlot)) return activeExportSlot;
    return exportSlots.find((s) => isSlotRangeValid(s)) ?? null;
  }, [activeExportSlot, exportSlots]);

  const hasValidInOutSelection = Boolean(activeOrFirstValidExportSlot);

  const handleAddExportSegment = useCallback(() => {
    if (!probe) return;
    const nextId = createId();
    setExportSegments((prev) =>
      appendSplitSegment(prev, probe.duration, probe.fps, currentTime).map((item) =>
        'id' in item ? item : { id: nextId, ...item },
      ),
    );
    setSelectedExportSegmentId(nextId);
  }, [currentTime, probe]);

  const handleUpdateExportSegment = useCallback(
    (id: string, patch: Partial<SplitSegmentInput>) => {
      setExportSegments((prev) =>
        prev.map((seg) => (seg.id === id ? { ...seg, ...patch } : seg)),
      );
    },
    [],
  );

  const handleApplySlotToExportSegment = useCallback(
    (slotId: string, segmentId: string) => {
      if (!probe) return;
      const slot = exportSlots.find((s) => s.id === slotId);
      if (!slot || !isSlotRangeValid(slot)) return;
      const { start, end } = applyRangeToSegmentBounds(
        slot.start!,
        slot.end!,
        probe.duration,
        probe.fps,
      );
      handleUpdateExportSegment(segmentId, { start, end });
      setExportSlots((prev) =>
        updateSlotById(prev, slotId, { targetExportSegmentId: segmentId }),
      );
      setSelectedExportSegmentId(segmentId);
      setActiveExportSlotId(slotId);
    },
    [exportSlots, handleUpdateExportSegment, probe],
  );

  const handleApplyActiveSelectionToExportSegment = useCallback(
    (segmentId: string) => {
      if (!activeOrFirstValidExportSlot) return;
      handleApplySlotToExportSegment(activeOrFirstValidExportSlot.id, segmentId);
    },
    [activeOrFirstValidExportSlot, handleApplySlotToExportSegment],
  );

  const handleDeleteExportSegment = useCallback((id: string) => {
    setExportSegments((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((seg) => seg.id !== id);
    });
  }, []);

  const handleUploadSegmentCover = useCallback(async (segmentId: string, file: File) => {
    setCoverBusyId(segmentId);
    setCoverError(null);
    try {
      const payload = await encodeCoverImageToJson(file);
      const res = await fetch('/api/media/upload-cover-json', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const data = await parseJsonSafe<{
        coverId?: string;
        coverName?: string;
        coverPreviewUrl?: string;
        error?: string;
      }>(res, '上传封面图失败');
      if (!res.ok || !data.coverId || !data.coverPreviewUrl) {
        throw new Error(data.error || '上传封面图失败');
      }
      setExportSegments((prev) =>
        prev.map((s) =>
          s.id === segmentId
            ? {
                ...s,
                coverId: data.coverId,
                coverPreviewUrl: data.coverPreviewUrl,
                coverName: data.coverName || file.name,
                coverDataUrl: payload.dataBase64,
                coverMimeType: payload.mimeType,
              }
            : s,
        ),
      );
    } catch (err) {
      setCoverError(err instanceof Error ? err.message : '上传封面失败');
    } finally {
      setCoverBusyId(null);
    }
  }, []);

  const handleCaptureSegmentCover = useCallback(
    async (segmentId: string, timestamp: number) => {
      if (!probe) return;
      setCoverBusyId(segmentId);
      setCoverError(null);
      try {
        const res = await fetch('/api/media/capture-cover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId: probe.fileId, timestamp }),
        });
        const data = await parseJsonSafe<{
          coverId?: string;
          coverName?: string;
          coverPreviewUrl?: string;
          error?: string;
        }>(res, '截取封面帧失败');
        if (!res.ok || !data.coverId || !data.coverPreviewUrl) {
          throw new Error(data.error || '截取封面帧失败');
        }
        const captured = await fetchImageUrlAsDataUrl(data.coverPreviewUrl);
        setExportSegments((prev) =>
          prev.map((s) =>
            s.id === segmentId
              ? {
                  ...s,
                  coverId: data.coverId,
                  coverPreviewUrl: data.coverPreviewUrl,
                  coverName: data.coverName || '视频截帧',
                  coverDataUrl: captured?.dataUrl,
                  coverMimeType: captured?.mimeType || 'image/png',
                }
              : s,
          ),
        );
      } catch (err) {
        setCoverError(err instanceof Error ? err.message : '截取封面帧失败');
      } finally {
        setCoverBusyId(null);
      }
    },
    [probe],
  );

  const handleGenerateSegmentIntro = useCallback(
    async (segmentId: string) => {
      if (!probe || introBusySegmentId) return;
      const seg = exportSegments.find((s) => s.id === segmentId);
      if (!seg) return;

      setIntroBusySegmentId(segmentId);
      setIntroError(null);
      try {
        const res = await fetch('/api/media/segment-intro', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileId: probe.fileId,
            segmentTitle: seg.title,
            start: seg.start,
            end: seg.end,
            regions,
            transcriptSegments: transcript,
          }),
        });
        const data = await parseJsonSafe<{
          intro?: SegmentVideoIntro;
          error?: string;
        }>(res, '生成视频介绍失败');

        if (!res.ok || !data.intro) {
          throw new Error(data.error || '生成视频介绍失败');
        }

        const generatedIntro = data.intro;
        setExportSegments((prev) =>
          prev.map((item) =>
            item.id === segmentId ? { ...item, videoIntro: generatedIntro } : item,
          ),
        );
        setIntroModalSegmentId(segmentId);
        setProjectNotice({
          kind: 'success',
          text: `「${seg.title}」视频介绍已生成，已为您打开精排文案窗口`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '生成视频介绍失败';
        setIntroError(msg);
        setProjectNotice({
          kind: 'error',
          text: msg,
        });
      } finally {
        setIntroBusySegmentId(null);
      }
    },
    [exportSegments, introBusySegmentId, probe, regions, transcript],
  );

  const handleOpenSegmentIntro = useCallback((segmentId: string) => {
    setIntroError(null);
    setIntroModalSegmentId(segmentId);
  }, []);

  const handleUpdateSegmentIntro = useCallback(
    (segmentId: string, nextIntro: SegmentVideoIntro) => {
      handleUpdateExportSegment(segmentId, { videoIntro: nextIntro });
    },
    [handleUpdateExportSegment],
  );

  const buildSerializedProjectJson = useCallback(
    async (overrideLocalPath?: string): Promise<string> => {
      if (!probe) {
        throw new Error('当前未加载视频，无法保存工程');
      }
      const enrichedSegments: SplitSegmentInput[] = await Promise.all(
        exportSegments.map(async (seg) => {
          if (seg.coverDataUrl || !seg.coverPreviewUrl) return seg;
          const fetched = await fetchImageUrlAsDataUrl(seg.coverPreviewUrl);
          if (!fetched) return seg;
          return {
            ...seg,
            coverDataUrl: fetched.dataUrl,
            coverMimeType: fetched.mimeType,
          };
        }),
      );

      const effectiveProbe: VideoProbeInfo =
        overrideLocalPath && overrideLocalPath.trim()
          ? { ...probe, localPath: overrideLocalPath.trim() }
          : probe;

      const project = serializeProjectFile({
        probe: effectiveProbe,
        regions,
        transcript,
        aspectRatio,
        aspectFit,
        exportSegments: enrichedSegments,
        exportSlots,
        processSlots,
        activeSlotTab,
        ...(currentProjectPath.trim() ? { projectFilePath: currentProjectPath.trim() } : {}),
      });
      return encodeProjectFile(project);
    },
    [
      activeSlotTab,
      aspectFit,
      aspectRatio,
      currentProjectPath,
      exportSegments,
      exportSlots,
      probe,
      processSlots,
      regions,
      transcript,
    ],
  );

  const handleUpdateProjectPath = useCallback(
    (nextPath: string) => {
      const cleaned = nextPath.trim();
      setCurrentProjectPath(cleaned);
      saveProjectPathMemo(currentProjectName || probe?.fileName, cleaned);
      setProjectNotice({
        kind: 'success',
        text: cleaned
          ? `已记录工程路径备注「${cleaned}」（按 Ctrl+S 保存时会随工程写入）`
          : '已清除工程路径备注',
      });
    },
    [currentProjectName, probe?.fileName],
  );

  const handleProjectSaved = useCallback(
    (result: SaveProjectResultInfo) => {
      setCurrentProjectName(result.fileName);
      const memoPath = currentProjectPath.trim() || loadProjectPathMemo(result.fileName);
      if (memoPath && !currentProjectPath.trim()) {
        setCurrentProjectPath(memoPath);
      }
      setProjectNotice({
        kind: 'success',
        text: formatProjectSavedNotice({
          fileName: result.fileName,
          recordedPath: memoPath,
          viaFallbackDownload: true,
        }),
      });
    },
    [currentProjectPath],
  );

  const handleSaveProject = useCallback(
    async (saveAs = false) => {
      if (!probe || isSavingProjectRef.current) return;
      const existingHandle = savedProjectHandleRef.current;
      const defaultFileName =
        existingHandle?.name ||
        (currentProjectName
          ? normalizeProjectFileName(currentProjectName, probe.fileName)
          : buildProjectFileName(probe.fileName));

      type SavePickerWindow = Window & {
        showSaveFilePicker?: (options?: {
          suggestedName?: string;
          types?: Array<{
            description?: string;
            accept: Record<string, string[]>;
          }>;
        }) => Promise<ProjectFileHandle>;
      };

      if (!saveAs && existingHandle) {
        isSavingProjectRef.current = true;
        setIsSavingProject(true);
        try {
          const permitted = await ensureProjectFileWritePermission(existingHandle);
          if (!permitted) {
            throw new Error('未获得原工程文件写入权限');
          }
          const encodedContent = await buildSerializedProjectJson();
          const writable = await existingHandle.createWritable();
          await writable.write(
            new Blob([encodedContent], { type: 'application/octet-stream' }),
          );
          await writable.close();

          const savedName = existingHandle.name || defaultFileName;
          const memoPath = currentProjectPath.trim() || loadProjectPathMemo(savedName);
          setProjectNotice({
            kind: 'success',
            text: formatProjectSavedNotice({
              fileName: savedName,
              recordedPath: memoPath,
              overwrittenInPlace: true,
            }),
          });
          return;
        } catch {
          // Handle may have been moved, deleted, or revoked; clear and fall through to picker
          savedProjectHandleRef.current = null;
        } finally {
          isSavingProjectRef.current = false;
          setIsSavingProject(false);
        }
      }

      const fsWindow = window as SavePickerWindow;
      if (typeof fsWindow.showSaveFilePicker === 'function') {
        isSavingProjectRef.current = true;
        try {
          // Call synchronously inside the click/shortcut gesture so the native OS "Save As" dialog opens directly.
          const fileHandle = await fsWindow.showSaveFilePicker({
            suggestedName: defaultFileName,
            types: [
              {
                description: `声影局部模糊工程文件 (${PROJECT_FILE_EXTENSION})`,
                accept: { 'application/octet-stream': [PROJECT_FILE_EXTENSION] },
              },
            ],
          });

          setIsSavingProject(true);
          const encodedContent = await buildSerializedProjectJson();
          const writable = await fileHandle.createWritable();
          await writable.write(
            new Blob([encodedContent], { type: 'application/octet-stream' }),
          );
          await writable.close();
          savedProjectHandleRef.current = fileHandle;
          const savedName = fileHandle.name || defaultFileName;
          setCurrentProjectName(savedName);
          const memoPath =
            (saveAs ? loadProjectPathMemo(savedName) : currentProjectPath.trim() || loadProjectPathMemo(savedName)) ||
            '';
          setCurrentProjectPath(memoPath);

          setProjectNotice({
            kind: 'success',
            text: formatProjectSavedNotice({
              fileName: savedName,
              recordedPath: memoPath,
              saveAs,
            }),
          });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          const inIframe = window.self !== window.top;
          setSaveFallbackReason(
            inIframe
              ? '当前处于嵌入式预览框中，Chrome/Edge 浏览器安全策略会禁止跨源内嵌页面直接弹出系统「另存为」路径对话框。请点击下方「在独立标签页打开」即可像导入工程一样直接弹出系统保存路径窗口，或直接在此修改名称后下载保存。'
              : '当前浏览器暂未允许直接弹出系统「另存为」路径对话框；您可以直接在此修改工程名称后下载保存（或在浏览器设置中开启「下载前询问每个文件的保存位置」）。',
          );
          setIsSaveProjectOpen(true);
          return;
        } finally {
          isSavingProjectRef.current = false;
          setIsSavingProject(false);
        }
      }

      setSaveFallbackReason(
        '当前浏览器暂不支持直接唤起系统「另存为」对话框；您可以在此修改工程名称后下载保存（可在浏览器设置中开启「下载前询问每个文件的保存位置」以每次选择目录）。',
      );
      setIsSaveProjectOpen(true);
    },
    [buildSerializedProjectJson, currentProjectPath, probe],
  );

  const handleSaveProjectDirectly = useCallback(
    () => handleSaveProject(false),
    [handleSaveProject],
  );

  const handleSaveProjectAs = useCallback(
    () => handleSaveProject(true),
    [handleSaveProject],
  );

  const handleRestoreVideoFromProject = useCallback(
    async (
      project: VoiceBlurProjectFile,
      projectFileName?: string,
      fileHandle?: ProjectFileHandle | null,
    ) => {
      if (projectFileName !== undefined) {
        setCurrentProjectName(projectFileName);
      }
      if (fileHandle !== undefined) {
        savedProjectHandleRef.current = fileHandle;
      }
      if (project.sourceVideo.isDemo) {
        await handleLoadDemo(project);
        return;
      }

      const isAudioProject =
        project.sourceVideo.hasVideo === false ||
        /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(project.sourceVideo.fileName || '');
      const mediaNoun = isAudioProject ? '原音频' : '原视频';
      const savedPath = formatProjectVideoPath(project.sourceVideo);
      if (
        !project.sourceVideo.fileId &&
        !project.sourceVideo.serverPath &&
        !(project.sourceVideo.fileSize > 0)
      ) {
        setProbe(null);
        setVideoUrl(null);
        resetProjectState({ preserveProjectName: true, preserveProjectHandle: true });
        setPendingProject(project);
        setPendingVideoLoadError(
          `工程文件中未包含可自动读取的服务端缓存路径，请根据下方记录的路径手动拖入${mediaNoun}。`,
        );
        setMediaError(null);
        setProjectNotice({
          kind: 'error',
          text: `自动读取${mediaNoun}失败（${savedPath}），请按页面提示手动拖入${mediaNoun}`,
        });
        return;
      }

      setIsLoadingMedia(true);
      setLoadingMessage(`正在尝试自动读取${mediaNoun}「${project.sourceVideo.fileName}」…`);
      setMediaError(null);

      try {
        const res = await fetch('/api/media/restore-source', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            fileId: project.sourceVideo.fileId,
            serverPath: project.sourceVideo.serverPath,
            fileName: project.sourceVideo.fileName,
            fileSize: project.sourceVideo.fileSize,
            duration: project.sourceVideo.duration,
            hasVideo: project.sourceVideo.hasVideo,
            isDemo: project.sourceVideo.isDemo,
          }),
        });

        const data = await parseJsonSafe<{
          probe?: VideoProbeInfo;
          videoUrl?: string;
          transcript?: TranscriptSegment[];
          error?: string;
        }>(res, `自动读取${mediaNoun}失败`);

        if (!res.ok || !data.probe || !data.videoUrl) {
          throw new Error(
            data.error || `无法自动读取${mediaNoun}文件，请根据下方提示路径手动拖入${mediaNoun}。`,
          );
        }

        resetProjectState({ preserveProjectName: true, preserveProjectHandle: true });
        setLoadingMessage(`正在解析「${project.sourceVideo.fileName}」音频波形…`);
        const wave = await fetchServerWaveform(data.probe.fileId, data.videoUrl);
        const restoredProbe: VideoProbeInfo = {
          ...data.probe,
          localPath: project.sourceVideo.filePath || data.probe.fileName,
        };
        setProbe(restoredProbe);
        setVideoUrl(data.videoUrl);
        setPeaks(wave.peaks);
        setPendingProject(null);
        setPendingVideoLoadError(null);
        applyProjectToLoadedVideo(project, restoredProbe, data.transcript, true);
      } catch (err) {
        const reason =
          err instanceof Error
            ? err.message
            : `无法自动读取${mediaNoun}文件，请根据下方提示路径手动拖入${mediaNoun}。`;
        setProbe(null);
        setVideoUrl(null);
        resetProjectState({ preserveProjectName: true, preserveProjectHandle: true });
        setPendingProject(project);
        setPendingVideoLoadError(reason);
        setMediaError(null);

        // Check browser IndexedDB for a previously remembered local file handle.
        const remembered = await findRememberedMediaHandle({
          fileName: project.sourceVideo.fileName,
          fileSize: project.sourceVideo.fileSize,
        });
        if (remembered) {
          try {
            const perm = await checkOrRequestMediaReadPermission(remembered.handle, false);
            if (perm === 'granted' && typeof remembered.handle.getFile === 'function') {
              const localFile = await remembered.handle.getFile();
              pendingProjectRef.current = project;
              setIsLoadingMedia(false);
              await handleFileSelected(localFile, remembered.handle);
              return;
            }
            if (perm === 'prompt') {
              setRememberedMediaEntry(remembered);
              setProjectNotice({
                kind: 'success',
                text: `已找到本机浏览器记住的「${remembered.fileName}」，请点击「一键授权恢复」`,
              });
              return;
            }
            await removeRememberedMediaHandle({
              fileName: remembered.fileName,
              fileSize: remembered.fileSize,
            });
          } catch {
            await removeRememberedMediaHandle({
              fileName: remembered.fileName,
              fileSize: remembered.fileSize,
            });
          }
        }

        setRememberedMediaEntry(null);
        setProjectNotice({
          kind: 'error',
          text: `自动读取${mediaNoun}失败，请按提示手动拖入「${project.sourceVideo.fileName}」`,
        });
      } finally {
        setIsLoadingMedia(false);
      }
    },
    [applyProjectToLoadedVideo, handleFileSelected, handleLoadDemo, resetProjectState],
  );

  const handleImportProjectFile = useCallback(
    async (file: File, fileHandle?: ProjectFileHandle | null) => {
      try {
        if (!isProjectFileName(file.name)) {
          throw new Error(
            `文件类型不匹配：仅支持导入本应用导出的 ${PROJECT_FILE_EXTENSION} 工程文件，无法导入普通 JSON 或其他文件`,
          );
        }
        const raw = await file.text();
        const project = decodeProjectFile(raw);

        const matchesLoadedVideo =
          probe &&
          ((project.sourceVideo.fileId && probe.fileId === project.sourceVideo.fileId) ||
            probe.fileName === project.sourceVideo.fileName ||
            (probe.fileSize > 0 &&
              project.sourceVideo.fileSize > 0 &&
              probe.fileSize === project.sourceVideo.fileSize &&
              (project.sourceVideo.duration <= 0 ||
                Math.abs(probe.duration - project.sourceVideo.duration) <= 0.6)));

        if (probe && matchesLoadedVideo) {
          const nextLocalPath =
            project.sourceVideo.filePath && project.sourceVideo.filePath !== probe.localPath
              ? project.sourceVideo.filePath
              : probe.localPath;
          const updatedProbe =
            nextLocalPath !== probe.localPath ? { ...probe, localPath: nextLocalPath } : probe;
          if (updatedProbe !== probe) {
            setProbe(updatedProbe);
          }
          savedProjectHandleRef.current = fileHandle ?? null;
          setCurrentProjectName(file.name);
          setCurrentProjectPath(project.projectFilePath || loadProjectPathMemo(file.name) || '');
          setPendingProject(null);
          setPendingVideoLoadError(null);
          applyProjectToLoadedVideo(project, updatedProbe);
          return;
        }

        setCurrentProjectPath(project.projectFilePath || loadProjectPathMemo(file.name) || '');
        await handleRestoreVideoFromProject(project, file.name, fileHandle ?? null);
      } catch (err) {
        setProjectNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '导入工程文件失败',
        });
      }
    },
    [applyProjectToLoadedVideo, handleRestoreVideoFromProject, probe],
  );

  const handleTriggerImportProject = useCallback(async () => {
    type OpenPickerWindow = Window & {
      showOpenFilePicker?: (options?: {
        multiple?: boolean;
        excludeAcceptAllOption?: boolean;
        types?: Array<{
          description?: string;
          accept: Record<string, string[]>;
        }>;
      }) => Promise<ProjectFileHandle[]>;
    };

    const fsWindow = window as OpenPickerWindow;
    if (typeof fsWindow.showOpenFilePicker === 'function') {
      try {
        // Call synchronously inside click gesture so we obtain a writable handle to overwrite on Ctrl+S.
        const [handle] = await fsWindow.showOpenFilePicker({
          multiple: false,
          types: [
            {
              description: `声影局部模糊工程文件 (${PROJECT_FILE_EXTENSION})`,
              accept: { 'application/octet-stream': [PROJECT_FILE_EXTENSION] },
            },
          ],
        });
        if (handle && typeof handle.getFile === 'function') {
          const file = await handle.getFile();
          await handleImportProjectFile(file, handle);
          return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fallback to hidden <input type="file"> when blocked (e.g., cross-origin iframe).
      }
    }

    projectInputRef.current?.click();
  }, [handleImportProjectFile]);

  const handleDirectExport = useCallback(() => {
    if (!probe) return;
    stopAiPolling();
    stopExportPolling(true);
    lastDocumentaryReqRef.current = null;
    setAiJobProgress(null);
    setExportJobProgress(null);
    setExportError(null);
    setExportResult(null);
    setBatchResults(null);
    setIsExportOpen(true);

    const activeSegments =
      exportSegments.length > 0
        ? exportSegments
        : [
            {
              id: createId(),
              title: '视频0',
              start: 0,
              end: Math.max(0.1, roundTime(probe.duration)),
            },
          ];

    const isSingleFullVideo =
      activeSegments.length === 1 &&
      activeSegments[0].start <= 0.02 &&
      activeSegments[0].end >= probe.duration - 0.02;

    if (isSingleFullVideo) {
      void handleStartExport({
        aspectRatio,
        aspectFit,
        coverId: activeSegments[0].coverId,
      });
    } else {
      void handleStartBatchExport({
        aspectRatio,
        aspectFit,
        segments: activeSegments,
      });
    }
  }, [
    aspectFit,
    aspectRatio,
    exportSegments,
    handleStartBatchExport,
    handleStartExport,
    probe,
    stopAiPolling,
    stopExportPolling,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!probe) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isSaveProjectAsShortcut(e)) {
        e.preventDefault();
        void handleSaveProjectAs();
        return;
      }
      if (isSaveProjectShortcut(e)) {
        e.preventDefault();
        void handleSaveProjectDirectly();
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'KeyI') {
        e.preventDefault();
        if (activeSlot) handleSetSlotInPoint(activeSlot.id);
      } else if (e.code === 'KeyO') {
        e.preventDefault();
        if (activeSlot) handleSetSlotOutPoint(activeSlot.id);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        stepTime(-0.1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        stepTime(0.1);
      } else if ((e.code === 'Delete' || e.code === 'Backspace') && selectedRegionId) {
        e.preventDefault();
        handleDeleteRegion(selectedRegionId);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeSlot,
    handleDeleteRegion,
    handleSaveProjectAs,
    handleSaveProjectDirectly,
    handleSetSlotInPoint,
    handleSetSlotOutPoint,
    probe,
    selectedRegionId,
    stepTime,
    togglePlay,
  ]);

  return (
    <div
      data-state={probe ? 'ready' : 'empty'}
      className="min-h-screen lg:h-screen flex flex-col bg-[#0F1115] text-[#E6E9EF] overflow-x-hidden lg:overflow-hidden"
    >
      <input
        ref={replaceInputRef}
        type="file"
        accept="video/*,audio/*,.mp4,.mov,.mkv,.webm,.avi,.mp3,.wav,.m4a,.aac,.ogg,.flac"
        className="sr-only"
        aria-label="更换本地音视频文件"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileSelected(file);
          e.target.value = '';
        }}
      />

      <input
        ref={projectInputRef}
        type="file"
        accept={PROJECT_FILE_EXTENSION}
        className="sr-only"
        aria-label="选择工程文件导入"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportProjectFile(file);
          e.target.value = '';
        }}
      />

      <TopBar
        probe={probe}
        projectName={currentProjectName}
        projectPath={currentProjectPath}
        regionCount={regions.filter((r) => r.mode !== 'bypass').length}
        exportCount={Math.max(1, exportSegments.length)}
        isSavingProject={isSavingProject}
        onReplaceVideo={() => void handleTriggerSelectMedia(replaceInputRef.current)}
        onImportProject={() => void handleTriggerImportProject()}
        onExportProject={() => void handleSaveProjectDirectly()}
        onSaveProjectAs={() => void handleSaveProjectAs()}
        onUpdateProjectPath={handleUpdateProjectPath}
        onOpenExport={handleDirectExport}
        isExporting={isExporting}
      />

      {!probe || !videoUrl ? (
        <DropzoneView
          onFileSelected={(file, fileHandle) => void handleFileSelected(file, fileHandle)}
          onTriggerSelectMedia={(fallback) => void handleTriggerSelectMedia(fallback)}
          onImportProjectFile={(file, fileHandle) => void handleImportProjectFile(file, fileHandle)}
          onTriggerImportProject={() => void handleTriggerImportProject()}
          onLoadDemo={() => void handleLoadDemo()}
          pendingProject={pendingProject}
          pendingVideoLoadError={pendingVideoLoadError}
          rememberedMediaName={rememberedMediaEntry?.fileName ?? null}
          onRestoreRememberedMedia={() => void handleRestoreRememberedMedia()}
          onCancelPendingProject={() => {
            savedProjectHandleRef.current = null;
            setRememberedMediaEntry(null);
            setPendingProject(null);
            setPendingVideoLoadError(null);
            setCurrentProjectName(null);
            setCurrentProjectPath('');
          }}
          isLoading={isLoadingMedia}
          loadingMessage={loadingMessage}
          errorMessage={mediaError}
        />
      ) : (
        <main className="flex-1 min-h-0 flex flex-col lg:overflow-hidden">
          {/* Upper 3-column Studio Workspace */}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row lg:overflow-hidden">
            <TranscriptPanel
              transcript={transcript}
              regions={regions}
              selectedRegionId={selectedRegionId}
              isTranscribing={isTranscribing}
              transcribeProgress={transcribeProgress}
              transcribeError={transcribeError}
              hasAudio={probe.hasAudio}
              onRunTranscribe={(hint) => void handleRunTranscribe(hint)}
              onSeekTo={seekTo}
              onAddRegionFromSegment={handleAddRegionFromSegment}
              onAddAllMatches={handleAddAllMatches}
              onSelectRegion={handleSelectRegion}
              onDeleteRegion={handleDeleteRegion}
            />

            <VideoMonitor
              videoRef={videoRef}
              videoUrl={videoUrl}
              mediaKey={`${videoUrl}-${mediaMountNonce}`}
              isAudioOnly={probe.hasVideo === false}
              hasAudio={probe.hasAudio}
              audioBlocked={audioBlocked}
              bypassWebAudio={bypassWebAudio}
              stallNotice={stallNotice}
              onResumeAudio={resumeAudio}
              onFallbackNativePlayback={() => handleFallbackNativePlayback(true)}
              onRetryProcessedAudio={handleRetryProcessedAudio}
              onRetryPlayback={handleRetryPlayback}
              fileName={probe.fileName}
              audioCodec={probe.audioCodec}
              bitrate={probe.bitrate}
              currentTime={currentTime}
              duration={probe.duration}
              fps={probe.fps}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              isRangePlaying={isRangePlaying}
              playingSlotId={playingSlotId}
              previewProcessed={previewProcessed}
              regions={regions}
              activeSlotTab={activeSlotTab}
              exportSlotCount={exportSlots.length}
              processSlotCount={processSlots.length}
              selectionSlots={currentSlots}
              activeSlotId={activeSlot?.id ?? currentActiveSlotId}
              exportSegments={exportSegments}
              onTogglePlay={togglePlay}
              onChangePlaybackRate={setPlaybackRate}
              onSeekTo={seekTo}
              onStepTime={stepTime}
              onTogglePreviewMode={setPreviewProcessed}
              onChangeSlotTab={handleChangeSlotTab}
              onSelectSlot={handleSelectSlot}
              onToggleSlotLock={handleToggleSlotLock}
              onRenameSlot={handleRenameSlot}
              onAddSlot={handleAddSlot}
              onDuplicateSlot={handleDuplicateSlot}
              onReorderSlot={handleReorderSlot}
              onRemoveSlot={handleRemoveSlot}
              onSetSlotInPoint={handleSetSlotInPoint}
              onSetSlotOutPoint={handleSetSlotOutPoint}
              onChangeSlotInPoint={handleChangeSlotInPoint}
              onChangeSlotOutPoint={handleChangeSlotOutPoint}
              onPlaySlotRange={handlePlaySlotRange}
              onReplaySlotRange={handleReplaySlotRange}
              onSelectSlotTargetExportSegment={handleSelectSlotTargetExportSegment}
              onApplySlotToExportSegment={handleApplySlotToExportSegment}
              onGenerateDocumentarySlot={(slotId) => handleGenerateDocumentaryForSlot(slotId, false)}
              onRegenerateDocumentarySlot={(slotId) => handleGenerateDocumentaryForSlot(slotId, true)}
              aspectRatio={aspectRatio}
              documentaryColorMode={documentaryColorMode}
              documentaryDensity={documentaryDensity}
              documentaryImageProvider={documentaryImageProvider}
              documentaryVoiceMode={documentaryVoiceMode}
              generatedDocumentaries={generatedDocumentaries}
              isGeneratingAiVideo={isExporting}
              playbackError={playbackError}
              onMarkSlotRange={handleMarkSlotRange}
              onLoadedMetadata={() => {
                setPlaybackError(null);
                setStallNotice(null);
                const mediaEl = videoRef.current;
                if (mediaEl) {
                  mediaEl.playbackRate = playbackRate;
                  if (mediaEl.duration > 0) {
                    setProbe((prev) =>
                      prev && !prev.duration
                        ? { ...prev, duration: mediaEl.duration }
                        : prev,
                    );
                  }
                  const pending = pendingResumeRef.current;
                  if (pending) {
                    pendingResumeRef.current = null;
                    const safeTime = Math.max(
                      0,
                      Math.min(
                        Number.isFinite(mediaEl.duration) && mediaEl.duration > 0
                          ? mediaEl.duration
                          : pending.time,
                        pending.time,
                      ),
                    );
                    if (needsMediaTimeSeek(mediaEl.currentTime, safeTime)) {
                      mediaEl.currentTime = safeTime;
                    }
                    setCurrentTime(safeTime);
                    if (pending.autoPlay) {
                      mediaEl.play().catch((err) => {
                        if (err instanceof DOMException && err.name === 'AbortError') return;
                        const msg = describePlaybackFailure(err, mediaEl.error);
                        setPlaybackError(msg);
                        setProjectNotice({ kind: 'error', text: msg });
                      });
                    }
                  }
                }
              }}
              onTimeUpdate={() => {
                if (videoRef.current) {
                  setCurrentTime(videoRef.current.currentTime);
                }
              }}
              onPlayStateChange={(playing) => {
                setIsPlaying(playing);
                if (playing) {
                  setPlaybackError(null);
                } else {
                  setStallNotice(null);
                  stopRangePlayback();
                }
              }}
              onMediaError={(mediaErr) => {
                const msg = describePlaybackFailure(undefined, mediaErr);
                setPlaybackError(msg);
                setIsPlaying(false);
                setStallNotice(null);
                stopRangePlayback();
              }}
            />

            <InspectorPanel
              probe={probe}
              regions={regions}
              selectedRegion={selectedRegion}
              exportSegmentsNode={
                <ExportSegmentsPanel
                  probe={probe}
                  currentTime={currentTime}
                  exportSegments={exportSegments}
                  selectedSegmentId={resolvedTargetExportSegmentId}
                  hasSelectionRange={hasValidInOutSelection}
                  aspectRatio={aspectRatio}
                  aspectFit={aspectFit}
                  coverBusyId={coverBusyId}
                  coverError={coverError}
                  onChangeAspectRatio={setAspectRatio}
                  onChangeAspectFit={setAspectFit}
                  onAddSegment={handleAddExportSegment}
                  onSelectSegment={setSelectedExportSegmentId}
                  onApplySelectionToSegment={handleApplyActiveSelectionToExportSegment}
                  onUpdateSegment={handleUpdateExportSegment}
                  onDeleteSegment={handleDeleteExportSegment}
                  onPlayRange={playRange}
                  onGenerateDocumentarySegment={(segId) =>
                    handleGenerateDocumentaryForSegment(segId, false)
                  }
                  onRegenerateDocumentarySegment={(segId) =>
                    handleGenerateDocumentaryForSegment(segId, true)
                  }
                  documentaryColorMode={documentaryColorMode}
                  onChangeDocumentaryColorMode={setDocumentaryColorMode}
                  documentaryVoiceMode={documentaryVoiceMode}
                  onChangeDocumentaryVoiceMode={setDocumentaryVoiceMode}
                  regions={regions}
                  transcriptSegments={transcript}
                  generatedDocumentaries={generatedDocumentaries}
                  isGeneratingAiVideo={isExporting}
                  introBusySegmentId={introBusySegmentId}
                  introError={introError}
                  onGenerateSegmentIntro={(segId) => void handleGenerateSegmentIntro(segId)}
                  onOpenSegmentIntro={handleOpenSegmentIntro}
                  onUploadCoverFile={(segId, file) => void handleUploadSegmentCover(segId, file)}
                  onCaptureCoverFrame={(segId, ts) => void handleCaptureSegmentCover(segId, ts)}
                />
              }
              onUpdateRegion={handleUpdateRegion}
              onDeleteRegion={handleDeleteRegion}
              onPlayRange={playRange}
              onChangeVideoPath={(nextPath) =>
                setProbe((prev) => (prev ? { ...prev, localPath: nextPath } : prev))
              }
            />
          </div>

          {/* Bottom Full-Width Jianying-Style Timeline */}
          <TimelinePanel
            probe={probe}
            peaks={peaks}
            currentTime={currentTime}
            regions={regions}
            exportSegments={exportSegments}
            selectedRegionId={selectedRegionId}
            draftRange={draftRange}
            canUndo={history.length > 0}
            onSeekTo={seekTo}
            onSelectRegion={handleSelectRegion}
            onUpdateRegion={handleUpdateRegion}
            onSetDraftRange={handleTimelineDraftRange}
            onCommitRange={(start, end, mode, label) => addRegion(start, end, mode, label, 'manual')}
            onUndo={handleUndo}
          />
        </main>
      )}

      {probe && (
        <ExportModal
          isOpen={isExportOpen}
          exportSegments={exportSegments}
          aspectRatio={aspectRatio}
          aspectFit={aspectFit}
          documentaryColorMode={documentaryColorMode}
          documentaryVoiceMode={documentaryVoiceMode}
          isExporting={isExporting}
          exportProgress={exportJobProgress}
          aiProgress={aiJobProgress}
          docGenerationCount={docModalMeta.generationCount}
          isCachedDocumentaryResult={docModalMeta.isCached}
          exportError={exportError}
          exportResult={exportResult}
          batchResults={batchResults}
          onClose={() => setIsExportOpen(false)}
          onCancelExport={handleCancelRegularExport}
          onCancelAiExport={handleCancelDocumentaryGeneration}
          onRegenerateDocumentary={() => {
            if (lastDocumentaryReqRef.current) {
              void handleStartDocumentaryGeneration({
                ...lastDocumentaryReqRef.current,
                forceRegenerate: true,
              });
            }
          }}
          onRetryExport={() => {
            if (lastDocumentaryReqRef.current) {
              void handleStartDocumentaryGeneration({
                ...lastDocumentaryReqRef.current,
                forceRegenerate: true,
              });
            } else {
              handleDirectExport();
            }
          }}
        />
      )}

      {probe && (
        <VideoIntroModal
          isOpen={Boolean(introModalSegmentId)}
          exportSegments={exportSegments}
          activeSegmentId={introModalSegmentId}
          generatingSegmentId={introBusySegmentId}
          errorMessage={introError}
          onSelectSegment={(segId) => setIntroModalSegmentId(segId)}
          onGenerateIntro={(segId) => void handleGenerateSegmentIntro(segId)}
          onUpdateIntro={handleUpdateSegmentIntro}
          onClose={() => setIntroModalSegmentId(null)}
        />
      )}

      {probe && (
        <SaveProjectModal
          isOpen={isSaveProjectOpen}
          probe={probe}
          regionCount={regions.filter((r) => r.mode !== 'bypass').length}
          exportSegments={exportSegments}
          aspectRatio={aspectRatio}
          fallbackReason={saveFallbackReason}
          onBuildProjectJson={buildSerializedProjectJson}
          onChangeVideoPath={(nextPath) =>
            setProbe((prev) => (prev ? { ...prev, localPath: nextPath } : prev))
          }
          onClose={() => setIsSaveProjectOpen(false)}
          onSaved={handleProjectSaved}
        />
      )}

      {projectNotice && (
        <div
          role={projectNotice.kind === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-5 right-5 z-50 max-w-md rounded-lg border px-4 py-2.5 shadow-2xl flex items-center gap-2.5 text-xs ${
            projectNotice.kind === 'error'
              ? 'border-rose-500/45 bg-[#201419] text-rose-200'
              : 'border-emerald-500/40 bg-[#121F1A] text-emerald-200'
          }`}
        >
          {projectNotice.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
          )}
          <span className="leading-snug">{projectNotice.text}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setProjectNotice(null)}
            className="p-0.5 rounded hover:bg-white/10 text-current/80 hover:text-white shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
