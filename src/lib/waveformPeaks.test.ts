import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeWaveformPeaksFromFloat32,
  resolveMediaMimeType,
} from './waveformPeaks.ts';

test('computeWaveformPeaksFromFloat32 returns normalized peaks matching dynamic loudness', () => {
  const samples = new Float32Array(2000);
  // First half quiet (0.1), second half loud (0.8)
  for (let i = 0; i < 1000; i += 1) samples[i] = 0.1;
  for (let i = 1000; i < 2000; i += 1) samples[i] = -0.8;

  const peaks = computeWaveformPeaksFromFloat32(samples, 20);
  assert.equal(peaks.length, 20);
  assert.ok(peaks[0] >= 0.1 && peaks[0] <= 0.15, `expected quiet peak ~0.125, got ${peaks[0]}`);
  assert.equal(peaks[15], 1);
});

test('computeWaveformPeaksFromFloat32 handles empty input safely', () => {
  const peaks = computeWaveformPeaksFromFloat32(new Float32Array(0), 32);
  assert.equal(peaks.length, 32);
  assert.ok(peaks.every((p) => p === 0.08));
});

test('resolveMediaMimeType maps common video and audio extensions accurately', () => {
  assert.equal(resolveMediaMimeType('/tmp/a.mp4'), 'video/mp4');
  assert.equal(resolveMediaMimeType('/tmp/a.MP3'), 'audio/mpeg');
  assert.equal(resolveMediaMimeType('/tmp/a.wav'), 'audio/wav');
  assert.equal(resolveMediaMimeType('/tmp/a.m4a'), 'audio/mp4');
  assert.equal(resolveMediaMimeType('/tmp/a.webm'), 'video/webm');
  assert.equal(resolveMediaMimeType('/tmp/a.bin'), 'application/octet-stream');
});
