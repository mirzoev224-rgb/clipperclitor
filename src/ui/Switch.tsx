import type { ReactNode } from 'react';
import { cx } from './cx';

type SwitchControlProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
};

function SwitchControl({ checked, onChange, disabled = false, ariaLabel, title }: SwitchControlProps) {
  return (
    <span className={cx('switch', checked && 'is-on', disabled && 'is-disabled')}>
      <input
        type="checkbox"
        role="switch"
        className="switch__input"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        title={title}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="switch__track" aria-hidden="true">
        <span className="switch__thumb" />
      </span>
    </span>
  );
}

export type SwitchProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
  title?: string;
};

export function Switch(props: SwitchProps) {
  return (
    <SwitchControl
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      ariaLabel={props.ariaLabel}
      title={props.title}
    />
  );
}

export type SwitchRowProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
};

/** A switch whose whole row (text included) is a single clickable label. */
export function SwitchRow({ checked, onChange, title, description, disabled = false, className }: SwitchRowProps) {
  return (
    <label className={cx('switch-row', checked && 'is-on', disabled && 'is-disabled', className)}>
      <span className="switch-row__text">
        <span className="switch-row__title">{title}</span>
        {description != null && <span className="switch-row__desc">{description}</span>}
      </span>
      <SwitchControl checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  );
}
