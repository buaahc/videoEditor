import { clampRegion, roundTime } from './timelineMath.ts';
import type {
  AudioRegion,
  DocumentaryColorMode,
  DocumentaryDensity,
  DocumentaryImageProvider,
  DocumentarySceneItem,
  DocumentaryVoiceMode,
  ExportAspectRatio,
  ExportResult,
  SplitSegmentInput,
} from './types.ts';

export const MIN_DOCUMENTARY_DURATION_SECONDS = 0.2;

export interface GeneratedDocumentaryEntry {
  cacheKey: string;
  clipStart: number;
  clipEnd: number;
  aspectRatio: ExportAspectRatio;
  colorMode: DocumentaryColorMode;
  density: DocumentaryDensity;
  imageProvider: DocumentaryImageProvider;
  voiceMode: DocumentaryVoiceMode;
  coverId?: string;
  title: string;
  generatedAt: number;
  generationCount: number;
  result: ExportResult & { previewUrl?: string };
  storyboard: DocumentarySceneItem[];
}

/**
 * Resolves the active cover image for a documentary range so triggering
 * "AI 出纪录片" from either a center selection slot or a right-hand export
 * segment card consistently picks up the synced segment's uploaded cover.
 */
export function resolveDocumentaryCoverForRange(params: {
  exportSegments: ReadonlyArray<SplitSegmentInput>;
  clipStart: number | null;
  clipEnd: number | null;
  preferredSegmentId?: string | null;
}): { coverId?: string; coverPreviewUrl?: string } {
  const { exportSegments, clipStart, clipEnd, preferredSegmentId } = params;
  if (exportSegments.length === 0) return {};

  if (preferredSegmentId) {
    const direct = exportSegments.find((s) => s.id === preferredSegmentId);
    if (direct?.coverId) {
      return { coverId: direct.coverId, coverPreviewUrl: direct.coverPreviewUrl };
    }
  }

  if (
    clipStart !== null &&
    clipEnd !== null &&
    Number.isFinite(clipStart) &&
    Number.isFinite(clipEnd)
  ) {
    const exactMatch = exportSegments.find(
      (s) =>
        Boolean(s.coverId) &&
        Math.abs(s.start - clipStart) <= 0.08 &&
        Math.abs(s.end - clipEnd) <= 0.08,
    );
    if (exactMatch?.coverId) {
      return { coverId: exactMatch.coverId, coverPreviewUrl: exactMatch.coverPreviewUrl };
    }
  }

  return {};
}

export function normalizeDocumentaryRange(
  rawStart: number,
  rawEnd: number,
  duration: number,
): { start: number; end: number } {
  return clampRegion(rawStart, rawEnd, duration, MIN_DOCUMENTARY_DURATION_SECONDS);
}

/**
 * Produces a deterministic fingerprint for audio edits (muffle/beep/mute/cut)
 * overlapping [clipStart, clipEnd]. Edits outside the interval do not affect it.
 */
export function buildDocumentaryRegionsFingerprint(
  regions: ReadonlyArray<AudioRegion>,
  clipStart: number,
  clipEnd: number,
): string {
  const overlapping = regions
    .filter((r) => r.mode !== 'bypass')
    .map((r) => {
      const overlapStart = Math.max(clipStart, r.start);
      const overlapEnd = Math.min(clipEnd, r.end);
      if (overlapEnd - overlapStart < 0.02) return null;
      return {
        s: Math.round((overlapStart - clipStart) * 100),
        e: Math.round((overlapEnd - clipStart) * 100),
        m: r.mode,
        i: Math.round(r.intensity * 100),
        f: Math.round(r.fadeMs),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.s - b.s || a.e - b.e || a.m.localeCompare(b.m));

  if (overlapping.length === 0) return 'clean';
  return overlapping.map((o) => `${o.s}-${o.e}:${o.m}@${o.i}/${o.f}`).join(',');
}

export function buildDocumentaryCacheKey(params: {
  clipStart: number;
  clipEnd: number;
  aspectRatio: ExportAspectRatio;
  colorMode?: DocumentaryColorMode;
  density?: DocumentaryDensity;
  imageProvider?: DocumentaryImageProvider;
  voiceMode?: DocumentaryVoiceMode;
  coverId?: string | null;
  regions: ReadonlyArray<AudioRegion>;
}): string {
  const startCs = Math.round(Math.max(0, params.clipStart) * 100);
  const endCs = Math.round(Math.max(0, params.clipEnd) * 100);
  const mode = params.colorMode ?? 'bw';
  const density = params.density ?? 'detailed';
  const provider = params.imageProvider ?? 'gemini';
  const voice = params.voiceMode ?? 'original';
  const coverKey = params.coverId ? params.coverId : 'nocover';
  const regionsFp = buildDocumentaryRegionsFingerprint(
    params.regions,
    params.clipStart,
    params.clipEnd,
  );
  return `${startCs}-${endCs}|${params.aspectRatio}|${mode}|${density}|${provider}|${voice}|${coverKey}|${regionsFp}`;
}

export function findGeneratedDocumentaryForRange(
  entries: Readonly<Record<string, GeneratedDocumentaryEntry>>,
  params: {
    clipStart: number | null;
    clipEnd: number | null;
    mediaDuration: number;
    aspectRatio: ExportAspectRatio;
    colorMode?: DocumentaryColorMode;
    density?: DocumentaryDensity;
    imageProvider?: DocumentaryImageProvider;
    voiceMode?: DocumentaryVoiceMode;
    coverId?: string | null;
    regions: ReadonlyArray<AudioRegion>;
  },
): GeneratedDocumentaryEntry | null {
  if (
    params.clipStart === null ||
    params.clipEnd === null ||
    !Number.isFinite(params.clipStart) ||
    !Number.isFinite(params.clipEnd) ||
    params.clipEnd - params.clipStart < MIN_DOCUMENTARY_DURATION_SECONDS - 0.005
  ) {
    return null;
  }

  const normalized = normalizeDocumentaryRange(
    params.clipStart,
    params.clipEnd,
    params.mediaDuration,
  );
  const key = buildDocumentaryCacheKey({
    clipStart: normalized.start,
    clipEnd: normalized.end,
    aspectRatio: params.aspectRatio,
    colorMode: params.colorMode,
    density: params.density,
    imageProvider: params.imageProvider,
    voiceMode: params.voiceMode,
    coverId: params.coverId,
    regions: params.regions,
  });

  return entries[key] ?? null;
}

export function upsertGeneratedDocumentaryEntry(
  entries: Readonly<Record<string, GeneratedDocumentaryEntry>>,
  params: {
    clipStart: number;
    clipEnd: number;
    mediaDuration: number;
    aspectRatio: ExportAspectRatio;
    colorMode?: DocumentaryColorMode;
    density?: DocumentaryDensity;
    imageProvider?: DocumentaryImageProvider;
    voiceMode?: DocumentaryVoiceMode;
    coverId?: string | null;
    regions: ReadonlyArray<AudioRegion>;
    title: string;
    result: ExportResult & { previewUrl?: string };
    storyboard: DocumentarySceneItem[];
    generatedAt?: number;
  },
): {
  entries: Record<string, GeneratedDocumentaryEntry>;
  entry: GeneratedDocumentaryEntry;
} {
  const normalized = normalizeDocumentaryRange(
    params.clipStart,
    params.clipEnd,
    params.mediaDuration,
  );
  const resolvedColorMode = params.colorMode ?? 'bw';
  const resolvedDensity = params.density ?? 'detailed';
  const resolvedImageProvider = params.imageProvider ?? 'gemini';
  const resolvedVoiceMode = params.voiceMode ?? 'original';
  const resolvedCoverId = params.coverId || undefined;
  const cacheKey = buildDocumentaryCacheKey({
    clipStart: normalized.start,
    clipEnd: normalized.end,
    aspectRatio: params.aspectRatio,
    colorMode: resolvedColorMode,
    density: resolvedDensity,
    imageProvider: resolvedImageProvider,
    voiceMode: resolvedVoiceMode,
    coverId: resolvedCoverId,
    regions: params.regions,
  });
  const existing = entries[cacheKey];
  const entry: GeneratedDocumentaryEntry = {
    cacheKey,
    clipStart: roundTime(normalized.start),
    clipEnd: roundTime(normalized.end),
    aspectRatio: params.aspectRatio,
    colorMode: resolvedColorMode,
    density: resolvedDensity,
    imageProvider: resolvedImageProvider,
    voiceMode: resolvedVoiceMode,
    coverId: resolvedCoverId,
    title: params.title,
    generatedAt: params.generatedAt ?? Date.now(),
    generationCount: existing ? existing.generationCount + 1 : 1,
    result: params.result,
    storyboard: params.storyboard,
  };

  return {
    entries: {
      ...entries,
      [cacheKey]: entry,
    },
    entry,
  };
}
