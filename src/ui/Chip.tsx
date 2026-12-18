import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { CheckCircleIcon } from '@solar-icons/react/linear';
import { cx } from './cx';

export type ChipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  selected: boolean;
  children: ReactNode;
};

export function Chip({ selected, className, children, type = 'button', ...rest }: ChipProps) {
  return (
    <button
      type={type}
      className={cx('chip', selected && 'is-selected', className)}
      aria-pressed={selected}
      {...rest}
    >
      {selected && <CheckCircleIcon />}
      {children}
    </button>
  );
}
