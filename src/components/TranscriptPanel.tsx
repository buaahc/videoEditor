import { useMemo, useState } from 'react';
import { Loader2, Search, Sparkles, Trash2 } from 'lucide-react';
import { findKeywordMatches, formatTimecode } from '../lib/timelineMath.ts';
import type { AudioRegion, EditMode, TranscriptSegment } from '../lib/types.ts';

interface TranscriptPanelProps {
  transcript: TranscriptSegment[];
  regions: AudioRegion[];
  selectedRegionId: string | null;
  isTranscribing: boolean;
  transcribeProgress?: { completed: number; total: number } | null;
  transcribeError: string | null;
  hasAudio: boolean;
  onRunTranscribe: (keywordHint?: string) => void;
  onSeekTo: (time: number) => void;
  onAddRegionFromSegment: (seg: TranscriptSegment, mode: EditMode) => void;
  onAddAllMatches: (matches: TranscriptSegment[], mode: EditMode, label: string) => void;
  onSelectRegion: (id: string) => void;
  onDeleteRegion: (id: string) => void;
}

const MODE_LABELS: Record<EditMode, string> = {
  muffle: '语音模糊',
  beep: '哔声消音',
  mute: '完全静音',
  cut: '剪辑删除',
  bypass: '不处理（原样）',
};

export function TranscriptPanel({
  transcript,
  regions,
  selectedRegionId,
  isTranscribing,
  transcribeProgress = null,
  transcribeError,
  hasAudio,
  onRunTranscribe,
  onSeekTo,
  onAddRegionFromSegment,
  onAddAllMatches,
  onSelectRegion,
  onDeleteRegion,
}: TranscriptPanelProps) {
  const [query, setQuery] = useState('');

  const matches = useMemo(
    () => findKeywordMatches(transcript, query),
    [transcript, query],
  );

  return (
    <aside
      aria-label="语音定位与标记列表"
      className="w-full lg:w-[300px] xl:w-[320px] shrink-0 border-b lg:border-b-0 lg:border-r border-[#242934] bg-[#14171E] flex flex-col min-h-0 lg:h-full overflow-hidden"
    >
      {/* Top: Transcript & Keyword Search */}
      <div className="p-3.5 border-b border-[#242934] shrink-0">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="font-display text-xs font-semibold text-[#E2E8F0]">
            语音定位与关键词搜索
          </h2>
          <button
            type="button"
            disabled={!hasAudio || isTranscribing}
            onClick={() => onRunTranscribe(query)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#1E232E] border border-[#2F3646] text-xs font-medium text-sky-300 hover:bg-[#252C3A] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isTranscribing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {isTranscribing
              ? transcribeProgress && transcribeProgress.total > 1
                ? `识别中 ${transcribeProgress.completed}/${transcribeProgress.total}`
                : '识别中…'
              : 'AI 语音识别'}
          </button>
        </div>

        <div className="relative">
          <Search
            className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索敏感词或关键词"
            aria-label="搜索语音关键词"
            className="w-full pl-8 pr-3 py-2 rounded-lg bg-[#0F1115] border border-[#272D39] text-xs text-[#E2E8F0] placeholder-[#64748B] focus:outline-none focus:border-sky-500"
          />
        </div>

        {transcribeError && (
          <p role="alert" className="mt-2.5 text-xs text-amber-300 leading-relaxed">
            {transcribeError}
          </p>
        )}

        {query.trim() && matches.length > 0 && (
          <div className="mt-2.5 flex items-center justify-between gap-2 pt-2 border-t border-[#1F242E]">
            <span className="text-xs text-[#94A3B8]">
              命中 <strong className="text-[#F8FAFC] font-mono tabular-nums">{matches.length}</strong> 处
            </span>
            <button
              type="button"
              onClick={() => onAddAllMatches(matches, 'muffle', query.trim())}
              className="px-2.5 py-1 rounded-md bg-amber-500/15 border border-amber-500/40 text-xs font-medium text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap cursor-pointer"
            >
              一键模糊全部命中
            </button>
          </div>
        )}
      </div>

      {/* Middle: Transcript segments */}
      <div
        className={`overflow-y-auto p-3 border-b border-[#242934] space-y-1.5 ${
          transcript.length === 0
            ? 'shrink-0 max-h-[120px]'
            : 'flex-1 min-h-[84px] lg:min-h-0 max-h-[240px] lg:max-h-none pb-4'
        }`}
      >
        {transcript.length === 0 ? (
          <div className="py-6 px-2 text-center text-xs text-[#6E7A8E] leading-relaxed">
            暂无语音文本记录。可直接点击上方“AI 语音识别”，或在下方波形图上拖动框选需要模糊的语音时段。
          </div>
        ) : matches.length === 0 ? (
          <div className="py-6 px-2 text-center text-xs text-[#6E7A8E]">
            未找到包含“{query}”的语音片段
          </div>
        ) : (
          matches.map((seg) => (
            <div
              key={seg.id}
              className="rounded-lg border border-[#222732] bg-[#181C24] p-2.5 hover:border-[#343C4D] transition-colors"
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <button
                  type="button"
                  onClick={() => onSeekTo(seg.start)}
                  className="font-mono tabular-nums text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  {formatTimecode(seg.start)} - {formatTimecode(seg.end)}
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAddRegionFromSegment(seg, 'muffle')}
                    className="px-2 py-0.5 rounded bg-amber-500/15 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    模糊
                  </button>
                  <button
                    type="button"
                    onClick={() => onAddRegionFromSegment(seg, 'cut')}
                    className="px-2 py-0.5 rounded bg-rose-500/15 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    剪除
                  </button>
                </div>
              </div>
              <p className="text-xs text-[#CBD5E1] leading-relaxed break-words">
                {seg.text}
              </p>
            </div>
          ))
        )}
      </div>

      {/* Bottom: Marked Regions Queue */}
      <div className="px-4 py-2.5 border-b border-[#242934] flex items-center justify-between shrink-0">
        <h2 className="font-display text-xs font-semibold text-[#E2E8F0]">
          已标记处理区间
        </h2>
        <span className="font-mono tabular-nums text-xs text-[#94A3B8]">
          {regions.length} 项
        </span>
      </div>

      <div
        data-testid="marked-regions-list"
        className="flex-1 min-h-[120px] lg:min-h-0 max-h-[260px] lg:max-h-none overflow-y-auto px-3 pt-2.5 pb-4 space-y-1.5"
      >
        {regions.length === 0 ? (
          <div className="py-5 px-2 text-center text-xs text-[#6E7A8E] leading-relaxed">
            尚未标记任何模糊或剪除片段。可在下方波形轨拖拽选区添加。
          </div>
        ) : (
          regions.map((region) => {
            const isSelected = region.id === selectedRegionId;
            const isCut = region.mode === 'cut';
            return (
              <div
                key={region.id}
                className={`rounded-lg border p-2.5 flex items-center justify-between gap-2 transition-colors ${
                  isSelected
                    ? 'border-sky-500 bg-sky-500/10'
                    : 'border-[#232834] bg-[#181C24] hover:border-[#333A4B]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onSelectRegion(region.id);
                    onSeekTo(region.start);
                  }}
                  className="flex-1 text-left min-w-0 cursor-pointer"
                >
                  <div className="flex items-center gap-2 text-xs font-medium text-[#F1F5F9] truncate">
                    <span className="truncate">{region.label || '未命名片段'}</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-[#94A3B8]">
                    <span
                      className={
                        isCut
                          ? 'text-rose-400'
                          : region.mode === 'bypass'
                            ? 'text-slate-400'
                            : 'text-amber-300'
                      }
                    >
                      {MODE_LABELS[region.mode]}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatTimecode(region.start)} - {formatTimecode(region.end)}
                    </span>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`删除区间 ${region.label || formatTimecode(region.start)}`}
                  onClick={() => onDeleteRegion(region.id)}
                  className="p-1.5 rounded-md text-[#8894A8] hover:text-rose-400 hover:bg-rose-500/10 transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
