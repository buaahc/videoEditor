/**
 * Parses FFmpeg `-progress pipe:1` lines into a normalized percentage (0..99)
 * relative to the expected output duration in seconds.
 */
export function parseFfmpegProgressLine(line: string, targetDurationSec: number): number | null {
  if (!Number.isFinite(targetDurationSec) || targetDurationSec <= 0.05) {
    return null;
  }
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('out_time_us=')) {
    const us = Number(trimmed.slice('out_time_us='.length));
    if (!Number.isFinite(us) || us < 0) return null;
    const secs = us / 1_000_000;
    return Math.max(0, Math.min(99, Math.round((secs / targetDurationSec) * 100)));
  }

  if (trimmed.startsWith('out_time_ms=')) {
    // FFmpeg's out_time_ms is actually microseconds in modern builds
    const us = Number(trimmed.slice('out_time_ms='.length));
    if (!Number.isFinite(us) || us < 0) return null;
    const secs = us / 1_000_000;
    return Math.max(0, Math.min(99, Math.round((secs / targetDurationSec) * 100)));
  }

  if (trimmed.startsWith('out_time=')) {
    const raw = trimmed.slice('out_time='.length);
    const match = raw.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    if (!match) return null;
    const secs = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    if (!Number.isFinite(secs) || secs < 0) return null;
    return Math.max(0, Math.min(99, Math.round((secs / targetDurationSec) * 100)));
  }

  return null;
}

export function computeBatchOverallProgress(
  completedItems: number,
  totalItems: number,
  currentItemPct: number,
): number {
  const safeTotal = Math.max(1, totalItems);
  const safeCompleted = Math.max(0, Math.min(safeTotal, completedItems));
  const safeItem = Math.max(0, Math.min(100, currentItemPct));
  return Math.max(
    1,
    Math.min(99, Math.round(((safeCompleted + safeItem / 100) / safeTotal) * 100)),
  );
}

export interface PollRetryDecision {
  delayMs: number;
  shouldAbort: boolean;
  isRateLimited: boolean;
  isTransient: boolean;
}

export function isTransientPollStatus(httpStatus: number): boolean {
  return httpStatus === 429 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504;
}

/**
 * Computes the next polling delay for background job status checks.
 * - HTTP 429 (proxy rate limit) NEVER aborts a running export; it backs off cleanly.
 * - Transient 502/503/504 or network glitches retry up to 10 times with backoff.
 * - Definitive 4xx/5xx server errors abort immediately.
 */
export function computeNextPollDelayMs(options: {
  baseIntervalMs?: number;
  httpStatus?: number;
  retryAfterHeader?: string | null;
  consecutiveRetries: number;
}): PollRetryDecision {
  const baseIntervalMs = Math.max(1000, options.baseIntervalMs ?? 2500);
  const status = options.httpStatus ?? 0;
  const retries = Math.max(1, options.consecutiveRetries);

  if (status === 200) {
    return {
      delayMs: baseIntervalMs,
      shouldAbort: false,
      isRateLimited: false,
      isTransient: false,
    };
  }

  if (status === 429) {
    const rawRetryAfter = Number(options.retryAfterHeader ?? '');
    if (Number.isFinite(rawRetryAfter) && rawRetryAfter > 0) {
      const clampedMs = Math.max(2500, Math.min(20000, Math.round(rawRetryAfter * 1000)));
      return {
        delayMs: clampedMs,
        shouldAbort: false,
        isRateLimited: true,
        isTransient: true,
      };
    }
    const backoffTable = [4000, 6000, 9000, 12000, 15000];
    const delayMs = backoffTable[Math.min(backoffTable.length - 1, retries - 1)];
    return {
      delayMs,
      shouldAbort: false,
      isRateLimited: true,
      isTransient: true,
    };
  }

  // Network error (status === 0) or transient gateway 502/503/504
  if (status === 0 || isTransientPollStatus(status)) {
    const shouldAbort = retries > 10;
    const backoffTable = [2500, 4000, 6000, 8000, 10000];
    const delayMs = backoffTable[Math.min(backoffTable.length - 1, retries - 1)];
    return {
      delayMs,
      shouldAbort,
      isRateLimited: false,
      isTransient: true,
    };
  }

  // Hard 400/404/500 application error
  return {
    delayMs: 0,
    shouldAbort: true,
    isRateLimited: false,
    isTransient: false,
  };
}

