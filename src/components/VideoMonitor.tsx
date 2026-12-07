import {
  ArrowRightToLine,
  AudioLines,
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
  Volume2,
  X,
} from 'lucide-react';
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
import type { AudioRegion, EditMode, SplitSegmentInput } from '../lib/types.ts';
import { FrameInput } from './FrameInput.tsx';
import { TimecodeInput } from './TimecodeInput.tsx';

interface VideoMonitorProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoUrl: string;
  isAudioOnly?: boolean;
  fileName?: string;
  audioCodec?: string | null;
  bitrate?: number;
  currentTime: number;
  duration: number;
  fps: number;
  isPlaying: boolean;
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
  onSeekTo: (time: number) => void;
  onStepTime: (delta: number) => void;
  onTogglePreviewMode: (processed: boolean) => void;
  onChangeSlotTab: (tab: SelectionSlotTab) => void;
  onSelectSlot: (slotId: string) => void;
  onToggleSlotLock: (slotId: string) => void;
  onRenameSlot: (slotId: string, name: string) => void;
  onAddSlot: () => void;
  onRemoveSlot: (slotId: string) => void;
  onSetSlotInPoint: (slotId: string) => void;
  onSetSlotOutPoint: (slotId: string) => void;
  onChangeSlotInPoint: (slotId: string, time: number | null) => void;
  onChangeSlotOutPoint: (slotId: string, time: number | null) => void;
  onPlaySlotRange: (slotId: string) => void;
  onReplaySlotRange: (slotId: string) => void;
  onSelectSlotTargetExportSegment: (slotId: string, segmentId: string) => void;
  onApplySlotToExportSegment: (slotId: string, segmentId: string) => void;
  onMarkSlotRange: (slotId: string, mode: EditMode) => void;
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
  isAudioOnly = false,
  fileName,
  audioCodec,
  bitrate,
  currentTime,
  duration,
  fps,
  isPlaying,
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
  onSeekTo,
  onStepTime,
  onTogglePreviewMode,
  onChangeSlotTab,
  onSelectSlot,
  onToggleSlotLock,
  onRenameSlot,
  onAddSlot,
  onRemoveSlot,
  onSetSlotInPoint,
  onSetSlotOutPoint,
  onChangeSlotInPoint,
  onChangeSlotOutPoint,
  onPlaySlotRange,
  onReplaySlotRange,
  onSelectSlotTargetExportSegment,
  onApplySlotToExportSegment,
  onMarkSlotRange,
  onLoadedMetadata,
  onTimeUpdate,
  onPlayStateChange,
}: VideoMonitorProps) {
  const activeRegion = getActiveRegionAtTime(currentTime, regions);
  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const bitrateKbps = bitrate && bitrate > 0 ? Math.round(bitrate / 1000) : null;

  return (
    <section
      aria-label={isAudioOnly ? '音频监听监视器' : '视频预览监视器'}
      className="flex-1 min-w-0 flex flex-col bg-[#0F1115] min-h-0 lg:h-full overflow-hidden"
    >
      {/* Video Frame / Audio Studio Canvas */}
      <div className="flex-1 min-h-[84px] lg:min-h-[96px] p-3 flex items-center justify-center relative overflow-hidden">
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
            className={isAudioOnly ? 'sr-only' : 'max-w-full max-h-full object-contain cursor-pointer'}
          />

          {isAudioOnly && (
            <div
              data-testid="audio-monitor-stage"
              className="w-full h-full flex flex-col items-center justify-center px-6 py-2 pb-5 text-center bg-[radial-gradient(circle_at_50%_35%,rgba(56,189,248,0.12),rgba(9,10,13,0.96)_68%)]"
            >
              <button
                type="button"
                aria-label={isPlaying ? '暂停音频试听' : '开始音频试听'}
                onClick={onTogglePlay}
                className={`w-10 h-10 rounded-xl border flex items-center justify-center mb-1.5 transition-all cursor-pointer ${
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

              <p
                className="text-sm sm:text-base font-medium text-[#F1F5F9] max-w-md truncate mb-0.5"
                title={fileName}
              >
                {fileName || '本地音频文件'}
              </p>

              <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-mono text-[#8894A8] mb-2">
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

              <div className="w-full max-w-sm space-y-1">
                <div className="h-1.5 w-full rounded-full bg-[#1C2230] overflow-hidden">
                  <div
                    style={{ width: `${progressPct}%` }}
                    className="h-full bg-sky-400 transition-[width] duration-75"
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#7D899D]">
                  <span>{formatTimecode(currentTime)}</span>
                  <span>{formatTimecode(duration)}</span>
                </div>
              </div>
            </div>
          )}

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
            id="slot-tabpanel"
            role="tabpanel"
            aria-labelledby={
              activeSlotTab === 'export' ? 'slot-tab-export' : 'slot-tab-process'
            }
            data-testid="selection-slots-list"
            data-slot-tab={activeSlotTab}
            className="flex-1 min-h-0 max-h-[184px] overflow-y-auto pr-1 pb-3 space-y-1.5"
          >
            {selectionSlots.map((slot, idx) => {
              const slotNum = idx + 1;
              const isActive = slot.id === activeSlotId;
              const hasValidRange = isSlotRangeValid(slot);
              const isThisSlotPlaying = isRangePlaying && playingSlotId === slot.id;
              const resolvedTargetId = resolveSlotTargetSegmentId(slot, idx, exportSegments);
              const linkedRegion =
                activeSlotTab === 'process' && slot.linkedRegionId
                  ? regions.find((r) => r.id === slot.linkedRegionId) ?? null
                  : null;
              const isBlurActive = Boolean(linkedRegion && linkedRegion.mode !== 'cut');
              const isCutActive = linkedRegion?.mode === 'cut';

              return (
                <div
                  key={slot.id}
                  data-testid={`selection-slot-${idx}`}
                  data-locked={slot.locked ? 'true' : 'false'}
                  onClick={() => onSelectSlot(slot.id)}
                  className={`flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 rounded-md border transition-colors ${
                    isActive
                      ? activeSlotTab === 'export'
                        ? 'border-sky-500/55 bg-[#161D2A]'
                        : 'border-amber-500/55 bg-[#1E1A14]'
                      : 'border-[#212734] bg-[#10131A] hover:border-[#2C3446]'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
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
                      className={`w-[62px] px-1.5 py-0.5 rounded border text-[11px] font-medium truncate transition-colors focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                        isActive
                          ? activeSlotTab === 'export'
                            ? 'border-[#2A374C] bg-[#0F141E] text-sky-200 focus:border-sky-400'
                            : 'border-[#3D3122] bg-[#16130F] text-amber-200 focus:border-amber-400'
                          : 'border-transparent bg-transparent text-[#CBD5E1] hover:border-[#2A3242] focus:border-sky-400 focus:bg-[#0F1115]'
                      }`}
                    />

                    {/* Start Timecode (+ Frame in video mode) */}
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-1">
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
                          {`设起点`}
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
                      </div>

                      {!isAudioOnly && (
                        <div className="flex items-center gap-1">
                          <span className="w-[54px] text-right pr-1 text-[10px] text-[#7D899D] whitespace-nowrap">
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
                            className="w-[82px] py-0.5 text-[11px]"
                          />
                        </div>
                      )}
                    </div>

                    {/* End Timecode (+ Frame in video mode) */}
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-1">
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
                          {`设终点`}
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
                      </div>

                      {!isAudioOnly && (
                        <div className="flex items-center gap-1">
                          <span className="w-[54px] text-right pr-1 text-[10px] text-[#7D899D] whitespace-nowrap">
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
                            className="w-[82px] py-0.5 text-[11px]"
                          />
                        </div>
                      )}
                    </div>

                    {/* Play (from currentTime if inside, else start) + Replay (always from start frame) */}
                    <button
                      type="button"
                      disabled={!hasValidRange}
                      aria-label={
                        isThisSlotPlaying ? `停止播放选段 ${slotNum}` : `播放选段 ${slotNum}`
                      }
                      title={
                        isThisSlotPlaying
                          ? `停止播放选段 ${slotNum}`
                          : `从当前位置播放选段 ${slotNum}（若在选段外则从首帧起播）`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlaySlotRange(slot.id);
                      }}
                      className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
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
                      title={`从选段 ${slotNum} 的首帧重新播放`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onReplaySlotRange(slot.id);
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md border border-[#334055] bg-[#171D28] text-[11px] font-medium text-[#CBD5E1] hover:bg-[#232C3C] hover:text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                      重新播放
                    </button>

                    {/* Tab 1 only: Target Export Video + One-click apply to 首帧/尾帧 */}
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
                  </div>

                  {/* Right actions: Tab 2 shows Blur / Cut, both tabs show Delete when > 1 */}
                  <div className="flex items-center gap-1 shrink-0">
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
                        className="p-1 rounded text-[#7D899D] hover:text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:text-[#7D899D] disabled:hover:bg-transparent"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
