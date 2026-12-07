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
  hasVideo?: boolean;
  hasAudio: boolean;
  regions: AudioRegion[];
  clipStart?: number;
  clipEnd?: number;
  aspectRatio?: ExportAspectRatio;
  aspectFit?: AspectFitMode;
  coverImagePath?: string;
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

function buildAspectFilter(
  aspectRatio?: ExportAspectRatio,
  aspectFit: AspectFitMode = 'contain',
): string | null {
  if (!aspectRatio || aspectRatio === 'original') {
    return null;
  }
  const dims = ASPECT_DIMENSIONS[aspectRatio];
  if (!dims) return null;
  if (aspectFit === 'cover') {
    return `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase,crop=${dims.width}:${dims.height},setsar=1`;
  }
  return `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease,pad=${dims.width}:${dims.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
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

  // 1. Apply muffle (cascaded lowpass + gentle level softening) strictly inside [start, end]
  if (muffleRegions.length > 0) {
    const muffleFilters: string[] = [];
    for (const r of muffleRegions) {
      const { start, end } = clampRegion(r.start, r.end, duration);
      const s = formatNum(start);
      const e = formatNum(end);
      const cutoff = intensityToCutoffHz(r.intensity);
      muffleFilters.push(`lowpass=f=${cutoff}:p=2:enable='between(t,${s},${e})'`);
      if (r.intensity >= 0.55) {
        muffleFilters.push(
          `lowpass=f=${Math.max(150, cutoff - 35)}:p=2:enable='between(t,${s},${e})'`,
        );
      }
      muffleFilters.push(`volume=volume=0.82:enable='between(t,${s},${e})'`);
    }
    const nextLabel = muteRegions.length === 0 && beepRegions.length === 0 ? outputLabel : '[a_muffled]';
    steps.push(`${currentLabel}${muffleFilters.join(',')}${nextLabel}`);
    currentLabel = nextLabel;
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
    const gateExpr = mergedBeeps
      .map((iv) => `between(t,${formatNum(iv.start)},${formatNum(iv.end)})`)
      .join('+');
    const safeDuration = Math.max(0.1, roundTime(duration));
    steps.push(
      `sine=frequency=1000:sample_rate=44100:duration=${formatNum(safeDuration)}[beep_raw]`,
    );
    steps.push(
      `[beep_raw]aformat=channel_layouts=stereo,volume=0.26,volume=0:enable='not(${gateExpr})'[beep_gated]`,
    );
    steps.push(
      `${currentLabel}[beep_gated]amix=inputs=2:duration=first:normalize=0${outputLabel}`,
    );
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
  } = params;

  const targetDims =
    aspectRatio !== 'original' && ASPECT_DIMENSIONS[aspectRatio]
      ? ASPECT_DIMENSIONS[aspectRatio]
      : { width: 1920, height: 1080, label: '原比例默认 (1920×1080)' };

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
  const inputArgs = [...baseInputArgs];

  if (coverImagePath) {
    inputArgs.push(
      '-loop',
      '1',
      '-framerate',
      '30',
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
      `[1:v]${scaleFilter},fps=30,trim=duration=${formatNum(safeOutDuration)},setpts=PTS-STARTPTS,format=yuv420p[vout]`,
    );
  } else {
    filterParts.push(
      `color=c=0x0F1115:s=${targetDims.width}x${targetDims.height}:r=30:d=${formatNum(safeOutDuration)},format=yuv420p[vout]`,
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
    'veryfast',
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
    hasVideo = true,
    hasAudio,
    regions,
    clipStart,
    clipEnd,
    aspectRatio = 'original',
    aspectFit = 'contain',
    coverImagePath,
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
    });
  }

  if (coverImagePath) {
    inputArgs.push('-i', coverImagePath);
  }

  const coverMapArgs = coverImagePath
    ? ['-map', '1:v', '-c:v:1', 'png', '-disposition:v:1', 'attached_pic']
    : [];

  const videoFilter = buildAspectFilter(aspectRatio, aspectFit);
  const needsVideoReencode = isSubclip || cutRegions.length > 0 || Boolean(videoFilter);

  // Pure full-video stream copy when no edits, no aspect conversion, and not a subclip
  if (!needsVideoReencode && (!hasAudio || audioRegions.length === 0)) {
    if (!coverImagePath) {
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

    return {
      args: [
        ...inputArgs,
        '-map',
        '0:v',
        ...(hasAudio ? ['-map', '0:a', '-c:a', 'copy'] : ['-an']),
        '-c:v:0',
        'copy',
        ...coverMapArgs,
        '-movflags',
        '+faststart',
        outputPath,
      ],
      isLosslessVideoCopy: true,
      summary: '原画无损直出并嵌入封面图',
      outputDuration: effectiveDuration,
    };
  }

  // Case 1: No cut segments (optional aspect filter, optional subclip, optional audio filter, optional cover)
  if (cutRegions.length === 0) {
    const filterParts: string[] = [];
    if (videoFilter) {
      filterParts.push(`[0:v]${videoFilter}[vout]`);
    }
    const applyAudioFilter = hasAudio && audioRegions.length > 0;
    if (applyAudioFilter) {
      filterParts.push(buildAudioFilterChain('[0:a]', '[aout]', effectiveDuration, audioRegions));
    }

    const args = [...inputArgs];
    if (filterParts.length > 0) {
      args.push('-filter_complex', filterParts.join(';'));
    }

    args.push('-map', videoFilter ? '[vout]' : '0:v');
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
      summaryParts.push('已嵌入封面');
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

  const videoConcatLabel = videoFilter ? '[v_concat]' : '[vout]';
  if (hasAudio) {
    filterParts.push(
      `${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=1${videoConcatLabel}[aout]`,
    );
  } else {
    filterParts.push(`${concatInputs.join('')}concat=n=${keptSegments.length}:v=1:a=0${videoConcatLabel}`);
  }

  if (videoFilter) {
    filterParts.push(`${videoConcatLabel}${videoFilter}[vout]`);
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

  return {
    args,
    isLosslessVideoCopy: false,
    summary: `已剪除 ${cutRegions.length} 处片段（${blurNote}），无缝拼接导出`,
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

