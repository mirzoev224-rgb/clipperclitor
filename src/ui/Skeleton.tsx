import type { CSSProperties } from 'react';
import { cx } from './cx';

type SkeletonProps = {
  className?: string;
  width?: CSSProperties['width'];
  height?: CSSProperties['height'];
  style?: CSSProperties;
};

export function Skeleton({ className, width, height, style }: SkeletonProps) {
  return (
    <span
      className={cx('skeleton', className)}
      style={{ width, height, ...style }}
      aria-hidden="true"
    />
  );
}
