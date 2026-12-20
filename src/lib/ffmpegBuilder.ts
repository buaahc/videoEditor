import {
  clampRegion,
  computeKeptSegments,
  intensityToCutoffHz,
  mergeIntervals,
  projectRegionsToSubrange,
  roundTime,
} from './timelineMath.ts';
import type { AspectFitMode, AudioRegion, ExportAspectRatio } from './types.ts';

export const ASPECT_DIMENSIONS: Record<
  Exclude<ExportAspectRatio, 'original'>,
  { width: number; height: number; label: string }
> = {
  '9:16': { width: 1080, height: 1920, label: '9:16 竖屏 (1080×1920)' },
  '16:9': { width: 1920, height: 1080, label: '16:9 横屏 (1920×1080)' },
  '3:4': { width: 1080, height: 1440, label: '3:4 竖版 (1080×1440)' },
  '4:3': { width: 1440, height: 1080, label: '4:3 横版 (1440×1080)' },
  '1:1': { width: 1080, height: 1080, label: '1:1 正方形 (1080×1080)' },
};

export interface BuildFfmpegOptions {
  inputPath: string;
  outputPath: string;
  duration: number;
  sourceWidth?: number;
  sourceHeight?: number;
  hasVideo?: boolean;
  hasAudio: boolean;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  aspectRatio?: ExportAspectRatio;
  aspectFit?: AspectFitMode;
  coverImagePath?: string;
  replacementAudioPath?: string;
  replacementAudioDuration?: number;
  voiceModeLabel?: string;
}

export interface BuiltFfmpegPlan {
  args: string[];
  isLosslessVideoCopy: boolean;
  summary: string;
  outputDuration: number;
}

function formatNum(n: number): string {
  return roundTime(n).toFixed(3);
}

/**
 * Checks whether the source video dimensions already match the requested export
 * aspect ratio (within 1.5% tolerance) so we avoid needless upscaling and allow
 * lossless stream copy whenever no cuts/subclips require re-encoding.
 */
export function doesSourceMatchAspectRatio(
  aspectRatio?: ExportAspectRatio,
  sourceWidth?: number,
  sourceHeight?: number,
): boolean {
  if (!aspectRatio || aspectRatio === 'original') return true;
  if (!sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) {
    return false;
  }
  const dims = ASPECT_DIMENSIONS[aspectRatio];
  if (!dims) return true;
  const srcRatio = sourceWidth / sourceHeight;
  const dstRatio = dims.width / dims.height;
  return Math.abs(srcRatio - dstRatio) / dstRatio <= 0.015;
}

function buildAspectFilter(
  aspectRatio?: ExportAspectRatio,
  aspectFit: AspectFitMode = 'contain',
  sourceWidth?: number,
  sourceHeight?: number,
): string | null {
  if (!aspectRatio || aspectRatio === 'original') {
    return null;
  }
  if (doesSourceMatchAspectRatio(aspectRatio, sourceWidth, sourceHeight)) {
    return null;
  }
  const dims = ASPECT_DIMENSIONS[aspectRatio];
  if (!dims) return null;
  if (aspectFit === 'cover') {
    return `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase,crop=${dims.width}:${dims.height},setsar=1`;
  }
  return `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease,pad=${dims.width}:${dims.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
}

const COVER_OPENING_HOLD_SECONDS = 0.25;
export const COVER_AI_OPENING_HOLD_SECONDS = 2;

/**
 * Composites a custom cover image onto the opening frames (`t < holdSeconds`) of a video stream
 * so Frame 0 displays the custom cover in Windows Explorer, mobile galleries, Douyin,
 * WeChat, Bilibili, VLC, and HTML5 `<video>`, while keeping audio 100% lip-synced.
 */
function buildCoverOpeningOverlayChain(params: {
  baseVideoLabel: string;
  coverInputIndex: number;
  outputLabel: string;
  aspectRatio?: ExportAspectRatio;
  aspectFit: AspectFitMode;
  hasAspectFilter: boolean;
  sourceWidth?: number;
  sourceHeight?: number;
  holdSeconds?: number;
}): string[] {
  const {
    baseVideoLabel,
    coverInputIndex,
    outputLabel,
    aspectRatio,
    aspectFit,
    hasAspectFilter,
    sourceWidth,
    sourceHeight,
    holdSeconds = COVER_OPENING_HOLD_SECONDS,
  } = params;

  const coverIn = `[${coverInputIndex}:v]`;
  const fitModeScale = (w: number, h: number) =>
    aspectFit === 'cover'
      ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`
      : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;

  let targetW = 0;
  let targetH = 0;
  if (hasAspectFilter && aspectRatio && aspectRatio !== 'original' && ASPECT_DIMENSIONS[aspectRatio]) {
    targetW = ASPECT_DIMENSIONS[aspectRatio].width;
    targetH = ASPECT_DIMENSIONS[aspectRatio].height;
  } else if (sourceWidth && sourceHeight && sourceWidth > 0 && sourceHeight > 0) {
    targetW = Math.max(2, Math.floor(sourceWidth / 2) * 2);
    targetH = Math.max(2, Math.floor(sourceHeight / 2) * 2);
  }

  const holdSec = formatNum(Math.max(0.25, holdSeconds));
  if (targetW > 0 && targetH > 0) {
    return [
      `${coverIn}${fitModeScale(targetW, targetH)}[cover_fit]`,
      `${baseVideoLabel}[cover_fit]overlay=0:0:enable='lt(t,${holdSec})':eof_action=repeat${outputLabel}`,
    ];
  }

  return [
    `${coverIn}${baseVideoLabel}scale2ref=w=iw:h=ih[cover_fit][v_cover_ref]`,
    `[v_cover_ref][cover_fit]overlay=0:0:enable='lt(t,${holdSec})':eof_action=repeat${outputLabel}`,
  ];
}

function buildIntervalGateExpr(intervals: ReadonlyArray<{ start: number; end: number }>): string {
  return intervals.map((iv) => `between(t,${formatNum(iv.start)},${formatNum(iv.end)})`).join('+');
}

function subtractIntervals(
  base: ReadonlyArray<{ start: number; end: number }>,
  excluded: ReadonlyArray<{ start: number; end: number }>,
): Array<{ start: number; end: number }> {
  if (excluded.length === 0) return base.map((iv) => ({ ...iv }));
  let current = base.map((iv) => ({ ...iv }));
  for (const ex of excluded) {
    const next: Array<{ start: number; end: number }> = [];
    for (const iv of current) {
      if (ex.end <= iv.start || ex.start >= iv.end) {
        next.push(iv);
      } else {
        if (iv.start < ex.start) {
          next.push({ start: iv.start, end: ex.start });
        }
        if (ex.end < iv.end) {
          next.push({ start: ex.end, end: iv.end });
        }
      }
    }
    current = next;
  }
  return current.filter((iv) => iv.end - iv.start > 0.001);
}

function buildAudioFilterChain(
  inputLabel: string,
  outputLabel: string,
  duration: number,
  audioRegions: AudioRegion[],
): string {
  const muffleRegions = audioRegions.filter((r) => r.mode === 'muffle');
  const muteRegions = audioRegions.filter((r) => r.mode === 'mute');
  const beepRegions = audioRegions.filter((r) => r.mode === 'beep');

  const steps: string[] = [];
  let currentLabel = inputLabel;

  // 1. Apply muffle using asplit + ungated lowpass + volume gating + amix (compatible with FFmpeg 4.1+,
  //    which lacks timeline `enable` on `lowpass` and `normalize=0` on `amix`).
  if (muffleRegions.length > 0) {
    const groupMap = new Map<
      string,
      { cutoff: number; cascade: boolean; rawIntervals: Array<{ start: number; end: number }> }
    >();
    for (const r of muffleRegions) {
      const clamped = clampRegion(r.start, r.end, duration);
      const cutoff = intensityToCutoffHz(r.intensity);
      const cascade = r.intensity >= 0.55;
      const key = `${cutoff}:${cascade ? 1 : 0}`;
      const existing = groupMap.get(key);
      if (existing) {
        existing.rawIntervals.push(clamped);
      } else {
        groupMap.set(key, { cutoff, cascade, rawIntervals: [clamped] });
      }
    }

    // Sort strongest muffle (lowest cutoff) first so overlapping intervals never double-sum.
    const sortedGroups = Array.from(groupMap.values()).sort((a, b) => a.cutoff - b.cutoff);
    const claimedIntervals: Array<{ start: number; end: number }> = [];
    const activeGroups: Array<{
      cutoff: number;
      cascade: boolean;
      intervals: Array<{ start: number; end: number }>;
    }> = [];

    for (const grp of sortedGroups) {
      const merged = mergeIntervals(grp.rawIntervals);
      const trimmed = subtractIntervals(merged, claimedIntervals);
      if (trimmed.length === 0) continue;
      claimedIntervals.push(...trimmed);
      activeGroups.push({ cutoff: grp.cutoff, cascade: grp.cascade, intervals: trimmed });
    }

    const allMuffleIntervals = mergeIntervals(claimedIntervals);
    if (allMuffleIntervals.length > 0 && activeGroups.length > 0) {
      const totalBranches = activeGroups.length + 1;
      const splitLabels = [
        '[muf_dry]',
        ...activeGroups.map((_, idx) => `[muf_wet_${idx}]`),
      ];
      steps.push(`${currentLabel}asplit=${totalBranches}${splitLabels.join('')}`);

      const allGate = buildIntervalGateExpr(allMuffleIntervals);
      steps.push(`[muf_dry]volume=volume=0:enable='${allGate}'[muf_dry_g]`);

      const mixInputs = ['[muf_dry_g]'];
      activeGroups.forEach((grp, idx) => {
        const filters = [`lowpass=f=${grp.cutoff}:p=2`];
        if (grp.cascade) {
          filters.push(`lowpass=f=${Math.max(150, grp.cutoff - 35)}:p=2`);
        }
        const gate = buildIntervalGateExpr(grp.intervals);
        filters.push(`volume=volume=0.82`);
        filters.push(`volume=volume=0:enable='not(${gate})'`);
        steps.push(`[muf_wet_${idx}]${filters.join(',')}[muf_wet_g_${idx}]`);
        mixInputs.push(`[muf_wet_g_${idx}]`);
      });

      const nextLabel =
        muteRegions.length === 0 && beepRegions.length === 0 ? outputLabel : '[a_muffled]';
      // amix averages across active branches; multiplying by totalBranches restores exact 1:1 level.
      steps.push(
        `${mixInputs.join('')}amix=inputs=${totalBranches}:duration=first,volume=${totalBranches}${nextLabel}`,
      );
      currentLabel = nextLabel;
    }
  }

  // 2. Apply mute + beep silencing inside [start, end]
  const silenceIntervals = mergeIntervals(
    [...muteRegions, ...beepRegions].map((r) => clampRegion(r.start, r.end, duration)),
  );
  if (silenceIntervals.length > 0) {
    const muteFilters = silenceIntervals.map((iv) => {
      const s = formatNum(iv.start);
      const e = formatNum(iv.end);
      return `volume=volume=0:enable='between(t,${s},${e})'`;
    });
    const nextLabel = beepRegions.length === 0 ? outputLabel : '[a_silenced]';
    steps.push(`${currentLabel}${muteFilters.join(',')}${nextLabel}`);
    currentLabel = nextLabel;
  }

  // 3. Mix in 1kHz censor beep strictly during beep regions without altering rest of track
  if (beepRegions.length > 0) {
    const mergedBeeps = mergeIntervals(
      beepRegions.map((r) => clampRegion(r.start, r.end, duration)),
    );
    const gateExpr = buildIntervalGateExpr(mergedBeeps);
    const safeDuration = Math.max(0.1, roundTime(duration));
    steps.push(
      `sine=frequency=1000:sample_rate=44100:duration=${formatNum(safeDuration)}[beep_raw]`,
    );
    steps.push(
      `[beep_raw]aformat=channel_layouts=stereo,volume=0.26,volume=0:enable='not(${gateExpr})'[beep_gated]`,
    );
    // Compatible with FFmpeg 4.1+: compensate amix's 2-input averaging via volume=2.
    steps.push(`${currentLabel}[beep_gated]amix=inputs=2:duration=first,volume=2${outputLabel}`);
  }

  return steps.join(';');
}

function buildAudioToVideoFfmpegArgs(params: {
  baseInputArgs: string[];
  outputPath: string;
  effectiveDuration: number;
  isSubclip: boolean;
  aspectRatio: ExportAspectRatio;
  aspectFit: AspectFitMode;
  cutRegions: AudioRegion[];
  audioRegions: AudioRegion[];
  coverImagePath?: string;
  replacementAudioPath?: string;
  replacementAudioDuration?: number;
  voiceModeLabel?: string;
}): BuiltFfmpegPlan {
  const {
    baseInputArgs,
    outputPath,
    effectiveDuration,
    isSubclip,
    aspectRatio,
    aspectFit,
    cutRegions,
    audioRegions,
    coverImagePath,
    replacementAudioPath,
    replacementAudioDuration,
    voiceModeLabel,
  } = params;

  const targetDims =
    aspectRatio !== 'original' && ASPECT_DIMENSIONS[aspectRatio]
      ? ASPECT_DIMENSIONS[aspectRatio]
      : { width: 1920, height: 1080, label: '原比例默认 (1920×1080)' };

  // Direct AI voiceover + static cover / dark canvas MP4 (no AI images)
  if (replacementAudioPath) {
    const voiceDuration =
      replacementAudioDuration && replacementAudioDuration > 0.1
        ? roundTime(replacementAudioDuration)
        : effectiveDuration;
    const safeOutDuration = Math.max(0.1, roundTime(voiceDuration));
    const staticFps = safeOutDuration > 30 ? 2 : 30;
    const staticPreset = safeOutDuration > 30 ? 'ultrafast' : 'veryfast';
    const inputArgs = ['-y', '-i', replacementAudioPath];
    const filterParts: string[] = [];

    if (coverImagePath) {
      inputArgs.push(
        '-loop',
        '1',
        '-framerate',
        String(staticFps),
        '-t',
        formatNum(safeOutDuration),
        '-i',
        coverImagePath,
      );
      const scaleFilter =
        aspectFit === 'cover'
          ? `scale=${targetDims.width}:${targetDims.height}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${targetDims.height},setsar=1`
          : `scale=${targetDims.width}:${targetDims.height}:force_original_aspect_ratio=decrease,pad=${targetDims.width}:${targetDims.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
      filterParts.push(
        `[1:v]${scaleFilter},fps=${staticFps},trim=duration=${formatNum(safeOutDuration)},setpts=PTS-STARTPTS,format=yuv420p[vout]`,
      );
    } else {
      filterParts.push(
        `color=c=0x0F1115:s=${targetDims.width}x${targetDims.height}:r=${staticFps}:d=${formatNum(safeOutDuration)},format=yuv420p[vout]`,
      );
    }

    const args = [
      ...inputArgs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[vout]',
      '-map',
      '0:a',
      '-c:v',
      'libx264',
      '-preset',
      staticPreset,
      '-tune',
      'stillimage',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-shortest',
      outputPath,
    ];

    const ratioTag =
      aspectRatio === 'original'
        ? `默认 ${targetDims.width}×${targetDims.height}`
        : `${aspectRatio} (${targetDims.width}×${targetDims.height})`;
    const voiceTag = voiceModeLabel || 'AI 配音';
    const summaryParts: string[] = [
      `${voiceTag}合成 MP4（${ratioTag}，不生图）`,
      coverImagePath ? '已使用静态封面图作为视频画面' : '纯深色背景画面直出',
    ];
    if (isSubclip) {
      summaryParts.push('精准分段输出');
    }

    return {
      args,
      isLosslessVideoCopy: false,
      summary: summaryParts.join('，'),
      outputDuration: safeOutDuration,
    };
  }

  const filterParts: string[] = [];
  let outputDuration = effectiveDuration;
  let audioMapLabel = '0:a';

  if (cutRegions.length === 0) {
    if (audioRegions.length > 0) {
      filterParts.push(buildAudioFilterChain('[0:a]', '[aout]', effectiveDuration, audioRegions));
      audioMapLabel = '[aout]';
    }
  } else {
    const keptSegments = computeKeptSegments(effectiveDuration, cutRegions);
    if (keptSegments.length === 0) {
      throw new Error('不能删除整段音频，请至少保留一部分有效内容');
    }
    outputDuration = roundTime(
      keptSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0),
    );

    let audioSourceLabels: string[] = keptSegments.map(() => '[0:a]');
    if (audioRegions.length > 0) {
      filterParts.push(
        buildAudioFilterChain('[0:a]', '[a_filtered]', effectiveDuration, audioRegions),
      );
      if (keptSegments.length > 1) {
        const splitLabels = keptSegments.map((_, idx) => `[af${idx}]`);
        filterParts.push(`[a_filtered]asplit=${keptSegments.length}${splitLabels.join('')}`);
        audioSourceLabels = splitLabels;
      } else {
        audioSourceLabels = ['[a_filtered]'];
      }
    }

    const concatInputs: string[] = [];
    keptSegments.forEach((seg, idx) => {
      const s = formatNum(seg.start);
      const e = formatNum(seg.end);
      filterParts.push(
        `${audioSourceLabels[idx]}atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS[a${idx}]`,
      );
      concatInputs.push(`[a${idx}]`);
    });

    filterParts.push(`${concatInputs.join('')}concat=n=${keptSegments.length}:v=0:a=1[aout]`);
    audioMapLabel = '[aout]';
  }

  const safeOutDuration = Math.max(0.1, roundTime(outputDuration));
  const staticFps = safeOutDuration > 30 ? 2 : 30;
  const staticPreset = safeOutDuration > 30 ? 'ultrafast' : 'veryfast';
  const inputArgs = [...baseInputArgs];

  if (coverImagePath) {
    inputArgs.push(
      '-loop',
      '1',
      '-framerate',
      String(staticFps),
      '-t',
      formatNum(safeOutDuration),
      '-i',
      coverImagePath,
    );
    const scaleFilter =
      aspectFit === 'cover'
        ? `scale=${targetDims.width}:${targetDims.height}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${targetDims.height},setsar=1`
        : `scale=${targetDims.width}:${targetDims.height}:force_original_aspect_ratio=decrease,pad=${targetDims.width}:${targetDims.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
    filterParts.push(
      `[1:v]${scaleFilter},fps=${staticFps},trim=duration=${formatNum(safeOutDuration)},setpts=PTS-STARTPTS,format=yuv420p[vout]`,
    );
  } else {
    filterParts.push(
      `color=c=0x0F1115:s=${targetDims.width}x${targetDims.height}:r=${staticFps}:d=${formatNum(safeOutDuration)},format=yuv420p[vout]`,
    );
  }

  const args = [
    ...inputArgs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-map',
    audioMapLabel,
    '-c:v',
    'libx264',
    '-preset',
    staticPreset,
    '-tune',
    'stillimage',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-shortest',
    outputPath,
  ];

  const ratioTag =
    aspectRatio === 'original'
      ? `默认 ${targetDims.width}×${targetDims.height}`
      : `${aspectRatio} (${targetDims.width}×${targetDims.height})`;
  const summaryParts: string[] = [`音频合成 MP4 视频（${ratioTag}）`];
  if (isSubclip) {
    summaryParts.push('精准分段输出');
  }
  if (cutRegions.length > 0) {
    summaryParts.push(`已剪除 ${cutRegions.length} 处片段`);
  }
  if (audioRegions.length > 0) {
    summaryParts.push(`局部处理 ${audioRegions.length} 处语音`);
  }
  if (coverImagePath) {
    summaryParts.push('已使用封面图作为视频画面');
  }

  return {
    args,
    isLosslessVideoCopy: false,
    summary: summaryParts.join('，'),
    outputDuration,
  };
}

export function buildFfmpegArgs(options: BuildFfmpegOptions): BuiltFfmpegPlan {
  const {
    inputPath,
    outputPath,
    duration,
    sourceWidth,
    sourceHeight,
    hasVideo = true,
    hasAudio,
    regions,
    clipStart,
    clipEnd,
    aspectRatio = 'original',
    aspectFit = 'contain',
    coverImagePath,
    replacementAudioPath,
    replacementAudioDuration,
    voiceModeLabel,
  } = options;

  const isSubclip = clipStart !== undefined && clipEnd !== undefined;
  let effectiveDuration = roundTime(duration);
  let activeRegions: AudioRegion[];

  const inputArgs: string[] = ['-y'];
  if (isSubclip) {
    const safeStart = Math.max(0, roundTime(clipStart));
    const safeEnd = Math.min(roundTime(duration), roundTime(clipEnd));
    if (safeEnd - safeStart < 0.05) {
      throw new Error('分段时长不能小于 0.05 秒');
    }
    effectiveDuration = roundTime(safeEnd - safeStart);
    activeRegions = projectRegionsToSubrange(regions, safeStart, safeEnd);
    inputArgs.push('-ss', formatNum(safeStart), '-t', formatNum(effectiveDuration), '-i', inputPath);
  } else {
    activeRegions = regions.filter((r) => r.mode !== 'bypass');
    inputArgs.push('-i', inputPath);
  }

  const cutRegions = activeRegions.filter((r) => r.mode === 'cut');
  const audioRegions = activeRegions.filter((r) => r.mode !== 'cut');

  // Audio-only input -> always synthesize and export MP4 video honoring aspectRatio & optional cover image
  if (!hasVideo) {
    if (!hasAudio) {
      throw new Error('该文件不包含有效的音轨，无法导出');
    }
    return buildAudioToVideoFfmpegArgs({
      baseInputArgs: inputArgs,
      outputPath,
      effectiveDuration,
      isSubclip,
      aspectRatio,
      aspectFit,
      cutRegions,
      audioRegions,
      coverImagePath,
      replacementAudioPath,
      replacementAudioDuration,
      voiceModeLabel,
    });
  }

  // Video input with AI replacement voiceover (keeps original video footage, no AI images)
  if (replacementAudioPath) {
    const keptSegments =
      cutRegions.length > 0 ? computeKeptSegments(effectiveDuration, cutRegions) : null;
    if (keptSegments && keptSegments.length === 0) {
      throw new Error('不能删除整段视频，请至少保留一部分有效内容');
    }
    const baseVideoDuration = keptSegments
      ? roundTime(keptSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0))
      : effectiveDuration;
    const voiceDuration =
      replacementAudioDuration && replacementAudioDuration > 0.1
        ? roundTime(replacementAudioDuration)
        : baseVideoDuration;
    const padTailSeconds = Math.max(0, roundTime(voiceDuration - baseVideoDuration));
    const videoFilter = buildAspectFilter(aspectRatio, aspectFit, sourceWidth, sourceHeight);

    const replaceInputArgs = [...inputArgs, '-i', replacementAudioPath];
    const audioInputIdx = 1;
    let coverInputIdx = -1;
    if (coverImagePath) {
      coverInputIdx = 2;
      replaceInputArgs.push('-i', coverImagePath);
    }

    const filterParts: string[] = [];
    let currentVideoLabel = '[0:v]';

    if (keptSegments) {
      const concatInputs: string[] = [];
      keptSegments.forEach((seg, idx) => {
        const s = formatNum(seg.start);
        const e = formatNum(seg.end);
        filterParts.push(`[0:v]trim=start=${s}:end=${e},setpts=PTS-STARTPTS[v${idx}]`);
        concatInputs.push(`[v${idx}]`);
      });
      filterParts.push(`${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=0[v_cut]`);
      currentVideoLabel = '[v_cut]';
    }

    const postVideoSteps: string[] = [];
    if (videoFilter) {
      postVideoSteps.push(videoFilter);
    }
    if (padTailSeconds > 0.15) {
      postVideoSteps.push(`tpad=stop_mode=clone:stop_duration=${formatNum(padTailSeconds)}`);
    }

    const needsVideoFilter = Boolean(keptSegments) || postVideoSteps.length > 0 || coverInputIdx >= 0;
    if (postVideoSteps.length > 0) {
      const postOut = coverInputIdx >= 0 ? '[v_pre_cover]' : '[vout]';
      filterParts.push(`${currentVideoLabel}${postVideoSteps.join(',')}${postOut}`);
      currentVideoLabel = postOut;
    }
    if (coverInputIdx >= 0) {
      filterParts.push(
        ...buildCoverOpeningOverlayChain({
          baseVideoLabel: currentVideoLabel,
          coverInputIndex: coverInputIdx,
          outputLabel: '[vout]',
          aspectRatio,
          aspectFit,
          hasAspectFilter: Boolean(videoFilter),
          sourceWidth,
          sourceHeight,
          holdSeconds: COVER_AI_OPENING_HOLD_SECONDS,
        }),
      );
      currentVideoLabel = '[vout]';
    }

    const needsVideoReencode = needsVideoFilter || isSubclip;
    const coverMapArgs =
      coverInputIdx >= 0
        ? ['-map', `${coverInputIdx}:v`, '-c:v:1', 'png', '-disposition:v:1', 'attached_pic']
        : [];
    const vCodecFlag = coverInputIdx >= 0 ? '-c:v:0' : '-c:v';

    const args = [...replaceInputArgs];
    if (filterParts.length > 0) {
      args.push('-filter_complex', filterParts.join(';'));
    }
    args.push('-map', needsVideoFilter ? currentVideoLabel : '0:v');
    args.push('-map', `${audioInputIdx}:a:0`);
    if (needsVideoReencode) {
      args.push(vCodecFlag, 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
    } else {
      args.push(vCodecFlag, 'copy');
    }
    args.push('-c:a', 'aac', '-b:a', '192k', ...coverMapArgs, '-movflags', '+faststart');
    if (coverInputIdx >= 0) {
      // Omit -shortest when mapping a 1-frame attached_pic stream; cap output cleanly to voiceDuration instead.
      args.push('-t', formatNum(Math.max(0.1, roundTime(voiceDuration))));
    } else if (padTailSeconds <= 0.15) {
      args.push('-shortest');
    }
    args.push(outputPath);

    const voiceTag = voiceModeLabel || 'AI 配音';
    const summaryParts = [
      needsVideoReencode ? '保留原视频画面并适配输出' : '原视频画面无损直出',
      `已替换为${voiceTag}（不生图）`,
    ];
    if (coverImagePath) {
      summaryParts.push('已写入首帧封面');
    }

    return {
      args,
      isLosslessVideoCopy: !needsVideoReencode,
      summary: summaryParts.join('，'),
      outputDuration: Math.max(0.1, roundTime(voiceDuration)),
    };
  }

  if (coverImagePath) {
    inputArgs.push('-i', coverImagePath);
  }

  const coverMapArgs = coverImagePath
    ? ['-map', '1:v', '-c:v:1', 'png', '-disposition:v:1', 'attached_pic']
    : [];

  const videoFilter = buildAspectFilter(aspectRatio, aspectFit, sourceWidth, sourceHeight);
  const hasCoverBurn = Boolean(coverImagePath);
  const needsVideoReencode =
    isSubclip || cutRegions.length > 0 || Boolean(videoFilter) || hasCoverBurn;

  // Pure full-video stream copy when no edits, no aspect conversion, no cover, and not a subclip
  if (!needsVideoReencode && (!hasAudio || audioRegions.length === 0)) {
    return {
      args: [...inputArgs, '-c', 'copy', '-movflags', '+faststart', outputPath],
      isLosslessVideoCopy: true,
      summary:
        regions.length > 0
          ? '所有区间均设为“不处理（恢复原样）”，原样无损拷贝导出'
          : '未添加处理区间，原样无损拷贝导出',
      outputDuration: effectiveDuration,
    };
  }

  // Case 1: No cut segments (optional aspect filter, optional subclip, optional audio filter, optional cover)
  if (cutRegions.length === 0) {
    const filterParts: string[] = [];
    let mappedVideoLabel = '0:v';

    if (videoFilter && hasCoverBurn) {
      filterParts.push(`[0:v]${videoFilter}[v_base]`);
      filterParts.push(
        ...buildCoverOpeningOverlayChain({
          baseVideoLabel: '[v_base]',
          coverInputIndex: 1,
          outputLabel: '[vout]',
          aspectRatio,
          aspectFit,
          hasAspectFilter: true,
          sourceWidth,
          sourceHeight,
        }),
      );
      mappedVideoLabel = '[vout]';
    } else if (videoFilter) {
      filterParts.push(`[0:v]${videoFilter}[vout]`);
      mappedVideoLabel = '[vout]';
    } else if (hasCoverBurn) {
      filterParts.push(
        ...buildCoverOpeningOverlayChain({
          baseVideoLabel: '[0:v]',
          coverInputIndex: 1,
          outputLabel: '[vout]',
          aspectRatio,
          aspectFit,
          hasAspectFilter: false,
          sourceWidth,
          sourceHeight,
        }),
      );
      mappedVideoLabel = '[vout]';
    }

    const applyAudioFilter = hasAudio && audioRegions.length > 0;
    if (applyAudioFilter) {
      filterParts.push(buildAudioFilterChain('[0:a]', '[aout]', effectiveDuration, audioRegions));
    }

    const args = [...inputArgs];
    if (filterParts.length > 0) {
      args.push('-filter_complex', filterParts.join(';'));
    }

    args.push('-map', mappedVideoLabel);
    if (hasAudio) {
      args.push('-map', applyAudioFilter ? '[aout]' : '0:a');
    } else {
      args.push('-an');
    }

    const vCodecFlag = coverImagePath ? '-c:v:0' : '-c:v';
    if (needsVideoReencode) {
      args.push(vCodecFlag, 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
    } else {
      args.push(vCodecFlag, 'copy');
    }

    if (hasAudio) {
      if (applyAudioFilter || isSubclip) {
        args.push('-c:a', 'aac', '-b:a', '192k');
      } else {
        args.push('-c:a', 'copy');
      }
    }

    args.push(...coverMapArgs, '-movflags', '+faststart', outputPath);

    const summaryParts: string[] = [];
    summaryParts.push(needsVideoReencode ? '精准分段/比例适配输出' : '画面无损直出（-c:v copy）');
    if (applyAudioFilter) {
      summaryParts.push(`局部处理 ${audioRegions.length} 处语音`);
    }
    if (coverImagePath) {
      summaryParts.push('已写入首帧封面');
    }

    return {
      args,
      isLosslessVideoCopy: !needsVideoReencode,
      summary: summaryParts.join('，'),
      outputDuration: effectiveDuration,
    };
  }

  // Case 2: Cut segments exist (trim + concat, optional aspect filter, optional audio edits, optional cover)
  const keptSegments = computeKeptSegments(effectiveDuration, cutRegions);
  if (keptSegments.length === 0) {
    throw new Error('不能删除整段视频，请至少保留一部分有效内容');
  }

  const outputDuration = roundTime(
    keptSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0),
  );

  const filterParts: string[] = [];
  let audioSourceLabels: string[] = keptSegments.map(() => '[0:a]');

  if (hasAudio && audioRegions.length > 0) {
    filterParts.push(buildAudioFilterChain('[0:a]', '[a_filtered]', effectiveDuration, audioRegions));
    if (keptSegments.length > 1) {
      const splitLabels = keptSegments.map((_, idx) => `[af${idx}]`);
      filterParts.push(`[a_filtered]asplit=${keptSegments.length}${splitLabels.join('')}`);
      audioSourceLabels = splitLabels;
    } else {
      audioSourceLabels = ['[a_filtered]'];
    }
  }

  const concatInputs: string[] = [];
  keptSegments.forEach((seg, idx) => {
    const s = formatNum(seg.start);
    const e = formatNum(seg.end);
    filterParts.push(`[0:v]trim=start=${s}:end=${e},setpts=PTS-STARTPTS[v${idx}]`);
    concatInputs.push(`[v${idx}]`);
    if (hasAudio) {
      filterParts.push(
        `${audioSourceLabels[idx]}atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS[a${idx}]`,
      );
      concatInputs.push(`[a${idx}]`);
    }
  });

  const videoConcatLabel = videoFilter || hasCoverBurn ? '[v_concat]' : '[vout]';
  if (hasAudio) {
    filterParts.push(
      `${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=1${videoConcatLabel}[aout]`,
    );
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=0${videoConcatLabel}`);
  }

  let preCoverLabel = videoConcatLabel;
  if (videoFilter) {
    const afterAspectLabel = hasCoverBurn ? '[v_scaled]' : '[vout]';
    filterParts.push(`${videoConcatLabel}${videoFilter}${afterAspectLabel}`);
    preCoverLabel = afterAspectLabel;
  }

  if (hasCoverBurn) {
    filterParts.push(
      ...buildCoverOpeningOverlayChain({
        baseVideoLabel: preCoverLabel,
        coverInputIndex: 1,
        outputLabel: '[vout]',
        aspectRatio,
        aspectFit,
        hasAspectFilter: Boolean(videoFilter),
        sourceWidth,
        sourceHeight,
      }),
    );
  }

  const args = [
    ...inputArgs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    ...(hasAudio ? ['-map', '[aout]'] : ['-an']),
    coverImagePath ? '-c:v:0' : '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    ...coverMapArgs,
    '-movflags',
    '+faststart',
    outputPath,
  ];

  const blurNote =
    audioRegions.length > 0 ? `并局部处理 ${audioRegions.length} 处语音` : '其余内容完整保留';
  const coverNote = hasCoverBurn ? '，已写入首帧封面' : '';

  return {
    args,
    isLosslessVideoCopy: false,
    summary: `已剪除 ${cutRegions.length} 处片段（${blurNote}），无缝拼接导出${coverNote}`,
    outputDuration,
  };
}

export interface BuildSegmentAudioOptions {
  inputPath: string;
  outputAudioPath: string;
  duration: number;
  hasAudio: boolean;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
}

export function buildSegmentProcessedAudioArgs(options: BuildSegmentAudioOptions): {
  args: string[];
  outputDuration: number;
} {
  const {
    inputPath,
    outputAudioPath,
    duration,
    hasAudio,
    regions,
    clipStart,
    clipEnd,
  } = options;

  if (!hasAudio) {
    throw new Error('该音视频文件不包含有效的音轨，无法基于语音生成纪录片画面');
  }

  const isSubclip = clipStart !== undefined && clipEnd !== undefined;
  let effectiveDuration = roundTime(duration);
  let activeRegions: AudioRegion[];

  const inputArgs: string[] = ['-y'];
  if (isSubclip) {
    const safeStart = Math.max(0, roundTime(clipStart));
    const safeEnd = Math.min(roundTime(duration), roundTime(clipEnd));
    if (safeEnd - safeStart < 0.05) {
      throw new Error('选段时长不能小于 0.05 秒');
    }
    effectiveDuration = roundTime(safeEnd - safeStart);
    activeRegions = projectRegionsToSubrange(regions, safeStart, safeEnd);
    inputArgs.push('-ss', formatNum(safeStart), '-t', formatNum(effectiveDuration), '-i', inputPath);
  } else {
    activeRegions = regions.filter((r) => r.mode !== 'bypass');
    inputArgs.push('-i', inputPath);
  }

  const cutRegions = activeRegions.filter((r) => r.mode === 'cut');
  const audioRegions = activeRegions.filter((r) => r.mode !== 'cut');

  if (cutRegions.length === 0) {
    if (audioRegions.length === 0) {
      return {
        args: [...inputArgs, '-vn', '-c:a', 'aac', '-b:a', '192k', outputAudioPath],
        outputDuration: effectiveDuration,
      };
    }

    const audioChain = buildAudioFilterChain('[0:a]', '[aout]', effectiveDuration, audioRegions);
    return {
      args: [
        ...inputArgs,
        '-vn',
        '-filter_complex',
        audioChain,
        '-map',
        '[aout]',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        outputAudioPath,
      ],
      outputDuration: effectiveDuration,
    };
  }

  const keptSegments = computeKeptSegments(effectiveDuration, cutRegions);
  if (keptSegments.length === 0) {
    throw new Error('该选段已被全部剪除，请至少保留一部分有效语音内容');
  }

  const outputDuration = roundTime(
    keptSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0),
  );
  const filterParts: string[] = [];

  let audioSourceLabels: string[] = keptSegments.map(() => '[0:a]');
  if (audioRegions.length > 0) {
    filterParts.push(
      buildAudioFilterChain('[0:a]', '[a_filtered]', effectiveDuration, audioRegions),
    );
    if (keptSegments.length > 1) {
      const splitLabels = keptSegments.map((_, idx) => `[af${idx}]`);
      filterParts.push(`[a_filtered]asplit=${keptSegments.length}${splitLabels.join('')}`);
      audioSourceLabels = splitLabels;
    } else {
      audioSourceLabels = ['[a_filtered]'];
    }
  }

  const concatInputs: string[] = [];
  keptSegments.forEach((seg, idx) => {
    const s = formatNum(seg.start);
    const e = formatNum(seg.end);
    filterParts.push(
      `${audioSourceLabels[idx]}atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS[a${idx}]`,
    );
    concatInputs.push(`[a${idx}]`);
  });

  filterParts.push(`${concatInputs.join('')}concat=n=${keptSegments.length}:v=0:a=1[aout]`);

  return {
    args: [
      ...inputArgs,
      '-vn',
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[aout]',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      outputAudioPath,
    ],
    outputDuration,
  };
}

