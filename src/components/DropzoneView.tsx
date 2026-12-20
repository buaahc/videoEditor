import { useRef, useState } from 'react';
import { AlertTriangle, Film, FolderInput, History, PlayCircle, Upload, X } from 'lucide-react';
import {
  formatProjectVideoPath,
  isProjectFileName,
  PROJECT_FILE_EXTENSION,
  type ProjectFileHandle,
  type VoiceBlurProjectFile,
} from '../lib/projectFile.ts';
import { formatTimecode } from '../lib/timelineMath.ts';

interface DropzoneViewProps {
  onFileSelected: (file: File, fileHandle?: ProjectFileHandle | null) => void;
  onTriggerSelectMedia?: (fallbackInput: HTMLInputElement | null) => void;
  onImportProjectFile: (file: File, fileHandle?: ProjectFileHandle | null) => void;
  onTriggerImportProject: () => void;
  onLoadDemo: () => void;
  pendingProject: VoiceBlurProjectFile | null;
  pendingVideoLoadError: string | null;
  rememberedMediaName?: string | null;
  onRestoreRememberedMedia?: () => void;
  onCancelPendingProject: () => void;
  isLoading: boolean;
  loadingMessage: string;
  errorMessage: string | null;
}

export function DropzoneView({
  onFileSelected,
  onTriggerSelectMedia,
  onImportProjectFile,
  onTriggerImportProject,
  onLoadDemo,
  pendingProject,
  pendingVideoLoadError,
  rememberedMediaName = null,
  onRestoreRememberedMedia,
  onCancelPendingProject,
  isLoading,
  loadingMessage,
  errorMessage,
}: DropzoneViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const isProj = isProjectFileName(file.name);
    const firstItem = e.dataTransfer.items?.[0] as
      | (DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> })
      | undefined;

    if (firstItem && typeof firstItem.getAsFileSystemHandle === 'function') {
      void firstItem
        .getAsFileSystemHandle()
        .then((h) => {
          const fileHandle =
            h && h.kind === 'file' ? (h as unknown as ProjectFileHandle) : null;
          if (isProj) {
            onImportProjectFile(file, fileHandle);
          } else {
            onFileSelected(file, fileHandle);
          }
        })
        .catch(() => {
          if (isProj) {
            onImportProjectFile(file, null);
          } else {
            onFileSelected(file, null);
          }
        });
    } else if (isProj) {
      onImportProjectFile(file, null);
    } else {
      onFileSelected(file, null);
    }
  };

  const pendingCoverCount = pendingProject
    ? pendingProject.exportSegments.filter((s) => Boolean(s.coverDataUrl)).length
    : 0;
  const pendingIsAudio = Boolean(
    pendingProject &&
      (pendingProject.sourceVideo.hasVideo === false ||
        /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(pendingProject.sourceVideo.fileName || '')),
  );
  const pendingMediaNoun = pendingIsAudio ? '原音频' : '原视频';
  const pendingPrimaryPath = pendingProject
    ? formatProjectVideoPath(pendingProject.sourceVideo)
    : '';
  const pendingServerPath =
    pendingProject?.sourceVideo.serverPath &&
    pendingProject.sourceVideo.serverPath !== pendingPrimaryPath
      ? pendingProject.sourceVideo.serverPath
      : null;

  return (
    <main className="flex-1 flex flex-col items-center px-6 py-6 sm:py-8 overflow-y-auto">
      <div className="w-full max-w-4xl my-auto">
        <div className={`text-center ${pendingVideoLoadError ? 'mb-5' : 'mb-8'}`}>
          <h1
            className="font-display text-2xl sm:text-4xl font-semibold tracking-tight text-[#F8FAFC] mb-2.5"
            style={{ textWrap: 'balance' }}
          >
            拖入视频或音频，精准模糊或剪除敏感语音片段
          </h1>
          <p
            className="text-sm sm:text-base text-[#94A3B8] max-w-xl mx-auto leading-relaxed"
            style={{ textWrap: 'balance' }}
          >
            类似剪映的时间轴波形操作体验。支持视频与 MP3 等音频文件，在语音波形上选中特定词句进行低通模糊、哔声消音或裁剪删除，其余内容完整保留并导出。
          </p>
        </div>

        <section
          aria-label="音视频上传区域"
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-xl border border-dashed transition-colors text-center bg-[#151820] ${
            pendingVideoLoadError ? 'p-6 sm:p-8' : 'p-10 sm:p-12'
          } ${
            isDragging
              ? 'border-sky-400 bg-sky-500/5'
              : pendingVideoLoadError
                ? 'border-amber-400/70 bg-amber-500/[0.03]'
                : 'border-[#2D3340] hover:border-[#3E4759]'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept="video/*,audio/*,.mp4,.mov,.mkv,.webm,.avi,.mp3,.wav,.m4a,.aac,.ogg,.flac"
            className="sr-only"
            aria-label="选择本地音视频文件"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onFileSelected(file);
              e.target.value = '';
            }}
          />

          {pendingProject && pendingVideoLoadError ? (
            <div
              role="alert"
              data-testid="missing-video-path-alert"
              className="mb-6 mx-auto max-w-2xl rounded-xl border-2 border-amber-400/80 bg-amber-500/12 px-5 py-4 text-left shadow-lg shadow-amber-950/30"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-lg bg-amber-400/20 border border-amber-400/50 flex items-center justify-center shrink-0 text-amber-300 mt-0.5">
                    <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="space-y-2 min-w-0 flex-1">
                    <div>
                      <p className="text-sm sm:text-base font-bold text-amber-200 leading-snug">
                        未能自动恢复{pendingMediaNoun}，请手动拖入{pendingMediaNoun}文件
                      </p>
                      <p className="text-xs text-amber-100/85 mt-0.5 leading-relaxed">
                        {pendingVideoLoadError}
                      </p>
                    </div>

                    <div className="rounded-lg bg-[#0B0D12] border border-amber-400/55 px-3.5 py-2.5 space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">
                        {pendingMediaNoun}记录路径
                      </div>
                      <p
                        data-testid="saved-video-path"
                        className="font-mono text-sm sm:text-base font-bold text-amber-100 break-all select-all leading-snug"
                      >
                        {pendingPrimaryPath}
                      </p>
                      {pendingServerPath && (
                        <p className="font-mono text-[11px] text-amber-200/75 break-all select-all">
                          服务端缓存路径：{pendingServerPath}
                        </p>
                      )}
                      <p className="text-[11px] text-[#94A3B8] pt-0.5">
                        文件名：{pendingProject.sourceVideo.fileName}
                        {pendingProject.sourceVideo.hasVideo === false
                          ? ' · 纯音频'
                          : pendingProject.sourceVideo.width > 0 &&
                              pendingProject.sourceVideo.height > 0
                            ? ` · ${pendingProject.sourceVideo.width}×${pendingProject.sourceVideo.height}`
                            : ''}
                        {pendingProject.sourceVideo.duration > 0
                          ? ` · ${formatTimecode(pendingProject.sourceVideo.duration)}`
                          : ''}
                      </p>
                    </div>

                    {rememberedMediaName && onRestoreRememberedMedia && (
                      <div className="pt-1 flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={isLoading}
                          onClick={onRestoreRememberedMedia}
                          data-testid="restore-remembered-media"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold hover:bg-emerald-400 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5" aria-hidden="true" />
                          一键授权恢复「{rememberedMediaName}」
                        </button>
                        <span className="text-[11px] text-emerald-200/85">
                          本机浏览器已记住该文件位置，无需重新查找或拖拽
                        </span>
                      </div>
                    )}

                    <p className="text-xs text-amber-100/90 leading-relaxed">
                      请按上方路径找到{pendingMediaNoun}并直接拖拽到此处，或点击下方「选择原文件继续编辑」；拖入后将自动恢复{' '}
                      <span className="font-semibold text-white">
                        {pendingProject.regions.length} 处语音处理 ·{' '}
                        {Math.max(1, pendingProject.exportSegments.length)} 个导出分段
                        {pendingCoverCount > 0 ? ` · ${pendingCoverCount} 张封面图` : ''}
                      </span>
                      。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="取消待恢复工程"
                  onClick={onCancelPendingProject}
                  className="p-1 rounded text-amber-200/80 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : pendingProject ? (
            <div
              role="status"
              className="mb-6 mx-auto max-w-2xl rounded-lg border border-sky-500/45 bg-sky-500/10 px-4 py-3 text-left flex items-start justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <p className="text-xs font-semibold text-sky-200">
                  已载入工程文件，请拖入或选择原视频以恢复全部编辑
                </p>
                <p className="text-xs font-mono text-sky-100/90 break-all">
                  原视频路径：{pendingPrimaryPath}
                </p>
                <p className="text-[11px] text-[#94A3B8]">
                  包含 {pendingProject.regions.length} 处语音处理 ·{' '}
                  {Math.max(1, pendingProject.exportSegments.length)} 个导出分段
                  {pendingCoverCount > 0 ? ` · ${pendingCoverCount} 张封面图` : ''} · 比例{' '}
                  {pendingProject.aspectRatio === 'original' ? '原比例' : pendingProject.aspectRatio}
                </p>
              </div>
              <button
                type="button"
                aria-label="取消待恢复工程"
                onClick={onCancelPendingProject}
                className="p-1 rounded text-[#94A3B8] hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className="mx-auto w-14 h-14 rounded-xl bg-[#1D222D] border border-[#2C3342] flex items-center justify-center mb-5 text-sky-400">
            <Film className="w-7 h-7" aria-hidden="true" />
          </div>

          <p className="text-base font-medium text-[#F1F5F9] mb-2">
            {isLoading
              ? loadingMessage
              : pendingProject
                ? `请拖入原文件「${pendingProject.sourceVideo.fileName}」或点击下方按钮选择`
                : '将视频 / 音频文件或工程文件拖拽到此处，或点击下方按钮导入'}
          </p>
          <p className="text-xs text-[#8894A8] mb-7">
            支持 MP4 · MOV · MKV · WebM 视频、MP3 · WAV · M4A 音频及 {PROJECT_FILE_EXTENSION} 加密校验工程文件
          </p>

          {errorMessage && (
            <div
              role="alert"
              className="mb-6 mx-auto max-w-lg rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
            >
              {errorMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              disabled={isLoading}
              onClick={() => {
                if (onTriggerSelectMedia) {
                  onTriggerSelectMedia(inputRef.current);
                } else {
                  inputRef.current?.click();
                }
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-500 text-slate-950 text-sm font-semibold hover:bg-sky-400 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              {pendingProject ? '选择原文件继续编辑' : '选择本地音视频'}
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onTriggerImportProject}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1E232E] border border-[#303746] text-[#E2E8F0] text-sm font-medium hover:bg-[#262C3A] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <FolderInput className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              导入工程文件
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onLoadDemo}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1E232E] border border-[#303746] text-[#E2E8F0] text-sm font-medium hover:bg-[#262C3A] disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <PlayCircle className="w-4 h-4 text-sky-400" aria-hidden="true" />
              加载示例视频
            </button>
          </div>
        </section>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-8 pt-6 border-t border-[#202530]">
          <div>
            <h2 className="text-sm font-semibold text-[#E2E8F0] mb-1">
              01. 波形时间轴精准框选
            </h2>
            <p className="text-xs text-[#8894A8] leading-relaxed">
              自动解析音频波形，可直接在时间轴拖选起止点，或通过智能识别搜索关键词一键定位。
            </p>
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#E2E8F0] mb-1">
              02. 四种局部处理模式
            </h2>
            <p className="text-xs text-[#8894A8] leading-relaxed">
              支持低通语音模糊（保留说话节奏但听不清词句）、哔声消音、完全静音以及片段剪辑删除。
            </p>
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#E2E8F0] mb-1">
              03. 其余内容完整无损保留
            </h2>
            <p className="text-xs text-[#8894A8] leading-relaxed">
              未标记区间的画面、分辨率、帧率与原音轨完全不变，支持实时试听对比后再保存导出。
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
