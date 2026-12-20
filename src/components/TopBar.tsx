import { Download, FilePlus2, FileText, FolderInput, FolderOpen, Save } from 'lucide-react';
import { formatProjectDisplayName } from '../lib/projectFile.ts';
import { formatTimecode } from '../lib/timelineMath.ts';
import type { VideoProbeInfo } from '../lib/types.ts';

interface TopBarProps {
  probe: VideoProbeInfo | null;
  projectName?: string | null;
  regionCount: number;
  exportCount?: number;
  isSavingProject?: boolean;
  onReplaceVideo: () => void;
  onImportProject: () => void;
  onExportProject: () => void;
  onSaveProjectAs?: () => void;
  onOpenExport: () => void;
  isExporting: boolean;
}

export function TopBar({
  probe,
  projectName = null,
  regionCount,
  exportCount = 1,
  isSavingProject = false,
  onReplaceVideo,
  onImportProject,
  onExportProject,
  onSaveProjectAs,
  onOpenExport,
  isExporting,
}: TopBarProps) {
  const isAudioOnly = probe?.hasVideo === false;
  const displayProjectName = formatProjectDisplayName(projectName);
  const isUnnamedProject = displayProjectName === '未命名';

  return (
    <header className="h-14 px-6 border-b border-[#242934] bg-[#13161C] flex items-center justify-between gap-6 shrink-0">
      {/* Zone 1: Brand Wordmark */}
      <div className="flex items-center shrink-0">
        <span className="font-display text-base font-semibold tracking-tight text-[#F3F5F8] whitespace-nowrap">
          声影局部模糊剪辑
        </span>
      </div>

      {/* Zone 2: Clean unboxed metadata / project status */}
      <div className="hidden lg:flex items-center gap-3 text-xs text-[#94A3B8] min-w-0">
        {probe ? (
          <>
            <span className="text-[#E2E8F0] font-medium truncate max-w-[180px]" title={probe.fileName}>
              {probe.fileName}
            </span>
            <span aria-hidden="true">·</span>
            {isAudioOnly ? (
              <span className="font-mono whitespace-nowrap text-sky-300">
                纯音频 · {(probe.audioCodec || 'MP3').toUpperCase()}
              </span>
            ) : (
              <>
                <span className="font-mono tabular-nums whitespace-nowrap">
                  {probe.width}×{probe.height}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums whitespace-nowrap">{probe.fps}fps</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums whitespace-nowrap">
              {formatTimecode(probe.duration)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">
              {regionCount > 0 ? `已生效 ${regionCount} 处处理` : '未启用处理标记'}
            </span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onReplaceVideo}
              className="inline-flex items-center gap-1.5 text-sky-400 hover:text-sky-300 underline-offset-4 hover:underline transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              {isAudioOnly ? '更换文件' : '更换视频'}
            </button>
          </>
        ) : (
          <span className="whitespace-nowrap">
            仅对选定语音片段做模糊或剪除，其余内容完整无损保留
          </span>
        )}
      </div>

      {/* Zone 3: Project Name + Save/Load + Primary Export Action */}
      <div className="flex items-center gap-2 shrink-0">
        {(probe || !isUnnamedProject) && (
          <div
            data-testid="current-project-name"
            title={
              isUnnamedProject
                ? '当前工程：未命名（保存时请选择文件名，Ctrl+S）'
                : `当前工程：${projectName || displayProjectName}（按 Ctrl+S 保存，Ctrl+Shift+S 另存为）`
            }
            className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs max-w-[180px] min-w-0 ${
              isUnnamedProject
                ? 'border-dashed border-[#343C4D] bg-[#161921] text-[#94A3B8]'
                : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
            }`}
          >
            <FileText
              className={`w-3.5 h-3.5 shrink-0 ${
                isUnnamedProject ? 'text-[#64748B]' : 'text-sky-400'
              }`}
              aria-hidden="true"
            />
            <span className="truncate font-medium">{displayProjectName}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onImportProject}
          title="导入先前保存的工程文件（.vbproj）继续编辑"
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#2C3342] bg-[#1A1F29] text-[#E2E8F0] hover:bg-[#232A38] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FolderInput className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
          导入工程
        </button>

        {probe && (
          <>
            <button
              type="button"
              onClick={onExportProject}
              disabled={isSavingProject}
              title="将当前全部语音标记、分段与封面设置保存为工程文件（Ctrl+S / Cmd+S）"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#2C3342] bg-[#1A1F29] text-[#E2E8F0] hover:bg-[#232A38] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              {isSavingProject ? '正在保存…' : '保存工程'}
            </button>

            {onSaveProjectAs && (
              <button
                type="button"
                onClick={onSaveProjectAs}
                disabled={isSavingProject}
                title="将当前工程另存为新文件或重新选择保存路径（Ctrl+Shift+S / Cmd+Shift+S）"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[#2C3342] bg-[#1A1F29] text-[#E2E8F0] hover:bg-[#232A38] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                另存为
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={onOpenExport}
          disabled={!probe || isExporting}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          {exportCount > 1 ? `保存导出 (${exportCount} 个视频)` : '导出保存视频'}
        </button>
      </div>
    </header>
  );
}
