import type { JobProgress } from '../types';

export const emptyProgress = (): JobProgress => ({ percent: null, total: null, speed: null, eta: null });

const UNIT_MAP: Record<string, string> = {
  B: 'Б',
  KB: 'КБ',
  KiB: 'КБ',
  MB: 'МБ',
  MiB: 'МБ',
  GB: 'ГБ',
  GiB: 'ГБ',
  TB: 'ТБ',
  TiB: 'ТБ',
  PB: 'ПБ',
  PiB: 'ПБ',
  'B/s': 'Б/с',
  'KB/s': 'КБ/с',
  'KiB/s': 'КБ/с',
  'MB/s': 'МБ/с',
  'MiB/s': 'МБ/с',
  'GB/s': 'ГБ/с',
  'GiB/s': 'ГБ/с',
  'TB/s': 'ТБ/с',
  'TiB/s': 'ТБ/с',
  'PB/s': 'ПБ/с',
  'PiB/s': 'ПБ/с',
};

const normalizeUnit = (raw: string): string | null => {
  const compact = raw.trim().replace(/\s+/g, '');
  const m = /^([\d.]+)([A-Za-z/]+)$/.exec(compact);
  if (!m) return null;
  const number = m[1].replace(/\.$/, '').replace('.', ',');
  const unit = UNIT_MAP[m[2]] ?? m[2];
  return `${number} ${unit}`;
};

/**
 * Parses yt-dlp `[download]` lines such as:
 * `[download]  42.3% of ~ 120.00MiB at  2.35MiB/s ETA 00:49`
 */
export const parseProgressLine = (line: string): Pick<JobProgress, 'percent' | 'total' | 'speed' | 'eta'> | null => {
  const head = /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+\s*[KMGTP]?i?B)/i.exec(line);
  if (!head) return null;

  const percent = Math.min(100, Math.max(0, Number(head[1])));
  if (!Number.isFinite(percent)) return null;

  const total = normalizeUnit(head[2]);
  const speedMatch = /\bat\s+(Unknown\s+[KMGTP]?i?B\/s|[\d.]+\s*[KMGTP]?i?B\/s)/i.exec(line);
  const speed = speedMatch ? normalizeUnit(speedMatch[1]) : null;
  const etaMatch = /\bETA\s+([0-9:]+|Unknown)/i.exec(line);
  const eta = etaMatch && !/^unknown$/i.test(etaMatch[1]) ? etaMatch[1] : null;

  return { percent, total, speed, eta };
};

export type OutputLine = { path: string; final: boolean };

/**
 * Extracts the output file path from yt-dlp log lines.
 * `final` is true when the line names a finished file (merge/audio/post-processing/existing download).
 */
export const parseOutputLine = (line: string): OutputLine | null => {
  const merge = /^\[Merger\]\s+Merging formats into\s+"(.+)"\s*$/.exec(line);
  if (merge) return { path: merge[1], final: true };

  const audio = /^\[ExtractAudio\]\s+Destination:\s*(.+?)\s*$/.exec(line);
  if (audio) return { path: audio[1], final: true };

  const existing = /^\[download\]\s+(.+?)\s+has already been downloaded\s*$/.exec(line);
  if (existing) return { path: existing[1], final: true };

  const destination = /^\[download\]\s+Destination:\s*(.+?)\s*$/.exec(line);
  if (destination) return { path: destination[1], final: false };

  return null;
};

export const formatPercent = (percent: number): string => {
  const rounded = Math.round(percent * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text.replace('.', ',')}%`;
};
