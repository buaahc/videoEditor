import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clapperboard,
  Download,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  RotateCcw,
  X,
} from 'lucide-react';
import { formatTimecode } from '../lib/timelineMath.ts';
import {
  DEFAULT_MEDIA_CHUNK_BYTES,
  extractExportIdFromUrl,
} from '../lib/mediaRange.ts';
import { summarizeHybridRouting } from '../lib/documentaryPlanner.ts';
import { getDocumentaryVoiceMeta, isAiVoiceMode } from '../lib/voiceover.ts';
import type {
  AspectFitMode,
  BatchExportItemResult,
  DocumentaryColorMode,
  DocumentaryJobStatusResponse,
  DocumentaryVoiceMode,
  ExportAspectRatio,
  ExportJobStatusResponse,
  ExportResult,
  SplitSegmentInput,
} from '../lib/types.ts';
import { ASPECT_RATIO_OPTIONS, DOCUMENTARY_COLOR_OPTIONS } from './ExportSegmentsPanel.tsx';

export interface SingleExportRequest {
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  coverId?: string;
}

export interface BatchExportRequest {
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  segments: SplitSegmentInput[];
}

interface ExportModalProps {
  isOpen: boolean;
  isAudioOnly?: boolean;
  exportSegments: SplitSegmentInput[];
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  documentaryColorMode?: DocumentaryColorMode;
  documentaryVoiceMode?: DocumentaryVoiceMode;
  isExporting: boolean;
  exportProgress?: ExportJobStatusResponse | null;
  aiProgress?: DocumentaryJobStatusResponse | null;
  docGenerationCount?: number;
  isCachedDocumentaryResult?: boolean;
  exportError: string | null;
  exportResult: (ExportResult & { previewUrl?: string }) | null;
  batchResults: BatchExportItemResult[] | null;
  onClose: () => void;
  onRetryExport: () => void;
  onRegenerateDocumentary?: () => void;
  onCancelExport?: () => void;
  onCancelAiExport?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function fetchMediaViaChunks(
  exportId: string,
  expectedSize: number,
  fallbackMime: string,
  onProgress: (pct: number) => void,
): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let totalSize = expectedSize;

  while (true) {
    const chunkUrl = `/api/media/export-chunk/${encodeURIComponent(exportId)}?start=${offset}&length=${DEFAULT_MEDIA_CHUNK_BYTES}`;
    const res = await fetch(chunkUrl, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`分片下载失败（HTTP ${res.status}）`);
    }
    const headerTotal = Number(res.headers.get('x-total-size') || 0);
    if (headerTotal > 0) {
      totalSize = headerTotal;
    }

    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0) {
      break;
    }
    chunks.push(buf);
    offset += buf.byteLength;

    if (totalSize > 0) {
      onProgress(Math.min(99, Math.round((offset / totalSize) * 100)));
      if (offset >= totalSize) {
        break;
      }
    } else if (buf.byteLength < DEFAULT_MEDIA_CHUNK_BYTES) {
      break;
    }
  }

  if (offset === 0 || (totalSize >= 4096 && offset < totalSize * 0.5)) {
    throw new Error(
      `分片下载不完整（预期 ${formatBytes(totalSize)}，实际仅收到 ${formatBytes(offset)}）`,
    );
  }

  onProgress(100);
  return new Blob(chunks as BlobPart[], { type: fallbackMime });
}

async function fetchValidatedMediaBlob(
  url: string,
  expectedSize: number,
  fallbackMime: string,
  onProgress: (pct: number) => void,
): Promise<Blob> {
  const exportId = extractExportIdFromUrl(url);
  // Always use 4MB chunked download for files > 8MB so reverse proxies (~32MB cap) never drop or 500
  if (exportId && expectedSize > 8 * 1024 * 1024) {
    return fetchMediaViaChunks(exportId, expectedSize, fallbackMime, onProgress);
  }

  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`下载请求失败（HTTP ${res.status}）`);
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new Error('服务器返回了非媒体响应，无法保存');
    }
    const resolvedMime =
      contentType.startsWith('audio/') || contentType.startsWith('video/')
        ? contentType.split(';')[0].trim()
        : fallbackMime;

    const headerLen = Number(res.headers.get('content-length') || 0);
    const totalBytes = headerLen > 0 ? headerLen : expectedSize;

    if (!res.body) {
      const blob = await res.blob();
      if (blob.size < 1024 && expectedSize >= 1024) {
        throw new Error(`下载文件大小异常（仅 ${blob.size} 字节）`);
      }
      onProgress(100);
      return new Blob([blob], { type: resolvedMime });
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (totalBytes > 0) {
          onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
        }
      }
    }

    if (received === 0 || (expectedSize >= 4096 && received < expectedSize * 0.5)) {
      throw new Error(
        `下载数据不完整（预期 ${formatBytes(expectedSize)}，实际仅收到 ${formatBytes(received)}）`,
      );
    }

    onProgress(100);
    return new Blob(chunks as BlobPart[], { type: resolvedMime });
  } catch (err) {
    if (exportId) {
      return fetchMediaViaChunks(exportId, expectedSize, fallbackMime, onProgress);
    }
    throw err;
  }
}

function triggerBlobDownload(blobUrl: string, fileName: string) {
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function ExportModal({
  isOpen,
  isAudioOnly = false,
  exportSegments,
  aspectRatio,
  aspectFit,
  documentaryColorMode = 'bw',
  documentaryVoiceMode = 'original',
  isExporting,
  exportProgress = null,
  aiProgress = null,
  docGenerationCount = 1,
  isCachedDocumentaryResult = false,
  exportError,
  exportResult,
  batchResults,
  onClose,
  onRetryExport,
  onRegenerateDocumentary,
  onCancelExport,
  onCancelAiExport,
}: ExportModalProps) {
  // Single download state
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadPct, setDownloadPct] = useState(0);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [readyBlobUrl, setReadyBlobUrl] = useState<string | null>(null);

  // Batch download state
  const [batchBlobUrls, setBatchBlobUrls] = useState<Record<string, string>>({});
  const [batchDownloadingId, setBatchDownloadingId] = useState<string | null>(null);
  const [isDownloadingAll, setIsDownloadingAll] = useState(false);

  // Reset single download blob on new export result
  useEffect(() => {
    setIsDownloading(false);
    setDownloadPct(0);
    setDownloadError(null);
    setReadyBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [exportResult?.downloadUrl]);

  // Reset batch blobs when batchResults changes
  useEffect(() => {
    setBatchDownloadingId(null);
    setIsDownloadingAll(false);
    setDownloadError(null);
    setBatchBlobUrls((prev) => {
      Object.values(prev).forEach((u) => URL.revokeObjectURL(u));
      return {};
    });
  }, [batchResults]);

  useEffect(() => {
    return () => {
      if (readyBlobUrl) URL.revokeObjectURL(readyBlobUrl);
    };
  }, [readyBlobUrl]);

  if (!isOpen) return null;

  const isDocumentaryExport = Boolean(aiProgress || exportResult?.storyboard?.length);
  const effectiveAudioOnly =
    !isDocumentaryExport &&
    (isAudioOnly ||
      Boolean(exportResult?.isAudioOnly) ||
      Boolean(exportResult?.fileName.toLowerCase().endsWith('.mp3')) ||
      Boolean(batchResults?.[0]?.isAudioOnly) ||
      Boolean(batchResults?.[0]?.fileName.toLowerCase().endsWith('.mp3')));
  const mediaUnit = effectiveAudioOnly ? '音频' : '视频';
  const formatExtLabel = effectiveAudioOnly ? 'MP3' : 'MP4';

  const handleSaveSingleVideo = async () => {
    if (!exportResult) return;
    if (readyBlobUrl) {
      triggerBlobDownload(readyBlobUrl, exportResult.fileName);
      return;
    }
    setIsDownloading(true);
    setDownloadPct(0);
    setDownloadError(null);
    const fallbackMime =
      exportResult.mimeType || (effectiveAudioOnly ? 'audio/mpeg' : 'video/mp4');
    try {
      let blob: Blob;
      try {
        blob = await fetchValidatedMediaBlob(
          exportResult.downloadUrl,
          exportResult.fileSize,
          fallbackMime,
          setDownloadPct,
        );
      } catch (primaryErr) {
        if (exportResult.previewUrl && exportResult.previewUrl !== exportResult.downloadUrl) {
          blob = await fetchValidatedMediaBlob(
            exportResult.previewUrl,
            exportResult.fileSize,
            fallbackMime,
            setDownloadPct,
          );
        } else {
          throw primaryErr;
        }
      }
      const blobUrl = URL.createObjectURL(blob);
      setReadyBlobUrl(blobUrl);
      triggerBlobDownload(blobUrl, exportResult.fileName);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : `保存${mediaUnit}文件失败，请重试`);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleSaveBatchItem = async (item: BatchExportItemResult) => {
    const existing = batchBlobUrls[item.id];
    if (existing) {
      triggerBlobDownload(existing, item.fileName);
      return;
    }
    setBatchDownloadingId(item.id);
    setDownloadError(null);
    const fallbackMime =
      item.mimeType ||
      (item.isAudioOnly || item.fileName.toLowerCase().endsWith('.mp3')
        ? 'audio/mpeg'
        : 'video/mp4');
    try {
      let blob: Blob;
      try {
        blob = await fetchValidatedMediaBlob(
          item.downloadUrl,
          item.fileSize,
          fallbackMime,
          () => {},
        );
      } catch (primaryErr) {
        if (item.previewUrl && item.previewUrl !== item.downloadUrl) {
          blob = await fetchValidatedMediaBlob(
            item.previewUrl,
            item.fileSize,
            fallbackMime,
            () => {},
          );
        } else {
          throw primaryErr;
        }
      }
      const blobUrl = URL.createObjectURL(blob);
      setBatchBlobUrls((prev) => ({ ...prev, [item.id]: blobUrl }));
      triggerBlobDownload(blobUrl, item.fileName);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : `保存「${item.fileName}」失败`);
    } finally {
      setBatchDownloadingId(null);
    }
  };

  const handleSaveAllBatch = async () => {
    if (!batchResults || batchResults.length === 0) return;
    setIsDownloadingAll(true);
    for (const item of batchResults) {
      await handleSaveBatchItem(item);
      await new Promise((r) => setTimeout(r, 250));
    }
    setIsDownloadingAll(false);
  };

  const ratioLabel = ASPECT_RATIO_OPTIONS.find((a) => a.value === aspectRatio)?.label ?? '原比例';
  const isMulti = exportSegments.length > 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div
        className={`w-full ${
          batchResults ? 'max-w-2xl' : 'max-w-xl'
        } max-h-[90vh] rounded-xl border border-[#2A313E] bg-[#151820] shadow-2xl flex flex-col overflow-hidden`}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#242A36] flex items-center justify-between shrink-0">
          <h2 id="export-modal-title" className="font-display text-base font-semibold text-[#F8FAFC] flex items-center gap-2">
            {isDocumentaryExport && (
              <Clapperboard className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            )}
            <span>
              {isDocumentaryExport
                ? `AI 一键生成写实纪录片视频${aiProgress?.title ? ` · ${aiProgress.title}` : ''}`
                : isMulti
                  ? `导出与保存 (${exportSegments.length} 个${mediaUnit})`
                  : `导出并保存处理后的${mediaUnit}`}
            </span>
          </h2>
          <button
            type="button"
            aria-label="关闭导出窗口"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#8894A8] hover:text-white hover:bg-[#222834] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1 min-h-0">
          {isExporting && aiProgress && (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/35 bg-[#0F1816] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Loader2 className="w-4 h-4 text-emerald-400 animate-spin shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-emerald-100 truncate">
                      {aiProgress.stage}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-xs font-semibold text-emerald-300 shrink-0">
                    {aiProgress.progressPct}%
                  </span>
                </div>

                <div className="h-2 w-full rounded-full bg-[#192622] overflow-hidden">
                  <div
                    style={{ width: `${Math.max(2, Math.min(100, aiProgress.progressPct))}%` }}
                    className="h-full bg-emerald-400 transition-[width] duration-300"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8EA69F]">
                  <span>
                    画风：
                    {DOCUMENTARY_COLOR_OPTIONS.find(
                      (o) => o.value === (aiProgress.colorMode || documentaryColorMode),
                    )?.label || '黑白纪实'}
                    纪录片 ·{' '}
                    {isAiVoiceMode(aiProgress.voiceMode || documentaryVoiceMode)
                      ? `${getDocumentaryVoiceMeta(aiProgress.voiceMode || documentaryVoiceMode).label}配音`
                      : '原声 100% 保留（含已设模糊/剪除）'}
                  </span>
                  <span className="font-mono tabular-nums">
                    时长 {formatTimecode(aiProgress.duration)}
                    {aiProgress.totalScenes > 0
                      ? ` · 分镜 ${aiProgress.completedScenes}/${aiProgress.totalScenes} 幕`
                      : ''}
                  </span>
                </div>
              </div>

              {aiProgress.storyboard.length > 0 && (() => {
                const hybridSummary = summarizeHybridRouting(aiProgress.storyboard);
                const hasHybridSplit =
                  hybridSummary.geminiCount + hybridSummary.localCount > 0;
                return (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[#94A3B8]">
                      <span>AI 纪录片分镜规划（共 {aiProgress.storyboard.length} 幕）</span>
                      {hasHybridSplit && (
                        <span className="text-[10px] text-emerald-300/90 font-normal">
                          Gemini 人物 {hybridSummary.geminiCount} 幕 · 本地空镜 {hybridSummary.localCount} 幕
                        </span>
                      )}
                    </div>
                    <div className="max-h-[210px] overflow-y-auto pr-1 space-y-1.5">
                      {aiProgress.storyboard.map((scene) => (
                        <div
                          key={scene.id}
                          className="rounded-md border border-[#232A36] bg-[#10131A] px-3 py-2 flex items-start justify-between gap-3 text-[11px]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[#E2E8F0] font-medium flex-wrap">
                              <span>
                                #{scene.index + 1} · {scene.narrationSummary}
                              </span>
                              {scene.routeProvider === 'gemini' && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[9px] text-sky-300 font-normal shrink-0">
                                  Gemini 人物
                                </span>
                              )}
                              {scene.routeProvider === 'local_sd' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[9px] text-emerald-300 font-normal shrink-0">
                                  本地空镜
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#7D899D] truncate mt-0.5">
                              {scene.visualPrompt}
                            </div>
                          </div>
                          <div className="font-mono tabular-nums text-[10px] text-emerald-300 shrink-0">
                            {formatTimecode(scene.start)} - {formatTimecode(scene.end)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {onCancelAiExport && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={onCancelAiExport}
                    className="px-3.5 py-1.5 rounded-lg border border-[#2B3240] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E232E] cursor-pointer"
                  >
                    取消生成
                  </button>
                </div>
              )}
            </div>
          )}

          {isExporting && !aiProgress && (
            <div className="space-y-4 py-4" data-testid="regular-export-progress">
              <div className="rounded-lg border border-sky-500/35 bg-[#101622] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-sky-100 truncate">
                      {exportProgress?.stage ||
                        (isAiVoiceMode(documentaryVoiceMode)
                          ? isMulti
                            ? `正在用「${getDocumentaryVoiceMeta(documentaryVoiceMode).label}」生成 ${exportSegments.length} 个 AI 配音视频（不生图）…`
                            : `正在用「${getDocumentaryVoiceMeta(documentaryVoiceMode).label}」合成 AI 配音并封装 MP4（不生图）…`
                          : isMulti
                            ? `正在分割并生成 ${exportSegments.length} 个${mediaUnit}…`
                            : `正在处理${mediaUnit}并完整封装输出…`)}
                    </span>
                  </div>
                  <span
                    data-testid="regular-export-progress-pct"
                    className="font-mono tabular-nums text-xs font-semibold text-sky-300 shrink-0"
                  >
                    {exportProgress ? `${exportProgress.progressPct}%` : '准备中…'}
                  </span>
                </div>

                <div className="h-2 w-full rounded-full bg-[#192334] overflow-hidden">
                  <div
                    style={{
                      width: `${Math.max(3, Math.min(100, exportProgress?.progressPct ?? 5))}%`,
                    }}
                    className="h-full bg-sky-400 transition-[width] duration-300"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8894A8]">
                  <span>
                    {isAiVoiceMode(documentaryVoiceMode)
                      ? '正在提取选段文稿、合成 AI 旁白并配对静态封面/原画面'
                      : effectiveAudioOnly
                        ? '正在同步应用语音模糊/剪除并输出 MP3 音频'
                        : `统一比例：${ratioLabel}${
                            aspectRatio !== 'original'
                              ? ` · ${aspectFit === 'contain' ? '黑边保留' : '裁剪铺满'}`
                              : ''
                          }`}
                  </span>
                  {exportProgress && exportProgress.totalItems > 1 && (
                    <span className="font-mono tabular-nums text-sky-300/90">
                      已完成 {exportProgress.completedItems} / {exportProgress.totalItems} 个
                    </span>
                  )}
                </div>
              </div>

              {onCancelExport && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="cancel-regular-export-btn"
                    onClick={onCancelExport}
                    className="px-3.5 py-1.5 rounded-lg border border-[#2B3240] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E232E] cursor-pointer"
                  >
                    取消导出
                  </button>
                </div>
              )}
            </div>
          )}

          {!isExporting && exportError && (
            <div className="space-y-4">
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
              >
                {exportError}
              </div>
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-[#2B3240] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E232E] cursor-pointer"
                >
                  返回修改设置
                </button>
                <button
                  type="button"
                  onClick={onRetryExport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  重新生成
                </button>
              </div>
            </div>
          )}

          {/* Single Media Result */}
          {!isExporting && exportResult && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/12 p-3.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-xs font-semibold text-emerald-200">
                    {isDocumentaryExport
                      ? isCachedDocumentaryResult
                        ? `该区段视频已经生成（第 ${docGenerationCount} 版），可直接预览并下载保存`
                        : `${mediaUnit}已经生成（第 ${docGenerationCount} 版），可预览并下载保存`
                      : `${mediaUnit}处理完成，可${effectiveAudioOnly ? '试听' : '预览'}并下载保存`}
                  </p>
                  <p className="text-xs text-emerald-100/80 mt-1">
                    {isDocumentaryExport && isCachedDocumentaryResult
                      ? '已直接载入对应区段已生成的纪录片（已同步至选段与导出分段，未重复生成）。若对画面不满意，可点击下方「重新生成视频」。'
                      : exportResult.summary}
                  </p>
                </div>
              </div>

              {exportResult.previewUrl &&
                (effectiveAudioOnly ? (
                  <div className="rounded-lg border border-[#272D39] bg-[#0D1016] p-4 flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-sky-500/15 border border-sky-500/35 flex items-center justify-center shrink-0 text-sky-400">
                      <Music className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <audio
                      src={exportResult.previewUrl}
                      controls
                      className="w-full h-9"
                    />
                  </div>
                ) : (
                  <div className="rounded-lg overflow-hidden border border-[#272D39] bg-black">
                    <video
                      src={exportResult.previewUrl}
                      poster={exportResult.coverPreviewUrl}
                      controls
                      playsInline
                      className="w-full max-h-[240px] object-contain"
                    />
                  </div>
                ))}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                <span className="truncate max-w-[260px] text-[#E2E8F0]">{exportResult.fileName}</span>
                <div className="flex items-center gap-2 font-mono tabular-nums">
                  <span>{formatTimecode(exportResult.duration)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatBytes(exportResult.fileSize)}</span>
                </div>
              </div>

              {exportResult.storyboard && exportResult.storyboard.length > 0 && (
                <div className="rounded-lg border border-[#232A36] bg-[#10131A] p-3 space-y-2">
                  <div className="text-[11px] font-medium text-emerald-300">
                    纪录片分镜时间轴（共 {exportResult.storyboard.length} 幕 · 原声未改动）
                  </div>
                  <div className="max-h-[140px] overflow-y-auto pr-1 space-y-1">
                    {exportResult.storyboard.map((scene) => (
                      <div
                        key={scene.id}
                        className="flex items-center justify-between gap-2 text-[11px] py-1 border-b border-white/[0.04] last:border-b-0"
                      >
                        <span className="text-[#CBD5E1] truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">
                            #{scene.index + 1} {scene.narrationSummary}
                          </span>
                          {scene.routeProvider === 'gemini' && (
                            <span className="px-1 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[9px] text-sky-300 shrink-0">
                              Gemini 人物
                            </span>
                          )}
                          {scene.routeProvider === 'local_sd' && (
                            <span className="px-1 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[9px] text-emerald-300 shrink-0">
                              本地空镜
                            </span>
                          )}
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-[#7D899D] shrink-0">
                          {formatTimecode(scene.start)} - {formatTimecode(scene.end)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {downloadError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
                >
                  {downloadError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-[#2B3240] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E232E] transition-colors cursor-pointer"
                >
                  关闭
                </button>

                {exportResult.coverPreviewUrl && (
                  <a
                    href={`${exportResult.coverPreviewUrl}?download=1&name=${encodeURIComponent(
                      exportResult.fileName.replace(/\.[^.]+$/, '_封面.png'),
                    )}`}
                    download={exportResult.fileName.replace(/\.[^.]+$/, '_封面.png')}
                    data-testid="download-single-cover-btn"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-emerald-500/45 bg-emerald-500/10 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 transition-colors"
                  >
                    <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    保存封面图
                  </a>
                )}

                {isDocumentaryExport && onRegenerateDocumentary && (
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={onRegenerateDocumentary}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-sky-500/50 bg-sky-500/10 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    重新生成视频
                  </button>
                )}

                {readyBlobUrl ? (
                  <a
                    href={readyBlobUrl}
                    download={exportResult.fileName}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    点击保存 {formatExtLabel} ({formatBytes(exportResult.fileSize)})
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={() => void handleSaveSingleVideo()}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {isDownloading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        正在校验并保存 ({downloadPct}%)…
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        下载保存 {formatExtLabel}
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Batch Split Export Results */}
          {!isExporting && batchResults && batchResults.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-xs font-semibold text-emerald-200">
                    批量分割处理完成，共生成 {batchResults.length} 个{mediaUnit}
                  </p>
                  <p className="text-xs text-emerald-100/80 mt-1">
                    {effectiveAudioOnly
                      ? '格式：MP3 (192kbps) · 已自动保留各段内语音模糊/消音与剪除设置'
                      : `统一比例：${ratioLabel} · 已自动保留各段内语音模糊/消音与对应封面`}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 max-h-[320px] overflow-y-auto pr-1">
                {batchResults.map((item, idx) => {
                  const cachedUrl = batchBlobUrls[item.id];
                  const isBusy = batchDownloadingId === item.id;
                  const itemIsAudio =
                    effectiveAudioOnly ||
                    Boolean(item.isAudioOnly) ||
                    item.fileName.toLowerCase().endsWith('.mp3');
                  return (
                    <div
                      key={item.id}
                      className="rounded-lg border border-[#262C38] bg-[#101319] p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-16 h-12 rounded bg-black border border-[#272D39] overflow-hidden shrink-0 flex items-center justify-center">
                          {item.coverPreviewUrl ? (
                            <img
                              src={item.coverPreviewUrl}
                              alt={`${item.title} 封面`}
                              className="w-full h-full object-cover"
                            />
                          ) : itemIsAudio ? (
                            <Music className="w-5 h-5 text-sky-400" aria-hidden="true" />
                          ) : item.previewUrl ? (
                            <video
                              src={item.previewUrl}
                              muted
                              playsInline
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Film className="w-4 h-4 text-[#64748B]" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#F1F5F9] truncate">
                            #{idx + 1} · {item.fileName}
                          </div>
                          <div className="text-[11px] text-[#8894A8] font-mono tabular-nums mt-0.5">
                            {formatTimecode(item.duration)} · {formatBytes(item.fileSize)}
                          </div>
                          {itemIsAudio && item.previewUrl && (
                            <audio
                              src={item.previewUrl}
                              controls
                              className="mt-1.5 w-full max-w-[260px] h-7"
                            />
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.coverPreviewUrl && (
                          <a
                            href={`${item.coverPreviewUrl}?download=1&name=${encodeURIComponent(
                              item.fileName.replace(/\.[^.]+$/, '_封面.png'),
                            )}`}
                            download={item.fileName.replace(/\.[^.]+$/, '_封面.png')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 whitespace-nowrap"
                          >
                            <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                            封面图
                          </a>
                        )}
                        {cachedUrl ? (
                          <a
                            href={cachedUrl}
                            download={item.fileName}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            保存 ({formatBytes(item.fileSize)})
                          </a>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy || isDownloadingAll}
                            onClick={() => void handleSaveBatchItem(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1D2432] border border-sky-500/40 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            下载保存
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {downloadError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
                >
                  {downloadError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-[#2B3240] text-xs font-medium text-[#CBD5E1] hover:bg-[#1E232E] transition-colors cursor-pointer"
                >
                  关闭
                </button>
                <button
                  type="button"
                  disabled={isDownloadingAll}
                  onClick={() => void handleSaveAllBatch()}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-sky-500 text-slate-950 text-xs font-semibold hover:bg-sky-400 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {isDownloadingAll ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      正在保存全部{mediaUnit}…
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      一键保存全部 ({batchResults.length} 个)
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
