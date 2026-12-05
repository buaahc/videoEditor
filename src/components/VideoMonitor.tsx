import { Pause, Play, Scissors, ShieldAlert, SkipBack, SkipForward, Square, Volume2 } from 'lucide-react';
import { formatTimecode, getActiveRegionAtTime, timeToFrame } from '../lib/timelineMath.ts';
import type { AudioRegion, EditMode } from '../lib/types.ts';
import { FrameInput } from './FrameInput.tsx';
import { TimecodeInput } from './TimecodeInput.tsx';

interface VideoMonitorProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoUrl: string;
  currentTime: number;
  duration: number;
  fps: number;
  isPlaying: boolean;
  isRangePlaying: boolean;
  previewProcessed: boolean;
  regions: AudioRegion[];
  inPoint: number | null;
  outPoint: number | null;
  draftRange: { start: number; end: number } | null;
  selectedRegion: AudioRegion | null;
  onTogglePlay: () => void;
  onSeekTo: (time: number) => void;
  onStepTime: (delta: number) => void;
  onTogglePreviewMode: (processed: boolean) => void;
  onSetInPoint: () => void;
  onSetOutPoint: () => void;
  onChangeInPoint: (time: number | null) => void;
  onChangeOutPoint: (time: number | null) => void;
  onPlayInOutRange: () => void;
  onQuickMarkAtPlayhead: (mode: EditMode) => void;
  onLoadedMetadata: () => void;
  onTimeUpdate: () => void;
  onPlayStateChange: (playing: boolean) => void;
}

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
  currentTime,
  duration,
  fps,
  isPlaying,
  isRangePlaying,
  previewProcessed,
  regions,
  inPoint,
  outPoint,
  draftRange,
  selectedRegion,
  onTogglePlay,
  onSeekTo,
  onStepTime,
  onTogglePreviewMode,
  onSetInPoint,
  onSetOutPoint,
  onChangeInPoint,
  onChangeOutPoint,
  onPlayInOutRange,
  onQuickMarkAtPlayhead,
  onLoadedMetadata,
  onTimeUpdate,
  onPlayStateChange,
}: VideoMonitorProps) {
  const activeRegion = getActiveRegionAtTime(currentTime, regions);

  const effectiveStart = inPoint ?? draftRange?.start ?? null;
  const effectiveEnd = outPoint ?? draftRange?.end ?? null;
  const hasValidRange =
    effectiveStart !== null && effectiveEnd !== null && effectiveEnd > effectiveStart + 0.01;

  return (
    <section
      aria-label="视频预览监视器"
      className="flex-1 min-w-0 flex flex-col bg-[#0F1115] min-h-0"
    >
      {/* Video Frame Canvas */}
      <div className="flex-1 min-h-[200px] p-4 flex items-center justify-center relative overflow-hidden">
        <div className="relative w-full h-full max-h-full flex items-center justify-center bg-[#090A0D] rounded-lg border border-[#212631] overflow-hidden">
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            onClick={onTogglePlay}
            onLoadedMetadata={onLoadedMetadata}
            onTimeUpdate={onTimeUpdate}
            onPlay={() => onPlayStateChange(true)}
            onPause={() => onPlayStateChange(false)}
            onEnded={() => onPlayStateChange(false)}
            className="max-w-full max-h-full object-contain cursor-pointer"
          />

          {/* Active Blur / Cut Scrim Indicator during playback or scrub */}
          {activeRegion && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-lg bg-black/80 border border-white/15 text-xs text-[#F8FAFC] flex items-center gap-2 pointer-events-none">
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

      {/* Transport & Manual Range Controls */}
      <div className="px-4 py-2.5 border-t border-[#202530] bg-[#13161D] flex flex-col gap-2 shrink-0">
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
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 transition-colors whitespace-nowrap cursor-pointer"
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
              <span className="hidden sm:inline text-[#475569]">·</span>
              <span className="hidden sm:inline text-[11px] text-[#7D899D]">
                第 {timeToFrame(currentTime, fps)} 帧 ({fps}fps)
              </span>
            </div>
          </div>

          <div
            role="group"
            aria-label="试听模式切换"
            className="flex items-center gap-1 p-1 rounded-lg bg-[#0F1115] border border-[#242934]"
          >
            <button
              type="button"
              onClick={() => onTogglePreviewMode(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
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
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                !previewProcessed
                  ? 'bg-[#222834] text-[#F8FAFC]'
                  : 'text-[#8894A8] hover:text-[#E2E8F0]'
              }`}
            >
              对比原声
            </button>
          </div>
        </div>

        {/* Row 2: Manual Start/End Timecode & Frame Inputs + Play Range + Quick Mark */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#1C212B]">
          <div className="flex flex-wrap items-center gap-3">
            {/* Start: Timecode + Frame stacked cleanly */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onSetInPoint}
                  title="将当前播放指针设为起点 (快捷键 I)"
                  className={`w-[68px] py-1 rounded-md border text-xs font-medium text-center transition-colors whitespace-nowrap cursor-pointer ${
                    effectiveStart !== null
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                      : 'border-[#2B313E] bg-[#1A1E27] text-[#CBD5E1] hover:bg-[#232834]'
                  }`}
                >
                  设起点 [I]
                </button>
                <TimecodeInput
                  ariaLabel="手动输入起点时间"
                  value={effectiveStart}
                  min={0}
                  max={
                    selectedRegion && effectiveEnd !== null
                      ? Math.max(0, effectiveEnd - 0.05)
                      : duration
                  }
                  allowEmpty={!selectedRegion}
                  placeholder="00:00.00"
                  onChange={onChangeInPoint}
                  className="w-[88px] py-1"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="w-[68px] text-right pr-1 text-[11px] text-[#7D899D] whitespace-nowrap">
                  起点帧
                </span>
                <FrameInput
                  ariaLabel="手动输入起点帧数"
                  value={effectiveStart}
                  fps={fps}
                  minTime={0}
                  maxTime={
                    selectedRegion && effectiveEnd !== null
                      ? Math.max(0, effectiveEnd - 0.05)
                      : duration
                  }
                  allowEmpty={!selectedRegion}
                  placeholder="帧数"
                  onChange={onChangeInPoint}
                  className="w-[88px] py-1"
                />
              </div>
            </div>

            {/* End: Timecode + Frame stacked cleanly */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onSetOutPoint}
                  title="将当前播放指针设为终点 (快捷键 O)"
                  className={`w-[68px] py-1 rounded-md border text-xs font-medium text-center transition-colors whitespace-nowrap cursor-pointer ${
                    effectiveEnd !== null
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300'
                      : 'border-[#2B313E] bg-[#1A1E27] text-[#CBD5E1] hover:bg-[#232834]'
                  }`}
                >
                  设终点 [O]
                </button>
                <TimecodeInput
                  ariaLabel="手动输入终点时间"
                  value={effectiveEnd}
                  min={
                    selectedRegion && effectiveStart !== null
                      ? Math.min(duration, effectiveStart + 0.05)
                      : 0
                  }
                  max={duration}
                  allowEmpty={!selectedRegion}
                  placeholder="00:00.00"
                  onChange={onChangeOutPoint}
                  className="w-[88px] py-1"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <span className="w-[68px] text-right pr-1 text-[11px] text-[#7D899D] whitespace-nowrap">
                  终点帧
                </span>
                <FrameInput
                  ariaLabel="手动输入终点帧数"
                  value={effectiveEnd}
                  fps={fps}
                  minTime={
                    selectedRegion && effectiveStart !== null
                      ? Math.min(duration, effectiveStart + 0.05)
                      : 0
                  }
                  maxTime={duration}
                  allowEmpty={!selectedRegion}
                  placeholder="帧数"
                  onChange={onChangeOutPoint}
                  className="w-[88px] py-1"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={!hasValidRange}
              onClick={onPlayInOutRange}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                isRangePlaying
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-[#334055] bg-[#1D2430] text-[#E2E8F0] hover:bg-[#263040]'
              }`}
            >
              {isRangePlaying ? (
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
              ) : (
                <Play className="w-3 h-3" aria-hidden="true" />
              )}
              {isRangePlaying ? '停止选段' : '播放选段'}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onQuickMarkAtPlayhead('muffle')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-500/15 border border-amber-500/40 text-xs font-medium text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap cursor-pointer"
            >
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
              {hasValidRange ? '模糊选段' : '在此标记模糊'}
            </button>
            <button
              type="button"
              onClick={() => onQuickMarkAtPlayhead('cut')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-500/15 border border-rose-500/40 text-xs font-medium text-rose-300 hover:bg-rose-500/25 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
              {hasValidRange ? '剪除选段' : '在此标记剪除'}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
