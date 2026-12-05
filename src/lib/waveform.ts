export interface WaveformData {
  peaks: number[];
  duration: number;
  hasAudio: boolean;
}

export async function extractWaveformFromUrl(
  url: string,
  targetBars = 900,
): Promise<WaveformData> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return { peaks: new Array(targetBars).fill(0.08), duration: 0, hasAudio: false };
    }
    const arrayBuffer = await response.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      return { peaks: new Array(targetBars).fill(0.15), duration: 0, hasAudio: true };
    }
    const ctx = new AudioCtx();
    try {
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
      const channelData = audioBuffer.getChannelData(0);
      const totalSamples = channelData.length;
      const step = Math.max(1, Math.floor(totalSamples / targetBars));
      const peaks: number[] = [];

      let maxPeak = 0.001;
      for (let i = 0; i < targetBars; i++) {
        const startIdx = i * step;
        const endIdx = Math.min(totalSamples, startIdx + step);
        let peak = 0;
        for (let j = startIdx; j < endIdx; j += Math.max(1, Math.floor((endIdx - startIdx) / 32))) {
          const abs = Math.abs(channelData[j]);
          if (abs > peak) peak = abs;
        }
        peaks.push(peak);
        if (peak > maxPeak) maxPeak = peak;
      }

      // Normalize peaks to 0.04..1.0 for crisp timeline legibility
      const normalized = peaks.map((p) => Math.max(0.04, Math.min(1, p / maxPeak)));
      return {
        peaks: normalized,
        duration: audioBuffer.duration,
        hasAudio: true,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch {
    return { peaks: new Array(targetBars).fill(0.12), duration: 0, hasAudio: true };
  }
}
