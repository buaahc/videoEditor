import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Edit3,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { formatTimecode } from '../lib/timelineMath.ts';
import {
  formatVideoIntroForCopy,
  normalizeIntroTopics,
  splitIntroBodyParagraphs,
  type VideoIntroCopyMode,
} from '../lib/videoIntro.ts';
import type { SegmentVideoIntro, SplitSegmentInput } from '../lib/types.ts';

interface VideoIntroModalProps {
  isOpen: boolean;
  exportSegments: SplitSegmentInput[];
  activeSegmentId: string | null;
  generatingSegmentId: string | null;
  errorMessage: string | null;
  onSelectSegment: (segmentId: string) => void;
  onGenerateIntro: (segmentId: string) => void;
  onUpdateIntro: (segmentId: string, nextIntro: SegmentVideoIntro) => void;
  onClose: () => void;
}

async function copyTextSafely(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function VideoIntroModal({
  isOpen,
  exportSegments,
  activeSegmentId,
  generatingSegmentId,
  errorMessage,
  onSelectSegment,
  onGenerateIntro,
  onUpdateIntro,
  onClose,
}: VideoIntroModalProps) {
  const [copiedScope, setCopiedScope] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftHook, setDraftHook] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftTakeaway, setDraftTakeaway] = useState('');
  const [draftTopicsText, setDraftTopicsText] = useState('');

  const activeSegment =
    exportSegments.find((s) => s.id === activeSegmentId) ?? exportSegments[0] ?? null;
  const intro = activeSegment?.videoIntro;
  const isGeneratingCurrent = Boolean(
    activeSegment && generatingSegmentId === activeSegment.id,
  );
  const isAnyGenerating = Boolean(generatingSegmentId);

  useEffect(() => {
    setIsEditing(false);
    setCopiedScope(null);
  }, [activeSegment?.id, isOpen]);

  useEffect(() => {
    if (!intro) return;
    setDraftTitle(intro.title);
    setDraftHook(intro.hook);
    setDraftBody(intro.body);
    setDraftTakeaway(intro.takeaway);
    setDraftTopicsText(intro.topics.join('，'));
  }, [intro]);

  if (!isOpen || !activeSegment) return null;

  const segDuration = Math.max(0, activeSegment.end - activeSegment.start);
  const paragraphs = intro ? splitIntroBodyParagraphs(intro.body) : [];

  const handleCopy = async (scope: 'title' | VideoIntroCopyMode) => {
    if (!intro) return;
    const text =
      scope === 'title' ? intro.title.trim() : formatVideoIntroForCopy(intro, scope);
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopiedScope(scope);
      window.setTimeout(() => {
        setCopiedScope((prev) => (prev === scope ? null : prev));
      }, 2000);
    }
  };

  const handleSaveEdit = () => {
    if (!activeSegment || !intro) return;
    const parsedTopics = normalizeIntroTopics(
      draftTopicsText
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
    );
    onUpdateIntro(activeSegment.id, {
      title: draftTitle.trim() || intro.title,
      hook: draftHook.trim() || intro.hook,
      body: draftBody.trim() || intro.body,
      takeaway: draftTakeaway.trim(),
      topics: parsedTopics,
      generatedAt: intro.generatedAt,
    });
    setIsEditing(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-intro-modal-title"
      data-testid="video-intro-modal"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[720px] rounded-xl border border-[#262C38] bg-[#12151C] text-[#E6E9EF] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <header className="px-6 py-4 border-b border-[#202633] flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 flex-1">
            <h2
              id="video-intro-modal-title"
              className="text-base font-semibold text-[#F8FAFC] tracking-tight"
            >
              视频语音介绍文案
            </h2>
            <p className="mt-0.5 font-mono tabular-nums text-[11px] text-[#7D899D] whitespace-nowrap">
              {activeSegment.title} · {formatTimecode(activeSegment.start)} –{' '}
              {formatTimecode(activeSegment.end)}（{formatTimecode(segDuration)}）
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {intro && !isEditing && (
              <button
                type="button"
                onClick={() => setIsEditing(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2A3140] bg-[#171B24] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E2430] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                微调文案
              </button>
            )}

            <button
              type="button"
              data-testid="modal-regenerate-intro-btn"
              disabled={isAnyGenerating || segDuration < 0.2}
              onClick={() => onGenerateIntro(activeSegment.id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2A3140] bg-[#171B24] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E2430] hover:text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              {isGeneratingCurrent ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" aria-hidden="true" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isGeneratingCurrent ? '正在提炼语音…' : intro ? '重新生成' : '一键生成'}
            </button>

            {intro && !isEditing && (
              <button
                type="button"
                data-testid="modal-copy-full-intro-btn"
                onClick={() => void handleCopy('full')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedScope === 'full' ? (
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {copiedScope === 'full' ? '已复制全文' : '一键复制全文'}
              </button>
            )}

            <button
              type="button"
              aria-label="关闭视频介绍弹窗"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#7D899D] hover:text-white hover:bg-[#1E2430] transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Segment Switcher Strip */}
        {exportSegments.length > 1 && (
          <nav
            aria-label="切换视频分段介绍"
            className="px-6 py-2 border-b border-[#1D222D] bg-[#0E1117] flex items-center gap-2 overflow-x-auto shrink-0"
          >
            {exportSegments.map((seg) => {
              const selected = seg.id === activeSegment.id;
              const hasIntro = Boolean(seg.videoIntro);
              const busy = generatingSegmentId === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => onSelectSegment(seg.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? 'bg-[#1D2432] text-white border border-sky-500/50'
                      : 'text-[#8894A8] hover:text-[#E2E8F0] border border-transparent hover:bg-[#161A22]'
                  }`}
                >
                  <span>{seg.title}</span>
                  {busy ? (
                    <Loader2 className="w-3 h-3 animate-spin text-sky-400" aria-hidden="true" />
                  ) : hasIntro ? (
                    <span className="text-[10px] text-emerald-400 font-normal">已生成</span>
                  ) : (
                    <span className="text-[10px] text-[#64748B] font-normal">未生成</span>
                  )}
                </button>
              );
            })}
          </nav>
        )}

        {/* Content Body */}
        <div className="px-7 py-6 overflow-y-auto space-y-6">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-200 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {isGeneratingCurrent && !intro ? (
            <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="w-6 h-6 animate-spin text-sky-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#F1F5F9]">
                  正在聆听「{activeSegment.title}」的语音内容并提炼介绍…
                </p>
                <p className="text-xs text-[#7D899D]">
                  将自动保留开场张力、事实脉络与理性思辨，去除剪除与静音时段。
                </p>
              </div>
            </div>
          ) : !intro ? (
            <div className="py-10 flex flex-col items-center justify-center text-center space-y-4">
              <div className="space-y-1.5 max-w-md">
                <p className="text-sm font-medium text-[#F1F5F9]">
                  「{activeSegment.title}」尚未生成视频介绍
                </p>
                <p className="text-xs text-[#8894A8] leading-relaxed">
                  点击下方按钮，AI 将直接根据本段视频语音提炼一份动人且理性、开篇即可抓住注意力的成片介绍文案。
                </p>
              </div>
              <button
                type="button"
                disabled={isAnyGenerating || segDuration < 0.2}
                onClick={() => onGenerateIntro(activeSegment.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap disabled:opacity-45 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                根据语音一键生成介绍
              </button>
            </div>
          ) : isEditing ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  视频标题
                </label>
                <input
                  type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#2A3140] bg-[#0B0E14] text-sm font-medium text-[#F8FAFC] focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  黄金开场（第一眼抓手）
                </label>
                <textarea
                  rows={2}
                  value={draftHook}
                  onChange={(e) => setDraftHook(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#2A3140] bg-[#0B0E14] text-sm text-[#E2E8F0] leading-relaxed focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  理性叙事正文（空行分段）
                </label>
                <textarea
                  rows={6}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#2A3140] bg-[#0B0E14] text-sm text-[#CBD5E1] leading-relaxed focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  点睛收尾
                </label>
                <input
                  type="text"
                  value={draftTakeaway}
                  onChange={(e) => setDraftTakeaway(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#2A3140] bg-[#0B0E14] text-sm text-[#E2E8F0] focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-[#94A3B8]">
                  话题关键词（逗号或空格分隔）
                </label>
                <input
                  type="text"
                  value={draftTopicsText}
                  onChange={(e) => setDraftTopicsText(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[#2A3140] bg-[#0B0E14] text-xs text-[#CBD5E1] focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="px-3 py-1.5 rounded-lg border border-[#2A3140] text-xs text-[#94A3B8] hover:text-white cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  className="px-3.5 py-1.5 rounded-lg bg-sky-500 text-xs font-semibold text-slate-950 hover:bg-sky-400 cursor-pointer"
                >
                  保存修改
                </button>
              </div>
            </div>
          ) : (
            <article className="space-y-6">
              {/* 1. Title Section */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium tracking-wide text-[#7D899D]">
                    推荐标题
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('title')}
                    className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-sky-300 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedScope === 'title' ? (
                      <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    {copiedScope === 'title' ? '已复制标题' : '复制标题'}
                  </button>
                </div>
                <h3
                  data-testid="intro-modal-headline"
                  className="text-xl font-semibold text-[#F8FAFC] leading-[1.35] tracking-tight [text-wrap:balance]"
                >
                  {intro.title}
                </h3>
              </section>

              {/* 2. Opening Hook Block */}
              <section className="rounded-lg bg-[#161B24] border border-[#262E3D] px-5 py-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium tracking-wide text-sky-300/90">
                    黄金开场 · 第一眼抓手
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('title_hook')}
                    className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-sky-300 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedScope === 'title_hook' ? (
                      <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    {copiedScope === 'title_hook' ? '已复制标题与开场' : '复制标题 + 开场'}
                  </button>
                </div>
                <p
                  data-testid="intro-modal-hook"
                  className="text-[15px] font-medium text-[#E2E8F0] leading-[1.72]"
                >
                  {intro.hook}
                </p>
              </section>

              {/* 3. Moving & Rational Body Copy */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium tracking-wide text-[#7D899D]">
                    理性叙事与共情正文
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('body_only')}
                    className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-sky-300 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedScope === 'body_only' ? (
                      <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3" aria-hidden="true" />
                    )}
                    {copiedScope === 'body_only' ? '已复制简介正文' : '复制简介区文案'}
                  </button>
                </div>
                <div data-testid="intro-modal-body" className="space-y-3.5">
                  {paragraphs.map((para, i) => (
                    <p
                      key={i}
                      className="text-[14.5px] text-[#CBD5E1] leading-[1.85] tracking-[0.01em]"
                    >
                      {para}
                    </p>
                  ))}
                </div>
              </section>

              {/* 4. Takeaway & Clean Unboxed Topics */}
              {(intro.takeaway || intro.topics.length > 0) && (
                <section className="pt-5 border-t border-[#1E2430] space-y-3.5">
                  {intro.takeaway && (
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-medium tracking-wide text-[#7D899D]">
                        理性收尾 · 点睛一句
                      </span>
                      <p
                        data-testid="intro-modal-takeaway"
                        className="text-[14px] font-medium text-[#E2E8F0] leading-[1.75]"
                      >
                        {intro.takeaway}
                      </p>
                    </div>
                  )}

                  {intro.topics.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <p
                        data-testid="intro-modal-topics"
                        className="text-xs text-[#8894A8] leading-relaxed"
                      >
                        话题标签：{' '}
                        <span className="text-[#CBD5E1]">
                          {intro.topics.map((t) => `#${t}`).join('  ·  ')}
                        </span>
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleCopy('topics_only')}
                        className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-sky-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {copiedScope === 'topics_only' ? (
                          <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3 h-3" aria-hidden="true" />
                        )}
                        {copiedScope === 'topics_only' ? '已复制话题' : '复制话题'}
                      </button>
                    </div>
                  )}
                </section>
              )}
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
