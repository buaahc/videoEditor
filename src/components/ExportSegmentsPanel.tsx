import { useRef } from 'react';
import { Film, ImagePlus, Play, Plus, Trash2, X } from 'lucide-react';
import { formatTimecode, timeToFrame } from '../lib/timelineMath.ts';
import type {
  AspectFitMode,
  ExportAspectRatio,
  SplitSegmentInput,
  VideoProbeInfo,
} from '../lib/types.ts';

export const ASPECT_RATIO_OPTIONS: Array<{
  value: ExportAspectRatio;
  label: string;
  short: string;
  sub: string;
}> = [
  { value: 'original', label: '原比例', short: '原比例', sub: '保持原分辨率' },
  { value: '9:16', label: '9:16 竖屏', short: '9:16', sub: '1080×1920' },
  { value: '16:9', label: '16:9 横屏', short: '16:9', sub: '1920×1080' },
  { value: '3:4', label: '3:4 竖版', short: '3:4', sub: '1080×1440' },
  { value: '4:3', label: '4:3 横版', short: '4:3', sub: '1440×1080' },
  { value: '1:1', label: '1:1 方形', short: '1:1', sub: '1080×1080' },
];

interface ExportSegmentsPanelProps {
  probe: VideoProbeInfo;
  currentTime: number;
  exportSegments: SplitSegmentInput[];
  selectedSegmentId?: string | null;
  hasSelectionRange?: boolean;
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  coverBusyId: string | null;
  coverError: string | null;
  onChangeAspectRatio: (ratio: ExportAspectRatio) => void;
  onChangeAspectFit: (fit: AspectFitMode) => void;
  onAddSegment: () => void;
  onSelectSegment?: (id: string) => void;
  onApplySelectionToSegment?: (id: string) => void;
  onUpdateSegment: (id: string, patch: Partial<SplitSegmentInput>) => void;
  onDeleteSegment: (id: string) => void;
  onPlayRange: (start: number, end: number) => void;
  onUploadCoverFile: (segmentId: string, file: File) => void;
  onCaptureCoverFrame: (segmentId: string, timestamp: number) => void;
}

export function ExportSegmentsPanel({
  probe,
  currentTime,
  exportSegments,
  selectedSegmentId = null,
  hasSelectionRange = false,
  aspectRatio,
  aspectFit,
  coverBusyId,
  coverError,
  onChangeAspectRatio,
  onChangeAspectFit,
  onAddSegment,
  onSelectSegment,
  onApplySelectionToSegment,
  onUpdateSegment,
  onDeleteSegment,
  onPlayRange,
  onUploadCoverFile,
  onCaptureCoverFrame,
}: ExportSegmentsPanelProps) {
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const coverTargetIdRef = useRef<string | null>(null);

  const safeFps = probe.fps > 0 ? probe.fps : 30;
  const minGap = Math.max(0.05, 1 / safeFps);
  const isAudioOnly = probe.hasVideo === false;

  return (
    <section
      aria-label="导出视频分段与封面设置"
      className="border-b border-[#242934] bg-[#14171E]"
    >
      <input
        ref={coverInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
        className="sr-only"
        aria-label="主界面选择导出视频封面图"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetId = coverTargetIdRef.current;
          if (file && targetId) {
            onUploadCoverFile(targetId, file);
          }
          e.target.value = '';
        }}
      />

      {/* Section Header + Add Export Video CTA */}
      <div className="px-4 py-2.5 border-b border-[#212631] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-display text-xs font-semibold text-[#E2E8F0] whitespace-nowrap">
            导出视频分段
          </h2>
          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#1E2430] text-sky-300">
            {exportSegments.length} 个
          </span>
        </div>

        <button
          type="button"
          onClick={onAddSegment}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-500/15 border border-sky-500/45 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 transition-colors whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          添加导出视频
        </button>
      </div>

      <div className="p-3 space-y-2.5">
        {/* Global Unified Export Aspect Ratio (always available for both video & audio inputs) */}
        <div className="rounded-lg border border-[#242936] bg-[#0F1115] p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#94A3B8]">统一导出比例</span>
            <span className="text-[10px] text-[#64748B]">控制全部导出视频</span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {ASPECT_RATIO_OPTIONS.map((opt) => {
              const active = aspectRatio === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeAspectRatio(opt.value)}
                  className={`px-1.5 py-1 rounded border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                      : 'border-[#232935] bg-[#161A22] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {opt.short}
                </button>
              );
            })}
          </div>

          {aspectRatio !== 'original' && (
            <div className="grid grid-cols-2 gap-1 pt-1">
              <button
                type="button"
                onClick={() => onChangeAspectFit('contain')}
                className={`py-1 rounded border text-[10px] transition-colors cursor-pointer ${
                  aspectFit === 'contain'
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                    : 'border-[#252B37] text-[#8894A8] hover:text-white'
                }`}
              >
                完整保留（黑边）
              </button>
              <button
                type="button"
                onClick={() => onChangeAspectFit('cover')}
                className={`py-1 rounded border text-[10px] transition-colors cursor-pointer ${
                  aspectFit === 'cover'
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                    : 'border-[#252B37] text-[#8894A8] hover:text-white'
                }`}
              >
                居中裁剪铺满
              </button>
            </div>
          )}
        </div>

        {/* Segment Cards: 视频0, 视频1, ... */}
        <div className="space-y-2 max-h-[280px] overflow-y-auto pr-0.5 pb-2">
          {exportSegments.map((seg, idx) => {
            const segDuration = Math.max(0, seg.end - seg.start);
            const isBusy = coverBusyId === seg.id;
            const startFrame = timeToFrame(seg.start, safeFps);
            const endFrame = timeToFrame(seg.end, safeFps);

            const isSelected = selectedSegmentId === seg.id;

            return (
              <div
                key={seg.id}
                data-testid={`export-segment-card-${idx}`}
                onClick={() => onSelectSegment?.(seg.id)}
                className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
                  isSelected
                    ? 'border-sky-500/65 bg-[#121722]'
                    : 'border-[#262C38] bg-[#0F1115] hover:border-[#323A4A]'
                }`}
              >
                {/* Row 1: Title + Duration + Apply Range + Preview + Delete */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <input
                      type="text"
                      aria-label={`导出视频 ${idx} 名称`}
                      value={seg.title}
                      onChange={(e) => onUpdateSegment(seg.id, { title: e.target.value })}
                      className="px-2 py-0.5 rounded bg-[#161A22] border border-[#272D39] text-xs font-medium text-[#F1F5F9] w-20 focus:outline-none focus:border-sky-400"
                    />
                    <span className="font-mono tabular-nums text-[10px] text-[#7D899D] whitespace-nowrap">
                      {formatTimecode(segDuration)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {onApplySelectionToSegment && (
                      <button
                        type="button"
                        disabled={!hasSelectionRange}
                        aria-label={`将当前选段设为 ${seg.title} 首尾帧`}
                        title="一键将「设起点 / 设终点」选段填入本段首尾帧"
                        onClick={(e) => {
                          e.stopPropagation();
                          onApplySelectionToSegment(seg.id);
                        }}
                        className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                      >
                        套用选段
                      </button>
                    )}
                    <button
                      type="button"
                      title="播放预览该导出片段"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayRange(seg.start, seg.end);
                      }}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#181D26] border border-[#2A3140] text-[10px] text-sky-300 hover:bg-[#222936] cursor-pointer"
                    >
                      <Play className="w-2.5 h-2.5" aria-hidden="true" />
                      试看
                    </button>
                    {exportSegments.length > 1 && (
                      <button
                        type="button"
                        aria-label={`删除 ${seg.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSegment(seg.id);
                        }}
                        className="p-1 rounded text-[#8894A8] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Row 2: Read-Only 首帧 & 尾帧 (prevent accidental edits; synced from Tab 1) */}
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="rounded bg-[#12161E] border border-[#202633] px-2 py-1.5 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-[#94A3B8]">首帧</span>
                      <span className="text-[10px] text-[#64748B]">只读</span>
                    </div>
                    <div
                      aria-label={`${seg.title} 首帧`}
                      data-testid={`export-seg-${idx}-start-frame`}
                      className="w-full px-2 py-0.5 rounded bg-[#0C0F14] border border-[#1E2430] font-mono tabular-nums text-[11px] font-medium text-[#CBD5E1] select-text"
                    >
                      {startFrame}
                    </div>
                    <div className="font-mono tabular-nums text-[10px] text-[#64748B]">
                      {formatTimecode(seg.start)}
                    </div>
                  </div>

                  <div className="rounded bg-[#12161E] border border-[#202633] px-2 py-1.5 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-[#94A3B8]">尾帧</span>
                      <span className="text-[10px] text-[#64748B]">只读</span>
                    </div>
                    <div
                      aria-label={`${seg.title} 尾帧`}
                      data-testid={`export-seg-${idx}-end-frame`}
                      className="w-full px-2 py-0.5 rounded bg-[#0C0F14] border border-[#1E2430] font-mono tabular-nums text-[11px] font-medium text-[#CBD5E1] select-text"
                    >
                      {endFrame}
                    </div>
                    <div className="font-mono tabular-nums text-[10px] text-[#64748B]">
                      {formatTimecode(seg.end)}
                    </div>
                  </div>
                </div>

                {/* Row 3: 封面图 Picker + Preview */}
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1D222D]">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-10 h-7 rounded bg-[#181C24] border border-[#272D39] flex items-center justify-center overflow-hidden shrink-0">
                      {seg.coverPreviewUrl ? (
                        <img
                          src={seg.coverPreviewUrl}
                          alt={`${seg.title} 封面`}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Film className="w-3.5 h-3.5 text-[#64748B]" aria-hidden="true" />
                      )}
                    </div>
                    <span className="text-[10px] text-[#8894A8] truncate max-w-[90px]">
                      {seg.coverName || (isAudioOnly ? '未设画面封面' : '未设封面')}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`${seg.title} 选择封面图`}
                      onClick={() => {
                        coverTargetIdRef.current = seg.id;
                        coverInputRef.current?.click();
                      }}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[#2C3443] bg-[#181D26] text-[10px] text-[#E2E8F0] hover:bg-[#222936] cursor-pointer"
                    >
                      <ImagePlus className="w-2.5 h-2.5" aria-hidden="true" />
                      封面图
                    </button>
                    {!isAudioOnly && (
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`${seg.title} 截取首帧作封面`}
                        onClick={() =>
                          onCaptureCoverFrame(
                            seg.id,
                            Math.min(seg.end - 0.02, seg.start + 0.05),
                          )
                        }
                        className="px-1.5 py-0.5 rounded border border-[#2C3443] bg-[#181D26] text-[10px] text-[#CBD5E1] hover:bg-[#222936] cursor-pointer"
                      >
                        截首帧
                      </button>
                    )}
                    {(seg.coverId || seg.coverPreviewUrl) && (
                      <button
                        type="button"
                        aria-label={`清除 ${seg.title} 封面`}
                        onClick={() =>
                          onUpdateSegment(seg.id, {
                            coverId: undefined,
                            coverPreviewUrl: undefined,
                            coverName: undefined,
                            coverDataUrl: undefined,
                            coverMimeType: undefined,
                          })
                        }
                        className="p-0.5 text-[#8894A8] hover:text-rose-300 cursor-pointer"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {coverError && (
          <p className="text-[11px] text-rose-300 px-1" role="alert">
            {coverError}
          </p>
        )}
      </div>
    </section>
  );
}
