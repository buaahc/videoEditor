import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  ArrowRightToLine,
  AudioLines,
  CheckCircle2,
  Clapperboard,
  Copy,
  Gauge,
  GripVertical,
  Lock,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  ShieldAlert,
  SkipBack,
  SkipForward,
  Square,
  Unlock,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { clampVolume, type PlaybackStallInfo } from '../lib/audioPlayback.ts';
import {
  findGeneratedDocumentaryForRange,
  resolveDocumentaryCoverForRange,
  type GeneratedDocumentaryEntry,
} from '../lib/documentaryCache.ts';
import {
  isSlotRangeValid,
  MAX_SELECTION_SLOTS,
  resolveSlotTargetSegmentId,
  type RangeSelectionSlot,
  type SelectionSlotTab,
} from '../lib/selectionSlots.ts';
import {
  AUDIO_WHEEL_STEP_SECONDS,
  formatTimecode,
  getActiveRegionAtTime,
  timeToFrame,
} from '../lib/timelineMath.ts';
import type {
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentaryVoiceMode,
  EditMode,
  ExportAspectRatio,
  SplitSegmentInput,
} from '../lib/types.ts';
import { FrameInput } from './FrameInput.tsx';
import { TimecodeInput } from './TimecodeInput.tsx';

interface VideoMonitorProps {
  videoRef: React.RefObject<HTMLMediaElement | null>;
  videoUrl: string;
  mediaKey?: string;
  isAudioOnly?: boolean;
  hasAudio?: boolean;
  audioBlocked?: boolean;
  bypassWebAudio?: boolean;
  stallNotice?: PlaybackStallInfo | null;
  onResumeAudio?: () => void;
  onFallbackNativePlayback?: () => void;
  onRetryProcessedAudio?: () => void;
  onRetryPlayback?: () => void;
  fileName?: string;
  audioCodec?: string | null;
  bitrate?: number;
  currentTime: number;
  duration: number;
  fps: number;
  isPlaying: boolean;
  playbackRate: number;
  isRangePlaying: boolean;
  playingSlotId: string | null;
  previewProcessed: boolean;
  regions: AudioRegion[];
  activeSlotTab: SelectionSlotTab;
  exportSlotCount: number;
  processSlotCount: number;
  selectionSlots: RangeSelectionSlot[];
  activeSlotId: string;
  exportSegments: SplitSegmentInput[];
  onTogglePlay: () => void;
  onChangePlaybackRate: (rate: number) => void;
  onSeekTo: (time: number) => void;
  onStepTime: (delta: number) => void;
  onTogglePreviewMode: (processed: boolean) => void;
  onChangeSlotTab: (tab: SelectionSlotTab) => void;
  onSelectSlot: (slotId: string) => void;
  onToggleSlotLock: (slotId: string) => void;
  onRenameSlot: (slotId: string, name: string) => void;
  onAddSlot: () => void;
  onDuplicateSlot: (slotId: string) => void;
  onReorderSlot: (
    sourceSlotId: string,
    targetSlotId: string,
    position: 'before' | 'after',
  ) => void;
  onRemoveSlot: (slotId: string) => void;
  onSetSlotInPoint: (slotId: string) => void;
  onSetSlotOutPoint: (slotId: string) => void;
  onChangeSlotInPoint: (slotId: string, time: number | null) => void;
  onChangeSlotOutPoint: (slotId: string, time: number | null) => void;
  onPlaySlotRange: (slotId: string) => void;
  onReplaySlotRange: (slotId: string) => void;
  onSelectSlotTargetExportSegment: (slotId: string, segmentId: string) => void;
  onApplySlotToExportSegment: (slotId: string, segmentId: string) => void;
  onGenerateDocumentarySlot?: (slotId: string) => void;
  onRegenerateDocumentarySlot?: (slotId: string) => void;
  aspectRatio?: ExportAspectRatio;
  documentaryColorMode?: DocumentaryColorMode;
  documentaryDensity?: DocumentaryDensity;
  documentaryImageProvider?: DocumentaryImageProvider;
  documentaryVoiceMode?: DocumentaryVoiceMode;
  generatedDocumentaries?: Record<string, GeneratedDocumentaryEntry>;
  isGeneratingAiVideo?: boolean;
  playbackError?: string | null;
  onMarkSlotRange: (slotId: string, mode: EditMode) => void;
  onLoadedMetadata: () => void;
  onTimeUpdate: () => void;
  onPlayStateChange: (playing: boolean) => void;
  onMediaError?: (mediaErr: MediaError | null) => void;
}

export const PLAYBACK_RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

const ACTIVE_LABELS: Record<EditMode, string> = {
  muffle: '语音模糊生效中',
  beep: '哔声消音生效中',
  mute: '局部静音生效中',
  cut: '已剪除片段（试听将自动跳过）',
  bypass: '不处理（保留原声）',
};

export function VideoMonitor({
  videoRef,
  videoUrl,
  mediaKey = '',
  isAudioOnly = false,
  hasAudio = true,
  audioBlocked = false,
  bypassWebAudio = false,
  stallNotice = null,
  onResumeAudio,
  onFallbackNativePlayback,
  onRetryProcessedAudio,
  onRetryPlayback,
  fileName,
  audioCodec,
  bitrate,
  currentTime,
  duration,
  fps,
  isPlaying,
  playbackRate,
  isRangePlaying,
  playingSlotId,
  previewProcessed,
  regions,
  activeSlotTab,
  exportSlotCount,
  processSlotCount,
  selectionSlots,
  activeSlotId,
  exportSegments,
  onTogglePlay,
  onChangePlaybackRate,
  onSeekTo,
  onStepTime,
  onTogglePreviewMode,
  onChangeSlotTab,
  onSelectSlot,
  onToggleSlotLock,
  onRenameSlot,
  onAddSlot,
  onDuplicateSlot,
  onReorderSlot,
  onRemoveSlot,
  onSetSlotInPoint,
  onSetSlotOutPoint,
  onChangeSlotInPoint,
  onChangeSlotOutPoint,
  onPlaySlotRange,
  onReplaySlotRange,
  onSelectSlotTargetExportSegment,
  onApplySlotToExportSegment,
  onGenerateDocumentarySlot,
  onRegenerateDocumentarySlot,
  aspectRatio = '9:16',
  documentaryColorMode = 'bw',
  documentaryDensity = 'detailed',
  documentaryImageProvider = 'gemini',
  documentaryVoiceMode = 'original',
  generatedDocumentaries = {},
  isGeneratingAiVideo = false,
  playbackError = null,
  onMarkSlotRange,
  onLoadedMetadata,
  onTimeUpdate,
  onPlayStateChange,
  onMediaError,
}: VideoMonitorProps) {
  const activeRegion = getActiveRegionAtTime(currentTime, regions);
  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const bitrateKbps = bitrate && bitrate > 0 ? Math.round(bitrate / 1000) : null;
  const slotsContainerRef = useRef<HTMLDivElement | null>(null);
  const [draggingSlotId, setDraggingSlotId] = useState<string | null>(null);
  const draggingSlotIdRef = useRef<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    slotId: string;
    position: 'before' | 'after';
  } | null>(null);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);

  const handleToggleMute = () => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    const nextMuted = !videoEl.muted && videoEl.volume > 0;
    videoEl.muted = nextMuted;
    if (!nextMuted && videoEl.volume <= 0) {
      videoEl.volume = 1;
      setVolume(1);
    }
    setIsMuted(nextMuted);
    if (!nextMuted) {
      onResumeAudio?.();
    }
  };

  const handleChangeVolume = (raw: number) => {
    const next = clampVolume(raw);
    const videoEl = videoRef.current;
    if (videoEl) {
      videoEl.volume = next;
      videoEl.muted = next === 0;
    }
    setVolume(next);
    setIsMuted(next === 0);
    if (next > 0) {
      onResumeAudio?.();
    }
  };

  const canReorderSlots = activeSlotTab === 'export' && selectionSlots.length > 1;

  const clearDragState = () => {
    draggingSlotIdRef.current = null;
    setDraggingSlotId(null);
    setDropIndicator(null);
  };

  useEffect(() => {
    clearDragState();
  }, [activeSlotTab]);

  const startSlotDrag = (e: DragEvent<HTMLElement>, slotId: string, cardEl?: HTMLElement | null) => {
    if (!canReorderSlots) {
      e.preventDefault();
      return;
    }
    draggingSlotIdRef.current = slotId;
    setDraggingSlotId(slotId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', slotId);
    if (cardEl && typeof e.dataTransfer.setDragImage === 'function') {
      const rect = cardEl.getBoundingClientRect();
      e.dataTransfer.setDragImage(cardEl, Math.min(48, rect.width / 2), rect.height / 2);
    }
  };

  const resolveDraggedSlotId = (e: DragEvent<HTMLElement>): string | null => {
    return draggingSlotIdRef.current || e.dataTransfer.getData('text/plain') || null;
  };

  const maybeAutoScrollSlots = (clientY: number) => {
    const container = slotsContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const edgeThreshold = 28;
    if (clientY < rect.top + edgeThreshold) {
      container.scrollTop -= 10;
    } else if (clientY > rect.bottom - edgeThreshold) {
      container.scrollTop += 10;
    }
  };

  return (
    <section
      aria-label={isAudioOnly ? '音频监听监视器' : '视频预览监视器'}
      className="flex-1 min-w-0 flex flex-col bg-[#0F1115] min-h-0 lg:h-full overflow-hidden"
    >
      {/* Video Frame / Audio Studio Canvas */}
      <div className="flex-1 min-h-[104px] p-2.5 flex items-center justify-center relative overflow-hidden">
        <div className="relative w-full h-full max-h-full flex items-center justify-center bg-[#090A0D] rounded-lg border border-[#212631] overflow-hidden">
          {isAudioOnly ? (
            <audio
              key={mediaKey || videoUrl}
              ref={videoRef as React.RefObject<HTMLAudioElement | null>}
              src={videoUrl}
              preload="metadata"
              onLoadedMetadata={onLoadedMetadata}
              onTimeUpdate={onTimeUpdate}
              onPlay={() => onPlayStateChange(true)}
              onPlaying={() => onPlayStateChange(true)}
              onPause={() => onPlayStateChange(false)}
              onEnded={() => onPlayStateChange(false)}
              onVolumeChange={(e) => {
                const el = e.currentTarget;
                setVolume(clampVolume(el.volume));
                setIsMuted(el.muted || el.volume === 0);
              }}
              onError={(e) => onMediaError?.(e.currentTarget.error)}
              className="hidden"
            />
          ) : (
            <video
              key={mediaKey || videoUrl}
              ref={videoRef as React.RefObject<HTMLVideoElement | null>}
              src={videoUrl}
              preload="metadata"
              playsInline
              onClick={onTogglePlay}
              onLoadedMetadata={onLoadedMetadata}
              onTimeUpdate={onTimeUpdate}
              onPlay={() => onPlayStateChange(true)}
              onPlaying={() => onPlayStateChange(true)}
              onPause={() => onPlayStateChange(false)}
              onEnded={() => onPlayStateChange(false)}
              onVolumeChange={(e) => {
                const el = e.currentTarget;
                setVolume(clampVolume(el.volume));
                setIsMuted(el.muted || el.volume === 0);
              }}
              onError={(e) => onMediaError?.(e.currentTarget.error)}
              className="max-w-full max-h-full object-contain cursor-pointer"
            />
          )}

          {isAudioOnly && (
            <div
              data-testid="audio-monitor-stage"
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (target?.closest('button, input, select, a')) return;
                onTogglePlay();
              }}
              className="w-full h-full flex flex-col items-center justify-center gap-2.5 px-5 py-2 bg-[radial-gradient(circle_at_50%_35%,rgba(56,189,248,0.12),rgba(9,10,13,0.96)_68%)] cursor-pointer"
            >
              <div className="w-full max-w-lg flex items-center justify-center gap-3 min-w-0 shrink-0">
                <button
                  type="button"
                  aria-label={isPlaying ? '暂停音频试听' : '开始音频试听'}
                  onClick={onTogglePlay}
                  className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 transition-all cursor-pointer ${
                    isPlaying
                      ? 'bg-sky-500/20 border-sky-400/70 text-sky-300 shadow-lg shadow-sky-500/15'
                      : 'bg-[#151A24] border-[#2A3345] text-sky-400 hover:bg-[#1C2330] hover:border-sky-400/50'
                  }`}
                >
                  {isPlaying ? (
                    <Pause className="w-5 h-5" aria-hidden="true" />
                  ) : (
                    <AudioLines className="w-5 h-5" aria-hidden="true" />
                  )}
                </button>

                <div className="min-w-0 text-left">
                  <p
                    className="text-sm font-medium text-[#F1F5F9] truncate leading-snug"
                    title={fileName}
                  >
                    {fileName || '本地音频文件'}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#8894A8] leading-tight mt-0.5">
                    <span className="text-sky-300">
                      {(audioCodec || 'MP3').toUpperCase()} 纯音频模式
                    </span>
                    {bitrateKbps && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{bitrateKbps} kbps</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{previewProcessed ? '实时模糊监听' : '原声对比监听'}</span>
                  </div>
                </div>
              </div>

              <div className="w-full max-w-md space-y-1 shrink-0">
                <div className="h-1.5 w-full rounded-full bg-[#1C2230] overflow-hidden">
                  <div
                    style={{ width: `${progressPct}%` }}
                    className="h-full bg-sky-400 transition-[width] duration-75"
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#7D899D] leading-none">
                  <span>{formatTimecode(currentTime)}</span>
                  <span>{formatTimecode(duration)}</span>
                </div>
              </div>
            </div>
          )}

          {/* Active Blur / Cut Scrim Indicator during playback or scrub */}
          {activeRegion && (
            <div
              className={`absolute px-3 py-1 rounded-lg bg-black/80 border border-white/15 text-xs text-[#F8FAFC] flex items-center gap-2 pointer-events-none ${
                isAudioOnly
                  ? 'top-2 right-2.5'
                  : 'bottom-3 left-1/2 -translate-x-1/2'
              }`}
            >
              <span
                className={
                  activeRegion.mode === 'cut' ? 'text-rose-400 font-medium' : 'text-amber-300 font-medium'
                }
              >
                {previewProcessed ? ACTIVE_LABELS[activeRegion.mode] : '对比原声模式（当前未应用模糊）'}
              </span>
              {activeRegion.label && (
                <>
                  <span aria-hidden="true" className="text-white/40">·</span>
                  <span className="text-[#CBD5E1]">{activeRegion.label}</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Playback error alert (if media fails to decode or stream) */}
      {playbackError && (
        <div
          role="alert"
          data-testid="playback-error-banner"
          className="mx-3 mb-1.5 px-3 py-1.5 rounded-md border border-rose-500/45 bg-rose-500/12 text-[11px] text-rose-200 flex items-center justify-between gap-2 shrink-0"
        >
          <span>{playbackError}</span>
        </div>
      )}

      {!hasAudio && !playbackError && (
        <div
          role="status"
          data-testid="no-audio-banner"
          className="mx-3 mb-1.5 px-3 py-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-200 flex items-center justify-between gap-2 shrink-0"
        >
          <span>当前导入的文件不包含音轨，播放时没有声音。</span>
        </div>
      )}

      {hasAudio && audioBlocked && !playbackError && (
        <div
          role="alert"
          data-testid="audio-blocked-banner"
          className="mx-3 mb-1.5 px-3 py-1.5 rounded-md border border-amber-500/45 bg-amber-500/15 text-[11px] text-amber-100 flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <span>浏览器暂时拦截了音频输出，请点击恢复或切换原声直连播放。</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onResumeAudio && (
              <button
                type="button"
                onClick={onResumeAudio}
                className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-semibold hover:bg-amber-300 whitespace-nowrap cursor-pointer"
              >
                恢复声音
              </button>
            )}
            {onFallbackNativePlayback && (
              <button
                type="button"
                onClick={onFallbackNativePlayback}
                className="px-2 py-0.5 rounded border border-amber-300/55 bg-amber-500/20 text-amber-100 font-medium hover:bg-amber-500/30 whitespace-nowrap cursor-pointer"
              >
                原声直连播放
              </button>
            )}
          </div>
        </div>
      )}

      {hasAudio && bypassWebAudio && !audioBlocked && !playbackError && (
        <div
          role="status"
          data-testid="native-fallback-banner"
          className="mx-3 mb-1.5 px-3 py-1.5 rounded-md border border-sky-500/40 bg-sky-500/12 text-[11px] text-sky-100 flex flex-wrap items-center justify-between gap-2 shrink-0"
        >
          <span>已自动切换为原声直连播放（不影响导出的模糊/剪除效果）。</span>
          {onRetryProcessedAudio && (
            <button
              type="button"
              onClick={onRetryProcessedAudio}
              className="px-2 py-0.5 rounded border border-sky-400/55 bg-sky-500/20 text-sky-100 font-medium hover:bg-sky-500/30 whitespace-nowrap cursor-pointer"
            >
              重试模糊试听
            </button>
          )}
        </div>
      )}

      {stallNotice && isPlaying && !playbackError && !audioBlocked && (
        <div
          role={stallNotice.kind === 'loading' ? 'status' : 'alert'}
          data-testid="playback-stall-banner"
          className={`mx-3 mb-1.5 px-3 py-1.5 rounded-md border text-[11px] flex flex-wrap items-center justify-between gap-2 shrink-0 ${
            stallNotice.kind === 'loading'
              ? 'border-slate-500/40 bg-slate-500/12 text-slate-200'
              : 'border-amber-500/45 bg-amber-500/15 text-amber-100'
          }`}
        >
          <span>{stallNotice.message}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onRetryPlayback && (
              <button
                type="button"
                onClick={onRetryPlayback}
                className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-semibold hover:bg-amber-300 whitespace-nowrap cursor-pointer"
              >
                重试播放
              </button>
            )}
            {onFallbackNativePlayback && !bypassWebAudio && stallNotice.kind !== 'loading' && (
              <button
                type="button"
                onClick={onFallbackNativePlayback}
                className="px-2 py-0.5 rounded border border-amber-300/55 bg-amber-500/20 text-amber-100 font-medium hover:bg-amber-500/30 whitespace-nowrap cursor-pointer"
              >
                原声直连播放
              </button>
            )}
          </div>
        </div>
      )}

      {/* Transport & Multi-Slot Manual Range Controls */}
      <div className="px-4 py-2 border-t border-[#202530] bg-[#13161D] flex flex-col gap-2 shrink-0 min-h-0 max-h-[68%]">
        {/* Row 1: Playback controls + Timecode + A/B Preview */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="后退 0.1 秒"
              onClick={() => onStepTime(-0.1)}
              className="p-2 rounded-md bg-[#1C2029] text-[#CBD5E1] hover:bg-[#252B37] hover:text-white transition-colors cursor-pointer"
            >
              <SkipBack className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-label={isPlaying ? '暂停播放' : '播放预览'}
              onClick={onTogglePlay}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 transition-colors whitespace-nowrap cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isPlaying ? '暂停' : '播放'}
            </button>

            <button
              type="button"
              aria-label="前进 0.1 秒"
              onClick={() => onStepTime(0.1)}
              className="p-2 rounded-md bg-[#1C2029] text-[#CBD5E1] hover:bg-[#252B37] hover:text-white transition-colors cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <div className="ml-2 flex items-center gap-1.5 font-mono tabular-nums text-xs">
              <span className="text-[#F8FAFC] font-medium">{formatTimecode(currentTime)}</span>
              <span className="text-[#64748B]">/</span>
              <button
                type="button"
                onClick={() => onSeekTo(0)}
                title="点击回到开头"
                className="text-[#94A3B8] hover:text-[#CBD5E1] cursor-pointer"
              >
                {formatTimecode(duration)}
              </button>
              {!isAudioOnly && (
                <>
                  <span className="hidden sm:inline text-[#475569]">·</span>
                  <span className="hidden sm:inline text-[11px] text-[#7D899D]">
                    第 {timeToFrame(currentTime, fps)} 帧 ({fps}fps)
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs transition-colors ${
                isMuted || volume === 0
                  ? 'bg-amber-500/15 border-amber-500/45 text-amber-200'
                  : 'bg-[#0F1115] border-[#242934] text-[#CBD5E1]'
              }`}
              title="预览音量 / 静音开关"
            >
              <button
                type="button"
                data-testid="volume-mute-btn"
                aria-label={isMuted || volume === 0 ? '取消静音' : '静音'}
                aria-pressed={isMuted || volume === 0}
                onClick={handleToggleMute}
                className="text-current hover:text-white transition-colors cursor-pointer shrink-0"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
                ) : volume < 0.5 ? (
                  <Volume1 className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
                )}
              </button>
              <input
                type="range"
                aria-label="预览音量"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => handleChangeVolume(Number(e.target.value))}
                className="w-14 accent-sky-400 cursor-pointer"
              />
            </div>

            <label
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs transition-colors ${
                playbackRate !== 1
                  ? 'bg-sky-500/15 border-sky-500/45 text-sky-200'
                  : 'bg-[#0F1115] border-[#242934] text-[#CBD5E1]'
              }`}
              title="调节试听播放速度"
            >
              <Gauge className="w-3.5 h-3.5 text-sky-400 shrink-0" aria-hidden="true" />
              <span className="text-[11px] text-[#8894A8] whitespace-nowrap">倍速</span>
              <select
                aria-label="播放速度"
                value={playbackRate}
                onChange={(e) => onChangePlaybackRate(Number(e.target.value))}
                className="bg-transparent font-mono tabular-nums text-xs font-medium text-inherit focus:outline-none cursor-pointer pr-0.5"
              >
                {PLAYBACK_RATE_OPTIONS.map((rate) => (
                  <option key={rate} value={rate} className="bg-[#14171E] text-[#F1F5F9]">
                    {rate}x
                  </option>
                ))}
              </select>
            </label>

            <div
              role="group"
              aria-label="试听模式切换"
              className="flex items-center gap-1 p-1 rounded-lg bg-[#0F1115] border border-[#242934]"
            >
              <button
                type="button"
                onClick={() => onTogglePreviewMode(true)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  previewProcessed
                    ? 'bg-[#222834] text-sky-300'
                    : 'text-[#8894A8] hover:text-[#E2E8F0]'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                试听模糊效果
              </button>
              <button
                type="button"
                onClick={() => onTogglePreviewMode(false)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  !previewProcessed
                    ? 'bg-[#222834] text-[#F8FAFC]'
                    : 'text-[#8894A8] hover:text-[#E2E8F0]'
                }`}
              >
                对比原声
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: Two-Tab Multi-Slot Start/End Selection Editor */}
        <div className="pt-2 border-t border-[#1C212B] flex-1 min-h-0 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="选区模式切换"
              className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#0B0D12] border border-[#222836]"
            >
              <button
                type="button"
                role="tab"
                id="slot-tab-export"
                aria-selected={activeSlotTab === 'export'}
                aria-controls="slot-tabpanel"
                onClick={() => onChangeSlotTab('export')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  activeSlotTab === 'export'
                    ? 'bg-sky-500/20 text-sky-200 border border-sky-500/45'
                    : 'text-[#8894A8] hover:text-[#E2E8F0] border border-transparent'
                }`}
              >
                <span>导出分段选区</span>
                <span className="font-mono text-[10px] opacity-80">({exportSlotCount})</span>
              </button>
              <button
                type="button"
                role="tab"
                id="slot-tab-process"
                aria-selected={activeSlotTab === 'process'}
                aria-controls="slot-tabpanel"
                onClick={() => onChangeSlotTab('process')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  activeSlotTab === 'process'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/45'
                    : 'text-[#8894A8] hover:text-[#E2E8F0] border border-transparent'
                }`}
              >
                <span>模糊 / 剪除区间</span>
                <span className="font-mono text-[10px] opacity-80">({processSlotCount})</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden xl:inline text-[11px] text-[#6E7B91]">
                快捷键 I / O 作用于当前选中行
              </span>
              <button
                type="button"
                disabled={selectionSlots.length >= MAX_SELECTION_SLOTS}
                aria-label={
                  activeSlotTab === 'export'
                    ? '新增导出分段选区'
                    : '新增模糊或剪除选区'
                }
                onClick={onAddSlot}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  activeSlotTab === 'export'
                    ? 'bg-sky-500/15 border-sky-500/40 text-sky-300 hover:bg-sky-500/25'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                }`}
              >
                <Plus className="w-3 h-3" aria-hidden="true" />
                新增选段
              </button>
            </div>
          </div>

          <div
            ref={slotsContainerRef}
            id="slot-tabpanel"
            role="tabpanel"
            aria-labelledby={
              activeSlotTab === 'export' ? 'slot-tab-export' : 'slot-tab-process'
            }
            data-testid="selection-slots-list"
            data-slot-tab={activeSlotTab}
            onDragOver={(e) => {
              if (!canReorderSlots) return;
              const draggedId = resolveDraggedSlotId(e);
              if (!draggedId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              maybeAutoScrollSlots(e.clientY);
              if (e.target === e.currentTarget && selectionSlots.length > 0) {
                const lastSlot = selectionSlots[selectionSlots.length - 1];
                setDropIndicator({ slotId: lastSlot.id, position: 'after' });
              }
            }}
            onDrop={(e) => {
              if (!canReorderSlots) return;
              const draggedId = resolveDraggedSlotId(e);
              if (draggedId && dropIndicator) {
                e.preventDefault();
                onReorderSlot(draggedId, dropIndicator.slotId, dropIndicator.position);
              }
              clearDragState();
            }}
            className="flex-1 min-h-0 max-h-[184px] overflow-y-auto pr-1 pb-3 space-y-1.5"
          >
            {selectionSlots.map((slot, idx) => {
              const slotNum = idx + 1;
              const isActive = slot.id === activeSlotId;
              const hasValidRange = isSlotRangeValid(slot);
              const isThisSlotPlaying = isRangePlaying && playingSlotId === slot.id;
              const resolvedTargetId = resolveSlotTargetSegmentId(slot, idx, exportSegments);
              const isBeingDragged = draggingSlotId === slot.id;
              const isDropBefore =
                dropIndicator?.slotId === slot.id &&
                dropIndicator.position === 'before' &&
                draggingSlotId !== slot.id;
              const isDropAfter =
                dropIndicator?.slotId === slot.id &&
                dropIndicator.position === 'after' &&
                draggingSlotId !== slot.id;
              const linkedRegion =
                activeSlotTab === 'process' && slot.linkedRegionId
                  ? regions.find((r) => r.id === slot.linkedRegionId) ?? null
                  : null;
              const isBlurActive = Boolean(linkedRegion && linkedRegion.mode !== 'cut');
              const isCutActive = linkedRegion?.mode === 'cut';
              const resolvedCover =
                activeSlotTab === 'export'
                  ? resolveDocumentaryCoverForRange({
                      exportSegments,
                      clipStart: slot.start,
                      clipEnd: slot.end,
                      preferredSegmentId: resolvedTargetId,
                    })
                  : {};
              const generatedDoc =
                activeSlotTab === 'export'
                  ? findGeneratedDocumentaryForRange(generatedDocumentaries, {
                      clipStart: slot.start,
                      clipEnd: slot.end,
                      mediaDuration: duration,
                      aspectRatio,
                      colorMode: documentaryColorMode,
                      density: documentaryDensity,
                      imageProvider: documentaryImageProvider,
                      voiceMode: documentaryVoiceMode,
                      coverId: resolvedCover.coverId,
                      regions,
                    })
                  : null;

              return (
                <div
                  key={slot.id}
                  data-testid={`selection-slot-${idx}`}
                  data-slot-id={slot.id}
                  data-locked={slot.locked ? 'true' : 'false'}
                  data-doc-status={generatedDoc ? 'generated' : 'idle'}
                  draggable={canReorderSlots}
                  onDragStart={(e) => {
                    const target = e.target as HTMLElement | null;
                    if (
                      target &&
                      !target.closest('[data-drag-handle="true"]') &&
                      target.closest('input, select, button, textarea, a')
                    ) {
                      e.preventDefault();
                      return;
                    }
                    startSlotDrag(e, slot.id, e.currentTarget);
                  }}
                  onDragOver={(e) => {
                    if (!canReorderSlots) return;
                    const draggedId = resolveDraggedSlotId(e);
                    if (!draggedId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'move';
                    maybeAutoScrollSlots(e.clientY);
                    const rect = e.currentTarget.getBoundingClientRect();
                    const position: 'before' | 'after' =
                      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                    if (
                      dropIndicator?.slotId !== slot.id ||
                      dropIndicator.position !== position
                    ) {
                      setDropIndicator({ slotId: slot.id, position });
                    }
                  }}
                  onDragLeave={(e) => {
                    const related = e.relatedTarget as Node | null;
                    if (!e.currentTarget.contains(related)) {
                      setDropIndicator((prev) => (prev?.slotId === slot.id ? null : prev));
                    }
                  }}
                  onDrop={(e) => {
                    if (!canReorderSlots) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const draggedId = resolveDraggedSlotId(e);
                    if (draggedId && draggedId !== slot.id) {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const position: 'before' | 'after' =
                        e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                      onReorderSlot(draggedId, slot.id, position);
                    }
                    clearDragState();
                  }}
                  onDragEnd={clearDragState}
                  onClick={() => onSelectSlot(slot.id)}
                  className={`relative flex flex-col gap-1.5 px-2.5 py-2 rounded-md border transition-colors ${
                    isBeingDragged ? 'opacity-45 border-dashed border-sky-400' : ''
                  } ${
                    isActive
                      ? activeSlotTab === 'export'
                        ? 'border-sky-500/55 bg-[#161D2A]'
                        : 'border-amber-500/55 bg-[#1E1A14]'
                      : 'border-[#212734] bg-[#10131A] hover:border-[#2C3446]'
                  }`}
                >
                  {isDropBefore && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-[4px] left-1 right-1 h-[2px] rounded-full bg-sky-400 z-10"
                    />
                  )}
                  {isDropAfter && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -bottom-[4px] left-1 right-1 h-[2px] rounded-full bg-sky-400 z-10"
                    />
                  )}
                  {/* Row 1: Drag Handle + Lock + Name on left; Play + Replay + Tab Actions + Duplicate + Delete on right */}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {canReorderSlots && (
                        <button
                          type="button"
                          draggable
                          data-drag-handle="true"
                          data-testid={`slot-${idx}-drag-handle`}
                          aria-label={`拖拽调整选段 ${slotNum} 顺序`}
                          title="按住上下拖拽调整顺序（也可按键盘 ↑ / ↓ 移动）"
                          onClick={(e) => e.stopPropagation()}
                          onDragStart={(e) => {
                            e.stopPropagation();
                            const cardEl = e.currentTarget.closest(
                              '[data-slot-id]',
                            ) as HTMLElement | null;
                            startSlotDrag(e, slot.id, cardEl);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowUp' && idx > 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              onReorderSlot(slot.id, selectionSlots[idx - 1].id, 'before');
                            } else if (
                              e.key === 'ArrowDown' &&
                              idx < selectionSlots.length - 1
                            ) {
                              e.preventDefault();
                              e.stopPropagation();
                              onReorderSlot(slot.id, selectionSlots[idx + 1].id, 'after');
                            }
                          }}
                          className="p-0.5 rounded text-[#6E7B91] hover:text-sky-300 hover:bg-[#1E2634] transition-colors shrink-0 cursor-grab active:cursor-grabbing"
                        >
                          <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={slot.locked ? `解锁选段 ${slotNum}` : `锁定选段 ${slotNum}`}
                        aria-pressed={slot.locked}
                        title={
                          slot.locked
                            ? '当前选段已锁定，点击解锁编辑'
                            : '锁定当前选段，防止误修改或删除'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSlotLock(slot.id);
                        }}
                        className={`p-1 rounded border transition-colors shrink-0 cursor-pointer ${
                          slot.locked
                            ? 'border-amber-500/55 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                            : 'border-[#262D3B] bg-[#161B24] text-[#7D899D] hover:text-[#CBD5E1] hover:border-[#364054]'
                        }`}
                      >
                        {slot.locked ? (
                          <Lock className="w-3 h-3" aria-hidden="true" />
                        ) : (
                          <Unlock className="w-3 h-3" aria-hidden="true" />
                        )}
                      </button>

                      <input
                        type="text"
                        aria-label={`选段 ${slotNum} 名称`}
                        value={slot.name}
                        disabled={slot.locked}
                        maxLength={24}
                        placeholder={`选段${slotNum}`}
                        title={slot.locked ? '选段已锁定，解锁后可重命名' : '点击编辑选段名称'}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => onRenameSlot(slot.id, e.target.value)}
                        onBlur={(e) => {
                          if (!e.target.value.trim()) {
                            onRenameSlot(slot.id, `选段${slotNum}`);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.currentTarget.blur();
                          }
                        }}
                        className={`min-w-[72px] w-full max-w-[148px] px-2 py-0.5 rounded border text-xs font-medium truncate transition-colors focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                          isActive
                            ? activeSlotTab === 'export'
                              ? 'border-[#2A374C] bg-[#0F141E] text-sky-200 focus:border-sky-400'
                              : 'border-[#3D3122] bg-[#16130F] text-amber-200 focus:border-amber-400'
                            : 'border-transparent bg-transparent text-[#CBD5E1] hover:border-[#2A3242] focus:border-sky-400 focus:bg-[#0F1115]'
                        }`}
                      />
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!hasValidRange}
                        aria-label={
                          isThisSlotPlaying ? `停止播放选段 ${slotNum}` : `播放选段 ${slotNum}`
                        }
                        title={
                          !hasValidRange
                            ? '请先点击「设起点」和「设终点」选好区间后播放本段'
                            : isThisSlotPlaying
                              ? `停止播放选段 ${slotNum}`
                              : `从当前位置播放选段 ${slotNum}（若在选段外则从首帧起播）`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlaySlotRange(slot.id);
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          isThisSlotPlaying
                            ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                            : 'border-[#334055] bg-[#1D2430] text-[#E2E8F0] hover:bg-[#263040]'
                        }`}
                      >
                        {isThisSlotPlaying ? (
                          <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                        ) : (
                          <Play className="w-2.5 h-2.5" aria-hidden="true" />
                        )}
                        {isThisSlotPlaying ? '停止' : '播放'}
                      </button>

                      <button
                        type="button"
                        disabled={!hasValidRange}
                        aria-label={`重新播放选段 ${slotNum}`}
                        title={
                          !hasValidRange
                            ? '请先点击「设起点」和「设终点」选好区间后重新播放本段'
                            : `从选段 ${slotNum} 的首帧重新播放`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onReplaySlotRange(slot.id);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#334055] bg-[#171D28] text-[11px] font-medium text-[#CBD5E1] hover:bg-[#232C3C] hover:text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                        重新播放
                      </button>

                      {activeSlotTab === 'export' && exportSegments.length > 0 && (
                        <div
                          role="group"
                          aria-label={`选段 ${slotNum} 一键同步到导出视频`}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center rounded-md border border-[#2D3648] bg-[#171C25] overflow-hidden"
                        >
                          <select
                            aria-label={`选段 ${slotNum} 目标导出视频`}
                            value={resolvedTargetId ?? ''}
                            onChange={(e) =>
                              onSelectSlotTargetExportSegment(slot.id, e.target.value)
                            }
                            className="bg-transparent text-[11px] font-medium text-[#E2E8F0] pl-1.5 pr-1 py-1 border-r border-[#2D3648] focus:outline-none focus:bg-[#1E2533] cursor-pointer max-w-[78px]"
                          >
                            {exportSegments.map((seg, segIdx) => (
                              <option
                                key={seg.id}
                                value={seg.id}
                                className="bg-[#14171E] text-[#F1F5F9]"
                              >
                                {seg.title || `视频${segIdx}`}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!hasValidRange || !resolvedTargetId}
                            aria-label={`将选段 ${slotNum} 设为首尾帧`}
                            onClick={() => {
                              if (resolvedTargetId) {
                                onApplySlotToExportSegment(slot.id, resolvedTargetId);
                              }
                            }}
                            title={`一键将选段 ${slotNum} 的起点和终点设为右侧所选视频的首帧与尾帧`}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-sky-500/10"
                          >
                            <ArrowRightToLine className="w-3 h-3" aria-hidden="true" />
                            设为首尾帧
                          </button>
                        </div>
                      )}

                      {activeSlotTab === 'export' && onGenerateDocumentarySlot && (
                        <button
                          type="button"
                          disabled={!hasValidRange || isGeneratingAiVideo}
                          aria-label={
                            generatedDoc
                              ? `选段 ${slotNum} 视频已生成，点击查看`
                              : `为选段 ${slotNum} 一键生成写实纪录片视频`
                          }
                          title={
                            generatedDoc
                              ? '该区段视频已经生成，点击直接预览与下载（不会重复生成）'
                              : '保持选段原声不变，AI 根据语音自动配画面生成写实纪录片 MP4'
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onGenerateDocumentarySlot(slot.id);
                          }}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            generatedDoc
                              ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100 ring-1 ring-emerald-400/40 hover:bg-emerald-500/35'
                              : 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                          }`}
                        >
                          {generatedDoc ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-300" aria-hidden="true" />
                          ) : (
                            <Clapperboard className="w-3 h-3" aria-hidden="true" />
                          )}
                          {generatedDoc ? '已生成 · 查看' : 'AI 出纪录片'}
                        </button>
                      )}

                      {activeSlotTab === 'process' && (
                        <>
                          <button
                            type="button"
                            aria-label={`对选段 ${slotNum} 标记模糊`}
                            aria-pressed={isBlurActive}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMarkSlotRange(slot.id, 'muffle');
                            }}
                            title={
                              isBlurActive
                                ? `已标记为模糊（点击同步更新时间或名称）`
                                : linkedRegion
                                  ? `将「已标记处理区间」切换为语音模糊`
                                  : hasValidRange
                                    ? `模糊选段 ${slotNum}`
                                    : '在当前播放指针处标记模糊'
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                              isBlurActive
                                ? 'bg-amber-500/30 border-amber-400 text-amber-100 ring-1 ring-amber-400/40'
                                : 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                            }`}
                          >
                            <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                            {hasValidRange || linkedRegion ? '模糊' : '标模糊'}
                          </button>
                          <button
                            type="button"
                            aria-label={`对选段 ${slotNum} 标记剪除`}
                            aria-pressed={isCutActive}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMarkSlotRange(slot.id, 'cut');
                            }}
                            title={
                              isCutActive
                                ? `已标记为剪除（点击同步更新时间或名称）`
                                : linkedRegion
                                  ? `将「已标记处理区间」切换为剪除片段`
                                  : hasValidRange
                                    ? `剪除选段 ${slotNum}`
                                    : '在当前播放指针处标记剪除'
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                              isCutActive
                                ? 'bg-rose-500/30 border-rose-400 text-rose-100 ring-1 ring-rose-400/40'
                                : 'bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25'
                            }`}
                          >
                            <Scissors className="w-3 h-3" aria-hidden="true" />
                            {hasValidRange || linkedRegion ? '剪除' : '标剪除'}
                          </button>
                        </>
                      )}

                      {activeSlotTab === 'export' && (
                        <button
                          type="button"
                          disabled={selectionSlots.length >= MAX_SELECTION_SLOTS}
                          data-testid={`slot-${idx}-duplicate-btn`}
                          aria-label={`复制选段 ${slotNum}`}
                          title={
                            selectionSlots.length >= MAX_SELECTION_SLOTS
                              ? `最多支持 ${MAX_SELECTION_SLOTS} 个导出分段选区`
                              : `复制选段 ${slotNum}（保留当前起止时间）`
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            onDuplicateSlot(slot.id);
                          }}
                          className="p-1 rounded text-[#8894A8] hover:text-sky-300 hover:bg-sky-500/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-[#8894A8] disabled:hover:bg-transparent shrink-0"
                        >
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {selectionSlots.length > 1 && (
                        <button
                          type="button"
                          disabled={slot.locked}
                          aria-label={`删除选段 ${slotNum}`}
                          title={slot.locked ? '当前选段已锁定，解锁后可删除' : `删除选段 ${slotNum}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveSlot(slot.id);
                          }}
                          className="p-1 rounded text-[#7D899D] hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-[#7D899D] disabled:hover:bg-transparent shrink-0"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Row 2: Start/End timecode (+ frames in video mode) + Duration readout */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.05]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {/* Start Timecode (+ Frame in video mode) */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={slot.locked}
                          aria-label={`选段 ${slotNum} 设起点`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSetSlotInPoint(slot.id);
                          }}
                          title={
                            slot.locked
                              ? '当前选段已锁定，解锁后可修改'
                              : isActive
                                ? `将当前播放指针设为选段 ${slotNum} 起点 (快捷键 I)`
                                : `将当前播放指针设为选段 ${slotNum} 起点`
                          }
                          className={`px-2 py-1 rounded-md border text-[11px] font-medium text-center transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                            slot.start !== null
                              ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                              : 'border-[#2B313E] bg-[#1A1E27] text-[#CBD5E1] hover:bg-[#232834]'
                          }`}
                        >
                          设起点
                        </button>
                        <TimecodeInput
                          ariaLabel={`选段 ${slotNum} 起点时间`}
                          value={slot.start}
                          min={0}
                          max={duration}
                          stepSeconds={AUDIO_WHEEL_STEP_SECONDS}
                          allowEmpty
                          disabled={slot.locked}
                          placeholder="00:00.00"
                          onChange={(next) => onChangeSlotInPoint(slot.id, next)}
                          className="w-[80px] py-1"
                        />
                        {!isAudioOnly && (
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-[#7D899D] whitespace-nowrap">
                              起点帧
                            </span>
                            <FrameInput
                              ariaLabel={`选段 ${slotNum} 起点帧数`}
                              value={slot.start}
                              fps={fps}
                              minTime={0}
                              maxTime={duration}
                              allowEmpty
                              disabled={slot.locked}
                              placeholder="帧数"
                              onChange={(next) => onChangeSlotInPoint(slot.id, next)}
                              className="w-[74px] py-0.5 text-[11px]"
                            />
                          </div>
                        )}
                      </div>

                      {/* End Timecode (+ Frame in video mode) */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={slot.locked}
                          aria-label={`选段 ${slotNum} 设终点`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSetSlotOutPoint(slot.id);
                          }}
                          title={
                            slot.locked
                              ? '当前选段已锁定，解锁后可修改'
                              : isActive
                                ? `将当前播放指针设为选段 ${slotNum} 终点 (快捷键 O)`
                                : `将当前播放指针设为选段 ${slotNum} 终点`
                          }
                          className={`px-2 py-1 rounded-md border text-[11px] font-medium text-center transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                            slot.end !== null
                              ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                              : 'border-[#2B313E] bg-[#1A1E27] text-[#CBD5E1] hover:bg-[#232834]'
                          }`}
                        >
                          设终点
                        </button>
                        <TimecodeInput
                          ariaLabel={`选段 ${slotNum} 终点时间`}
                          value={slot.end}
                          min={0}
                          max={duration}
                          stepSeconds={AUDIO_WHEEL_STEP_SECONDS}
                          allowEmpty
                          disabled={slot.locked}
                          placeholder="00:00.00"
                          onChange={(next) => onChangeSlotOutPoint(slot.id, next)}
                          className="w-[80px] py-1"
                        />
                        {!isAudioOnly && (
                          <div className="flex items-center gap-1">
                            <span className="text-[10px] text-[#7D899D] whitespace-nowrap">
                              终点帧
                            </span>
                            <FrameInput
                              ariaLabel={`选段 ${slotNum} 终点帧数`}
                              value={slot.end}
                              fps={fps}
                              minTime={0}
                              maxTime={duration}
                              allowEmpty
                              disabled={slot.locked}
                              placeholder="帧数"
                              onChange={(next) => onChangeSlotOutPoint(slot.id, next)}
                              className="w-[74px] py-0.5 text-[11px]"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <span className="font-mono tabular-nums text-[11px] text-[#7D899D] whitespace-nowrap shrink-0">
                      {hasValidRange
                        ? `时长 ${formatTimecode(Math.max(0, slot.end! - slot.start!))}`
                        : '时长 --:--.--'}
                    </span>
                  </div>

                  {/* Row 3: Prominent Documentary Generated Banner + Actions */}
                  {generatedDoc && onGenerateDocumentarySlot && (
                    <div
                      data-testid={`slot-${idx}-generated-banner`}
                      onClick={(e) => e.stopPropagation()}
                      className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-emerald-400/55 bg-emerald-500/15 text-emerald-100"
                    >
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                        <span>
                          视频已经生成（第 {generatedDoc.generationCount} 版 ·{' '}
                          {formatTimecode(generatedDoc.result.duration)}）
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isGeneratingAiVideo}
                          onClick={() => onGenerateDocumentarySlot(slot.id)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/50 text-[10px] font-medium text-emerald-100 hover:bg-emerald-500/35 cursor-pointer disabled:opacity-40"
                        >
                          查看/下载
                        </button>
                        {onRegenerateDocumentarySlot && (
                          <button
                            type="button"
                            disabled={isGeneratingAiVideo}
                            aria-label={`重新生成选段 ${slotNum} 视频`}
                            onClick={() => onRegenerateDocumentarySlot(slot.id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#18222C] border border-sky-400/45 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20 cursor-pointer disabled:opacity-40"
                          >
                            <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                            重新生成视频
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
