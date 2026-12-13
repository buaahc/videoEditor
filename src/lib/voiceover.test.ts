import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCUMENTARY_VOICE_OPTIONS,
  extractNarrationTextFromTranscript,
  getDocumentaryVoiceMeta,
  isAiVoiceMode,
  normalizeDocumentaryVoiceMode,
  resolveClipPreviewWindow,
  splitNarrationIntoTtsChunks,
  trimNarrationForPreview,
} from './voiceover.ts';

test('normalizeDocumentaryVoiceMode defaults strictly to original and validates AI voices', () => {
  assert.equal(normalizeDocumentaryVoiceMode(undefined), 'original');
  assert.equal(normalizeDocumentaryVoiceMode('invalid_voice'), 'original');
  assert.equal(normalizeDocumentaryVoiceMode('original'), 'original');
  assert.equal(normalizeDocumentaryVoiceMode('ai_charon'), 'ai_charon');
  assert.equal(normalizeDocumentaryVoiceMode('ai_kore'), 'ai_kore');

  assert.equal(isAiVoiceMode('original'), false);
  assert.equal(isAiVoiceMode('ai_charon'), true);
  assert.equal(getDocumentaryVoiceMeta('ai_fenrir').prebuiltVoiceName, 'Fenrir');
  assert.equal(DOCUMENTARY_VOICE_OPTIONS[0].id, 'original');
});

test('splitNarrationIntoTtsChunks splits long Chinese narration cleanly on sentence boundaries', () => {
  assert.deepEqual(splitNarrationIntoTtsChunks('   \n  '), []);

  const text = [
    '一九三七年七月七日，卢沟桥的枪声震惊了全国。',
    '无数中华儿女投身救亡图存的洪流，在山河破碎之际挺身而出。',
    '太行山麓的夜晚寒风凛冽，队伍沿着蜿蜒山路默默前行，脚步坚定而沉稳。',
    '这段历史不仅记录了艰难困苦，更见证了民族精神的顽强不屈。',
  ].join('');

  const chunks = splitNarrationIntoTtsChunks(text, 70);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.length <= 70, `chunk exceeded limit: ${c.length}`);
    assert.ok(c.trim().length > 0);
  }
  assert.equal(chunks.join(''), text);
});

test('splitNarrationIntoTtsChunks handles oversized unpunctuated strings safely', () => {
  const longNoPunct = '历史记录'.repeat(60); // 240 chars
  const chunks = splitNarrationIntoTtsChunks(longNoPunct, 80);
  assert.equal(chunks.length, 3);
  assert.equal(chunks.join(''), longNoPunct);
});

test('extractNarrationTextFromTranscript slices range and omits cut/mute regions', () => {
  const segments = [
    { id: '1', start: 0, end: 4, text: '片头之外的内容' },
    { id: '2', start: 10, end: 15, text: '第一段历史讲述。' },
    { id: '3', start: 15, end: 20, text: '这段被剪除或静音了。' },
    { id: '4', start: 20, end: 26, text: '第二段保留讲述。' },
  ];
  const regions = [
    {
      id: 'r1',
      start: 15,
      end: 20,
      mode: 'cut' as const,
      label: '剪除',
      intensity: 1,
      fadeMs: 20,
    },
  ];

  const text = extractNarrationTextFromTranscript({
    segments,
    clipStart: 10,
    clipEnd: 26,
    regions,
  });
  assert.equal(text, '第一段历史讲述。\n第二段保留讲述。');
});

test('resolveClipPreviewWindow clamps long segments to 20s and preserves short segments', () => {
  const longClip = resolveClipPreviewWindow({
    clipStart: 540,
    clipEnd: 1100,
    duration: 5400,
    maxSeconds: 20,
  });
  assert.deepEqual(longClip, { start: 540, end: 560, clamped: true });

  const shortClip = resolveClipPreviewWindow({
    clipStart: 2.5,
    clipEnd: 9.0,
    duration: 12,
    maxSeconds: 20,
  });
  assert.deepEqual(shortClip, { start: 2.5, end: 9, clamped: false });
});

test('trimNarrationForPreview keeps complete Chinese sentences within preview length budget', () => {
  const longScript =
    '一九三七年七月七日，卢沟桥的枪声震惊了全国。无数中华儿女投身救亡图存的洪流。太行山麓的夜晚寒风凛冽，队伍沿着蜿蜒山路默默前行，脚步坚定而沉稳。这段历史不仅记录了艰难困苦，更见证了民族精神的顽强不屈。';
  const trimmed = trimNarrationForPreview(longScript, 65);
  assert.ok(trimmed.length <= 65);
  assert.ok(trimmed.endsWith('。'));
  assert.equal(trimNarrationForPreview('短句测试。', 65), '短句测试。');
});
