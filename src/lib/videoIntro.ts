import type { SegmentVideoIntro } from './types.ts';

export const MAX_INTRO_TITLE_CHARS = 48;
export const MAX_INTRO_HOOK_CHARS = 120;
export const MAX_INTRO_BODY_CHARS = 520;
export const MAX_INTRO_TAKEAWAY_CHARS = 100;
export const MAX_INTRO_TOPICS = 5;

function cleanSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw
    .replace(/\r\n/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen).trim() : collapsed;
}

function cleanMultiParagraph(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const paragraphs = raw
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((p) => p.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return '';
  const joined = paragraphs.join('\n\n');
  if (joined.length <= maxLen) return joined;

  // Trim gracefully at paragraph or sentence boundary if over maxLen
  let acc = '';
  for (const para of paragraphs) {
    const candidate = acc ? `${acc}\n\n${para}` : para;
    if (candidate.length <= maxLen) {
      acc = candidate;
    } else {
      break;
    }
  }
  if (acc.length >= 40) return acc;
  return joined.slice(0, maxLen).trim();
}

export function normalizeIntroTopics(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item
      .replace(/^[#\s]+/, '')
      .replace(/[#\r\n]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length > 16) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_INTRO_TOPICS) break;
  }
  return out;
}

export function splitIntroBodyParagraphs(body: string): string[] {
  return (body || '')
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function buildSegmentIntroPrompt(params: {
  segmentTitle: string;
  durationSeconds: number;
  transcriptExcerpt?: string;
  hasAudioAttachment: boolean;
}): string {
  const { segmentTitle, durationSeconds, transcriptExcerpt, hasAudioAttachment } = params;
  const cleanTitle = (segmentTitle || '当前视频片段').trim();
  const cleanTranscript = (transcriptExcerpt || '').trim();
  const durLabel = `${Math.max(0.2, durationSeconds).toFixed(1)} 秒`;

  const lines: string[] = [
    `你是一位擅长纪录片与深度非虚构叙事的资深内容主编。请结合这段「${cleanTitle}」（有效时长约 ${durLabel}）的真实语音内容，为这支准备发布的视频撰写一份【动人且理性、开篇即抓住注意力】的中文视频介绍文案。`,
    '',
    '写作准则（务必严格遵守）：',
    '1. 【抓人第一眼】：hook 必须在 1~2 句话内用一个具体的现实细节、命运反差或清醒发问直接锚定观众注意力，不要用“家人们”“震惊”“看哭了”“必看”等廉价标题党套话。',
    '2. 【动人且理性】：情绪克制而真诚，先摆出真实可感的人物处境、事实脉络与时代切面，再引出冷静而有温度的思考；杜绝空洞煽情、说教或流水账式复述。',
    '3. 【严格忠于语音】：所有历史人物、时间节点、细节依据、因果与观点必须完全出自本段语音/口播，不得杜撰音频中未曾提及的情节。',
    '4. 【排版克制清晰】：',
    '   - title：10~24 字有凝练力量与信息抓手的标题；',
    '   - hook：25~60 字，第一句就能让刷到视频的人停下来阅读；',
    '   - body：110~220 字，分为 2~3 个逻辑递进的短段落，段落之间使用单个空行（\\n\\n）分隔，兼顾叙事张力与理性层次；',
    '   - takeaway：18~48 字，用一句清醒、有余韵的话作为理性点睛收尾；',
    '   - topics：3~4 个凝练短词（2~6 字，不要带 # 号）。',
  ];

  if (hasAudioAttachment && cleanTranscript) {
    lines.push(
      '',
      '已同步附上本段实际导出音频，并附带已整理语音文字供参考（如语音与文字存在细微出入，请以实际听到的原声表达为准）：',
      cleanTranscript.slice(0, 6000),
    );
  } else if (cleanTranscript) {
    lines.push('', '以下是本段语音的完整口播文本，请据此提炼核心脉络并撰写介绍：', cleanTranscript.slice(0, 9000));
  } else {
    lines.push('', '请仔细聆听随附音频的每一句表达，抓取其中最核心的事实冲突、人物细节与思想分量完成创作。');
  }

  return lines.join('\n');
}

function stripJsonFences(raw: string): string {
  const trimmed = (raw || '').trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function parseSegmentIntroResponse(
  rawText: string,
  generatedAt = new Date().toISOString(),
): SegmentVideoIntro {
  const cleanedRaw = stripJsonFences(rawText);
  if (!cleanedRaw) {
    throw new Error('模型未返回有效的视频介绍内容');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleanedRaw);
  } catch {
    throw new Error('视频介绍返回格式解析失败，请点击重新生成');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('视频介绍返回数据结构异常');
  }

  const obj = parsed as Record<string, unknown>;
  const title = cleanSingleLine(obj.title, MAX_INTRO_TITLE_CHARS);
  const hook = cleanSingleLine(obj.hook, MAX_INTRO_HOOK_CHARS);
  const body = cleanMultiParagraph(obj.body, MAX_INTRO_BODY_CHARS);
  const takeaway = cleanSingleLine(obj.takeaway, MAX_INTRO_TAKEAWAY_CHARS);
  const topics = normalizeIntroTopics(obj.topics);

  if (!title && !hook && !body) {
    throw new Error('未能从语音中提炼出完整介绍文案，请确认该段包含清晰语音');
  }

  const fallbackParagraphs = splitIntroBodyParagraphs(body);
  const resolvedTitle = title || (hook ? hook.slice(0, 22) : '视频内容精粹');
  const resolvedHook = hook || fallbackParagraphs[0] || resolvedTitle;
  const resolvedBody = body || hook || resolvedTitle;
  const resolvedTakeaway =
    takeaway ||
    (fallbackParagraphs.length > 1
      ? fallbackParagraphs[fallbackParagraphs.length - 1]
      : '');

  return {
    title: resolvedTitle,
    hook: resolvedHook,
    body: resolvedBody,
    takeaway: resolvedTakeaway,
    topics,
    generatedAt:
      typeof obj.generatedAt === 'string' && obj.generatedAt.trim()
        ? obj.generatedAt.trim()
        : generatedAt,
  };
}

export function sanitizeStoredVideoIntro(raw: unknown): SegmentVideoIntro | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const title = cleanSingleLine(obj.title, MAX_INTRO_TITLE_CHARS);
  const hook = cleanSingleLine(obj.hook, MAX_INTRO_HOOK_CHARS);
  const body = cleanMultiParagraph(obj.body, MAX_INTRO_BODY_CHARS);
  const takeaway = cleanSingleLine(obj.takeaway, MAX_INTRO_TAKEAWAY_CHARS);
  const topics = normalizeIntroTopics(obj.topics);
  if (!title && !hook && !body) return undefined;

  return {
    title: title || '视频介绍',
    hook: hook || '',
    body: body || '',
    takeaway,
    topics,
    generatedAt:
      typeof obj.generatedAt === 'string' && obj.generatedAt.trim()
        ? obj.generatedAt.trim()
        : new Date().toISOString(),
  };
}

export type VideoIntroCopyMode = 'full' | 'title_hook' | 'body_only' | 'topics_only';

export function formatVideoIntroForCopy(
  intro: SegmentVideoIntro,
  mode: VideoIntroCopyMode = 'full',
): string {
  const title = intro.title.trim();
  const hook = intro.hook.trim();
  const paragraphs = splitIntroBodyParagraphs(intro.body);
  const bodyBlock = paragraphs.join('\n\n');
  const takeaway = intro.takeaway.trim();
  const hashtagLine = intro.topics.map((t) => `#${t}`).join(' ');

  if (mode === 'title_hook') {
    return [title, hook].filter(Boolean).join('\n\n');
  }
  if (mode === 'body_only') {
    return [hook, bodyBlock, takeaway, hashtagLine].filter(Boolean).join('\n\n');
  }
  if (mode === 'topics_only') {
    return hashtagLine;
  }

  return [title, hook, bodyBlock, takeaway, hashtagLine].filter(Boolean).join('\n\n');
}
