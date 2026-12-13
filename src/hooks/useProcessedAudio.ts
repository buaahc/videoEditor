import { useCallback, useEffect, useRef } from 'react';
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
}

const connectedElements = new WeakMap<HTMLVideoElement, AudioGraph>();

function ensureAudioGraph(videoEl: HTMLVideoElement): AudioGraph | null {
  const existing = connectedElements.get(videoEl);
  if (existing) {
    return existing;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(videoEl);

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

    const graph: AudioGraph = { ctx, filter1, filter2, mainGain, beepOsc, beepGain };
    connectedElements.set(videoEl, graph);
    return graph;
  } catch {
    return null;
  }
}

export function unlockProcessedAudio(videoEl: HTMLVideoElement | null): void {
  if (!videoEl) return;
  const graph = ensureAudioGraph(videoEl);
  if (graph && graph.ctx.state === 'suspended') {
    graph.ctx.resume().catch(() => {});
  }
}

export interface RangePlaybackContext {
  start: number;
  end: number;
  allowCutAudio?: boolean;
}

export function useProcessedAudio(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  videoUrl: string | null,
  regions: AudioRegion[],
  previewProcessed: boolean,
  isPlaying: boolean,
  rangePlaybackRef?: React.RefObject<RangePlaybackContext | null>,
) {
  const regionsRef = useRef(regions);
  regionsRef.current = regions;

  const previewRef = useRef(previewProcessed);
  previewRef.current = previewProcessed;

  const pendingCutSeekRef = useRef<{ target: number; startedAt: number } | null>(null);

  const applyAudioForCurrentFrame = useCallback(
    (videoEl: HTMLVideoElement, forcePlaying = false) => {
      const graph = connectedElements.get(videoEl);
      const t = videoEl.currentTime;
      const activeRange = rangePlaybackRef?.current ?? null;
      const cutSkipDisabled = Boolean(activeRange?.allowCutAudio);
      const active = previewRef.current ? getActiveRegionAtTime(t, regionsRef.current) : null;
      const inCutRegion =
        previewRef.current &&
        regionsRef.current.some(
          (r) => r.mode === 'cut' && t >= r.start - 0.005 && t <= r.end + 0.005,
        );
      const playingNow = forcePlaying || !videoEl.paused;

      if (pendingCutSeekRef.current) {
        const pending = pendingCutSeekRef.current;
        const reachedTarget = !videoEl.seeking && Math.abs(t - pending.target) < 0.25;
        const timedOut = performance.now() - pending.startedAt > 750;
        if (reachedTarget || timedOut) {
          pendingCutSeekRef.current = null;
        }
      }

      // Skip over cut segments during full and slot/segment playback when previewing processed output
      if (
        !videoEl.seeking &&
        !pendingCutSeekRef.current &&
        previewRef.current &&
        !cutSkipDisabled &&
        playingNow &&
        inCutRegion
      ) {
        const action = resolveCutPlaybackAction({
          currentTime: t,
          duration: videoEl.duration,
          regions: regionsRef.current,
          previewProcessed: previewRef.current,
          disableCutSkip: cutSkipDisabled,
          isInitialPlay: forcePlaying,
          ended: videoEl.ended,
          rangeStart: activeRange?.start,
          rangeEnd: activeRange?.end,
        });
        if (action.type === 'seek') {
          pendingCutSeekRef.current = { target: action.targetTime, startedAt: performance.now() };
          videoEl.currentTime = action.targetTime;
        } else if (action.type === 'pause') {
          videoEl.pause();
        }
      }

      if (!graph) return;

      if (playingNow && graph.ctx.state === 'suspended') {
        graph.ctx.resume().catch(() => {});
      }

      const now = graph.ctx.currentTime;
      if (inCutRegion && !cutSkipDisabled && playingNow && previewRef.current) {
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.006);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.006);
      } else if (!active || !playingNow || !previewRef.current || active.mode === 'cut') {
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(1.0, now, 0.01);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      } else if (active.mode === 'muffle') {
        const cutoff = intensityToCutoffHz(active.intensity);
        graph.filter1.frequency.setTargetAtTime(cutoff, now, 0.012);
        graph.filter2.frequency.setTargetAtTime(
          active.intensity >= 0.55 ? Math.max(150, cutoff - 35) : 20000,
          now,
          0.012,
        );
        graph.mainGain.gain.setTargetAtTime(0.82, now, 0.012);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      } else if (active.mode === 'mute') {
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.008);
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      } else if (active.mode === 'beep') {
        graph.filter1.frequency.setTargetAtTime(20000, now, 0.01);
        graph.filter2.frequency.setTargetAtTime(20000, now, 0.01);
        graph.mainGain.gain.setTargetAtTime(0.0, now, 0.008);
        graph.beepGain.gain.setTargetAtTime(0.22, now, 0.008);
      }
    },
    [rangePlaybackRef],
  );

  // Attach Web Audio graph whenever a video element mounts / videoUrl changes
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !videoUrl) return;

    const handlePlay = () => {
      const graph = ensureAudioGraph(videoEl);
      if (graph && graph.ctx.state === 'suspended') {
        graph.ctx.resume().catch(() => {});
      }
      applyAudioForCurrentFrame(videoEl, true);
    };

    const handleSeekOrPlaying = () => {
      applyAudioForCurrentFrame(videoEl);
    };

    videoEl.addEventListener('play', handlePlay);
    videoEl.addEventListener('playing', handleSeekOrPlaying);
    videoEl.addEventListener('seeked', handleSeekOrPlaying);
    return () => {
      videoEl.removeEventListener('play', handlePlay);
      videoEl.removeEventListener('playing', handleSeekOrPlaying);
      videoEl.removeEventListener('seeked', handleSeekOrPlaying);
    };
  }, [applyAudioForCurrentFrame, videoRef, videoUrl]);

  // Continuous frame-accurate monitoring during playback
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (isPlaying) {
      const graph = ensureAudioGraph(videoEl);
      if (graph && graph.ctx.state === 'suspended') {
        graph.ctx.resume().catch(() => {});
      }
    }

    let rafId = 0;

    const tick = () => {
      applyAudioForCurrentFrame(videoEl);
      if (isPlaying && !videoEl.paused) {
        rafId = requestAnimationFrame(tick);
      }
    };

    tick();
    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      const graph = connectedElements.get(videoEl);
      if (graph && !isPlaying) {
        const now = graph.ctx.currentTime;
        graph.beepGain.gain.setTargetAtTime(0.0, now, 0.008);
      }
    };
  }, [applyAudioForCurrentFrame, videoRef, videoUrl, isPlaying, previewProcessed, regions]);
}
