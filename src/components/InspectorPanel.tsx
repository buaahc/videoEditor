import type { ReactNode } from 'react';
import { CheckCircle2, Play, Trash2 } from 'lucide-react';
import {
  computeOutputDuration,
  formatTimecode,
  intensityToCutoffHz,
  timeToFrame,
} from '../lib/timelineMath.ts';
import type { AudioRegion, EditMode, VideoProbeInfo } from '../lib/types.ts';

interface InspectorPanelProps {
  probe: VideoProbeInfo;
  regions: AudioRegion[];
  selectedRegion: AudioRegion | null;
  exportSegmentsNode?: ReactNode;
  onUpdateRegion: (id: string, patch: Partial<AudioRegion>) => void;
  onDeleteRegion: (id: string) => void;
  onPlayRange: (
    start: number,
    end: number,
    options?: { allowCutAudio?: boolean },
  ) => void;
  onChangeVideoPath?: (nextPath: string) => void;
}

const MODE_OPTIONS: Array<{ value: EditMode; label: string; desc: string }> = [
  { value: 'muffle', label: '语音模糊', desc: '低通闷音过滤人声清晰度，保留节奏但听不清具体词句' },
  { value: 'beep', label: '哔声消音', desc: '使用 1000Hz 提示音替代该时段语音' },
  { value: 'mute', label: '完全静音', desc: '仅将该时段音量降为 0，视频画面保持原样' },
  { value: 'cut', label: '剪辑删除', desc: '从最终成片中整段裁剪移除该时间段' },
  {
    value: 'bypass',
    label: '不处理（恢复原样）',
    desc: '保留该时段原始画面与原声不做修改，同时保留区间标记以便随时恢复',
  },
];

export function InspectorPanel({
  probe,
  regions,
  selectedRegion,
  exportSegmentsNode,
  onUpdateRegion,
  onDeleteRegion,
  onPlayRange,
  onChangeVideoPath,
}: InspectorPanelProps) {
  const cutCount = regions.filter((r) => r.mode === 'cut').length;
  const audioEditCount = regions.filter((r) => r.mode !== 'cut' && r.mode !== 'bypass').length;
  const bypassCount = regions.filter((r) => r.mode === 'bypass').length;
  const outputDuration = computeOutputDuration(probe.duration, regions);
  const isLosslessCopy = cutCount === 0;
  const isAudioOnly = probe.hasVideo === false;

  return (
    <aside
      aria-label="局部处理属性与导出分段面板"
      className="w-full lg:w-[320px] xl:w-[350px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#242934] bg-[#14171E] flex flex-col min-h-0 lg:h-full overflow-y-auto pb-4"
    >
      {exportSegmentsNode}

      <div className="px-4 py-2.5 border-b border-[#242934]">
        <h2 className="font-display text-xs font-semibold text-[#E2E8F0]">
          区间参数与输出校验
        </h2>
      </div>

      {selectedRegion ? (
        <div className="p-3.5 space-y-3 border-b border-[#242934]">
          {/* Label */}
          <div>
            <label
              htmlFor="region-label-input"
              className="block text-xs font-medium text-[#94A3B8] mb-1"
            >
              敏感词 / 片段备注
            </label>
            <input
              id="region-label-input"
              type="text"
              value={selectedRegion.label}
              onChange={(e) => onUpdateRegion(selectedRegion.id, { label: e.target.value })}
              placeholder="输入片段备注或敏感词标签"
              className="w-full px-3 py-1.5 rounded-lg bg-[#0F1115] border border-[#272D39] text-xs text-[#F1F5F9] focus:outline-none focus:border-sky-500"
            />
          </div>

          {/* Mode Selector */}
          <div>
            <span className="block text-xs font-medium text-[#94A3B8] mb-1">
              处理方式
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {MODE_OPTIONS.map((opt) => {
                const active = selectedRegion.mode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onUpdateRegion(selectedRegion.id, { mode: opt.value })}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      opt.value === 'bypass' ? 'col-span-2' : ''
                    } ${
                      active
                        ? opt.value === 'cut'
                          ? 'border-rose-500 bg-rose-500/15 text-rose-200'
                          : opt.value === 'bypass'
                            ? 'border-slate-400 bg-slate-500/20 text-slate-100'
                            : 'border-amber-500 bg-amber-500/15 text-amber-200'
                        : 'border-[#252A36] bg-[#181C24] text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-[#7B879B] leading-snug">
              {MODE_OPTIONS.find((m) => m.value === selectedRegion.mode)?.desc}
            </p>
          </div>

          {/* Read-Only Time Display (adjust in 模糊/剪除区间) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#94A3B8]">起止时间（只读）</span>
              <button
                type="button"
                onClick={() =>
                  onPlayRange(selectedRegion.start, selectedRegion.end, {
                    allowCutAudio: selectedRegion.mode === 'cut',
                  })
                }
                className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 whitespace-nowrap cursor-pointer"
              >
                <Play className="w-3 h-3" aria-hidden="true" />
                播放此段
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg bg-[#0F1115] border border-[#252A36] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] text-[#7B879B]">开始</span>
                  <span className="text-[10px] text-[#64748B]">只读</span>
                </div>
                <div
                  aria-label="区间开始时间（只读）"
                  data-testid="inspector-region-start-readonly"
                  className="w-full px-2 py-1 rounded bg-[#0C0F14] border border-[#1E2430] font-mono tabular-nums text-[11px] font-medium text-[#CBD5E1] select-text"
                >
                  {formatTimecode(selectedRegion.start)}
                </div>
                {probe.fps > 0 && (
                  <div className="font-mono tabular-nums text-[10px] text-[#64748B]">
                    第 {timeToFrame(selectedRegion.start, probe.fps)} 帧
                  </div>
                )}
              </div>

              <div className="rounded-lg bg-[#0F1115] border border-[#252A36] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] text-[#7B879B]">结束</span>
                  <span className="text-[10px] text-[#64748B]">只读</span>
                </div>
                <div
                  aria-label="区间结束时间（只读）"
                  data-testid="inspector-region-end-readonly"
                  className="w-full px-2 py-1 rounded bg-[#0C0F14] border border-[#1E2430] font-mono tabular-nums text-[11px] font-medium text-[#CBD5E1] select-text"
                >
                  {formatTimecode(selectedRegion.end)}
                </div>
                {probe.fps > 0 && (
                  <div className="font-mono tabular-nums text-[10px] text-[#64748B]">
                    第 {timeToFrame(selectedRegion.end, probe.fps)} 帧
                  </div>
                )}
              </div>
            </div>

            <p className="text-[10px] text-[#6E7A8F] leading-snug">
              起止时间仅支持在中间「模糊/剪除区间」通过设起点 / 设终点调整，调整后将自动同步到已标记区间。
            </p>
          </div>

          {/* Muffle Intensity Slider */}
          {selectedRegion.mode === 'muffle' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="muffle-intensity" className="text-xs font-medium text-[#94A3B8]">
                  模糊程度
                </label>
                <span className="font-mono tabular-nums text-[11px] text-amber-300">
                  {Math.round(selectedRegion.intensity * 100)}% · {intensityToCutoffHz(selectedRegion.intensity)}Hz
                </span>
              </div>
              <input
                id="muffle-intensity"
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={selectedRegion.intensity}
                onChange={(e) =>
                  onUpdateRegion(selectedRegion.id, { intensity: Number(e.target.value) })
                }
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => onDeleteRegion(selectedRegion.id)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            移除此处理标记
          </button>
        </div>
      ) : (
        <div className="p-4 border-b border-[#242934] text-xs text-[#7B879B] leading-relaxed">
          点击时间轴或左侧「已标记处理区间」中的任意区间，可在此查看起止时间、切换模糊/哔声/静音/剪除模式或调节模糊程度（起止时间请在「模糊/剪除区间」调整）。
        </div>
      )}

      {/* Output Preservation Summary */}
      <div className="p-3.5 space-y-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#E2E8F0]">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
          <span>原始内容完整性保障</span>
        </div>

        <dl className="space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#8894A8]">视频流策略</dt>
            <dd className="font-medium text-emerald-300 text-right">
              {isAudioOnly
                ? '音频合成 MP4 视频 (H.264)'
                : isLosslessCopy
                  ? '原画无损直出 (-c:v copy)'
                  : '裁剪无缝拼接'}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#8894A8]">{isAudioOnly ? '源音频 / 时长' : '原始画质 / 时长'}</dt>
            <dd className="font-mono tabular-nums text-[#CBD5E1]">
              {isAudioOnly
                ? `${(probe.audioCodec || 'MP3').toUpperCase()} · ${formatTimecode(outputDuration)}`
                : `${probe.width}×${probe.height} · ${formatTimecode(outputDuration)}`}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#8894A8]">已标记区间</dt>
            <dd className="font-mono tabular-nums text-[#E2E8F0] text-right">
              语音 {audioEditCount} · 剪除 {cutCount}
              {bypassCount > 0 ? ` · 原样 ${bypassCount}` : ''}
            </dd>
          </div>
        </dl>

        {onChangeVideoPath && (
          <div className="pt-2 border-t border-[#242934] space-y-1">
            <label
              htmlFor="source-video-path-input"
              className="block text-[11px] font-medium text-[#94A3B8]"
            >
              {isAudioOnly ? '源音频路径（保存工程时记录）' : '源视频路径（保存工程时记录）'}
            </label>
            <input
              id="source-video-path-input"
              type="text"
              value={probe.localPath ?? probe.fileName}
              onChange={(e) => onChangeVideoPath(e.target.value)}
              placeholder={isAudioOnly ? '如 D:\\素材\\录音.mp3' : '如 D:\\素材\\视频.mp4'}
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#0F1115] border border-[#272D39] font-mono text-[11px] text-[#E2E8F0] focus:outline-none focus:border-sky-500"
            />
            <p className="text-[10px] text-[#6E7A8F] leading-snug">
              导入工程时将自动读取原文件；若读取失败，会醒目提示此路径方便重新拖入。
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
