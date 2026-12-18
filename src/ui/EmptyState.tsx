import type { ReactNode } from 'react';
import { cx } from './cx';

type EmptyStateProps = {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
};

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cx('empty-state', className)}>
      <span className="empty-state__icon" aria-hidden="true">
        {icon}
      </span>
      <p className="empty-state__title">{title}</p>
      {description != null && <p className="empty-state__desc">{description}</p>}
      {action != null && <div className="empty-state__action">{action}</div>}
    </div>
  );
}
