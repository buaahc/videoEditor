import type { AudioRegion } from './types.ts';

export type WebAudioContextState = 'suspended' | 'running' | 'closed' | 'interrupted';

/**
 * Determines whether the HTML5 video element needs to be routed through a
 * Web Audio API MediaElementSourceNode graph for live censoring effects.
 *
 * When no muffle/mute/beep regions are active (or when previewing original
 * audio), keeping native <video> audio avoids silently hijacking playback if
 * the browser or iframe blocks/suspends AudioContext.
 */
export function needsAudioGraphProcessing(
  regions: ReadonlyArray<Pick<AudioRegion, 'mode'>>,
  previewProcessed: boolean,
): boolean {
  if (!previewProcessed) return false;
  return regions.some(
    (r) => r.mode === 'muffle' || r.mode === 'mute' || r.mode === 'beep',
  );
}

/**
 * Returns true when an AudioContext should be resumed during playback.
 * Covers both standard 'suspended' and Safari/iOS/tab-background 'interrupted'.
 */
export function shouldResumeAudioContext(state: string): boolean {
  return state === 'suspended' || state === 'interrupted';
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

/**
 * Throttles AudioContext.resume() calls so a stalled/blocked context is never
 * flooded at 60fps from requestAnimationFrame loops.
 */
export function shouldAttemptContextResume(params: {
  state: string;
  isInFlight: boolean;
  nowMs: number;
  lastAttemptMs: number;
  cooldownMs?: number;
  force?: boolean;
}): boolean {
  const {
    state,
    isInFlight,
    nowMs,
    lastAttemptMs,
    cooldownMs = 600,
    force = false,
  } = params;
  if (!shouldResumeAudioContext(state)) return false;
  if (isInFlight) return false;
  if (force) return true;
  if (lastAttemptMs <= 0) return true;
  return nowMs - lastAttemptMs >= cooldownMs;
}

/**
 * Returns true when playback appears frozen (not advancing currentTime) while
 * routed through Web Audio, indicating we should remount onto native playback.
 */
export function shouldFallbackToNativePlayback(params: {
  isPlaying: boolean;
  paused: boolean;
  seeking: boolean;
  ended: boolean;
  graphAttached: boolean;
  audioContextState?: string | null;
  elapsedMs: number;
  startTime: number;
  currentTime: number;
  stallThresholdMs?: number;
}): boolean {
  const {
    isPlaying,
    paused,
    seeking,
    ended,
    graphAttached,
    audioContextState,
    elapsedMs,
    startTime,
    currentTime,
    stallThresholdMs = 900,
  } = params;
  if (!isPlaying || paused || seeking || ended || !graphAttached) return false;
  if (elapsedMs < stallThresholdMs) return false;
  const advanced = Math.abs(currentTime - startTime) >= 0.02;
  if (advanced) return false;
  // If AudioContext is blocked/suspended/interrupted or clock didn't move at all, fall back
  return !audioContextState || shouldResumeAudioContext(audioContextState) || elapsedMs >= 1600;
}

/**
 * Avoids assigning mediaEl.currentTime when already at the requested position,
 * which can abort initial buffering or delay play() startup on streaming media.
 */
export function needsMediaTimeSeek(
  currentTime: number,
  targetTime: number,
  tolerance = 0.02,
): boolean {
  if (!Number.isFinite(targetTime) || targetTime < 0) return false;
  if (!Number.isFinite(currentTime)) return true;
  return Math.abs(currentTime - targetTime) > tolerance;
}

export interface PlaybackStallSnapshot {
  readyState: number;
  networkState: number;
  bufferedAheadSeconds: number;
  audioContextState?: string | null;
  graphAttached: boolean;
}

export interface PlaybackStallInfo {
  kind: 'loading' | 'clock-stalled' | 'audio-blocked';
  message: string;
}

/**
 * Classifies why playback is not advancing so we never show a misleading
 * "buffering" banner when media data is already local or fully buffered.
 */
export function describePlaybackStall(
  snapshot: PlaybackStallSnapshot,
): PlaybackStallInfo {
  const {
    readyState,
    networkState,
    bufferedAheadSeconds,
    audioContextState,
    graphAttached,
  } = snapshot;

  if (graphAttached && audioContextState && shouldResumeAudioContext(audioContextState)) {
    return {
      kind: 'audio-blocked',
      message: '浏览器暂停了音频上下文，导致播放卡住。请点击「原声直连播放」。',
    };
  }

  // Only report network loading when readyState < HAVE_FUTURE_DATA (3),
  // browser is actively fetching (NETWORK_LOADING = 2), and no buffer ahead exists.
  if (readyState < 3 && networkState === 2 && bufferedAheadSeconds < 0.2) {
    return {
      kind: 'loading',
      message: '网络读取较慢，正在加载音视频数据，请稍候…',
    };
  }

  return {
    kind: 'clock-stalled',
    message:
      '媒体已就绪但播放时间未推进（常见于浏览器或系统音频输出设备异常、耳机切换），请点击「重试播放」或检查声音输出设备。',
  };
}


