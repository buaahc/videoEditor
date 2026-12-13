import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBatchOverallProgress,
  computeNextPollDelayMs,
  parseFfmpegProgressLine,
} from './exportProgress.ts';

test('parseFfmpegProgressLine converts out_time_us and out_time into clamped percentages', () => {
  assert.equal(parseFfmpegProgressLine('out_time_us=30000000', 60), 50);
  assert.equal(parseFfmpegProgressLine('out_time_us=120000000', 60), 99);
  assert.equal(parseFfmpegProgressLine('out_time=00:01:30.000000', 180), 50);
  assert.equal(parseFfmpegProgressLine('out_time_us=N/A', 60), null);
  assert.equal(parseFfmpegProgressLine('bitrate=1200kbits/s', 60), null);
});

test('computeBatchOverallProgress computes monotonic percentage across multi-video exports', () => {
  assert.equal(computeBatchOverallProgress(0, 3, 0), 1);
  assert.equal(computeBatchOverallProgress(0, 3, 50), 17);
  assert.equal(computeBatchOverallProgress(1, 3, 50), 50);
  assert.equal(computeBatchOverallProgress(2, 3, 99), 99);
});

test('computeNextPollDelayMs backs off gracefully on HTTP 429 without ever aborting', () => {
  const first = computeNextPollDelayMs({ httpStatus: 429, consecutiveRetries: 1 });
  assert.equal(first.shouldAbort, false);
  assert.equal(first.isRateLimited, true);
  assert.equal(first.delayMs, 4000);

  const tenth = computeNextPollDelayMs({ httpStatus: 429, consecutiveRetries: 10 });
  assert.equal(tenth.shouldAbort, false);
  assert.equal(tenth.delayMs, 15000);

  const withHeader = computeNextPollDelayMs({
    httpStatus: 429,
    retryAfterHeader: '7',
    consecutiveRetries: 1,
  });
  assert.equal(withHeader.shouldAbort, false);
  assert.equal(withHeader.delayMs, 7000);
});

test('computeNextPollDelayMs retries transient 502/network errors and aborts on hard 404/500', () => {
  const transient = computeNextPollDelayMs({ httpStatus: 503, consecutiveRetries: 3 });
  assert.equal(transient.shouldAbort, false);
  assert.equal(transient.isTransient, true);

  const tooMany = computeNextPollDelayMs({ httpStatus: 0, consecutiveRetries: 11 });
  assert.equal(tooMany.shouldAbort, true);

  const hard404 = computeNextPollDelayMs({ httpStatus: 404, consecutiveRetries: 1 });
  assert.equal(hard404.shouldAbort, true);
});

