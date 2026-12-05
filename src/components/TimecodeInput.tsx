import { useEffect, useState } from 'react';
import { formatTimecode, parseTimecode, roundTime } from '../lib/timelineMath.ts';

interface TimecodeInputProps {
  value: number | null;
  min?: number;
  max: number;
  placeholder?: string;
  ariaLabel: string;
  allowEmpty?: boolean;
  onChange: (nextValue: number | null) => void;
  className?: string;
}

export function TimecodeInput({
  value,
  min = 0,
  max,
  placeholder = '00:00.00',
  ariaLabel,
  allowEmpty = false,
  onChange,
  className = '',
}: TimecodeInputProps) {
  const [isFocused, setIsFocused] = useState(false);
  const [draftText, setDraftText] = useState(() =>
    value !== null ? formatTimecode(value) : '',
  );

  useEffect(() => {
    if (!isFocused) {
      setDraftText(value !== null ? formatTimecode(value) : '');
    }
  }, [value, isFocused]);

  const commit = () => {
    const trimmed = draftText.trim();
    if (!trimmed && allowEmpty) {
      if (value !== null) {
        onChange(null);
      }
      setDraftText('');
      return;
    }
    if (value !== null && trimmed === formatTimecode(value)) {
      return;
    }
    const parsed = parseTimecode(trimmed);
    if (parsed === null) {
      setDraftText(value !== null ? formatTimecode(value) : '');
      return;
    }
    const safeMax = Math.max(min, max);
    const clamped = roundTime(Math.max(min, Math.min(safeMax, parsed)));
    onChange(clamped);
    setDraftText(formatTimecode(clamped));
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draftText}
      placeholder={placeholder}
      title="支持输入 MM:SS.cc（如 00:04.20）或秒数（如 4.2）"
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
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraftText(value !== null ? formatTimecode(value) : '');
          e.currentTarget.blur();
        }
      }}
      className={`font-mono tabular-nums text-xs rounded-md bg-[#0F1115] border border-[#2B3240] text-[#F1F5F9] placeholder-[#5B667A] focus:outline-none focus:border-sky-400 px-2 py-1 transition-colors ${className}`}
    />
  );
}
