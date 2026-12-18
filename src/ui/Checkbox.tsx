import type { ReactNode } from 'react';
import { CheckIcon } from '@solar-icons/react/linear';
import { cx } from './cx';

type CheckboxProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
  className?: string;
};

/** Native checkbox with a full-row click target and a Solar check mark. */
export function Checkbox({ checked, onChange, label, disabled = false, className }: CheckboxProps) {
  return (
    <label className={cx('checkbox', disabled && 'is-disabled', className)}>
      <input
        type="checkbox"
        className="checkbox__input"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="checkbox__box" aria-hidden="true">
        <CheckIcon />
      </span>
      <span className="checkbox__text">{label}</span>
    </label>
  );
}
