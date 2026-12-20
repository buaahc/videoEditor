import { useCallback, useEffect, useRef, useState } from 'react';
import {
  needsAudioGraphProcessing,
  shouldAttemptContextResume,
  shouldResumeAudioContext,
} from '../lib/audioPlayback.ts';
import {
  getActiveRegionAtTime,
  intensityToCutoffHz,
  resolveCutPlaybackAction,
} from '../lib/timelineMath.ts';
import type { AudioRegion } from '../lib/types.ts';

interface AudioGraph {
  ctx: AudioContext;
  filter1: BiquadFilterNode;
  filter2: BiquadFilterNode;
  mainGain: GainNode;
  beepOsc: OscillatorNode;
  beepGain: GainNode;
  lastAppliedKey: string;
}

const connectedElements = new WeakMap<HTMLMediaElement, AudioGraph>();
const resumingContexts = new WeakSet<AudioContext>();
const lastResumeAttemptMap = new WeakMap<AudioContext, number>();

export function isAudioGraphAttached(mediaEl: HTMLMediaElement | null): boolean {
  return Boolean(mediaEl && connectedElements.has(mediaEl));
}

export function getAttachedAudioContextState(mediaEl: HTMLMediaElement | null): string | null {
  if (!mediaEl) return null;
  const graph = connectedElements.get(mediaEl);
  return graph ? graph.ctx.state : null;
}

function ensureAudioGraph(mediaEl: HTMLMediaElement): AudioGraph | null {
  const existing = connectedElements.get(mediaEl);
  if (existing) {
    return existing;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(mediaEl);

    const filter1 = ctx.createBiquadFilter();
    filter1.type = 'lowpass';
    filter1.frequency.value = 20000;
    filter1.Q.value = 1.1;

    const filter2 = ctx.createBiquadFilter();
    filter2.type = 'lowpass';
    filter2.frequency.value = 20000;
    filter2.Q.value = 1.1;

    const mainGain = ctx.createGain();
    mainGain.gain.value = 1;

    source.connect(filter1);
    filter1.connect(filter2);
    filter2.connect(mainGain);
    mainGain.connect(ctx.destination);

    const beepOsc = ctx.createOscillator();
    beepOsc.type = 'sine';
    beepOsc.frequency.value = 1000;

    const beepGain = ctx.createGain();
    beepGain.gain.value = 0;

    beepOsc.connect(beepGain);
    beepGain.connect(ctx.destination);
    beepOsc.start();

    const graph: AudioGraph = {
      ctx,
      filter1,
      filter2,
      mainGain,
      beepOsc,
      beepGain,
      lastAppliedKey: 'passthrough',
    };
    connectedElements.set(mediaEl, graph);
    return graph;
  } catch {
    return null;
  }
}

function resumeContextIfNeeded(
  ctx: AudioContext,
  onStateChange?: (state: string) => void,
  force = false,
): void {
  const nowMs = performance.now();
  const canResume = shouldAttemptContextResume({
    state: ctx.state,
    isInFlight: resumingContexts.has(ctx),
    nowMs,
    lastAttemptMs: lastResumeAttemptMap.get(ctx) ?? 0,
    cooldownMs: 700,
    force,
  });
  if (!canResume) return;

  resumingContexts.add(ctx);
  lastResumeAttemptMap.set(ctx, nowMs);
  try {
    ctx
      .resume()
      .then(() => {
        resumingContexts.delete(ctx);
        onStateChange?.(ctx.state);
      })
      .catch(() => {
        resumingContexts.delete(ctx);
        onStateChange?.(ctx.state);
      });
  } catch {
    resumingContexts.delete(ctx);
    onStateChange?.(ctx.state);
  }
}

function resetGainToPassThrough(graph: AudioGraph): void {
  if (graph.lastAppliedKey === 'passthrough') return;
  graph.lastAppliedKey = 'passthrough';
  const now = graph.ctx.currentTime;
  graph.filter1.frequency.cancelScheduledValues(now);
  graph.filter2.frequency.cancelScheduledValues(now);
  graph.mainGain.gain.cancelScheduledValues(now);
  graph.beepGain.gain.cancelScheduledValues(now);
  graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
  graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
  graph.mainGain.gain.setTargetAtTime(1.0, now, 0.01);
  graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
}

/**
 * Unlocks Web Audio on a user gesture.
 * Only attaches createMediaElementSource() when live audio effects
 * (muffle/mute/beep) are actually needed and native fallback is not active.
 */
export function unlockProcessedAudio(
  mediaEl: HTMLMediaElement | null,
  shouldAttachGraph = false,
): void {
  if (!mediaEl) return;
  const graph = shouldAttachGraph
    ? ensureAudioGraph(mediaEl)
    : connectedElements.get(mediaEl) ?? null;
  if (graph) {
    resumeContextIfNeeded(graph.ctx, undefined, true);
  }
}

export interface RangePlaybackContext {
  start: number;
  end: number;
  allowCutAudio?: boolean;
}

export function useProcessedAudio(
  videoRef: React.RefObject<HTMLMediaElement | null>,
  videoUrl: string | null,
  regions: AudioRegion[],
  previewProcessed: boolean,
  isPlaying: boolean,
  rangePlaybackRef?: React.RefObject<RangePlaybackContext | null>,
  bypassWebAudio = false,
): { audioBlocked: boolean; resumeAudio: () => void } {
  const regionsRef = useRef(regions);
  regionsRef.current = regions;

  const previewRef = useRef(previewProcessed);
  previewRef.current = previewProcessed;

  const bypassRef = useRef(bypassWebAudio);
  bypassRef.current = bypassWebAudio;

  const pendingCutSeekRef = useRef<{ target: number; startedAt: number } | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);

  const syncBlockedState = useCallback((mediaEl: HTMLMediaElement, graph: AudioGraph | null) => {
    if (!graph || bypassRef.current) {
      setAudioBlocked((prev) => (prev ? false : prev));
      return;
    }
    const blocked = !mediaEl.paused && shouldResumeAudioContext(graph.ctx.state);
    setAudioBlocked((prev) => (prev === blocked ? prev : blocked));
  }, []);

  const resumeAudio = useCallback(() => {
    const mediaEl = videoRef.current;
    if (!mediaEl) return;
    if (mediaEl.muted) {
      mediaEl.muted = false;
    }
    if (mediaEl.volume <= 0) {
      mediaEl.volume = 1;
    }
    const graph = connectedElements.get(mediaEl) ?? null;
    if (graph && !bypassRef.current) {
      resumeContextIfNeeded(
        graph.ctx,
        (state) => {
          setAudioBlocked(!mediaEl.paused && shouldResumeAudioContext(state));
        },
        true,
      );
    } else {
      setAudioBlocked(false);
    }
  }, [videoRef]);

  const applyAudioForCurrentFrame = useCallback(
    (mediaEl: HTMLMediaElement, forcePlaying = false) => {
      const needsGraph =
        !bypassRef.current && needsAudioGraphProcessing(regionsRef.current, previewRef.current);
      const graph = needsGraph
        ? ensureAudioGraph(mediaEl)
        : connectedElements.get(mediaEl) ?? null;
      const t = mediaEl.currentTime;
      const activeRange = rangePlaybackRef?.current ?? null;
      const cutSkipDisabled = Boolean(activeRange?.allowCutAudio);
      const active = previewRef.current ? getActiveRegionAtTime(t, regionsRef.current) : null;
      const inCutRegion =
        previewRef.current &&
        regionsRef.current.some(
          (r) => r.mode === 'cut' && t >= r.start - 0.005 && t <= r.end + 0.005,
        );
      const playingNow = forcePlaying || !mediaEl.paused;

      if (pendingCutSeekRef.current) {
        const pending = pendingCutSeekRef.current;
        const reachedTarget = !mediaEl.seeking && Math.abs(t - pending.target) < 0.25;
        const timedOut = performance.now() - pending.startedAt > 750;
        if (reachedTarget || timedOut) {
          pendingCutSeekRef.current = null;
        }
      }

      // Skip over cut segments during full and slot/segment playback when previewing processed output
      if (
        !mediaEl.seeking &&
        !pendingCutSeekRef.current &&
        previewRef.current &&
        !cutSkipDisabled &&
        playingNow &&
        inCutRegion
      ) {
        const action = resolveCutPlaybackAction({
          currentTime: t,
          duration: mediaEl.duration,
          regions: regionsRef.current,
          previewProcessed: previewRef.current,
          disableCutSkip: cutSkipDisabled,
          isInitialPlay: forcePlaying,
          ended: mediaEl.ended,
          rangeStart: activeRange?.start,
          rangeEnd: activeRange?.end,
        });
        if (action.type === 'seek') {
          pendingCutSeekRef.current = { target: action.targetTime, startedAt: performance.now() };
          mediaEl.currentTime = action.targetTime;
        } else if (action.type === 'pause') {
          mediaEl.pause();
        }
      }

      if (!graph) {
        setAudioBlocked((prev) => (prev ? false : prev));
        return;
      }

      if (playingNow && !bypassRef.current) {
        resumeContextIfNeeded(graph.ctx, (state) => {
          setAudioBlocked(!mediaEl.paused && shouldResumeAudioContext(state));
        });
      }
      syncBlockedState(mediaEl, graph);

      const now = graph.ctx.currentTime;
      if (inCutRegion && !cutSkipDisabled && playingNow && previewRef.current) {
        if (graph.lastAppliedKey === 'cut-mute') return;
        graph.lastAppliedKey = 'cut-mute';
        graph.filter1.frequency.cancelScheduledValues(now);
        graph.filter2.frequency.cancelScheduledValues(now);
        graph.mainGain.gain.cancelScheduledValues(now);
        graph.beepGain.gain.cancelScheduledValues(now);
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.006);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.006);
      } else if (
        bypassRef.current ||
        !active ||
        !playingNow ||
        !previewRef.current ||
        active.mode === 'cut'
      ) {
        resetGainToPassThrough(graph);
      } else if (active.mode === 'muffle') {
        const cutoff = intensityToCutoffHz(active.intensity);
        const key = `muffle:${cutoff}:${active.intensity >= 0.55 ? 1 : 0}`;
        if (graph.lastAppliedKey === key) return;
        graph.lastAppliedKey = key;
        graph.filter1.frequency.cancelScheduledValues(now);
        graph.filter2.frequency.cancelScheduledValues(now);
        graph.mainGain.gain.cancelScheduledValues(now);
        graph.beepGain.gain.cancelScheduledValues(now);
        graph.filter1.frequency.setTargetAtTime(cutoff, now, 0.012);
        graph.filter2.frequency.setTargetAtTime(
          active.intensity >= 0.55 ? Math.max(150, cutoff - 35) : 20000,
          now,
          0.012,
        );
        graph.mainGain.gain.setTargetAtTime(0.82, now, 0.012);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      } else if (active.mode === 'mute') {
        if (graph.lastAppliedKey === 'mute') return;
        graph.lastAppliedKey = 'mute';
        graph.filter1.frequency.cancelScheduledValues(now);
        graph.filter2.frequency.cancelScheduledValues(now);
        graph.mainGain.gain.cancelScheduledValues(now);
        graph.beepGain.gain.cancelScheduledValues(now);
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.008);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      } else if (active.mode === 'beep') {
        if (graph.lastAppliedKey === 'beep') return;
        graph.lastAppliedKey = 'beep';
        graph.filter1.frequency.cancelScheduledValues(now);
        graph.filter2.frequency.cancelScheduledValues(now);
        graph.mainGain.gain.cancelScheduledValues(now);
        graph.beepGain.gain.cancelScheduledValues(now);
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.008);
        graph.beepGain.gain.setTargetAtTime(0.22, now, 0.008);
      }
    },
    [rangePlaybackRef, syncBlockedState],
  );

  // Attach listeners whenever a media element mounts / videoUrl changes
  useEffect(() => {
    const mediaEl = videoRef.current;
    if (!mediaEl || !videoUrl) {
      setAudioBlocked(false);
      return;
    }

    const handlePlay = () => {
      const needsGraph =
        !bypassRef.current && needsAudioGraphProcessing(regionsRef.current, previewRef.current);
      const graph = needsGraph
        ? ensureAudioGraph(mediaEl)
        : connectedElements.get(mediaEl) ?? null;
      if (graph && !bypassRef.current) {
        resumeContextIfNeeded(
          graph.ctx,
          (state) => {
            setAudioBlocked(!mediaEl.paused && shouldResumeAudioContext(state));
          },
          true,
        );
      }
      applyAudioForCurrentFrame(mediaEl, true);
    };

    const handlePause = () => {
      const graph = connectedElements.get(mediaEl);
      if (graph) {
        resetGainToPassThrough(graph);
      }
      setAudioBlocked(false);
    };

    const handleSeekOrPlaying = () => {
      applyAudioForCurrentFrame(mediaEl);
    };

    mediaEl.addEventListener('play', handlePlay);
    mediaEl.addEventListener('pause', handlePause);
    mediaEl.addEventListener('playing', handleSeekOrPlaying);
    mediaEl.addEventListener('seeked', handleSeekOrPlaying);
    return () => {
      mediaEl.removeEventListener('play', handlePlay);
      mediaEl.removeEventListener('pause', handlePause);
      mediaEl.removeEventListener('playing', handleSeekOrPlaying);
      mediaEl.removeEventListener('seeked', handleSeekOrPlaying);
    };
  }, [applyAudioForCurrentFrame, bypassWebAudio, videoRef, videoUrl]);

  // Continuous frame-accurate monitoring during playback
  useEffect(() => {
    const mediaEl = videoRef.current;
    if (!mediaEl) return;

    if (isPlaying && !bypassRef.current) {
      const needsGraph = needsAudioGraphProcessing(regionsRef.current, previewRef.current);
      const graph = needsGraph
        ? ensureAudioGraph(mediaEl)
        : connectedElements.get(mediaEl) ?? null;
      if (graph) {
        resumeContextIfNeeded(graph.ctx, (state) => {
          setAudioBlocked(!mediaEl.paused && shouldResumeAudioContext(state));
        });
      }
    }

    let rafId = 0;

    const tick = () => {
      applyAudioForCurrentFrame(mediaEl);
      if (isPlaying && !mediaEl.paused) {
        rafId = requestAnimationFrame(tick);
      }
    };

    tick();
    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      const graph = connectedElements.get(mediaEl);
      if (graph && !isPlaying) {
        resetGainToPassThrough(graph);
      }
    };
  }, [
    applyAudioForCurrentFrame,
    bypassWebAudio,
    videoRef,
    videoUrl,
    isPlaying,
    previewProcessed,
    regions,
  ]);

  return { audioBlocked, resumeAudio };
}
