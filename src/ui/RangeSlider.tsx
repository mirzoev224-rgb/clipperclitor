import {
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { cx } from './cx';

type RangeSliderProps = {
  min: number;
  max: number;
  valueStart: number;
  valueEnd: number;
  onChange: (start: number, end: number) => void;
  minGap?: number;
  disabled?: boolean;
  startLabel: string;
  endLabel: string;
  formatValue?: (value: number) => string;
};

/** Two-handle range slider built on native buttons with role="slider" (mouse, touch and keyboard). */
export function RangeSlider({
  min,
  max,
  valueStart,
  valueEnd,
  onChange,
  minGap = 1,
  disabled = false,
  startLabel,
  endLabel,
  formatValue = String,
}: RangeSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<'start' | 'end' | null>(null);

  const low = Math.min(min, max);
  const high = Math.max(min, max);
  const span = high - low;
  const gap = Math.min(minGap, span);
  const inactive = disabled || span <= 0;

  const start = Math.min(Math.max(valueStart, low), Math.max(low, high - gap));
  const end = Math.max(Math.min(valueEnd, high), Math.min(high, start + gap));

  const commit = (nextStart: number, nextEnd: number) => {
    const safeStart = Math.min(Math.max(Math.round(nextStart), low), Math.max(low, high - gap));
    const safeEnd = Math.max(Math.min(Math.round(nextEnd), high), Math.min(high, safeStart + gap));
    if (safeStart !== valueStart || safeEnd !== valueEnd) onChange(safeStart, safeEnd);
  };

  const moveStart = (candidate: number) => commit(candidate, end);
  const moveEnd = (candidate: number) => commit(start, candidate);

  const valueFromClientX = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return low;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(low + ratio * span);
  };

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (inactive) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-handle]')) return;
    event.preventDefault();
    const next = valueFromClientX(event.clientX);
    const handle: 'start' | 'end' = Math.abs(next - start) <= Math.abs(next - end) ? 'start' : 'end';
    dragRef.current = handle;
    if (handle === 'start') moveStart(next);
    else moveEnd(next);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
  };

  const handleTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (inactive || !dragRef.current) return;
    const next = valueFromClientX(event.clientX);
    if (dragRef.current === 'start') moveStart(next);
    else moveEnd(next);
  };

  const stopDragging = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handleThumbPointerDown = (handle: 'start' | 'end') => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (inactive) return;
    event.stopPropagation();
    dragRef.current = handle;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handleKeyDown = (handle: 'start' | 'end') => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (inactive) return;
    const current = handle === 'start' ? start : end;
    const step = event.shiftKey ? 10 : 1;
    let next: number | null = null;

    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = current - step;
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        next = current + step;
        break;
      case 'PageDown':
        next = current - 10;
        break;
      case 'PageUp':
        next = current + 10;
        break;
      case 'Home':
        next = handle === 'start' ? low : low + gap;
        break;
      case 'End':
        next = handle === 'start' ? high - gap : high;
        break;
      default:
        return;
    }

    event.preventDefault();
    if (handle === 'start') moveStart(next);
    else moveEnd(next);
  };

  const percent = (value: number) => (span > 0 ? ((value - low) / span) * 100 : 0);
  const startPercent = percent(start);
  const endPercent = percent(end);

  return (
    <div className={cx('range', inactive && 'is-disabled')}>
      <div
        ref={trackRef}
        className="range__track"
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
      >
        <div className="range__rail" />
        <div className="range__fill" style={{ left: `${startPercent}%`, width: `${Math.max(0, endPercent - startPercent)}%` }} />
        <button
          type="button"
          className="range__thumb"
          data-handle="start"
          role="slider"
          aria-label={startLabel}
          aria-orientation="horizontal"
          aria-valuemin={low}
          aria-valuemax={Math.max(low, end - gap)}
          aria-valuenow={start}
          aria-valuetext={formatValue(start)}
          disabled={inactive}
          style={{ left: `${startPercent}%` }}
          onPointerDown={handleThumbPointerDown('start')}
          onKeyDown={handleKeyDown('start')}
        />
        <button
          type="button"
          className="range__thumb"
          data-handle="end"
          role="slider"
          aria-label={endLabel}
          aria-orientation="horizontal"
          aria-valuemin={Math.min(high, start + gap)}
          aria-valuemax={high}
          aria-valuenow={end}
          aria-valuetext={formatValue(end)}
          disabled={inactive}
          style={{ left: `${endPercent}%` }}
          onPointerDown={handleThumbPointerDown('end')}
          onKeyDown={handleKeyDown('end')}
        />
      </div>
    </div>
  );
}
