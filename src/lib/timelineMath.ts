import type { AudioRegion, TranscriptSegment } from './types.ts';

export interface TimeInterval {
  start: number;
  end: number;
}

const MIN_REGION_DURATION = 0.05;

export function roundTime(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function timeToFrame(seconds: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round(seconds * safeFps);
}

export function frameToTime(
  frame: number,
  fps: number,
  minTime = 0,
  maxTime = Number.POSITIVE_INFINITY,
): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeFrame = Number.isFinite(frame) && frame >= 0 ? Math.round(frame) : 0;
  const raw = safeFrame / safeFps;
  const clamped = Math.max(minTime, Math.min(maxTime, raw));
  return roundTime(clamped);
}

export const AUDIO_WHEEL_STEP_SECONDS = 0.04;

export function stepTimeValue(
  current: number | null,
  deltaSteps: number,
  stepSeconds = AUDIO_WHEEL_STEP_SECONDS,
  minTime = 0,
  maxTime = Number.POSITIVE_INFINITY,
): number {
  const safeStep = Number.isFinite(stepSeconds) && stepSeconds > 0 ? stepSeconds : AUDIO_WHEEL_STEP_SECONDS;
  const safeMax = Math.max(minTime, maxTime);
  const base = current !== null && Number.isFinite(current) ? current : minTime;
  const next = roundTime(base + deltaSteps * safeStep);
  return roundTime(Math.max(minTime, Math.min(safeMax, next)));
}

export function applyRangeToSegmentBounds(
  rawStart: number,
  rawEnd: number,
  duration: number,
  fps: number,
): TimeInterval {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 25;
  const minGap = Math.max(0.04, roundTime(1 / safeFps));
  return clampRegion(rawStart, rawEnd, duration, minGap);
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00.00';
  }
  const totalCs = Math.round(seconds * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60);
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;

  const pad2 = (n: number) => n.toString().padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad2(remMin)}:${pad2(sec)}.${pad2(cs)}`;
  }
  return `${pad2(remMin)}:${pad2(sec)}.${pad2(cs)}`;
}

export function parseTimecode(input: string): number | null {
  const trimmed = input
    .trim()
    .replace(/：/g, ':')
    .replace(/。/g, '.');
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const parts = trimmed.split(':');
  if (parts.length === 2) {
    const min = Number(parts[0]);
    const sec = Number(parts[1]);
    if (Number.isFinite(min) && Number.isFinite(sec) && min >= 0 && sec >= 0) {
      return roundTime(min * 60 + sec);
    }
  }
  if (parts.length === 3) {
    const hrs = Number(parts[0]);
    const min = Number(parts[1]);
    const sec = Number(parts[2]);
    if (
      Number.isFinite(hrs) &&
      Number.isFinite(min) &&
      Number.isFinite(sec) &&
      hrs >= 0 &&
      min >= 0 &&
      sec >= 0
    ) {
      return roundTime(hrs * 3600 + min * 60 + sec);
    }
  }
  return null;
}

export function clampRegion(
  rawStart: number,
  rawEnd: number,
  duration: number,
  minLen = MIN_REGION_DURATION,
): TimeInterval {
  const safeDuration = Math.max(minLen, duration);
  const orderedStart = Math.min(rawStart, rawEnd);
  const orderedEnd = Math.max(rawStart, rawEnd);

  let start = Math.max(0, Math.min(orderedStart, safeDuration - minLen));
  let end = Math.min(safeDuration, Math.max(orderedEnd, start + minLen));

  if (end - start < minLen - 1e-6) {
    start = Math.max(0, safeDuration - minLen);
    end = safeDuration;
  }
  return {
    start: roundTime(start),
    end: roundTime(end),
  };
}

export function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals]
    .filter((item) => item.end > item.start)
    .sort((a, b) => a.start - b.start);

  if (sorted.length === 0) return [];
  const merged: TimeInterval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end + 0.01) {
      last.end = Math.max(last.end, current.end);
    } else {
      merged.push({ ...current });
    }
  }
  return merged.map((item) => ({
    start: roundTime(item.start),
    end: roundTime(item.end),
  }));
}

export function computeKeptSegments(
  duration: number,
  cutRegions: TimeInterval[],
): TimeInterval[] {
  if (duration <= 0) return [];
  const clamped = cutRegions.map((r) => clampRegion(r.start, r.end, duration));
  const mergedCuts = mergeIntervals(clamped);
  if (mergedCuts.length === 0) {
    return [{ start: 0, end: roundTime(duration) }];
  }

  const kept: TimeInterval[] = [];
  let cursor = 0;
  for (const cut of mergedCuts) {
    if (cut.start - cursor > 0.02) {
      kept.push({ start: roundTime(cursor), end: roundTime(cut.start) });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (duration - cursor > 0.02) {
    kept.push({ start: roundTime(cursor), end: roundTime(duration) });
  }
  return kept;
}

export function computeOutputDuration(duration: number, regions: AudioRegion[]): number {
  const cutRegions = regions.filter((r) => r.mode === 'cut');
  const kept = computeKeptSegments(duration, cutRegions);
  return roundTime(kept.reduce((sum, seg) => sum + (seg.end - seg.start), 0));
}

export function getActiveRegionAtTime(
  time: number,
  regions: AudioRegion[],
): AudioRegion | null {
  for (const region of regions) {
    if (region.mode !== 'bypass' && time >= region.start && time <= region.end) {
      return region;
    }
  }
  return null;
}

export type CutPlaybackAction =
  | { type: 'none' }
  | { type: 'seek'; targetTime: number }
  | { type: 'pause'; reason: 'end-of-kept' | 'all-cut' };

export function resolveCutPlaybackAction(params: {
  currentTime: number;
  duration: number;
  regions: AudioRegion[];
  previewProcessed: boolean;
  disableCutSkip: boolean;
  isInitialPlay: boolean;
  ended?: boolean;
  rangeStart?: number;
  rangeEnd?: number;
}): CutPlaybackAction {
  const {
    currentTime,
    duration,
    regions,
    previewProcessed,
    disableCutSkip,
    isInitialPlay,
    ended = false,
    rangeStart,
    rangeEnd,
  } = params;

  const dur = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const minBound = rangeStart !== undefined && Number.isFinite(rangeStart)
    ? Math.max(0, rangeStart)
    : 0;
  const maxBound = rangeEnd !== undefined && Number.isFinite(rangeEnd)
    ? Math.min(dur, Math.max(minBound, rangeEnd))
    : dur;
  const atEnd =
    ended ||
    (Number.isFinite(maxBound) &&
      maxBound - minBound > 0.2 &&
      currentTime >= maxBound - 0.05);

  if (!previewProcessed || disableCutSkip) {
    if (isInitialPlay && atEnd) {
      return { type: 'seek', targetTime: roundTime(minBound) };
    }
    return { type: 'none' };
  }

  const cutIntervals = mergeIntervals(
    regions
      .filter((r) => r.mode === 'cut')
      .map((r) => ({
        start: Math.max(0, r.start),
        end: Number.isFinite(dur) ? Math.min(dur, r.end) : r.end,
      })),
  );

  if (cutIntervals.length === 0) {
    if (isInitialPlay && atEnd) {
      return { type: 'seek', targetTime: roundTime(minBound) };
    }
    return { type: 'none' };
  }

  let firstKeptStart = roundTime(minBound);
  for (const cut of cutIntervals) {
    if (cut.start <= firstKeptStart + 0.15 && cut.end > firstKeptStart) {
      firstKeptStart = roundTime(cut.end + 0.02);
    }
  }

  if (isInitialPlay && atEnd) {
    if (firstKeptStart < maxBound - 0.05) {
      return { type: 'seek', targetTime: firstKeptStart };
    }
    return { type: 'pause', reason: 'all-cut' };
  }

  const activeCut = cutIntervals.find(
    (c) => currentTime >= c.start - 0.005 && currentTime <= c.end + 0.005,
  );
  if (!activeCut) {
    return { type: 'none' };
  }

  const nextTime = Math.min(dur, roundTime(activeCut.end + 0.02));
  if (nextTime > currentTime + 0.01 && nextTime < maxBound - 0.05) {
    return { type: 'seek', targetTime: nextTime };
  }

  if (isInitialPlay) {
    if (firstKeptStart < activeCut.start - 0.05 && firstKeptStart < maxBound - 0.05) {
      return { type: 'seek', targetTime: firstKeptStart };
    }
    return { type: 'pause', reason: 'all-cut' };
  }

  return { type: 'pause', reason: 'end-of-kept' };
}

export function findKeywordMatches(
  segments: TranscriptSegment[],
  query: string,
): TranscriptSegment[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return segments;
  return segments.filter((seg) => seg.text.toLowerCase().includes(needle));
}

export function intensityToCutoffHz(intensity: number): number {
  const clamped = Math.max(0.1, Math.min(1, intensity));
  // Maps 0.1 -> 460Hz (mild muffle) down to 1.0 -> 170Hz (heavy voice blur)
  return Math.round(492 - clamped * 322);
}

export function buildEqualSplitSegments(
  duration: number,
  count: number,
): Array<{ title: string; start: number; end: number }> {
  const safeDuration = Math.max(0.1, roundTime(duration));
  const safeCount = Math.max(1, Math.min(20, Math.floor(count)));
  const step = safeDuration / safeCount;
  const result: Array<{ title: string; start: number; end: number }> = [];

  for (let i = 0; i < safeCount; i++) {
    const start = i === 0 ? 0 : roundTime(i * step);
    const end = i === safeCount - 1 ? safeDuration : roundTime((i + 1) * step);
    if (end - start >= 0.05) {
      result.push({
        title: `片段_${i + 1}`,
        start,
        end,
      });
    }
  }
  return result;
}

export function projectRegionsToSubrange(
  regions: AudioRegion[],
  rangeStart: number,
  rangeEnd: number,
): AudioRegion[] {
  const safeStart = Math.max(0, rangeStart);
  const safeEnd = Math.max(safeStart, rangeEnd);
  const out: AudioRegion[] = [];

  for (const r of regions) {
    if (r.mode === 'bypass') continue;
    const overlapStart = Math.max(safeStart, r.start);
    const overlapEnd = Math.min(safeEnd, r.end);
    if (overlapEnd - overlapStart >= 0.05) {
      out.push({
        ...r,
        start: roundTime(overlapStart - safeStart),
        end: roundTime(overlapEnd - safeStart),
      });
    }
  }
  return out;
}

export function appendSplitSegment<
  T extends { title: string; start: number; end: number },
>(
  segments: T[],
  duration: number,
  fps: number,
  playheadTime?: number,
  titlePrefix = '视频',
): Array<T | { title: string; start: number; end: number }> {
  const safeDuration = Math.max(0.1, roundTime(duration));

  if (segments.length === 0) {
    return [{ title: `${titlePrefix}0`, start: 0, end: safeDuration }];
  }

  // Pick a non-colliding sequential index (e.g., 视频0, 视频1 -> 视频2; 视频0, 视频2 -> 视频3)
  let maxIndex = segments.length - 1;
  const escapedPrefix = titlePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const titleRegex = new RegExp(`^${escapedPrefix}(\\d+)$`);
  for (const seg of segments) {
    const m = seg.title.trim().match(titleRegex);
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed) && parsed > maxIndex) {
        maxIndex = parsed;
      }
    }
  }
  const nextTitle = `${titlePrefix}${maxIndex + 1}`;

  const last = segments[segments.length - 1];

  // Never mutate any existing segment's start/end frames.
  // If the last segment ends before media end, seamlessly start the new segment at last.end.
  if (last.end < safeDuration - 0.15) {
    return [
      ...segments,
      {
        title: nextTitle,
        start: roundTime(last.end),
        end: safeDuration,
      },
    ];
  }

  // Otherwise keep all existing segments untouched and initialize the new segment
  // at the current playhead (if strictly inside the timeline) or full range [0, duration].
  const minTailGap = Math.max(0.1, 2 / Math.max(1, fps));
  if (
    playheadTime !== undefined &&
    Number.isFinite(playheadTime) &&
    playheadTime > 0.05 &&
    playheadTime < safeDuration - minTailGap
  ) {
    const startFrame = timeToFrame(playheadTime, fps);
    const startTime = frameToTime(startFrame, fps, 0, safeDuration - minTailGap);
    return [
      ...segments,
      {
        title: nextTitle,
        start: startTime,
        end: safeDuration,
      },
    ];
  }

  return [
    ...segments,
    {
      title: nextTitle,
      start: 0,
      end: safeDuration,
    },
  ];
}

