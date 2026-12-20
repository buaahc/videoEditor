import { roundTime } from './timelineMath.ts';
import type { TranscriptSegment } from './types.ts';

export const GEMINI_IMAGE_CONCURRENCY = 5;
export const DOCUMENTARY_ANALYSIS_CONCURRENCY = 4;
export const DOCUMENTARY_AUDIO_SLICE_CONCURRENCY = 4;
export const DOCUMENTARY_TRANSCRIBE_CONCURRENCY = 4;
export const DOCUMENTARY_TTS_CONCURRENCY = 4;

export const GEMINI_STORYBOARD_TIMEOUT_MS = 90_000;
export const GEMINI_IMAGE_TIMEOUT_MS = 60_000;
export const GEMINI_TRANSCRIBE_TIMEOUT_MS = 90_000;
export const GEMINI_TTS_TIMEOUT_MS = 60_000;

export const GEMINI_RATE_LIMIT_BACKOFF_MS = [8_000, 14_000, 22_000, 32_000] as const;

export interface RateLimitDetection {
  isRateLimit: boolean;
  retryAfterMs?: number;
}

export interface TranscribedAudioChunk {
  start: number;
  end: number;
  text: string;
}

function extractRetrySecondsFromMessage(msg: string): number | undefined {
  const patterns = [
    /retry(?:\s+after|\s+in)\s+(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/i,
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i,
    /retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i,
  ];
  for (const re of patterns) {
    const match = msg.match(re);
    if (match) {
      const secs = Number(match[1]);
      if (Number.isFinite(secs) && secs > 0 && secs <= 120) {
        return Math.round(secs * 1000);
      }
    }
  }
  return undefined;
}

export function detectGeminiRateLimit(err: unknown): RateLimitDetection {
  const msg = err instanceof Error ? err.message : String(err || '');
  const status =
    err && typeof err === 'object' && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  const isRateLimit =
    status === 429 ||
    /\b429\b|RESOURCE_EXHAUSTED|RATE[_\s-]?LIMIT|TOO MANY REQUESTS|quota exceeded/i.test(msg);

  if (!isRateLimit) {
    return { isRateLimit: false };
  }

  return {
    isRateLimit: true,
    retryAfterMs: extractRetrySecondsFromMessage(msg),
  };
}

export function computeRateLimitBackoffMs(
  rateLimitAttempt: number,
  retryAfterMs?: number,
): number {
  if (Number.isFinite(retryAfterMs) && (retryAfterMs ?? 0) > 0) {
    return Math.min(60_000, Math.max(1_000, Math.round(retryAfterMs!)));
  }
  const idx = Math.max(0, Math.min(GEMINI_RATE_LIMIT_BACKOFF_MS.length - 1, rateLimitAttempt - 1));
  return GEMINI_RATE_LIMIT_BACKOFF_MS[idx];
}

export function isTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name || '');
    if (name === 'TimeoutError' || name === 'AbortError') return true;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /timeout|timed?\s*out|ETIMEDOUT|请求超时|超时（/i.test(msg);
}

export async function withTimeoutSignal<T>(
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>,
  label = 'AI 请求',
): Promise<T> {
  const safeTimeout = Math.max(1_000, Math.round(timeoutMs));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const secs = Math.max(1, Math.round(safeTimeout / 1000));
      const err = new Error(`${label}超时（超过 ${secs} 秒），将自动重试`);
      err.name = 'TimeoutError';
      controller.abort(err);
      reject(err);
    }, safeTimeout);
  });

  try {
    return await Promise.race([fn(controller.signal), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function runWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  isCancelled: () => boolean = () => false,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) return results;

  const workerCount = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  let nextIdx = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!isCancelled()) {
        const idx = nextIdx;
        nextIdx += 1;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );

  return results;
}

export function resolveImageWorkerConcurrency(
  vendor: string,
  isFreeKolors: boolean,
): number {
  if (isFreeKolors || vendor === 'local') {
    return 1;
  }
  if (vendor === 'hybrid' || vendor === 'siliconflow') {
    return 2;
  }
  return GEMINI_IMAGE_CONCURRENCY;
}

function splitChunkTextIntoSentences(text: string): string[] {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];

  const rawParts = trimmed
    .split(/(?<=[。！？；!?;\n])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawParts.length <= 1 && trimmed.length > 80) {
    const subParts = trimmed
      .split(/(?<=[，,、])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (subParts.length > 1) return subParts;
  }

  return rawParts.length > 0 ? rawParts : [trimmed];
}

export function buildTranscriptSegmentsFromChunks(
  chunks: ReadonlyArray<TranscribedAudioChunk>,
): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let seq = 0;

  for (const chunk of chunks) {
    if (!chunk) continue;
    const chunkText = chunk.text.trim();
    if (!chunkText) continue;
    const chunkStart = Math.max(0, chunk.start);
    const chunkEnd = Math.max(chunkStart + 0.2, chunk.end);
    const chunkSpan = chunkEnd - chunkStart;

    const pieces = splitChunkTextIntoSentences(chunkText);
    const totalChars = pieces.reduce((sum, p) => sum + Math.max(1, p.length), 0);

    let cursor = chunkStart;
    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i];
      const isLast = i === pieces.length - 1;
      const weight = Math.max(1, piece.length) / Math.max(1, totalChars);
      const pieceEnd = isLast
        ? chunkEnd
        : Math.min(chunkEnd, cursor + Math.max(0.2, chunkSpan * weight));
      const start = roundTime(cursor);
      const end = roundTime(Math.max(start + 0.05, pieceEnd));
      segments.push({
        id: `doc-tr-${seq}`,
        start,
        end,
        text: piece,
      });
      seq += 1;
      cursor = end;
    }
  }

  return segments;
}
