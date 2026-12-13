import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSegmentIntroPrompt,
  formatVideoIntroForCopy,
  normalizeIntroTopics,
  parseSegmentIntroResponse,
  sanitizeStoredVideoIntro,
  splitIntroBodyParagraphs,
} from './videoIntro.ts';

test('buildSegmentIntroPrompt instructs moving yet rational attention-grabbing tone and includes speech context', () => {
  const prompt = buildSegmentIntroPrompt({
    segmentTitle: '视频0',
    durationSeconds: 125.4,
    transcriptExcerpt: '一九三七年夏夜的档案记录，人们在动荡之中依然守住最后一份账册。',
    hasAudioAttachment: true,
  });

  assert.match(prompt, /视频0/);
  assert.match(prompt, /125\.4 秒/);
  assert.match(prompt, /动人且理性/);
  assert.match(prompt, /抓人第一眼/);
  assert.match(prompt, /账册/);
});

test('parseSegmentIntroResponse parses fenced JSON, splits paragraphs, and normalizes topics', () => {
  const raw = [
    '```json',
    JSON.stringify({
      title: '一本旧账册里，藏着乱世最沉默的体面',
      hook: '当整座城市都在连夜撤离，他却把最后半小时留给了一本没人会再追查的账本。',
      body: '1937年夏夜，档案室的煤油灯亮到天明。\r\n\r\n\r\n很多人以为体面是和平年代的装饰，其实越是在秩序失衡的时候，一个普通人能否守住手里的分寸，越决定着后来者如何理解那段历史。',
      takeaway: '真正让人动容的，从不是喧嚣的口号，而是风暴里依然清醒的守诺。',
      topics: ['#历史档案', '普通人的选择', '历史档案', '理性叙事'],
    }),
    '```',
  ].join('\n');

  const intro = parseSegmentIntroResponse(raw, '2026-12-12T00:00:00.000Z');
  assert.equal(intro.title, '一本旧账册里，藏着乱世最沉默的体面');
  assert.equal(intro.generatedAt, '2026-12-12T00:00:00.000Z');
  assert.deepEqual(intro.topics, ['历史档案', '普通人的选择', '理性叙事']);

  const paragraphs = splitIntroBodyParagraphs(intro.body);
  assert.equal(paragraphs.length, 2);
  assert.match(paragraphs[0], /^1937年夏夜/);
  assert.match(paragraphs[1], /^很多人以为体面/);
});

test('parseSegmentIntroResponse rejects malformed or empty model responses clearly', () => {
  assert.throws(() => parseSegmentIntroResponse(''), /未返回有效/);
  assert.throws(() => parseSegmentIntroResponse('not json'), /解析失败/);
  assert.throws(() => parseSegmentIntroResponse('{}'), /未能从语音中提炼/);
});

test('formatVideoIntroForCopy formats clean editorial spacing for full, title_hook, body_only, and topics_only', () => {
  const intro = parseSegmentIntroResponse(
    JSON.stringify({
      title: '沉默账册背后的清醒抉择',
      hook: '为什么在最混乱的时刻，他反而选择多留十分钟把数字写清？',
      body: '第一段交代事实背景。\n\n第二段给出理性且有温度的观察。',
      takeaway: '历史记住宏大转折，也记住细节里的微光。',
      topics: ['真实档案', '人性观察'],
    }),
    '2026-12-12T00:00:00.000Z',
  );

  const full = formatVideoIntroForCopy(intro, 'full');
  assert.equal(
    full,
    [
      '沉默账册背后的清醒抉择',
      '为什么在最混乱的时刻，他反而选择多留十分钟把数字写清？',
      '第一段交代事实背景。\n\n第二段给出理性且有温度的观察。',
      '历史记住宏大转折，也记住细节里的微光。',
      '#真实档案 #人性观察',
    ].join('\n\n'),
  );

  assert.equal(
    formatVideoIntroForCopy(intro, 'title_hook'),
    '沉默账册背后的清醒抉择\n\n为什么在最混乱的时刻，他反而选择多留十分钟把数字写清？',
  );
  assert.equal(
    formatVideoIntroForCopy(intro, 'body_only'),
    [
      '为什么在最混乱的时刻，他反而选择多留十分钟把数字写清？',
      '第一段交代事实背景。\n\n第二段给出理性且有温度的观察。',
      '历史记住宏大转折，也记住细节里的微光。',
      '#真实档案 #人性观察',
    ].join('\n\n'),
  );
  assert.equal(formatVideoIntroForCopy(intro, 'topics_only'), '#真实档案 #人性观察');
});

test('normalizeIntroTopics and sanitizeStoredVideoIntro enforce clean metadata', () => {
  assert.deepEqual(normalizeIntroTopics([' #纪实 ', '', '理性思考', '纪实', '历史瞬间']), [
    '纪实',
    '理性思考',
    '历史瞬间',
  ]);
  assert.equal(sanitizeStoredVideoIntro(null), undefined);
  assert.equal(sanitizeStoredVideoIntro({}), undefined);
  const clean = sanitizeStoredVideoIntro({
    title: '  标题\n换行 ',
    hook: '开场\n一句',
    body: '段落一\n\n\n段落二',
    takeaway: '收尾',
    topics: ['#标签一'],
  });
  assert.ok(clean);
  assert.equal(clean.title, '标题 换行');
  assert.equal(clean.hook, '开场 一句');
  assert.equal(clean.body, '段落一\n\n段落二');
  assert.deepEqual(clean.topics, ['标签一']);
});
