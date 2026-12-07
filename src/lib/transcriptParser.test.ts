import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeTranscriptSegments,
  parseTranscriptJsonResponse,
  salvageCompleteSegmentObjects,
} from './transcriptParser';

test('parseTranscriptJsonResponse parses valid JSON and applies chunk time offset', () => {
  const raw = JSON.stringify({
    segments: [
      { start: 1.25, end: 4.5, text: '八路军在太行山开展游击战。' },
      { start: 5.0, end: 8.2, text: '  这是一段重要历史记录。  ' },
      { start: 9.0, end: 9.0, text: '无效零长度' },
      { start: 10.0, end: 11.0, text: '   ' },
    ],
  });

  const result = parseTranscriptJsonResponse(raw, 180, 360, 'chunk1');
  assert.equal(result.wasTruncated, false);
  assert.equal(result.segments.length, 2);
  assert.equal(result.segments[0].start, 181.25);
  assert.equal(result.segments[0].end, 184.5);
  assert.equal(result.segments[0].text, '八路军在太行山开展游击战。');
  assert.equal(result.segments[1].start, 185);
  assert.equal(result.segments[1].end, 188.2);
  assert.equal(result.segments[1].text, '这是一段重要历史记录。');
});

test('parseTranscriptJsonResponse salvages all complete segments when JSON is truncated mid-string (~43KB)', () => {
  const manySegments = Array.from({ length: 900 }, (_, idx) => ({
    start: idx * 3,
    end: idx * 3 + 2.5,
    text: `第${idx + 1}段历史讲述，包含“八路军”和抗日战争背景内容，详细记录太行山作战经过。`,
  }));
  const fullJson = JSON.stringify({ segments: manySegments });
  assert.ok(fullJson.length > 44000);
  // Simulate truncation mid-string right around position 43021
  const cutAt = fullJson.lastIndexOf('”', 43021) > 42950 ? 43021 : fullJson.indexOf('历史讲述', 42950) + 2;
  const truncated = fullJson.slice(0, cutAt);

  assert.throws(() => JSON.parse(truncated), /Unterminated string|Expected|end of JSON/i);

  const result = parseTranscriptJsonResponse(truncated, 0, 5600, 'asr');
  assert.equal(result.wasTruncated, true);
  assert.ok(result.segments.length > 500);
  assert.equal(result.segments[0].text, manySegments[0].text);
  const lastSalvaged = result.segments[result.segments.length - 1];
  assert.ok(lastSalvaged.text.includes('八路军'));
});

test('salvageCompleteSegmentObjects handles markdown code fences and escaped quotes cleanly', () => {
  const raw = [
    '```json',
    '{"segments":[{"start":0.2,"end":2.4,"text":"他说：\\"八路军来了\\""},{"start":2.8,"end":5.1,"text":"未完',
  ].join('\n');

  const salvaged = salvageCompleteSegmentObjects(raw);
  assert.equal(salvaged.length, 1);
  assert.equal(salvaged[0].text, '他说："八路军来了"');
});

test('parseTranscriptJsonResponse throws when response contains no valid JSON or segments at all', () => {
  assert.throws(() => {
    parseTranscriptJsonResponse('not json at all', 0, 120);
  });
});

test('mergeTranscriptSegments sorts chronologically and deduplicates identical overlaps', () => {
  const merged = mergeTranscriptSegments(
    [
      { id: 'b', start: 180, end: 184, text: '第二部分' },
      { id: 'a', start: 1, end: 3, text: '第一部分' },
    ],
    [
      { id: 'a-dup', start: 1.01, end: 3.01, text: '第一部分' },
      { id: 'c', start: 90, end: 95, text: '八路军主力部队' },
    ],
  );

  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((s) => s.text),
    ['第一部分', '八路军主力部队', '第二部分'],
  );
});
