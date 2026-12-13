import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  FileText,
  Film,
  ImagePlus,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  findGeneratedDocumentaryForRange,
  type GeneratedDocumentaryEntry,
} from '../lib/documentaryCache.ts';
import { formatTimecode, timeToFrame } from '../lib/timelineMath.ts';
import { DOCUMENTARY_VOICE_OPTIONS } from '../lib/voiceover.ts';
import { formatVideoIntroForCopy } from '../lib/videoIntro.ts';
import type {
  AspectFitMode,
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentaryVoiceMode,
  ExportAspectRatio,
  SplitSegmentInput,
  TranscriptSegment,
  VideoProbeInfo,
} from '../lib/types.ts';

export const DOCUMENTARY_COLOR_OPTIONS: Array<{
  value: DocumentaryColorMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'bw',
    label: '黑白纪实',
    desc: '经典黑白胶片档案纪录片风格',
  },
  {
    value: 'color',
    label: '写实彩色',
    desc: '克制自然的写实纪录片彩色风格',
  },
];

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
  onGenerateDocumentarySegment?: (segmentId: string) => void;
  onRegenerateDocumentarySegment?: (segmentId: string) => void;
  documentaryColorMode?: DocumentaryColorMode;
  onChangeDocumentaryColorMode?: (mode: DocumentaryColorMode) => void;
  documentaryDensity?: DocumentaryDensity;
  documentaryImageProvider?: DocumentaryImageProvider;
  documentaryVoiceMode?: DocumentaryVoiceMode;
  onChangeDocumentaryVoiceMode?: (voice: DocumentaryVoiceMode) => void;
  regions?: AudioRegion[];
  transcriptSegments?: TranscriptSegment[];
  generatedDocumentaries?: Record<string, GeneratedDocumentaryEntry>;
  isGeneratingAiVideo?: boolean;
  introBusySegmentId?: string | null;
  introError?: string | null;
  onGenerateSegmentIntro?: (segmentId: string) => void;
  onOpenSegmentIntro?: (segmentId: string) => void;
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
  onGenerateDocumentarySegment,
  onRegenerateDocumentarySegment,
  documentaryColorMode = 'bw',
  onChangeDocumentaryColorMode,
  documentaryDensity = 'detailed',
  documentaryImageProvider = 'gemini',
  documentaryVoiceMode = 'original',
  onChangeDocumentaryVoiceMode,
  regions = [],
  transcriptSegments = [],
  generatedDocumentaries = {},
  isGeneratingAiVideo = false,
  introBusySegmentId = null,
  introError = null,
  onGenerateSegmentIntro,
  onOpenSegmentIntro,
  onUploadCoverFile,
  onCaptureCoverFrame,
}: ExportSegmentsPanelProps) {
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const coverTargetIdRef = useRef<string | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const voiceAudioCtxRef = useRef<AudioContext | null>(null);
  const voiceSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const [voicePreviewState, setVoicePreviewState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [voicePreviewTarget, setVoicePreviewTarget] = useState<'sample' | 'clip' | null>(null);
  const [voicePreviewNote, setVoicePreviewNote] = useState<string | null>(null);
  const [voicePreviewError, setVoicePreviewError] = useState<string | null>(null);
  const [copiedIntroSegId, setCopiedIntroSegId] = useState<string | null>(null);
  const [collapsedSegmentIds, setCollapsedSegmentIds] = useState<Record<string, boolean>>({});
  const [previewCoverSegId, setPreviewCoverSegId] = useState<string | null>(null);
  const [previewDimensions, setPreviewDimensions] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const previewCoverSegment = previewCoverSegId
    ? exportSegments.find((s) => s.id === previewCoverSegId) ?? null
    : null;
  const previewCoverSrc =
    previewCoverSegment?.coverPreviewUrl || previewCoverSegment?.coverDataUrl || null;

  useEffect(() => {
    setPreviewDimensions(null);
  }, [previewCoverSegId, previewCoverSrc]);

  useEffect(() => {
    if (!previewCoverSegment || !previewCoverSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewCoverSegId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewCoverSegment, previewCoverSrc]);

  const toggleSegmentCollapsed = (segmentId: string) => {
    setCollapsedSegmentIds((prev) => ({
      ...prev,
      [segmentId]: !prev[segmentId],
    }));
  };

  const allSegmentsCollapsed =
    exportSegments.length > 0 && exportSegments.every((seg) => Boolean(collapsedSegmentIds[seg.id]));

  const handleToggleAllSegmentsCollapsed = () => {
    const nextCollapsed = !allSegmentsCollapsed;
    const nextMap: Record<string, boolean> = {};
    for (const seg of exportSegments) {
      nextMap[seg.id] = nextCollapsed;
    }
    setCollapsedSegmentIds(nextMap);
  };

  const handleCopySegmentIntro = async (seg: SplitSegmentInput) => {
    if (!seg.videoIntro) return;
    const text = formatVideoIntroForCopy(seg.videoIntro, 'full');
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedIntroSegId(seg.id);
      window.setTimeout(() => {
        setCopiedIntroSegId((prev) => (prev === seg.id ? null : prev));
      }, 2000);
    } catch {
      // Ignore clipboard failure and allow opening modal to copy manually
      onOpenSegmentIntro?.(seg.id);
    }
  };

  const stopVoicePreview = () => {
    if (voiceSourceRef.current) {
      try {
        voiceSourceRef.current.onended = null;
        voiceSourceRef.current.stop();
        voiceSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      voiceSourceRef.current = null;
    }
    if (voiceAudioRef.current) {
      voiceAudioRef.current.pause();
      voiceAudioRef.current.src = '';
      voiceAudioRef.current = null;
    }
    setVoicePreviewState('idle');
    setVoicePreviewTarget(null);
    setVoicePreviewNote(null);
  };

  const unlockVoiceAudioContext = () => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!voiceAudioCtxRef.current || voiceAudioCtxRef.current.state === 'closed') {
      voiceAudioCtxRef.current = new AudioCtx();
    }
    if (voiceAudioCtxRef.current.state === 'suspended') {
      voiceAudioCtxRef.current.resume().catch(() => {});
    }
  };

  useEffect(() => {
    stopVoicePreview();
    setVoicePreviewError(null);
  }, [documentaryVoiceMode]);

  useEffect(() => {
    return () => {
      if (voiceSourceRef.current) {
        try {
          voiceSourceRef.current.onended = null;
          voiceSourceRef.current.stop();
          voiceSourceRef.current.disconnect();
        } catch {
          // ignore
        }
        voiceSourceRef.current = null;
      }
      if (voiceAudioRef.current) {
        voiceAudioRef.current.pause();
        voiceAudioRef.current = null;
      }
      if (voiceAudioCtxRef.current && voiceAudioCtxRef.current.state !== 'closed') {
        voiceAudioCtxRef.current.close().catch(() => {});
        voiceAudioCtxRef.current = null;
      }
    };
  }, []);

  const playVoicePreviewBlob = async (blob: Blob, note?: string | null) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    voiceAudioRef.current = audio;
    audio.onended = () => {
      URL.revokeObjectURL(url);
      voiceAudioRef.current = null;
      setVoicePreviewState('idle');
      setVoicePreviewTarget(null);
      setVoicePreviewNote(null);
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      voiceAudioRef.current = null;
      setVoicePreviewState('idle');
      setVoicePreviewTarget(null);
      setVoicePreviewNote(null);
      setVoicePreviewError('浏览器音频播放受阻，请重试');
    };
    try {
      await audio.play();
      setVoicePreviewState('playing');
      setVoicePreviewNote(note ?? null);
    } catch (playErr) {
      URL.revokeObjectURL(url);
      voiceAudioRef.current = null;
      const ctx = voiceAudioCtxRef.current;
      if (ctx && ctx.state !== 'closed') {
        try {
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          const arrayBuffer = await blob.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arrayBuffer);
          const source = ctx.createBufferSource();
          source.buffer = decoded;
          source.connect(ctx.destination);
          voiceSourceRef.current = source;
          source.onended = () => {
            voiceSourceRef.current = null;
            setVoicePreviewState('idle');
            setVoicePreviewTarget(null);
            setVoicePreviewNote(null);
          };
          source.start();
          setVoicePreviewState('playing');
          setVoicePreviewNote(note ?? null);
          return;
        } catch {
          // fall through to throwing playErr
        }
      }
      throw playErr;
    }
  };

  const handleToggleVoicePreview = async (mode: DocumentaryVoiceMode) => {
    const wasSameTarget = voicePreviewTarget === 'sample' && voicePreviewState !== 'idle';
    stopVoicePreview();
    if (wasSameTarget) return;

    unlockVoiceAudioContext();
    setVoicePreviewError(null);
    setVoicePreviewTarget('sample');
    setVoicePreviewState('loading');
    try {
      const res = await fetch(`/api/media/documentary-voice-preview/${encodeURIComponent(mode)}`);
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || '音色试听失败');
      }
      const blob = await res.blob();
      await playVoicePreviewBlob(blob, '正在播放内置音色样音');
    } catch (err) {
      stopVoicePreview();
      setVoicePreviewError(err instanceof Error ? err.message : '音色试听失败');
    }
  };

  const handleToggleClipVoicePreview = async (mode: DocumentaryVoiceMode) => {
    const wasSameTarget = voicePreviewTarget === 'clip' && voicePreviewState !== 'idle';
    stopVoicePreview();
    if (wasSameTarget) return;

    unlockVoiceAudioContext();
    const targetSeg =
      exportSegments.find((s) => s.id === selectedSegmentId) ?? exportSegments[0] ?? null;
    const clipStart = targetSeg ? targetSeg.start : Math.max(0, currentTime);
    const clipEnd = targetSeg
      ? targetSeg.end
      : Math.min(probe.duration, Math.max(0, currentTime) + 20);

    setVoicePreviewError(null);
    setVoicePreviewTarget('clip');
    setVoicePreviewState('loading');
    setVoicePreviewNote(
      `正在提取「${targetSeg?.title || '当前片段'}」前 20 秒并合成 AI 配音…`,
    );

    try {
      const res = await fetch('/api/media/preview-ai-voiceover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileId: probe.fileId,
          voiceMode: mode,
          clipStart,
          clipEnd,
          regions,
          transcriptSegments,
        }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || '本段 AI 配音试听失败');
      }
      const previewStart = Number(res.headers.get('x-preview-start') ?? clipStart);
      const previewEnd = Number(res.headers.get('x-preview-end') ?? clipEnd);
      const clamped = res.headers.get('x-preview-clamped') === '1';
      const blob = await res.blob();
      const rangeStr = `${formatTimecode(previewStart)} - ${formatTimecode(previewEnd)}`;
      await playVoicePreviewBlob(
        blob,
        clamped ? `正在试听本段前段（${rangeStr}）AI 配音效果` : `正在试听本段（${rangeStr}）AI 配音效果`,
      );
    } catch (err) {
      stopVoicePreview();
      setVoicePreviewError(err instanceof Error ? err.message : '本段 AI 配音试听失败');
    }
  };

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

      {/* Section Header + Collapse All + Add Export Video CTA */}
      <div className="px-4 py-2.5 border-b border-[#212631] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-display text-xs font-semibold text-[#E2E8F0] whitespace-nowrap">
            导出视频分段
          </h2>
          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#1E2430] text-sky-300">
            {exportSegments.length} 个
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {exportSegments.length > 1 && (
            <button
              type="button"
              data-testid="toggle-collapse-all-segments"
              onClick={handleToggleAllSegmentsCollapsed}
              className="px-2 py-1 rounded-md border border-[#272D39] bg-[#161A22] text-[10px] font-medium text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#343C4D] transition-colors whitespace-nowrap cursor-pointer"
            >
              {allSegmentsCollapsed ? '全部展开' : '全部折叠'}
            </button>
          )}
          <button
            type="button"
            onClick={onAddSegment}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-500/15 border border-sky-500/45 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            添加导出视频
          </button>
        </div>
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

        {/* Documentary Visual Tone Selector */}
        {onChangeDocumentaryColorMode && (
          <div
            data-testid="documentary-color-selector"
            className="rounded-lg border border-[#242936] bg-[#0F1115] p-2.5 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[#94A3B8]">AI 纪录片画风</span>
              <span className="text-[10px] text-[#64748B]">按所选风格生成</span>
            </div>

            <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="AI 纪录片画风色调">
              {DOCUMENTARY_COLOR_OPTIONS.map((opt) => {
                const active = documentaryColorMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onChangeDocumentaryColorMode(opt.value)}
                    className={`px-1.5 py-1 rounded border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                        : 'border-[#232935] bg-[#161A22] text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <p className="text-[10px] text-[#6E7B91] leading-snug">
              {DOCUMENTARY_COLOR_OPTIONS.find((o) => o.value === documentaryColorMode)?.desc}
            </p>


            {onChangeDocumentaryVoiceMode && (() => {
              const activeVoice =
                DOCUMENTARY_VOICE_OPTIONS.find((v) => v.id === documentaryVoiceMode) ??
                DOCUMENTARY_VOICE_OPTIONS[0];
              const originalVoice = DOCUMENTARY_VOICE_OPTIONS[0];
              const aiVoices = DOCUMENTARY_VOICE_OPTIONS.filter((v) => v.isAi);
              return (
                <div
                  className="pt-1.5 border-t border-[#1D222D] space-y-1.5"
                  data-testid="documentary-voice-selector"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11px] font-medium text-[#94A3B8]">旁白声音</span>
                    {activeVoice.isAi ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="voice-preview-btn"
                          title="快速试听 1 句该 AI 音色样音"
                          onClick={() => void handleToggleVoicePreview(activeVoice.id)}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                            voicePreviewTarget === 'sample' && voicePreviewState !== 'idle'
                              ? 'border-sky-400 bg-sky-500/25 text-sky-100'
                              : 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                          }`}
                        >
                          {voicePreviewTarget === 'sample' && voicePreviewState === 'loading' ? (
                            <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                          ) : voicePreviewTarget === 'sample' && voicePreviewState === 'playing' ? (
                            <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                          ) : (
                            <Volume2 className="w-2.5 h-2.5" aria-hidden="true" />
                          )}
                          {voicePreviewTarget === 'sample' && voicePreviewState === 'loading'
                            ? '加载中'
                            : voicePreviewTarget === 'sample' && voicePreviewState === 'playing'
                              ? '停止'
                              : '试听音色'}
                        </button>
                        <button
                          type="button"
                          data-testid="voice-clip-preview-btn"
                          title="用当前所选 AI 音色试听你本段音频前 20 秒的实际配音效果"
                          onClick={() => void handleToggleClipVoicePreview(activeVoice.id)}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                            voicePreviewTarget === 'clip' && voicePreviewState !== 'idle'
                              ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100'
                              : 'border-emerald-500/45 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/22'
                          }`}
                        >
                          {voicePreviewTarget === 'clip' && voicePreviewState === 'loading' ? (
                            <Loader2 className="w-2.5 h-2.5 animate-spin" aria-hidden="true" />
                          ) : voicePreviewTarget === 'clip' && voicePreviewState === 'playing' ? (
                            <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                          ) : (
                            <Play className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                          )}
                          {voicePreviewTarget === 'clip' && voicePreviewState === 'loading'
                            ? '合成中'
                            : voicePreviewTarget === 'clip' && voicePreviewState === 'playing'
                              ? '停止'
                              : '试听本段'}
                        </button>
                      </div>
                    ) : (
                      <span className="text-[10px] text-[#64748B]">无损原轨</span>
                    )}
                  </div>

                  <div className="space-y-1" role="radiogroup" aria-label="AI 纪录片旁白声音">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={documentaryVoiceMode === originalVoice.id}
                      onClick={() => onChangeDocumentaryVoiceMode(originalVoice.id)}
                      className={`w-full flex items-center justify-between gap-1.5 px-2 py-1 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                        documentaryVoiceMode === originalVoice.id
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                          : 'border-[#232935] bg-[#161A22] text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      <span>{originalVoice.label}</span>
                      <span className="text-[9px] text-[#7D899D]">{originalVoice.badge}</span>
                    </button>

                    <div className="grid grid-cols-2 gap-1">
                      {aiVoices.map((voice) => {
                        const active = documentaryVoiceMode === voice.id;
                        return (
                          <button
                            key={voice.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => onChangeDocumentaryVoiceMode(voice.id)}
                            className={`flex items-center justify-between gap-1 px-1.5 py-1 rounded border text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                              active
                                ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                                : 'border-[#232935] bg-[#161A22] text-[#94A3B8] hover:text-[#E2E8F0]'
                            }`}
                          >
                            <span className="truncate">{voice.shortLabel}</span>
                            <span className="text-[9px] shrink-0 text-[#6B778C]">
                              {voice.badge}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <p className="text-[10px] text-[#6E7B91] leading-snug">
                    {activeVoice.isAi
                      ? `${activeVoice.desc}；直接点右上角「导出保存视频」即可用静态封面/原画面导出 AI 配音视频（不生图）。`
                      : activeVoice.desc}
                  </p>

                  {voicePreviewNote && (
                    <p
                      data-testid="voice-preview-note"
                      className="text-[10px] text-sky-200/90 bg-sky-500/10 border border-sky-500/30 rounded px-2 py-1 leading-snug"
                    >
                      {voicePreviewNote}
                    </p>
                  )}

                  {voicePreviewError && (
                    <p className="text-[10px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2 py-1 leading-snug">
                      {voicePreviewError}
                    </p>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Segment Cards: 视频0, 视频1, ... */}
        <div className="space-y-2 max-h-[420px] overflow-y-auto pr-0.5 pb-2">
          {exportSegments.map((seg, idx) => {
            const segDuration = Math.max(0, seg.end - seg.start);
            const isBusy = coverBusyId === seg.id;
            const isGeneratingIntro = introBusySegmentId === seg.id;
            const isAnyIntroBusy = Boolean(introBusySegmentId);
            const hasIntro = Boolean(seg.videoIntro);
            const startFrame = timeToFrame(seg.start, safeFps);
            const endFrame = timeToFrame(seg.end, safeFps);

            const isSelected = selectedSegmentId === seg.id;
            const isCollapsed = Boolean(collapsedSegmentIds[seg.id]);
            const generatedDoc = findGeneratedDocumentaryForRange(generatedDocumentaries, {
              clipStart: seg.start,
              clipEnd: seg.end,
              mediaDuration: probe.duration,
              aspectRatio,
              colorMode: documentaryColorMode,
              density: documentaryDensity,
              imageProvider: documentaryImageProvider,
              voiceMode: documentaryVoiceMode,
              coverId: seg.coverId,
              regions,
            });

            return (
              <div
                key={seg.id}
                data-testid={`export-segment-card-${idx}`}
                data-doc-status={generatedDoc ? 'generated' : 'idle'}
                data-collapsed={isCollapsed ? 'true' : 'false'}
                onClick={() => onSelectSegment?.(seg.id)}
                className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
                  isSelected
                    ? 'border-sky-500/65 bg-[#121722]'
                    : 'border-[#262C38] bg-[#0F1115] hover:border-[#323A4A]'
                }`}
              >
                {/* Row 1: Collapse Toggle + Title + Duration + Apply Range + Preview + Delete */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0">
                    <button
                      type="button"
                      data-testid={`export-seg-${idx}-collapse-btn`}
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? `展开 ${seg.title} 属性` : `折叠 ${seg.title} 属性`}
                      title={isCollapsed ? '展开该导出视频属性' : '折叠该导出视频属性'}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSegmentCollapsed(seg.id);
                      }}
                      className="p-0.5 rounded text-[#8894A8] hover:text-[#F1F5F9] hover:bg-[#1E2430] transition-colors cursor-pointer shrink-0"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <input
                      type="text"
                      aria-label={`导出视频 ${idx} 名称`}
                      value={seg.title}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateSegment(seg.id, { title: e.target.value })}
                      className="px-1.5 py-0.5 rounded bg-[#161A22] border border-[#272D39] text-xs font-medium text-[#F1F5F9] w-14 focus:outline-none focus:border-sky-400"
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
                        className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-[10px] font-medium text-sky-300 hover:bg-sky-500/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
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
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#181D26] border border-[#2A3140] text-[10px] text-sky-300 hover:bg-[#222936] cursor-pointer whitespace-nowrap shrink-0"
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
                        className="p-1 rounded text-[#8894A8] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {isCollapsed ? (
                  <button
                    type="button"
                    data-testid={`export-seg-${idx}-collapsed-summary`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSegmentCollapsed(seg.id);
                    }}
                    className="w-full flex items-center justify-between gap-2 text-left pt-1 border-t border-[#1D222D] text-[10px] text-[#7D899D] hover:text-[#CBD5E1] transition-colors cursor-pointer"
                  >
                    <span className="font-mono tabular-nums truncate">
                      {formatTimecode(seg.start)} - {formatTimecode(seg.end)} · {startFrame}-{endFrame}帧
                    </span>
                    <span className="shrink-0 text-[10px] text-[#64748B]">
                      {[
                        generatedDoc ? '已生成' : null,
                        hasIntro ? '含介绍' : null,
                        seg.coverPreviewUrl ? '有封面' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '点击展开'}
                    </span>
                  </button>
                ) : (
                  <>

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

                {/* Row 2.5: Clean 2-col AI Actions (AI 出纪录片 + 一键出介绍) */}
                {(onGenerateDocumentarySegment || onGenerateSegmentIntro) && (
                  <div className="grid grid-cols-2 gap-1.5">
                    {onGenerateDocumentarySegment && (
                      <button
                        type="button"
                        disabled={isGeneratingAiVideo || segDuration < 0.2}
                        aria-label={
                          generatedDoc
                            ? `${seg.title} 视频已生成，点击查看`
                            : `为 ${seg.title} 生成写实纪录片视频`
                        }
                        title={
                          generatedDoc
                            ? '该区段视频已经生成，点击直接预览与下载（不会重复生成）'
                            : 'AI 根据本段语音自动配画生成写实纪录片 MP4'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onGenerateDocumentarySegment(seg.id);
                        }}
                        className={`inline-flex items-center justify-center gap-1 py-1 px-2 rounded border text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          generatedDoc
                            ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100 hover:bg-emerald-500/35'
                            : 'border-emerald-500/40 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/22'
                        }`}
                      >
                        {generatedDoc ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-300 shrink-0" aria-hidden="true" />
                        ) : (
                          <Clapperboard className="w-3 h-3 shrink-0" aria-hidden="true" />
                        )}
                        {generatedDoc ? '已生成 · 查看' : 'AI 出纪录片'}
                      </button>
                    )}

                    {onGenerateSegmentIntro && (
                      <button
                        type="button"
                        data-testid={`export-seg-${idx}-intro-btn`}
                        disabled={isAnyIntroBusy || segDuration < 0.2}
                        aria-label={
                          hasIntro
                            ? `查看 ${seg.title} 的视频介绍排版`
                            : `根据语音为 ${seg.title} 一键生成视频介绍`
                        }
                        title={
                          hasIntro
                            ? '点击查看已生成的动人且理性视频介绍排版，支持一键复制与重新生成'
                            : '根据本段语音一键提炼动人且理性的视频介绍文案，开篇抓住注意力'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (hasIntro && onOpenSegmentIntro) {
                            onOpenSegmentIntro(seg.id);
                          } else {
                            onGenerateSegmentIntro(seg.id);
                          }
                        }}
                        className={`inline-flex items-center justify-center gap-1 py-1 px-2 rounded border text-[10px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          hasIntro
                            ? 'border-sky-400/55 bg-sky-500/18 text-sky-100 hover:bg-sky-500/28'
                            : 'border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                        }`}
                      >
                        {isGeneratingIntro ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                        ) : hasIntro ? (
                          <FileText className="w-3 h-3 text-sky-300 shrink-0" aria-hidden="true" />
                        ) : (
                          <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
                        )}
                        {isGeneratingIntro
                          ? '提炼语音中…'
                          : hasIntro
                            ? '查看视频介绍'
                            : '一键出介绍'}
                      </button>
                    )}
                  </div>
                )}

                {/* Prominent Documentary Generated Banner */}
                {generatedDoc && onGenerateDocumentarySegment && (
                  <div
                    data-testid={`export-seg-${idx}-generated-banner`}
                    onClick={(e) => e.stopPropagation()}
                    className="rounded-md border border-emerald-400/55 bg-emerald-500/15 px-2.5 py-1.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                        视频已经生成
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-emerald-300/90">
                        第 {generatedDoc.generationCount} 版 · {formatTimecode(generatedDoc.result.duration)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isGeneratingAiVideo}
                        onClick={() => onGenerateDocumentarySegment(seg.id)}
                        className="flex-1 py-0.5 px-2 rounded bg-emerald-500/25 border border-emerald-400/50 text-[10px] font-medium text-emerald-100 hover:bg-emerald-500/35 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        查看/下载
                      </button>
                      {onRegenerateDocumentarySegment && (
                        <button
                          type="button"
                          disabled={isGeneratingAiVideo}
                          aria-label={`重新生成 ${seg.title} 视频`}
                          onClick={() => onRegenerateDocumentarySegment(seg.id)}
                          className="flex-1 inline-flex items-center justify-center gap-1 py-0.5 px-2 rounded bg-[#18222C] border border-sky-400/45 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        >
                          <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                          重新生成视频
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Clean Typographic Video Intro Summary (No nested cards, no pill clutter) */}
                {seg.videoIntro && (
                  <div
                    data-testid={`export-seg-${idx}-intro-preview`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenSegmentIntro?.(seg.id);
                    }}
                    className="pt-2 border-t border-[#1E2430] space-y-1.5 cursor-pointer group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-[11px] font-semibold text-[#F1F5F9] leading-snug line-clamp-2 group-hover:text-sky-200 transition-colors">
                        {seg.videoIntro.title}
                      </h4>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          aria-label={`复制 ${seg.title} 视频介绍`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopySegmentIntro(seg);
                          }}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#181D26] border border-[#2A3140] text-[10px] text-[#CBD5E1] hover:text-white hover:border-[#3A4458] whitespace-nowrap cursor-pointer"
                        >
                          {copiedIntroSegId === seg.id ? (
                            <Check className="w-2.5 h-2.5 text-emerald-400" aria-hidden="true" />
                          ) : (
                            <Copy className="w-2.5 h-2.5" aria-hidden="true" />
                          )}
                          {copiedIntroSegId === seg.id ? '已复制' : '复制'}
                        </button>
                        {onGenerateSegmentIntro && (
                          <button
                            type="button"
                            disabled={isAnyIntroBusy}
                            aria-label={`重新生成 ${seg.title} 视频介绍`}
                            title="重新生成本段视频介绍"
                            onClick={(e) => {
                              e.stopPropagation();
                              onGenerateSegmentIntro(seg.id);
                            }}
                            className="p-1 rounded bg-[#181D26] border border-[#2A3140] text-[#94A3B8] hover:text-sky-300 disabled:opacity-40 cursor-pointer"
                          >
                            <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>

                    <p className="text-[11px] text-[#94A3B8] leading-relaxed line-clamp-2">
                      {seg.videoIntro.hook}
                    </p>

                    {seg.videoIntro.topics.length > 0 && (
                      <p className="text-[10px] text-[#64748B] truncate">
                        {seg.videoIntro.topics.map((t) => `#${t}`).join(' · ')}
                      </p>
                    )}
                  </div>
                )}

                {/* Row 3: 封面图 Picker + Clickable Preview */}
                {(() => {
                  const coverSrc = seg.coverPreviewUrl || seg.coverDataUrl;
                  return (
                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1D222D]">
                      <div className="flex items-center gap-2 min-w-0">
                        {coverSrc ? (
                          <button
                            type="button"
                            data-testid={`export-seg-${idx}-cover-preview-btn`}
                            aria-label={`放大预览 ${seg.title} 封面图`}
                            title="点击放大预览封面图，核对是否上传正确"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewCoverSegId(seg.id);
                            }}
                            className="group/thumb relative w-10 h-7 rounded bg-[#181C24] border border-sky-500/45 hover:border-sky-400 flex items-center justify-center overflow-hidden shrink-0 cursor-pointer transition-colors"
                          >
                            <img
                              src={coverSrc}
                              alt={`${seg.title} 封面`}
                              className="w-full h-full object-cover"
                            />
                            <span className="absolute inset-0 bg-black/45 opacity-0 group-hover/thumb:opacity-100 transition-opacity flex items-center justify-center">
                              <ZoomIn className="w-3 h-3 text-white" aria-hidden="true" />
                            </span>
                          </button>
                        ) : (
                          <div className="w-10 h-7 rounded bg-[#181C24] border border-[#272D39] flex items-center justify-center overflow-hidden shrink-0">
                            <Film className="w-3.5 h-3.5 text-[#64748B]" aria-hidden="true" />
                          </div>
                        )}
                        {coverSrc ? (
                          <button
                            type="button"
                            title="点击放大预览封面图"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewCoverSegId(seg.id);
                            }}
                            className="text-[10px] text-[#CBD5E1] hover:text-sky-300 truncate max-w-[90px] text-left underline decoration-[#334155] underline-offset-2 cursor-pointer"
                          >
                            {seg.coverName || '已上传封面'}
                          </button>
                        ) : (
                          <span className="text-[10px] text-[#8894A8] truncate max-w-[90px]">
                            {seg.coverName || (isAudioOnly ? '未设画面封面' : '未设封面')}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`${seg.title} 选择封面图`}
                          onClick={(e) => {
                            e.stopPropagation();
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
                            onClick={(e) => {
                              e.stopPropagation();
                              onCaptureCoverFrame(
                                seg.id,
                                Math.min(seg.end - 0.02, seg.start + 0.05),
                              );
                            }}
                            className="px-1.5 py-0.5 rounded border border-[#2C3443] bg-[#181D26] text-[10px] text-[#CBD5E1] hover:bg-[#222936] cursor-pointer"
                          >
                            截首帧
                          </button>
                        )}
                        {(seg.coverId || coverSrc) && (
                          <button
                            type="button"
                            aria-label={`清除 ${seg.title} 封面`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (previewCoverSegId === seg.id) {
                                setPreviewCoverSegId(null);
                              }
                              onUpdateSegment(seg.id, {
                                coverId: undefined,
                                coverPreviewUrl: undefined,
                                coverName: undefined,
                                coverDataUrl: undefined,
                                coverMimeType: undefined,
                              });
                            }}
                            className="p-0.5 text-[#8894A8] hover:text-rose-300 cursor-pointer"
                          >
                            <X className="w-3 h-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}
                  </>
                )}
              </div>
            );
          })}
        </div>

        {coverError && (
          <p className="text-[11px] text-rose-300 px-1" role="alert">
            {coverError}
          </p>
        )}
        {introError && (
          <p className="text-[11px] text-rose-300 px-1" role="alert">
            {introError}
          </p>
        )}
      </div>

      {previewCoverSegment && previewCoverSrc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${previewCoverSegment.title} 封面图放大预览`}
          data-testid="cover-preview-modal"
          onClick={() => setPreviewCoverSegId(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-xl border border-[#2D3546] bg-[#141820] shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-[#242B38] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-[#F1F5F9] truncate">
                  {previewCoverSegment.title} · 封面图预览
                </h3>
                <p className="text-[11px] text-[#8894A8] truncate mt-0.5">
                  {previewCoverSegment.coverName || '已上传封面图'}
                  {previewDimensions
                    ? ` · ${previewDimensions.width} × ${previewDimensions.height}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭封面图预览"
                onClick={() => setPreviewCoverSegId(null)}
                className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E2430] transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 bg-[#0B0D12] flex items-center justify-center">
              <img
                src={previewCoverSrc}
                alt={`${previewCoverSegment.title} 封面大图预览`}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setPreviewDimensions({
                      width: img.naturalWidth,
                      height: img.naturalHeight,
                    });
                  }
                }}
                className="max-w-full max-h-[62vh] object-contain rounded-lg border border-[#242B38]"
              />
            </div>

            <div className="px-4 py-3 border-t border-[#242B38] flex items-center justify-between gap-2 bg-[#141820]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    coverTargetIdRef.current = previewCoverSegment.id;
                    coverInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/45 bg-sky-500/15 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition-colors cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  更换封面图
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSegment(previewCoverSegment.id, {
                      coverId: undefined,
                      coverPreviewUrl: undefined,
                      coverName: undefined,
                      coverDataUrl: undefined,
                      coverMimeType: undefined,
                    });
                    setPreviewCoverSegId(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  清除封面
                </button>
              </div>
              <button
                type="button"
                onClick={() => setPreviewCoverSegId(null)}
                className="px-3 py-1.5 rounded-lg border border-[#2D3546] bg-[#1B212C] text-xs font-medium text-[#E2E8F0] hover:bg-[#242C3B] transition-colors cursor-pointer"
              >
                关闭预览
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
