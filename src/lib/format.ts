/** Formats seconds as HH:MM:SS. */
export const fmt = (s: number | null | undefined): string => {
  if (s == null || !Number.isFinite(s)) return '—';
  const n = Math.max(0, Math.floor(s));
  return `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
};

export const fmtSize = (bytes: number): string => {
  if (!bytes) return '0 МБ';
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace('.', ',')} МБ`;
};

const trimZeros = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',');

export const fmtEstimate = (bytes?: number | null): string => {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  const roundedMb = mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10;
  if (roundedMb >= 1024) {
    const gb = mb / 1024;
    return `${gb >= 100 ? Math.round(gb) : trimZeros(gb.toFixed(gb >= 10 ? 1 : 2))} ГБ`;
  }
  return `${mb >= 100 ? Math.round(mb) : trimZeros(mb.toFixed(1))} МБ`;
};

/** Parses H:MM:SS / HH:MM:SS into seconds. Returns null for malformed input. */
export const parseClock = (value: string): number | null => {
  const m = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(value.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) ? total : null;
};

/** Truncates a path in the middle while keeping the drive/head and the last folders. */
export const middleTruncate = (value: string, maxLength = 38): string => {
  if (value.length <= maxLength) return value;
  const headLen = Math.max(6, Math.floor((maxLength - 1) * 0.45));
  const tailLen = Math.max(6, maxLength - 1 - headLen);
  let head = value.slice(0, headLen);
  let tail = value.slice(-tailLen);

  const lastSep = Math.max(head.lastIndexOf('\\'), head.lastIndexOf('/'));
  if (lastSep >= 3) head = head.slice(0, lastSep);

  const firstSep = tail.search(/[\\/]/);
  if (firstSep >= 0) tail = tail.slice(firstSep);

  return `${head}…${tail}`;
};

export const isValidUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname.includes('.') && parsed.hostname.length >= 4;
  } catch {
    return false;
  }
};

export const hostnameFromUrl = (value: string): string => {
  try {
    return new URL(value.trim()).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
};

/**
 * User-facing version label: 1.0.0 -> 1.0, 1.1.0 -> 1.1, 1.0.1 -> 1.0.1.
 * Internal semver (updater, npm, Cargo) always keeps all three parts.
 */
export const displayVersion = (version: string | null | undefined): string => {
  const value = (version ?? '').trim().replace(/^v/i, '');
  const round = /^(\d+\.\d+)\.0$/.exec(value);
  return round ? round[1] : value;
};
