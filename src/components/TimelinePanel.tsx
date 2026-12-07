import { useCallback, useEffect, useRef, useState } from 'react';
import { Scissors, ShieldAlert, Undo2, VolumeX, Waves, ZoomIn, ZoomOut } from 'lucide-react';
import { clampRegion, formatTimecode } from '../lib/timelineMath.ts';
import type { AudioRegion, EditMode, SplitSegmentInput, VideoProbeInfo } from '../lib/types.ts';

interface DraftRange {
  start: number;
  end: number;
}

interface TimelinePanelProps {
  probe: VideoProbeInfo;
  peaks: number[];
  currentTime: number;
  regions: AudioRegion[];
  exportSegments?: SplitSegmentInput[];
  selectedRegionId: string | null;
  draftRange: DraftRange | null;
  canUndo: boolean;
  onSeekTo: (time: number) => void;
  onSelectRegion: (id: string | null) => void;
  onUpdateRegion: (id: string, patch: Partial<AudioRegion>) => void;
  onSetDraftRange: (range: DraftRange | null) => void;
  onCommitRange: (start: number, end: number, mode: EditMode, label?: string) => void;
  onUndo: () => void;
}

type DragInteraction =
  | { kind: 'scrub' }
  | { kind: 'draft'; anchorTime: number; anchorClientX: number; hasDragged: boolean }
  | { kind: 'resize-start'; regionId: string; fixedEnd: number }
  | { kind: 'resize-end'; regionId: string; fixedStart: number }
  | { kind: 'move-region'; regionId: string; grabOffset: number; length: number };

const WAVEFORM_DRAG_THRESHOLD_PX = 8;

export function TimelinePanel({
  probe,
  peaks,
  currentTime,
  regions,
  exportSegments = [],
  selectedRegionId,
  draftRange,
  canUndo,
  onSeekTo,
  onSelectRegion,
  onUpdateRegion,
  onSetDraftRange,
  onCommitRange,
  onUndo,
}: TimelinePanelProps) {
  const [zoom, setZoom] = useState(1);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tracksAreaRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragInteraction | null>(null);

  const duration = Math.max(0.1, probe.duration);
  const isAudioOnly = probe.hasVideo === false;

  const timeFromClientX = useCallback(
    (clientX: number): number => {
      const el = tracksAreaRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.round(ratio * duration * 1000) / 1000;
    },
    [duration],
  );

  // Draw audio waveform on high-DPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderWaveform = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      if (width <= 0 || height <= 0) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Subtle center baseline
      const midY = height / 2;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      const barCount = Math.max(80, Math.floor(width / 3));
      const barWidth = Math.max(1.5, width / barCount - 1);
      const step = width / barCount;

      for (let i = 0; i < barCount; i++) {
        const normPos = i / barCount;
        const peakIdx = Math.min(peaks.length - 1, Math.floor(normPos * peaks.length));
        const amp = peaks[peakIdx] ?? 0.08;
        const barH = Math.max(3, amp * (height * 0.78));
        const t = normPos * duration;

        const insideRegion = regions.find(
          (r) => r.mode !== 'bypass' && t >= r.start && t <= r.end,
        );
        if (insideRegion) {
          ctx.fillStyle =
            insideRegion.mode === 'cut'
              ? 'rgba(244, 63, 94, 0.45)'
              : 'rgba(245, 158, 11, 0.5)';
        } else {
          ctx.fillStyle = '#38BDF8';
        }

        const x = i * step;
        const y = midY - barH / 2;
        ctx.fillRect(x, y, barWidth, barH);
      }
    };

    renderWaveform();
    const observer = new ResizeObserver(renderWaveform);
    if (canvas.parentElement) {
      observer.observe(canvas.parentElement);
    }
    return () => observer.disconnect();
  }, [peaks, zoom, duration, regions]);

  // Global pointer move / up listeners for smooth timeline dragging
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const t = timeFromClientX(e.clientX);

      if (drag.kind === 'scrub') {
        onSeekTo(t);
      } else if (drag.kind === 'draft') {
        if (!drag.hasDragged) {
          if (Math.abs(e.clientX - drag.anchorClientX) < WAVEFORM_DRAG_THRESHOLD_PX) {
            return;
          }
          drag.hasDragged = true;
        }
        const clamped = clampRegion(drag.anchorTime, t, duration, 0.05);
        onSetDraftRange(clamped);
      } else if (drag.kind === 'resize-start') {
        const newStart = Math.max(0, Math.min(drag.fixedEnd - 0.08, t));
        onUpdateRegion(drag.regionId, { start: Math.round(newStart * 100) / 100 });
      } else if (drag.kind === 'resize-end') {
        const newEnd = Math.min(duration, Math.max(drag.fixedStart + 0.08, t));
        onUpdateRegion(drag.regionId, { end: Math.round(newEnd * 100) / 100 });
      } else if (drag.kind === 'move-region') {
        const maxStart = Math.max(0, duration - drag.length);
        const newStart = Math.max(0, Math.min(maxStart, t - drag.grabOffset));
        onUpdateRegion(drag.regionId, {
          start: Math.round(newStart * 100) / 100,
          end: Math.round((newStart + drag.length) * 100) / 100,
        });
      }
    };

    const handlePointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [duration, onSeekTo, onSetDraftRange, onUpdateRegion, timeFromClientX]);

  // Build ruler ticks cleanly without overlapping long H:MM:SS.cc labels
  const maxTicks = duration >= 3600 ? Math.round(10 * zoom) : Math.round(16 * zoom);
  const tickCount = Math.min(Math.max(10, maxTicks), Math.max(6, Math.round(duration * zoom)));
  const tickStep = duration / tickCount;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => i * tickStep);

  const playheadPct = Math.max(0, Math.min(100, (currentTime / duration) * 100));

  const targetRange = draftRange ?? {
    start: Math.max(0, Math.round(currentTime * 100) / 100),
    end: Math.min(duration, Math.round((currentTime + 1.5) * 100) / 100),
  };

  return (
    <section
      aria-label="多轨音频波形时间轴"
      className="h-[260px] sm:h-[280px] shrink-0 border-t border-[#242934] bg-[#12151B] flex flex-col select-none"
    >
      {/* Timeline Toolbar */}
      <div className="px-4 py-2 border-b border-[#212631] bg-[#161922] flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[#94A3B8] mr-1">
            {draftRange
              ? `已选区间 ${formatTimecode(draftRange.start)} - ${formatTimecode(draftRange.end)}`
              : '在波形上拖动框选，或直接按指针添加：'}
          </span>

          <button
            type="button"
            onClick={() => onCommitRange(targetRange.start, targetRange.end, 'muffle')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/15 border border-amber-500/40 text-xs font-medium text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap cursor-pointer"
          >
            <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
            语音模糊
          </button>

          <button
            type="button"
            onClick={() => onCommitRange(targetRange.start, targetRange.end, 'beep')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1E232E] border border-[#2F3646] text-xs font-medium text-[#E2E8F0] hover:bg-[#262D3B] transition-colors whitespace-nowrap cursor-pointer"
          >
            <Waves className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
            哔声消音
          </button>

          <button
            type="button"
            onClick={() => onCommitRange(targetRange.start, targetRange.end, 'mute')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1E232E] border border-[#2F3646] text-xs font-medium text-[#E2E8F0] hover:bg-[#262D3B] transition-colors whitespace-nowrap cursor-pointer"
          >
            <VolumeX className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
            局部静音
          </button>

          <button
            type="button"
            onClick={() => onCommitRange(targetRange.start, targetRange.end, 'cut')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-500/15 border border-rose-500/40 text-xs font-medium text-rose-300 hover:bg-rose-500/25 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
            剪辑删除
          </button>

          {draftRange && (
            <button
              type="button"
              onClick={() => onSetDraftRange(null)}
              className="px-2 py-1 text-xs text-[#94A3B8] hover:text-white cursor-pointer"
            >
              取消选区
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1D222B] border border-[#2C3340] text-xs text-[#CBD5E1] hover:bg-[#262C38] disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
            撤销
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="缩小时间轴"
              onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.5) * 10) / 10))}
              className="p-1 rounded text-[#94A3B8] hover:text-white cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <input
              type="range"
              aria-label="时间轴缩放倍率"
              min={1}
              max={6}
              step={0.5}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-20 accent-sky-400 cursor-pointer"
            />
            <button
              type="button"
              aria-label="放大时间轴"
              onClick={() => setZoom((z) => Math.min(6, Math.round((z + 0.5) * 10) / 10))}
              className="p-1 rounded text-[#94A3B8] hover:text-white cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <span className="font-mono tabular-nums text-[11px] text-[#8894A8] w-8 text-right">
              {zoom.toFixed(1)}x
            </span>
          </div>
        </div>
      </div>

      {/* Scrollable Track Area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Track Headers */}
        <div className="w-24 sm:w-28 shrink-0 border-r border-[#212631] bg-[#14171E] flex flex-col">
          <div className="h-7 border-b border-[#212631] px-2.5 flex items-center text-[11px] font-mono text-[#64748B]">
            时间刻度
          </div>
          <div className="h-12 border-b border-[#212631] px-2.5 flex items-center text-xs font-medium text-[#CBD5E1]">
            {isAudioOnly ? '音频分段' : '视频原轨'}
          </div>
          <div className="flex-1 px-2.5 flex items-center text-xs font-medium text-sky-300">
            音频波形
          </div>
        </div>

        {/* Horizontally Zoomable Canvas Tracks */}
        <div ref={scrollContainerRef} className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden">
          <div
            ref={tracksAreaRef}
            style={{ width: `${zoom * 100}%`, minWidth: '100%' }}
            className="h-full relative flex flex-col"
          >
            {/* Ruler */}
            <div
              onPointerDown={(e) => {
                dragRef.current = { kind: 'scrub' };
                onSeekTo(timeFromClientX(e.clientX));
              }}
              className="h-7 border-b border-[#212631] bg-[#14171F] relative cursor-pointer"
            >
              {ticks.map((tickTime, idx) => {
                const leftPct = (tickTime / duration) * 100;
                return (
                  <div
                    key={idx}
                    style={{ left: `${leftPct}%` }}
                    className="absolute top-0 bottom-0 border-l border-[#2B3240] pl-1 flex items-center pointer-events-none"
                  >
                    {idx < ticks.length - 1 && (
                      <span className="font-mono tabular-nums text-[10px] text-[#7D899D]">
                        {formatTimecode(tickTime)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Video Track (Untouched Stream + Cut markers + Split Segment boundaries) */}
            <div className="h-12 border-b border-[#212631] bg-[#101319] px-0 py-1.5 relative">
              <div className="w-full h-full bg-[#1C2330] border-y border-[#2E384B] flex items-center px-3 overflow-hidden relative">
                {exportSegments.length <= 1 && (
                  <span className="text-[11px] text-[#9FB0C7] truncate">
                    {isAudioOnly
                      ? `原始音频轨道（${(probe.audioCodec || 'MP3').toUpperCase()} · 仅保留未剪除部分）`
                      : `原始画面轨道（${probe.width}×${probe.height} · 仅保留未剪除部分）`}
                  </span>
                )}
                {exportSegments.length > 1 &&
                  exportSegments.map((seg) => {
                    const leftPct = (seg.start / duration) * 100;
                    const widthPct = Math.max(0.4, ((seg.end - seg.start) / duration) * 100);
                    return (
                      <div
                        key={seg.id}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className="absolute inset-y-0 border-x border-sky-400/70 bg-sky-500/15 pointer-events-none flex items-center justify-start px-2 overflow-hidden"
                      >
                        <span className="text-[11px] font-medium text-sky-200 truncate">
                          {seg.title} · {formatTimecode(Math.max(0, seg.end - seg.start))}
                        </span>
                      </div>
                    );
                  })}
                {regions
                  .filter((r) => r.mode === 'cut')
                  .map((r) => {
                    const leftPct = (r.start / duration) * 100;
                    const widthPct = ((r.end - r.start) / duration) * 100;
                    return (
                      <div
                        key={r.id}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className="absolute inset-y-0 bg-rose-500/35 border-x border-rose-400 flex items-center justify-center overflow-hidden"
                      >
                        <span className="text-[10px] font-medium text-rose-100 truncate px-1">
                          已剪除
                        </span>
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Audio Waveform Track (Interactive Drag Selection + Region Overlays) */}
            <div
              data-testid="waveform-track"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                const t = timeFromClientX(e.clientX);
                onSelectRegion(null);
                dragRef.current = {
                  kind: 'draft',
                  anchorTime: t,
                  anchorClientX: e.clientX,
                  hasDragged: false,
                };
                onSeekTo(t);
              }}
              className="flex-1 min-h-[100px] bg-[#0D1015] relative cursor-crosshair overflow-hidden"
            >
              <canvas
                ref={canvasRef}
                data-testid="waveform-canvas"
                className="absolute inset-0 w-full h-full pointer-events-none"
              />

              {/* Draft Range Selection Overlay */}
              {draftRange && (
                <div
                  style={{
                    left: `${(draftRange.start / duration) * 100}%`,
                    width: `${Math.max(0.4, ((draftRange.end - draftRange.start) / duration) * 100)}%`,
                  }}
                  className="absolute inset-y-1 bg-sky-400/20 border-x-2 border-sky-400 pointer-events-none flex items-start justify-center pt-1"
                >
                  <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-sky-500 text-slate-950 font-semibold whitespace-nowrap">
                    {formatTimecode(draftRange.start)} - {formatTimecode(draftRange.end)}
                  </span>
                </div>
              )}

              {/* Committed Audio Blur / Cut Region Overlays */}
              {regions.map((region) => {
                const leftPct = (region.start / duration) * 100;
                const widthPct = Math.max(0.5, ((region.end - region.start) / duration) * 100);
                const isSelected = region.id === selectedRegionId;
                const isCut = region.mode === 'cut';
                const isBypass = region.mode === 'bypass';

                return (
                  <div
                    key={region.id}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelectRegion(region.id);
                      const t = timeFromClientX(e.clientX);
                      dragRef.current = {
                        kind: 'move-region',
                        regionId: region.id,
                        grabOffset: t - region.start,
                        length: region.end - region.start,
                      };
                    }}
                    className={`absolute inset-y-1.5 rounded-sm border transition-colors cursor-grab active:cursor-grabbing ${
                      isCut
                        ? 'bg-rose-500/25 border-rose-400/80'
                        : isBypass
                          ? 'bg-slate-500/12 border-slate-400/65 border-dashed'
                          : 'bg-amber-500/22 border-amber-400/80'
                    } ${isSelected ? 'ring-2 ring-sky-400 z-10' : 'z-[5]'}`}
                  >
                    {/* Left Resize Handle */}
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelectRegion(region.id);
                        dragRef.current = {
                          kind: 'resize-start',
                          regionId: region.id,
                          fixedEnd: region.end,
                        };
                      }}
                      title="拖动调整起点"
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30"
                    />

                    {/* Label inside region */}
                    <div
                      className={`px-2 py-1 text-[10px] font-medium truncate pointer-events-none ${
                        isBypass ? 'text-slate-300' : 'text-[#F8FAFC]'
                      }`}
                    >
                      {region.label || (isCut ? '剪除' : isBypass ? '原样' : '模糊')}
                    </div>

                    {/* Right Resize Handle */}
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelectRegion(region.id);
                        dragRef.current = {
                          kind: 'resize-end',
                          regionId: region.id,
                          fixedStart: region.start,
                        };
                      }}
                      title="拖动调整终点"
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30"
                    />
                  </div>
                );
              })}
            </div>

            {/* Playhead Indicator Line */}
            <div
              style={{ left: `${playheadPct}%` }}
              className="absolute top-0 bottom-0 w-px bg-sky-400 pointer-events-none z-20"
            >
              <div className="w-2.5 h-3 -ml-[4.5px] bg-sky-400 rounded-b-sm" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
