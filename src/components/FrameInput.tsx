import { useCallback, useEffect, useRef, useState } from 'react';
import { frameToTime, timeToFrame } from '../lib/timelineMath.ts';

interface FrameInputProps {
  value: number | null;
  fps: number;
  minTime?: number;
  maxTime: number;
  placeholder?: string;
  ariaLabel: string;
  allowEmpty?: boolean;
  disabled?: boolean;
  onChange: (nextTime: number | null) => void;
  className?: string;
}

export function FrameInput({
  value,
  fps,
  minTime = 0,
  maxTime,
  placeholder = '帧数',
  ariaLabel,
  allowEmpty = false,
  disabled = false,
  onChange,
  className = '',
}: FrameInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const formattedCurrent = value !== null ? String(timeToFrame(value, fps)) : '';
  const [draftText, setDraftText] = useState(formattedCurrent);

  const latestFrameRef = useRef<number | null>(
    value !== null ? timeToFrame(value, fps) : null,
  );
  const propsRef = useRef({ value, fps, minTime, maxTime, disabled, onChange, isFocused, draftText });
  propsRef.current = { value, fps, minTime, maxTime, disabled, onChange, isFocused, draftText };

  useEffect(() => {
    const nextFrame = value !== null ? timeToFrame(value, fps) : null;
    latestFrameRef.current = nextFrame;
    if (!isFocused) {
      setDraftText(nextFrame !== null ? String(nextFrame) : '');
    }
  }, [value, fps, isFocused]);

  const stepFrame = useCallback((delta: number) => {
    const {
      fps: curFps,
      minTime: curMin,
      maxTime: curMax,
      onChange: handleChange,
      draftText: curDraft,
    } = propsRef.current;

    const safeMaxTime = Math.max(curMin, curMax);
    const minFrame = timeToFrame(curMin, curFps);
    const maxFrame = timeToFrame(safeMaxTime, curFps);

    let baseFrame = latestFrameRef.current;
    if (/^\d+$/.test(curDraft.trim())) {
      baseFrame = Number(curDraft.trim());
    }
    if (baseFrame === null) {
      baseFrame = minFrame;
    }

    const nextFrame = Math.max(minFrame, Math.min(maxFrame, baseFrame + delta));
    const nextTime = frameToTime(nextFrame, curFps, curMin, safeMaxTime);
    const resolvedFrame = timeToFrame(nextTime, curFps);

    latestFrameRef.current = resolvedFrame;
    setDraftText(String(resolvedFrame));
    handleChange(nextTime);
  }, []);

  useEffect(() => {
    const el = inputRef.current;
    if (!el || disabled) return;

    const handleWheel = (e: WheelEvent) => {
      if (propsRef.current.disabled || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      stepFrame(e.deltaY < 0 ? 1 : -1);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [disabled, stepFrame]);

  const commit = () => {
    const trimmed = draftText.trim();
    if (!trimmed && allowEmpty) {
      if (value !== null) {
        onChange(null);
      }
      latestFrameRef.current = null;
      setDraftText('');
      return;
    }
    if (value !== null && trimmed === String(timeToFrame(value, fps))) {
      return;
    }
    if (!/^\d+$/.test(trimmed)) {
      setDraftText(value !== null ? String(timeToFrame(value, fps)) : '');
      return;
    }
    const parsedFrame = Number(trimmed);
    if (!Number.isFinite(parsedFrame) || parsedFrame < 0) {
      setDraftText(value !== null ? String(timeToFrame(value, fps)) : '');
      return;
    }

    const safeMaxTime = Math.max(minTime, maxTime);
    const nextTime = frameToTime(parsedFrame, fps, minTime, safeMaxTime);
    const resolvedFrame = timeToFrame(nextTime, fps);
    latestFrameRef.current = resolvedFrame;
    onChange(nextTime);
    setDraftText(String(resolvedFrame));
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="numeric"
      disabled={disabled}
      aria-label={ariaLabel}
      value={draftText}
      placeholder={placeholder}
      title={
        disabled
          ? '当前选段已锁定，解锁后可修改'
          : `按帧号设置（当前视频 ${fps}fps，支持鼠标滚轮或上下键每步 ±1 帧）`
      }
      onFocus={(e) => {
        setIsFocused(true);
        e.currentTarget.select();
      }}
      onBlur={() => {
        setIsFocused(false);
        commit();
      }}
      onChange={(e) => setDraftText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          stepFrame(1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          stepFrame(-1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraftText(value !== null ? String(timeToFrame(value, fps)) : '');
          e.currentTarget.blur();
        }
      }}
      className={`font-mono tabular-nums text-xs rounded-md bg-[#0F1115] border border-[#2B3240] text-[#F1F5F9] placeholder-[#5B667A] focus:outline-none focus:border-sky-400 px-2 py-1 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${disabled ? '' : 'cursor-ns-resize focus:cursor-text'} ${className}`}
    />
  );
}
