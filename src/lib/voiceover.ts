import type { AudioRegion, DocumentaryVoiceMode, TranscriptSegment } from './types.ts';

export interface DocumentaryVoiceOption {
  id: DocumentaryVoiceMode;
  label: string;
  shortLabel: string;
  badge: string;
  desc: string;
  isAi: boolean;
  prebuiltVoiceName?: 'Charon' | 'Fenrir' | 'Kore' | 'Puck';
  stylePrompt?: string;
  previewSampleText?: string;
}

export const DOCUMENTARY_VOICE_OPTIONS: ReadonlyArray<DocumentaryVoiceOption> = [
  {
    id: 'original',
    label: '原声保留（默认）',
    shortLabel: '原声',
    badge: '无损原轨',
    desc: '完整保留选段原声与全部模糊/剪除编辑，不替换旁白声音',
    isAi: false,
  },
  {
    id: 'ai_charon',
    label: 'AI · 沉稳男声',
    shortLabel: '沉稳男声',
    badge: '纪录片',
    desc: 'AI 自动提取选段文稿并用沉稳克制的纪录片男声重新配音（内置 Gemini 语音）',
    isAi: true,
    prebuiltVoiceName: 'Charon',
    stylePrompt:
      'Deep, calm, authoritative Chinese historical documentary narrator with steady pacing and clear Mandarin pronunciation',
    previewSampleText: '历史的长河奔流不息，那些被岁月铭刻的瞬间，至今仍在回响。',
  },
  {
    id: 'ai_fenrir',
    label: 'AI · 浑厚男声',
    shortLabel: '浑厚男声',
    badge: '说书感',
    desc: 'AI 用温暖浑厚的叙事男声重配旁白，节奏自然有代入感（内置 Gemini 语音）',
    isAi: true,
    prebuiltVoiceName: 'Fenrir',
    stylePrompt:
      'Warm, resonant, compelling male storyteller for historical documentary with natural rhythm and clear Mandarin',
    previewSampleText: '翻开泛黄的档案，让我们一同回到那个风云激荡的年代。',
  },
  {
    id: 'ai_kore',
    label: 'AI · 知性女声',
    shortLabel: '知性女声',
    badge: '端庄清晰',
    desc: 'AI 用清晰端庄的纪实女旁白重配声音，吐字流畅耐听（内置 Gemini 语音）',
    isAi: true,
    prebuiltVoiceName: 'Kore',
    stylePrompt:
      'Clear, poised, expressive female documentary narrator with smooth natural Mandarin delivery',
    previewSampleText: '在静默的影像背后，是一段段真实而厚重的时代记忆。',
  },
  {
    id: 'ai_puck',
    label: 'AI · 轻快男声',
    shortLabel: '轻快男声',
    badge: '解说感',
    desc: 'AI 用生动明快的解说男声重配旁白，适合历史故事与知识科普（内置 Gemini 语音）',
    isAi: true,
    prebuiltVoiceName: 'Puck',
    stylePrompt:
      'Engaging, lively, articulate male commentary narrator with conversational yet clear Mandarin',
    previewSampleText: '今天我们聊聊这段鲜为人知的历史转折，细节非常精彩。',
  },
];

const VALID_VOICE_MODES = new Set<DocumentaryVoiceMode>(
  DOCUMENTARY_VOICE_OPTIONS.map((v) => v.id),
);

export function normalizeDocumentaryVoiceMode(raw?: unknown): DocumentaryVoiceMode {
  if (typeof raw === 'string' && VALID_VOICE_MODES.has(raw as DocumentaryVoiceMode)) {
    return raw as DocumentaryVoiceMode;
  }
  return 'original';
}

export function getDocumentaryVoiceMeta(
  mode: DocumentaryVoiceMode = 'original',
): DocumentaryVoiceOption {
  const normalized = normalizeDocumentaryVoiceMode(mode);
  return (
    DOCUMENTARY_VOICE_OPTIONS.find((v) => v.id === normalized) ??
    DOCUMENTARY_VOICE_OPTIONS[0]
  );
}

export function isAiVoiceMode(mode?: DocumentaryVoiceMode): boolean {
  return getDocumentaryVoiceMeta(mode).isAi;
}

/**
 * Splits a long narration script into clean, sentence-aligned TTS chunks so each
 * Gemini TTS call stays fast, stable, and free of mid-sentence cuts.
 */
export function splitNarrationIntoTtsChunks(rawText: string, maxChars = 260): string[] {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (!cleaned) return [];

  const limit = Math.max(60, Math.floor(maxChars));
  const paragraphs = cleaned
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean);

  const sentences: string[] = [];
  for (const para of paragraphs) {
    const parts = para.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [para];
    for (const part of parts) {
      const s = part.trim();
      if (!s) continue;
      if (s.length <= limit) {
        sentences.push(s);
      } else {
        // Split oversized sentence on secondary punctuation first, then hard-wrap
        const subParts = s.match(/[^，,、：:]+[，,、：:]?/g) ?? [s];
        let subBuf = '';
        for (const sub of subParts) {
          const piece = sub.trim();
          if (!piece) continue;
          if (piece.length > limit) {
            if (subBuf) {
              sentences.push(subBuf);
              subBuf = '';
            }
            for (let i = 0; i < piece.length; i += limit) {
              sentences.push(piece.slice(i, i + limit));
            }
          } else if ((subBuf + piece).length <= limit) {
            subBuf += piece;
          } else {
            if (subBuf) sentences.push(subBuf);
            subBuf = piece;
          }
        }
        if (subBuf) sentences.push(subBuf);
      }
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (!current) {
      current = sentence;
    } else if (current.length + sentence.length <= limit) {
      current += sentence;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }
  if (current) chunks.push(current);

  return chunks;
}

/**
 * Extracts usable narration text from transcript segments within [clipStart, clipEnd],
 * excluding segments that overlap deleted/muted regions so censored speech is omitted.
 */
export function extractNarrationTextFromTranscript(params: {
  segments: ReadonlyArray<TranscriptSegment>;
  clipStart: number;
  clipEnd: number;
  regions?: ReadonlyArray<AudioRegion>;
}): string {
  const { segments, clipStart, clipEnd, regions = [] } = params;
  if (!Array.isArray(segments) || segments.length === 0) return '';

  const suppressed = regions.filter((r) => r.mode === 'cut' || r.mode === 'mute');

  const lines = segments
    .filter((seg) => {
      if (!seg.text || !seg.text.trim()) return false;
      const overlapStart = Math.max(seg.start, clipStart);
      const overlapEnd = Math.min(seg.end, clipEnd);
      const segDur = Math.max(0.05, seg.end - seg.start);
      if (overlapEnd - overlapStart < Math.min(0.15, segDur * 0.4)) return false;

      // Skip segment if more than half of it is covered by a cut or mute region
      const suppressedOverlap = suppressed.reduce((sum, r) => {
        const s = Math.max(seg.start, r.start);
        const e = Math.min(seg.end, r.end);
        return sum + Math.max(0, e - s);
      }, 0);
      return suppressedOverlap < segDur * 0.5;
    })
    .sort((a, b) => a.start - b.start)
    .map((seg) => seg.text.trim());

  return lines.join('\n').trim();
}

/**
 * Resolves a fast audition window (default <= 20s) inside a segment or full media
 * so users can preview real AI voiceover on their own audio in just a few seconds.
 */
export function resolveClipPreviewWindow(params: {
  clipStart?: number;
  clipEnd?: number;
  duration: number;
  maxSeconds?: number;
}): { start: number; end: number; clamped: boolean } {
  const safeDuration = Math.max(0.2, Number.isFinite(params.duration) ? params.duration : 0.2);
  const maxSec = Math.max(3, params.maxSeconds ?? 20);
  const rawStart =
    params.clipStart !== undefined && Number.isFinite(params.clipStart) ? params.clipStart : 0;
  const start = Math.max(0, Math.min(safeDuration - 0.2, rawStart));
  const rawEnd =
    params.clipEnd !== undefined && Number.isFinite(params.clipEnd) && params.clipEnd > start + 0.1
      ? Math.min(safeDuration, params.clipEnd)
      : safeDuration;
  const clamped = rawEnd - start > maxSec + 0.05;
  const end = Math.min(safeDuration, clamped ? start + maxSec : rawEnd);
  return {
    start: Math.round(start * 1000) / 1000,
    end: Math.round(Math.max(start + 0.2, end) * 1000) / 1000,
    clamped,
  };
}

/**
 * Trims extracted narration text to a clean, complete-sentence excerpt for fast AI voice audition.
 */
export function trimNarrationForPreview(rawText: string, maxChars = 130): string {
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const limit = Math.max(30, Math.floor(maxChars));
  if (cleaned.length <= limit) return cleaned;

  const chunks = splitNarrationIntoTtsChunks(cleaned, limit);
  if (chunks.length > 0 && chunks[0].length >= 12) {
    return chunks[0];
  }
  return cleaned.slice(0, limit).trim();
}

