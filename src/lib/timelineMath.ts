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
  const nextTitle = `${titlePrefix}${segments.length}`;

  if (segments.length === 0) {
    return [{ title: `${titlePrefix}0`, start: 0, end: safeDuration }];
  }

  const lastIndex = segments.length - 1;
  const last = segments[lastIndex];

  // If user already shortened the last segment's end frame, append from last.end to duration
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

  // If playhead sits cleanly inside the last segment, split at playhead frame
  const minSplitGap = Math.max(0.1, 2 / Math.max(1, fps));
  if (
    playheadTime !== undefined &&
    playheadTime > last.start + minSplitGap &&
    playheadTime < last.end - minSplitGap
  ) {
    const splitFrame = timeToFrame(playheadTime, fps);
    const splitTime = frameToTime(
      splitFrame,
      fps,
      last.start + minSplitGap,
      last.end - minSplitGap,
    );
    const updatedLast = { ...last, end: splitTime };
    return [
      ...segments.slice(0, lastIndex),
      updatedLast,
      {
        title: nextTitle,
        start: splitTime,
        end: last.end,
      },
    ];
  }

  // Otherwise split the last segment at its midpoint frame
  const startFrame = timeToFrame(last.start, fps);
  const endFrame = timeToFrame(last.end, fps);
  const midFrame = Math.floor((startFrame + endFrame) / 2);
  const midTime =
    endFrame - startFrame >= 4
      ? frameToTime(midFrame, fps, last.start + 0.05, last.end - 0.05)
      : roundTime((last.start + last.end) / 2);

  if (last.end - midTime < 0.05 || midTime - last.start < 0.05) {
    return [
      ...segments,
      {
        title: nextTitle,
        start: 0,
        end: safeDuration,
      },
    ];
  }

  const updatedLast = { ...last, end: midTime };
  return [
    ...segments.slice(0, lastIndex),
    updatedLast,
    {
      title: nextTitle,
      start: midTime,
      end: last.end,
    },
  ];
}

