import { cloneElement, type ReactElement, type ReactNode } from 'react';
import { cx } from './cx';

type TooltipProps = {
  id: string;
  content: ReactNode;
  children: ReactElement<{ 'aria-describedby'?: string }>;
  className?: string;
};

/** CSS-driven tooltip that opens on hover/focus and links the trigger via aria-describedby. */
export function Tooltip({ id, content, children, className }: TooltipProps) {
  const trigger = cloneElement(children, { 'aria-describedby': id });
  return (
    <span className={cx('tooltip', className)}>
      {trigger}
      <span id={id} role="tooltip" className="tooltip__bubble">
        {content}
      </span>
    </span>
  );
}
