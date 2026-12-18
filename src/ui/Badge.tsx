import type { ReactNode } from 'react';
import { cx } from './cx';

export type BadgeTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted';

type BadgeProps = {
  tone: BadgeTone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  live?: boolean;
};

export function Badge({ tone, icon, children, className, live = false }: BadgeProps) {
  return (
    <span className={cx('badge', `badge--${tone}`, className)} aria-live={live ? 'polite' : undefined}>
      {icon}
      <span>{children}</span>
    </span>
  );
}
