import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTranscriptSegmentsFromChunks,
  computeRateLimitBackoffMs,
  detectGeminiRateLimit,
  GEMINI_IMAGE_CONCURRENCY,
  isTimeoutError,
  resolveImageWorkerConcurrency,
  runWithConcurrency,
  withTimeoutSignal,
} from './documentaryRuntime.ts';

test('detectGeminiRateLimit identifies 429 status and RESOURCE_EXHAUSTED with retryDelay', () => {
  const err429 = Object.assign(new Error('Too many requests. Please retry in 12.5s.'), {
    status: 429,
  });
  const res1 = detectGeminiRateLimit(err429);
  assert.equal(res1.isRateLimit, true);
  assert.equal(res1.retryAfterMs, 12500);

  const errQuota = new Error('{"error":{"status":"RESOURCE_EXHAUSTED","retryDelay":"9s"}}');
  const res2 = detectGeminiRateLimit(errQuota);
  assert.equal(res2.isRateLimit, true);
  assert.equal(res2.retryAfterMs, 9000);

  const errNormal = new Error('Network disconnected');
  assert.deepEqual(detectGeminiRateLimit(errNormal), { isRateLimit: false });
});

test('computeRateLimitBackoffMs prefers retryAfterMs and caps backoff schedule', () => {
  assert.equal(computeRateLimitBackoffMs(1, 15000), 15000);
  assert.equal(computeRateLimitBackoffMs(1, 90000), 60000);
  assert.equal(computeRateLimitBackoffMs(1), 8000);
  assert.equal(computeRateLimitBackoffMs(4), 32000);
  assert.equal(computeRateLimitBackoffMs(9), 32000);
});

test('withTimeoutSignal resolves fast tasks and aborts hung tasks', async () => {
  const ok = await withTimeoutSignal(1000, async (signal) => {
    assert.equal(signal.aborted, false);
    return 42;
  });
  assert.equal(ok, 42);

  await assert.rejects(
    () =>
      withTimeoutSignal(
        1000,
        async (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        'Gemini 生图',
      ),
    (err: unknown) => {
      assert.equal(isTimeoutError(err), true);
      assert.match(String(err), /Gemini 生图超时/);
      return true;
    },
  );
});

test('runWithConcurrency preserves order and enforces concurrency bound', async () => {
  let active = 0;
  let peak = 0;
  const items = [10, 20, 30, 40, 50, 60];
  const output = await runWithConcurrency(items, 3, async (value) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    return value * 2;
  });

  assert.deepEqual(output, [20, 40, 60, 80, 100, 120]);
  assert.ok(peak <= 3);
  assert.ok(peak >= 2);
});

test('resolveImageWorkerConcurrency raises Gemini concurrency while keeping free/local serial', () => {
  assert.equal(resolveImageWorkerConcurrency('gemini', false), GEMINI_IMAGE_CONCURRENCY);
  assert.equal(resolveImageWorkerConcurrency('gemini', false) >= 5, true);
  assert.equal(resolveImageWorkerConcurrency('siliconflow', true), 1);
  assert.equal(resolveImageWorkerConcurrency('local', false), 1);
  assert.equal(resolveImageWorkerConcurrency('hybrid', false), 2);
});

test('buildTranscriptSegmentsFromChunks splits chunks into ordered timestamped segments', () => {
  const segments = buildTranscriptSegmentsFromChunks([
    { start: 0, end: 180, text: '第一句历史背景。第二句详细介绍人物与地点！' },
    { start: 180, end: 240, text: '   ' },
    { start: 240, end: 300, text: '最后一段总结回顾。' },
  ]);

  assert.equal(segments.length, 3);
  assert.equal(segments[0].start, 0);
  assert.ok(segments[0].end > segments[0].start);
  assert.ok(segments[1].start >= segments[0].end - 0.01);
  assert.equal(segments[1].end, 180);
  assert.equal(segments[2].start, 240);
  assert.equal(segments[2].end, 300);
});
