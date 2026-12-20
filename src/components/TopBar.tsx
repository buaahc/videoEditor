import { useEffect, useRef, useState } from 'react';
import { Download, FilePlus2, FileText, FolderInput, FolderOpen, Save } from 'lucide-react';
import { formatProjectDisplayName } from '../lib/projectFile.ts';
import { formatTimecode } from '../lib/timelineMath.ts';
import type { VideoProbeInfo } from '../lib/types.ts';

interface TopBarProps {
  probe: VideoProbeInfo | null;
  projectName?: string | null;
  projectPath?: string;
  regionCount: number;
  exportCount?: number;
  isSavingProject?: boolean;
  onReplaceVideo: () => void;
  onImportProject: () => void;
  onExportProject: () => void;
  onSaveProjectAs?: () => void;
  onUpdateProjectPath?: (nextPath: string) => void;
  onOpenExport: () => void;
  isExporting: boolean;
}

export function TopBar({
  probe,
  projectName = null,
  projectPath = '',
  regionCount,
  exportCount = 1,
  isSavingProject = false,
  onReplaceVideo,
  onImportProject,
  onExportProject,
  onSaveProjectAs,
  onUpdateProjectPath,
  onOpenExport,
  isExporting,
}: TopBarProps) {
  const isAudioOnly = probe?.hasVideo === false;
  const displayProjectName = formatProjectDisplayName(projectName);
  const isUnnamedProject = displayProjectName === '未命名';
  const trimmedProjectPath = projectPath.trim();

  const [isPathPopoverOpen, setIsPathPopoverOpen] = useState(false);
  const [pathDraft, setPathDraft] = useState(projectPath);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setPathDraft(projectPath);
  }, [projectPath, projectName]);

  useEffect(() => {
    if (!isPathPopoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsPathPopoverOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [isPathPopoverOpen]);

  const badgeTooltip = trimmedProjectPath
    ? `工程路径：${trimmedProjectPath}\n（点击可修改路径备注；Ctrl+S 保存，Ctrl+Shift+S 另存为）`
    : isUnnamedProject
      ? '当前工程：未命名（保存时请选择文件名，Ctrl+S；点击可备注绝对路径）'
      : `当前工程：${projectName || displayProjectName}\n浏览器安全限制不向网页暴露上层文件夹路径，点击可备注完整路径`;

  const saveDraftPath = () => {
    onUpdateProjectPath?.(pathDraft.trim());
    setIsPathPopoverOpen(false);
  };

  return (
    <header className="h-14 px-6 border-b border-[#242934] bg-[#13161C] flex items-center justify-between gap-6 shrink-0 relative z-30">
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
          <div ref={popoverRef} className="relative hidden sm:block">
            <button
              type="button"
              data-testid="current-project-name"
              title={badgeTooltip}
              onClick={() => {
                setPathDraft(projectPath);
                setIsPathPopoverOpen((prev) => !prev);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs max-w-[180px] min-w-0 transition-colors cursor-pointer ${
                isUnnamedProject
                  ? 'border-dashed border-[#343C4D] bg-[#161921] text-[#94A3B8] hover:border-[#4A5568] hover:text-[#E2E8F0]'
                  : 'border-sky-500/35 bg-sky-500/10 text-sky-200 hover:bg-sky-500/15'
              }`}
            >
              <FileText
                className={`w-3.5 h-3.5 shrink-0 ${
                  isUnnamedProject ? 'text-[#64748B]' : 'text-sky-400'
                }`}
                aria-hidden="true"
              />
              <span className="truncate font-medium">{displayProjectName}</span>
            </button>

            {isPathPopoverOpen && (
              <div
                role="dialog"
                aria-label="工程路径信息"
                className="absolute right-0 mt-2 w-80 rounded-xl border border-[#2C3342] bg-[#151820] shadow-2xl p-3.5 z-50 text-left space-y-2.5"
              >
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[#F1F5F9]">
                    当前工程：{projectName || displayProjectName}
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                    {trimmedProjectPath
                      ? '鼠标悬停工程名或按 Ctrl+S 保存时，将显示下方记录的完整路径：'
                      : '浏览器安全限制不会向网页暴露电脑的上层文件夹路径；如需一眼区分同名工程，可在此粘贴备注完整路径（会随工程保存）：'}
                  </p>
                </div>

                {onUpdateProjectPath ? (
                  <>
                    <input
                      type="text"
                      value={pathDraft}
                      onChange={(e) => setPathDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          saveDraftPath();
                        } else if (e.key === 'Escape') {
                          setIsPathPopoverOpen(false);
                        }
                      }}
                      placeholder={`例如：D:\\剪辑工程\\${projectName || '我的工程.vbproj'}`}
                      className="w-full rounded-lg border border-[#2D3546] bg-[#0F1218] px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] placeholder:text-[#475569] focus:outline-none focus:border-sky-500"
                    />
                    <div className="flex items-center justify-end gap-2">
                      {trimmedProjectPath && (
                        <button
                          type="button"
                          onClick={() => {
                            setPathDraft('');
                            onUpdateProjectPath('');
                            setIsPathPopoverOpen(false);
                          }}
                          className="px-2.5 py-1 text-[11px] rounded-md text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-white/5 cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsPathPopoverOpen(false)}
                        className="px-2.5 py-1 text-[11px] rounded-md border border-[#2C3342] text-[#CBD5E1] hover:bg-[#1E2430] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={saveDraftPath}
                        className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-sky-500 text-slate-950 hover:bg-sky-400 cursor-pointer"
                      >
                        保存路径备注
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] font-mono text-sky-200 break-all bg-[#0F1218] rounded-lg px-2.5 py-1.5 border border-[#242934]">
                    {trimmedProjectPath || projectName || displayProjectName}
                  </p>
                )}
              </div>
            )}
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
