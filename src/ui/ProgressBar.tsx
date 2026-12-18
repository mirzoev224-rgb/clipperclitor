import { cx } from './cx';

export type ProgressTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted';

type ProgressBarProps = {
  /** 0–100. Pass null for an indeterminate indicator. */
  value: number | null;
  label: string;
  tone?: ProgressTone;
  valueText?: string;
  className?: string;
};

export function ProgressBar({ value, label, tone = 'accent', valueText, className }: ProgressBarProps) {
  const clamped = value == null ? null : Math.min(100, Math.max(0, value));
  return (
    <div
      className={cx('progress', `progress--${tone}`, clamped == null && 'is-indeterminate', className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped == null ? undefined : Math.round(clamped)}
      aria-valuetext={valueText}
    >
      <span className="progress__fill" style={{ width: clamped == null ? '35%' : `${clamped}%` }} />
    </div>
  );
}
