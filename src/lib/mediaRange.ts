export const DEFAULT_MEDIA_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB (safe under 32 MiB proxy limits)
export const MAX_MEDIA_CHUNK_BYTES = 8 * 1024 * 1024;

export interface ByteRangeSlice {
  start: number;
  end: number;
  length: number;
  totalSize: number;
}

/**
 * Parses an HTTP `Range: bytes=start-end` header and caps the returned slice
 * to `maxChunkBytes` so reverse proxies with ~32MB body caps never drop or 500
 * large MP4 preview/stream responses.
 */
export function parseCappedByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
  maxChunkBytes = DEFAULT_MEDIA_CHUNK_BYTES,
): ByteRangeSlice | null {
  if (!Number.isFinite(totalSize) || totalSize <= 0) {
    return null;
  }
  const safeMax = Math.max(1024, Math.min(MAX_MEDIA_CHUNK_BYTES, Math.floor(maxChunkBytes)));
  if (!rangeHeader || !rangeHeader.toLowerCase().startsWith('bytes=')) {
    return null;
  }

  const rawSpec = rangeHeader.slice(6).split(',')[0].trim();
  const dashIdx = rawSpec.indexOf('-');
  if (dashIdx === -1) return null;

  const startStr = rawSpec.slice(0, dashIdx).trim();
  const endStr = rawSpec.slice(dashIdx + 1).trim();

  let start: number;
  let requestedEnd: number;

  if (startStr === '' && endStr !== '') {
    const suffixLen = Number(endStr);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, totalSize - Math.floor(suffixLen));
    requestedEnd = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isFinite(start) || start < 0) return null;
    start = Math.floor(start);
    if (start >= totalSize) return null;

    if (endStr === '') {
      requestedEnd = totalSize - 1;
    } else {
      const parsedEnd = Number(endStr);
      if (!Number.isFinite(parsedEnd) || parsedEnd < start) return null;
      requestedEnd = Math.min(totalSize - 1, Math.floor(parsedEnd));
    }
  }

  const cappedEnd = Math.min(requestedEnd, start + safeMax - 1, totalSize - 1);
  return {
    start,
    end: cappedEnd,
    length: cappedEnd - start + 1,
    totalSize,
  };
}

export function resolveQueryChunkSlice(
  rawStart: unknown,
  rawLength: unknown,
  totalSize: number,
  defaultChunkBytes = DEFAULT_MEDIA_CHUNK_BYTES,
): ByteRangeSlice | null {
  if (!Number.isFinite(totalSize) || totalSize <= 0) {
    return null;
  }
  const parsedStart = Number(rawStart ?? 0);
  if (!Number.isFinite(parsedStart) || parsedStart < 0) {
    return null;
  }
  const start = Math.floor(parsedStart);
  if (start >= totalSize) {
    return null;
  }

  const parsedLen = Number(rawLength ?? defaultChunkBytes);
  const safeLen =
    Number.isFinite(parsedLen) && parsedLen > 0
      ? Math.min(MAX_MEDIA_CHUNK_BYTES, Math.floor(parsedLen))
      : defaultChunkBytes;

  const end = Math.min(totalSize - 1, start + safeLen - 1);
  return {
    start,
    end,
    length: end - start + 1,
    totalSize,
  };
}

export function extractExportIdFromUrl(url: string): string | null {
  const match = url.match(/\/api\/media\/(?:download|export-preview)\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}
