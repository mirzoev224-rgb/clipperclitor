import type { ReactNode } from 'react';
import { DangerCircleIcon } from '@solar-icons/react/linear';
import { cx } from './cx';

type InlineErrorProps = {
  children: ReactNode;
  details?: ReactNode;
  id?: string;
  className?: string;
};

/** Error block with aria-live="polite" (role=status) and an optional raw details line. */
export function InlineError({ children, details, id, className }: InlineErrorProps) {
  return (
    <div id={id} className={cx('inline-error', className)} role="status" aria-live="polite">
      <DangerCircleIcon className="inline-error__icon" />
      <div className="inline-error__body">
        <div className="inline-error__text">{children}</div>
        {details != null && <div className="inline-error__details">{details}</div>}
      </div>
    </div>
  );
}

/** Compact single-line field error with icon. */
export function FieldError({ children, id, className }: { children: ReactNode; id?: string; className?: string }) {
  return (
    <p id={id} className={cx('field-error', className)} role="status" aria-live="polite">
      <DangerCircleIcon />
      <span>{children}</span>
    </p>
  );
}
