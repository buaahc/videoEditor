import type { TranscriptSegment } from './types.ts';

export const TRANSCRIBE_CHUNK_SECONDS = 180;

export interface RawTranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('```')) {
    return trimmed;
  }
  return trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/**
 * Salvages complete segment objects `{ "start": ..., "end": ..., "text": ... }`
 * when an upstream LLM JSON response is truncated mid-output (for example,
 * throwing "Unterminated string in JSON at position ...").
 */
export function salvageCompleteSegmentObjects(raw: string): RawTranscriptSegment[] {
  const cleaned = stripMarkdownCodeFences(raw);
  const segmentsKeyIdx = cleaned.search(/"segments"\s*:/);
  const arrayStart =
    segmentsKeyIdx !== -1
      ? cleaned.indexOf('[', segmentsKeyIdx)
      : cleaned.indexOf('[');
  if (arrayStart === -1) {
    return [];
  }

  const salvaged: RawTranscriptSegment[] = [];
  let inString = false;
  let escaped = false;
  let braceDepth = 0;
  let objStart = -1;

  for (let i = arrayStart + 1; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (braceDepth === 0) {
        objStart = i;
      }
      braceDepth += 1;
      continue;
    }

    if (ch === '}') {
      if (braceDepth > 0) {
        braceDepth -= 1;
        if (braceDepth === 0 && objStart !== -1) {
          const slice = cleaned.slice(objStart, i + 1);
          objStart = -1;
          try {
            const parsed = JSON.parse(slice) as Partial<RawTranscriptSegment>;
            const start = Number(parsed.start);
            const end = Number(parsed.end);
            const text = typeof parsed.text === 'string' ? parsed.text : '';
            if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
              salvaged.push({ start, end, text });
            }
          } catch {
            // Skip malformed individual object and continue scanning
          }
        }
      }
      continue;
    }

    if (ch === ']' && braceDepth === 0) {
      break;
    }
  }

  return salvaged;
}

export function normalizeTranscriptSegments(
  rawSegments: RawTranscriptSegment[],
  offsetSeconds: number,
  maxDuration: number,
  idPrefix = 'asr',
): TranscriptSegment[] {
  const safeOffset = Number.isFinite(offsetSeconds) && offsetSeconds > 0 ? offsetSeconds : 0;
  const safeMax = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : Number.MAX_SAFE_INTEGER;
  const stamp = Date.now();

  return rawSegments
    .map((s) => {
      const start = Math.max(0, Math.round((safeOffset + Number(s.start)) * 100) / 100);
      const end = Math.min(safeMax, Math.round((safeOffset + Number(s.end)) * 100) / 100);
      const text = String(s.text || '').trim();
      return { start, end, text };
    })
    .filter(
      (s) =>
        Number.isFinite(s.start) &&
        Number.isFinite(s.end) &&
        s.end > s.start &&
        s.text.length > 0,
    )
    .map((s, idx) => ({
      id: `${idPrefix}-${idx}-${stamp}`,
      start: s.start,
      end: s.end,
      text: s.text,
    }));
}

export interface ParsedTranscriptResult {
  segments: TranscriptSegment[];
  wasTruncated: boolean;
}

export function parseTranscriptJsonResponse(
  rawText: string,
  offsetSeconds: number,
  maxDuration: number,
  idPrefix = 'asr',
): ParsedTranscriptResult {
  const cleaned = stripMarkdownCodeFences(rawText || '{"segments":[]}');
  if (!cleaned) {
    return { segments: [], wasTruncated: false };
  }

  try {
    const parsed = JSON.parse(cleaned) as
      | { segments?: RawTranscriptSegment[] }
      | RawTranscriptSegment[];
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.segments)
        ? parsed.segments
        : [];
    return {
      segments: normalizeTranscriptSegments(list, offsetSeconds, maxDuration, idPrefix),
      wasTruncated: false,
    };
  } catch (err) {
    const salvaged = salvageCompleteSegmentObjects(cleaned);
    if (salvaged.length > 0) {
      return {
        segments: normalizeTranscriptSegments(salvaged, offsetSeconds, maxDuration, idPrefix),
        wasTruncated: true,
      };
    }
    throw err;
  }
}

export function mergeTranscriptSegments(
  existing: TranscriptSegment[],
  incoming: TranscriptSegment[],
): TranscriptSegment[] {
  if (incoming.length === 0) return existing;
  const combined = [...existing, ...incoming];
  combined.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));

  const deduped: TranscriptSegment[] = [];
  for (const item of combined) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      Math.abs(prev.start - item.start) < 0.05 &&
      Math.abs(prev.end - item.end) < 0.05 &&
      prev.text === item.text
    ) {
      continue;
    }
    deduped.push(item);
  }
  return deduped;
}
