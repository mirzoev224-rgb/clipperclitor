import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { LoaderIcon } from '@solar-icons/react/linear';
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', block = false, className, type = 'button', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('btn', `btn--${variant}`, `btn--${size}`, block && 'btn--block', className)}
      {...rest}
    >
      {children}
    </button>
  );
});

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  children: ReactNode;
};

export function IconButton({ label, variant = 'secondary', size = 'md', className, children, type = 'button', ...rest }: IconButtonProps) {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      aria-label={label}
      className={cx('btn--icon', className)}
      {...rest}
    >
      {children}
    </Button>
  );
}

export function Spinner({ label, className }: { label?: string; className?: string }) {
  return (
    <span className={cx('spinner', className)} role={label ? 'status' : undefined} aria-label={label}>
      <LoaderIcon className="spin" />
    </span>
  );
}
