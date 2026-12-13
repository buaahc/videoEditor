export const DEFAULT_WAVEFORM_BARS = 900;

/**
 * Downsamples mono float32 PCM samples into normalized 0.04..1.0 waveform bar peaks.
 */
export function computeWaveformPeaksFromFloat32(
  samples: Float32Array,
  targetBars = DEFAULT_WAVEFORM_BARS,
): number[] {
  const barCount = Math.max(16, Math.min(4000, Math.round(targetBars)));
  if (!samples || samples.length === 0) {
    return new Array(barCount).fill(0.08);
  }

  const totalSamples = samples.length;
  const rawPeaks = new Array<number>(barCount);
  let maxPeak = 0.001;

  for (let i = 0; i < barCount; i += 1) {
    const startIdx = Math.floor((i * totalSamples) / barCount);
    const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) * totalSamples) / barCount));
    const stride = Math.max(1, Math.floor((endIdx - startIdx) / 64));
    let peak = 0;
    for (let j = startIdx; j < endIdx && j < totalSamples; j += stride) {
      const abs = Math.abs(samples[j]);
      if (abs > peak) peak = abs;
    }
    rawPeaks[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  return rawPeaks.map((p) => {
    const normalized = p / maxPeak;
    return Math.round(Math.max(0.04, Math.min(1, normalized)) * 1000) / 1000;
  });
}

/**
 * Resolves a safe MIME type for a media file path based on its extension.
 */
export function resolveMediaMimeType(filePath: string): string {
  const lower = (filePath || '').toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio/mp4';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return 'application/octet-stream';
}
