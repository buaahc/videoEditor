import { useCallback, useEffect, useRef } from 'react';
import { getActiveRegionAtTime, intensityToCutoffHz } from '../lib/timelineMath.ts';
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

export function useProcessedAudio(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  videoUrl: string | null,
  regions: AudioRegion[],
  previewProcessed: boolean,
  isPlaying: boolean,
  disableCutSkip = false,
) {
  const regionsRef = useRef(regions);
  regionsRef.current = regions;

  const previewRef = useRef(previewProcessed);
  previewRef.current = previewProcessed;

  const disableCutSkipRef = useRef(disableCutSkip);
  disableCutSkipRef.current = disableCutSkip;

  const applyAudioForCurrentFrame = useCallback((videoEl: HTMLVideoElement, forcePlaying = false) => {
    const graph = connectedElements.get(videoEl);
    const t = videoEl.currentTime;
    const active = previewRef.current ? getActiveRegionAtTime(t, regionsRef.current) : null;
    const playingNow = forcePlaying || !videoEl.paused;

    // Skip over cut segments during full playback when previewing processed output
    if (
      previewRef.current &&
      !disableCutSkipRef.current &&
      playingNow &&
      active &&
      active.mode === 'cut'
    ) {
      const nextTime = Math.min(videoEl.duration || active.end, active.end + 0.02);
      if (nextTime > t && nextTime < (videoEl.duration || Infinity) - 0.05) {
        videoEl.currentTime = nextTime;
      } else {
        videoEl.pause();
      }
    }

    if (!graph) return;

    if (playingNow && graph.ctx.state === 'suspended') {
      graph.ctx.resume().catch(() => {});
    }

    const now = graph.ctx.currentTime;
    if (!active || !playingNow || !previewRef.current) {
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
  }, []);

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
