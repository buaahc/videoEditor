import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampVolume,
  describePlaybackStall,
  needsAudioGraphProcessing,
  needsMediaTimeSeek,
  shouldAttemptContextResume,
  shouldFallbackToNativePlayback,
  shouldResumeAudioContext,
} from './audioPlayback.ts';

test('needsAudioGraphProcessing only routes through Web Audio when live audio effects are enabled', () => {
  assert.equal(needsAudioGraphProcessing([], true), false);
  assert.equal(needsAudioGraphProcessing([{ mode: 'cut' }], true), false);
  assert.equal(needsAudioGraphProcessing([{ mode: 'bypass' }], true), false);
  assert.equal(needsAudioGraphProcessing([{ mode: 'muffle' }], false), false);
  assert.equal(needsAudioGraphProcessing([{ mode: 'beep' }], false), false);
  assert.equal(needsAudioGraphProcessing([{ mode: 'mute' }], false), false);

  assert.equal(needsAudioGraphProcessing([{ mode: 'muffle' }], true), true);
  assert.equal(needsAudioGraphProcessing([{ mode: 'beep' }], true), true);
  assert.equal(needsAudioGraphProcessing([{ mode: 'mute' }], true), true);
  assert.equal(
    needsAudioGraphProcessing([{ mode: 'cut' }, { mode: 'muffle' }], true),
    true,
  );
});

test('shouldResumeAudioContext handles suspended and interrupted states without touching running/closed', () => {
  assert.equal(shouldResumeAudioContext('suspended'), true);
  assert.equal(shouldResumeAudioContext('interrupted'), true);
  assert.equal(shouldResumeAudioContext('running'), false);
  assert.equal(shouldResumeAudioContext('closed'), false);
});

test('clampVolume keeps values within [0, 1] and defaults invalid numbers to 1', () => {
  assert.equal(clampVolume(-0.5), 0);
  assert.equal(clampVolume(0.45), 0.45);
  assert.equal(clampVolume(2.0), 1);
  assert.equal(clampVolume(Number.NaN), 1);
});

test('shouldAttemptContextResume throttles repeated calls and respects in-flight state', () => {
  assert.equal(
    shouldAttemptContextResume({
      state: 'running',
      isInFlight: false,
      nowMs: 1000,
      lastAttemptMs: 0,
    }),
    false,
  );
  assert.equal(
    shouldAttemptContextResume({
      state: 'suspended',
      isInFlight: true,
      nowMs: 2000,
      lastAttemptMs: 0,
      force: true,
    }),
    false,
  );
  assert.equal(
    shouldAttemptContextResume({
      state: 'suspended',
      isInFlight: false,
      nowMs: 1200,
      lastAttemptMs: 1000,
      cooldownMs: 600,
    }),
    false,
  );
  assert.equal(
    shouldAttemptContextResume({
      state: 'suspended',
      isInFlight: false,
      nowMs: 1200,
      lastAttemptMs: 1000,
      cooldownMs: 600,
      force: true,
    }),
    true,
  );
  assert.equal(
    shouldAttemptContextResume({
      state: 'interrupted',
      isInFlight: false,
      nowMs: 1700,
      lastAttemptMs: 1000,
      cooldownMs: 600,
    }),
    true,
  );
});

test('shouldFallbackToNativePlayback detects frozen clock when Web Audio graph is attached', () => {
  assert.equal(
    shouldFallbackToNativePlayback({
      isPlaying: true,
      paused: false,
      seeking: false,
      ended: false,
      graphAttached: true,
      audioContextState: 'suspended',
      elapsedMs: 1000,
      startTime: 0,
      currentTime: 0,
    }),
    true,
  );
  assert.equal(
    shouldFallbackToNativePlayback({
      isPlaying: true,
      paused: false,
      seeking: false,
      ended: false,
      graphAttached: true,
      audioContextState: 'running',
      elapsedMs: 1000,
      startTime: 0,
      currentTime: 0,
    }),
    false,
  );
  assert.equal(
    shouldFallbackToNativePlayback({
      isPlaying: true,
      paused: false,
      seeking: false,
      ended: false,
      graphAttached: true,
      audioContextState: 'running',
      elapsedMs: 1700,
      startTime: 0,
      currentTime: 0,
    }),
    true,
  );
  assert.equal(
    shouldFallbackToNativePlayback({
      isPlaying: true,
      paused: false,
      seeking: false,
      ended: false,
      graphAttached: true,
      audioContextState: 'suspended',
      elapsedMs: 1500,
      startTime: 0,
      currentTime: 0.4,
    }),
    false,
  );
  assert.equal(
    shouldFallbackToNativePlayback({
      isPlaying: true,
      paused: false,
      seeking: false,
      ended: false,
      graphAttached: false,
      audioContextState: 'suspended',
      elapsedMs: 2500,
      startTime: 0,
      currentTime: 0,
    }),
    false,
  );
});

test('needsMediaTimeSeek skips redundant seeks within tolerance', () => {
  assert.equal(needsMediaTimeSeek(0, 0), false);
  assert.equal(needsMediaTimeSeek(1.0, 1.01), false);
  assert.equal(needsMediaTimeSeek(1.0, 1.05), true);
  assert.equal(needsMediaTimeSeek(Number.NaN, 0), true);
  assert.equal(needsMediaTimeSeek(0, -1), false);
});

test('describePlaybackStall distinguishes blocked AudioContext, real network loading, and frozen clock', () => {
  assert.equal(
    describePlaybackStall({
      readyState: 4,
      networkState: 1,
      bufferedAheadSeconds: 12,
      audioContextState: 'suspended',
      graphAttached: true,
    }).kind,
    'audio-blocked',
  );
  assert.equal(
    describePlaybackStall({
      readyState: 1,
      networkState: 2,
      bufferedAheadSeconds: 0,
      audioContextState: null,
      graphAttached: false,
    }).kind,
    'loading',
  );
  assert.equal(
    describePlaybackStall({
      readyState: 4,
      networkState: 1,
      bufferedAheadSeconds: 120,
      audioContextState: null,
      graphAttached: false,
    }).kind,
    'clock-stalled',
  );
  assert.equal(
    describePlaybackStall({
      readyState: 2,
      networkState: 1,
      bufferedAheadSeconds: 0,
      audioContextState: null,
      graphAttached: false,
    }).kind,
    'clock-stalled',
  );
});


