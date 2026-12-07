import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AUDIO_WHEEL_STEP_SECONDS,
  formatTimecode,
  parseTimecode,
  roundTime,
  stepTimeValue,
} from '../lib/timelineMath.ts';

interface TimecodeInputProps {
  value: number | null;
  min?: number;
  max: number;
  stepSeconds?: number;
  placeholder?: string;
  ariaLabel: string;
  allowEmpty?: boolean;
  disabled?: boolean;
  onChange: (nextValue: number | null) => void;
  className?: string;
}

export function TimecodeInput({
  value,
  min = 0,
  max,
  stepSeconds = AUDIO_WHEEL_STEP_SECONDS,
  placeholder = '00:00.00',
  ariaLabel,
  allowEmpty = false,
  disabled = false,
  onChange,
  className = '',
}: TimecodeInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState(() =>
    value !== null ? formatTimecode(value) : '',
  );

  const latestValueRef = useRef<number | null>(value);
  const propsRef = useRef({ value, min, max, stepSeconds, disabled, onChange });
  propsRef.current = { value, min, max, stepSeconds, disabled, onChange };

  useEffect(() => {
    latestValueRef.current = value;
    if (!isFocused) {
      setDraftText(value !== null ? formatTimecode(value) : '');
    }
  }, [value, isFocused]);

  const stepBy = useCallback((deltaSteps: number) => {
    const {
      min: curMin,
      max: curMax,
      stepSeconds: curStep,
      onChange: handleChange,
    } = propsRef.current;

    const nextTime = stepTimeValue(
      latestValueRef.current,
      deltaSteps,
      curStep,
      curMin,
      curMax,
    );
    latestValueRef.current = nextTime;
    setDraftText(formatTimecode(nextTime));
    handleChange(nextTime);
  }, []);

  useEffect(() => {
    const el = inputRef.current;
    if (!el || stepSeconds <= 0 || disabled) return;

    const handleWheel = (e: WheelEvent) => {
      if (propsRef.current.disabled || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      stepBy(e.deltaY < 0 ? 1 : -1);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [disabled, stepBy, stepSeconds]);

  const commit = () => {
    const trimmed = draftText.trim();
    if (!trimmed && allowEmpty) {
      if (value !== null) {
        onChange(null);
      }
      latestValueRef.current = null;
      setDraftText('');
      return;
    }
    if (value !== null && trimmed === formatTimecode(value)) {
      return;
    }
    const parsed = parseTimecode(trimmed);
    if (parsed === null) {
      latestValueRef.current = value;
      setDraftText(value !== null ? formatTimecode(value) : '');
      return;
    }
    const safeMax = Math.max(min, max);
    const clamped = roundTime(Math.max(min, Math.min(safeMax, parsed)));
    latestValueRef.current = clamped;
    onChange(clamped);
    setDraftText(formatTimecode(clamped));
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      disabled={disabled}
      aria-label={ariaLabel}
      value={draftText}
      placeholder={placeholder}
      title={
        disabled
          ? '当前选段已锁定，解锁后可修改'
          : `支持输入 MM:SS.cc（如 00:04.20）或秒数（如 4.2），鼠标滚轮或上下键每步 ±${stepSeconds}s`
      }
      onFocus={(e) => {
        setIsFocused(true);
        e.currentTarget.select();
      }}
      onBlur={() => {
        setIsFocused(false);
        commit();
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        setDraftText(nextText);
        const parsed = parseTimecode(nextText);
        if (parsed !== null) {
          latestValueRef.current = parsed;
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' && stepSeconds > 0) {
          e.preventDefault();
          stepBy(1);
        } else if (e.key === 'ArrowDown' && stepSeconds > 0) {
          e.preventDefault();
          stepBy(-1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          latestValueRef.current = value;
          setDraftText(value !== null ? formatTimecode(value) : '');
          e.currentTarget.blur();
        }
      }}
      className={`font-mono tabular-nums text-xs rounded-md bg-[#0F1115] border border-[#2B3240] text-[#F1F5F9] placeholder-[#5B667A] focus:outline-none focus:border-sky-400 px-2 py-1 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${!disabled && stepSeconds > 0 ? 'cursor-ns-resize focus:cursor-text' : ''} ${className}`}
    />
  );
}
