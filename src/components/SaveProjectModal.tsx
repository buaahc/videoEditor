import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Save,
  X,
} from 'lucide-react';
import {
  buildDefaultProjectBaseName,
  normalizeProjectFileName,
  PROJECT_FILE_EXTENSION,
} from '../lib/projectFile.ts';
import type { ExportAspectRatio, SplitSegmentInput, VideoProbeInfo } from '../lib/types.ts';

export interface SaveProjectResultInfo {
  fileName: string;
  method: 'download';
}

interface SaveProjectModalProps {
  isOpen: boolean;
  probe: VideoProbeInfo;
  regionCount: number;
  exportSegments: SplitSegmentInput[];
  aspectRatio: ExportAspectRatio;
  fallbackReason?: string | null;
  onBuildProjectJson: (overrideLocalPath: string) => Promise<string>;
  onChangeVideoPath: (nextPath: string) => void;
  onClose: () => void;
  onSaved: (result: SaveProjectResultInfo) => void;
}

function triggerProjectDownload(encodedContent: string, fileName: string) {
  const blob = new Blob([encodedContent], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function SaveProjectModal({
  isOpen,
  probe,
  regionCount,
  exportSegments,
  aspectRatio,
  fallbackReason,
  onBuildProjectJson,
  onChangeVideoPath,
  onClose,
  onSaved,
}: SaveProjectModalProps) {
  const [nameInput, setNameInput] = useState('');
  const [videoPathInput, setVideoPathInput] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setNameInput(buildDefaultProjectBaseName(probe.fileName));
    setVideoPathInput(probe.localPath ?? probe.fileName);
    setSaveError(null);
  }, [isOpen, probe.fileName, probe.localPath]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSaving, onClose]);

  const finalFileName = useMemo(
    () => normalizeProjectFileName(nameInput, probe.fileName),
    [nameInput, probe.fileName],
  );

  const coverCount = useMemo(
    () => exportSegments.filter((s) => Boolean(s.coverPreviewUrl || s.coverDataUrl)).length,
    [exportSegments],
  );

  if (!isOpen) return null;

  const handleConfirmDownload = async () => {
    setIsSaving(true);
    setSaveError(null);
    const trimmedVideoPath = videoPathInput.trim() || probe.fileName;
    if (trimmedVideoPath !== (probe.localPath ?? probe.fileName)) {
      onChangeVideoPath(trimmedVideoPath);
    }
    try {
      const jsonContent = await onBuildProjectJson(trimmedVideoPath);
      triggerProjectDownload(jsonContent, finalFileName);
      onSaved({
        fileName: finalFileName,
        method: 'download',
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存工程文件失败，请重试');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-project-modal-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-[#2A303E] bg-[#151820] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#242934] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 flex items-center justify-center shrink-0">
              <Save className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="save-project-modal-title"
                className="font-display text-base font-semibold text-[#F8FAFC]"
              >
                保存工程文件
              </h2>
              <p className="text-xs text-[#8894A8]">
                修改工程名称并保存，下次导入可继续编辑
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSaving}
            aria-label="关闭保存工程窗口"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#222835] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {fallbackReason && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200/95 leading-relaxed space-y-2">
              <div className="flex items-start gap-2">
                <FolderOpen className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{fallbackReason}</span>
              </div>
              {typeof window !== 'undefined' && window.self !== window.top && (
                <div className="pl-6">
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-400/20 border border-amber-400/45 text-amber-100 font-medium hover:bg-amber-400/30 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    在独立标签页打开（支持系统另存为路径选择）
                  </a>
                </div>
              )}
            </div>
          )}

          {/* Project File Name */}
          <div className="space-y-1.5">
            <label
              htmlFor="save-project-name-input"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              工程文件名称
            </label>
            <div className="flex items-stretch rounded-lg border border-[#2C3342] bg-[#0F1115] focus-within:border-emerald-400 transition-colors overflow-hidden">
              <input
                id="save-project-name-input"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isSaving) {
                    e.preventDefault();
                    void handleConfirmDownload();
                  }
                }}
                placeholder="输入工程名称"
                className="flex-1 min-w-0 px-3 py-2 bg-transparent text-sm text-[#F8FAFC] focus:outline-none"
                autoFocus
              />
              <span className="px-3 py-2 bg-[#1A1F2A] border-l border-[#262C39] font-mono text-xs text-[#94A3B8] flex items-center shrink-0 select-none">
                {PROJECT_FILE_EXTENSION}
              </span>
            </div>
            <p className="text-[11px] text-[#7B879B] font-mono truncate">
              最终文件名：<span className="text-emerald-300">{finalFileName}</span>
            </p>
          </div>

          {/* Recorded Source Media Path */}
          <div className="space-y-1.5">
            <label
              htmlFor="save-project-video-path-input"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              {probe.hasVideo === false
                ? '关联原音频路径（导入工程时自动读取或醒目提示）'
                : '关联原视频路径（导入工程时自动读取或醒目提示）'}
            </label>
            <input
              id="save-project-video-path-input"
              type="text"
              value={videoPathInput}
              onChange={(e) => setVideoPathInput(e.target.value)}
              placeholder={probe.hasVideo === false ? '如 D:\\素材\\录音.mp3' : '如 D:\\素材\\01_视频.mp4'}
              className="w-full px-3 py-2 rounded-lg bg-[#0F1115] border border-[#2C3342] font-mono text-xs text-[#E2E8F0] focus:outline-none focus:border-sky-500"
            />
          </div>

          {/* Summary Strip */}
          <div className="rounded-lg border border-[#232834] bg-[#101319] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
            <span className="inline-flex items-center gap-1.5 text-[#CBD5E1]">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              保存内容
            </span>
            <span className="font-mono text-[11px] text-[#CBD5E1]">
              语音处理 {regionCount} 处 · 导出分段 {Math.max(1, exportSegments.length)} 个
              {coverCount > 0 ? ` · 封面 ${coverCount} 张` : ''} · 比例{' '}
              {aspectRatio === 'original' ? '原比例' : aspectRatio}
            </span>
          </div>

          {saveError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{saveError}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-[#242934] bg-[#11141B] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-xs font-medium text-[#94A3B8] hover:text-white hover:bg-[#1E2430] disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleConfirmDownload()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {isSaving ? '正在保存…' : '保存并下载工程'}
          </button>
        </div>
      </div>
    </div>
  );
}
