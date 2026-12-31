import { fmtEstimate } from './format';
import type {
  DownloadMode,
  Info,
  JobProgress,
  ProgressHint,
  ProgressTracker,
  StreamProgress,
  VideoContainer,
} from '../types';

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

const sizeMultiplier = (unit: string): number => {
  const lower = unit.toLowerCase();
  if (lower === 'b') return 1;
  const binary = lower.includes('i');
  const exp = { k: 1, m: 2, g: 3, t: 4, p: 5 }[lower[0]] ?? 0;
  return (binary ? 1024 : 1000) ** exp;
};

const parseSizeBytes = (raw: string): number | null => {
  const m = /^([\d.]+)\s*([KMGTP]?i?B)$/i.exec(raw.trim());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  return value * sizeMultiplier(m[2]);
};

const parseSpeedBytes = (raw: string): number | null => {
  const m = /^([\d.]+)\s*([KMGTP]?i?B)\/s$/i.exec(raw.trim());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value * sizeMultiplier(m[2]);
};

export type ParsedProgressLine = {
  percent: number;
  /** yt-dlp printed `~` before the total: it is a running estimate, not an exact size. */
  estimated: boolean;
  totalBytes: number | null;
  totalText: string | null;
  speed: string | null;
  speedBytes: number | null;
  eta: string | null;
  fragIndex: number | null;
  fragCount: number | null;
  /** Final `[download] 100% of X in HH:MM:SS at ...` summary line. */
  summary: boolean;
};

/**
 * Parses yt-dlp `[download]` lines such as:
 * `[download]  42.3% of ~ 120.00MiB at  2.35MiB/s ETA 00:49 (frag 12/40)`
 */
export const parseProgressLine = (line: string): ParsedProgressLine | null => {
  const text = line.trim();
  const head = /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(~)?\s*([\d.]+\s*[KMGTP]?i?B)\b/i.exec(text);
  if (!head) return null;

  const percent = Math.min(100, Math.max(0, Number(head[1])));
  if (!Number.isFinite(percent)) return null;

  const speedMatch = /\bat\s+(Unknown\s+[KMGTP]?i?B\/s|[\d.]+\s*[KMGTP]?i?B\/s)/i.exec(text);
  const speedRaw = speedMatch ? speedMatch[1].trim() : null;
  const speed = speedRaw ? normalizeUnit(speedRaw) : null;
  const etaMatch = /\bETA\s+([0-9:]+|Unknown)/i.exec(text);
  const eta = etaMatch && !/^unknown$/i.test(etaMatch[1]) ? etaMatch[1] : null;
  const fragMatch = /\(frag\s+(\d+)(?:\/(\d+))?\)/i.exec(text);
  const fragIndex = fragMatch ? Number(fragMatch[1]) : null;
  const fragCount = fragMatch && fragMatch[2] != null ? Number(fragMatch[2]) : null;

  return {
    percent,
    estimated: Boolean(head[2]),
    totalBytes: parseSizeBytes(head[3]),
    totalText: normalizeUnit(head[3]),
    speed,
    speedBytes: speedRaw ? parseSpeedBytes(speedRaw) : null,
    eta,
    fragIndex: fragIndex != null && Number.isFinite(fragIndex) ? fragIndex : null,
    fragCount: fragCount != null && Number.isFinite(fragCount) ? fragCount : null,
    summary: /\bin\s+\d+:\d{2}(?::\d{2})?\s+at\s+/i.test(text),
  };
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

const formatEta = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
};

const DEFAULT_VIDEO_WEIGHTS = [0.9, 0.1];
const DEFAULT_AUDIO_WEIGHTS = [1];

/**
 * Builds a stable size hint from the preview info so progress can be weighted across
 * the video and audio streams and display an estimated total that does not jitter.
 */
export const buildProgressHint = (
  info: Info | null | undefined,
  mode: DownloadMode,
  quality: string,
  container: VideoContainer,
  clipRatio = 1,
): ProgressHint | null => {
  if (!info) return null;
  const ratio = Number.isFinite(clipRatio) && clipRatio > 0 ? Math.min(1, clipRatio) : 1;
  const scale = (bytes: number) => Math.max(1, Math.round(bytes * ratio));

  if (mode === 'audio') {
    const base = info.audio_sizes?.[quality];
    if (typeof base !== 'number' || !(base > 0)) return null;
    return { totalBytes: scale(base), audioBytes: 0, streams: 1 };
  }

  const totalBase = info.sizes?.[container]?.[quality];
  if (typeof totalBase !== 'number' || !(totalBase > 0)) return null;
  const audioRaw = info.audio_sizes?.m4a;
  const audioBase = Math.min(
    Math.max(1, typeof audioRaw === 'number' && audioRaw > 0 ? audioRaw : totalBase * 0.08),
    totalBase * 0.6,
  );
  const audioBytes = Math.min(scale(audioBase), Math.max(0, scale(totalBase) - 1));
  return {
    totalBytes: Math.max(scale(totalBase), audioBytes + 1),
    audioBytes,
    streams: 2,
  };
};

export type ProgressContext = {
  hint?: ProgressHint | null;
  mode: DownloadMode;
};

const createStream = (dest: string | null, finished = false): StreamProgress => ({
  dest,
  fraction: finished ? 1 : 0,
  finished,
  exactTotalBytes: null,
  exactTotalText: null,
  finalBytes: null,
  maxFragIndex: 0,
  fragCount: null,
  estimated: false,
  sawProgress: finished,
});

const weightsForHint = (hint: ProgressHint): number[] => {
  if (hint.streams >= 2) {
    const audio = Math.max(1, hint.audioBytes);
    const video = hint.totalBytes > audio ? hint.totalBytes - audio : Math.max(1, hint.totalBytes) * 0.9;
    return [video, hint.totalBytes > audio ? audio : Math.max(1, hint.totalBytes) * 0.1];
  }
  return [Math.max(1, hint.totalBytes)];
};

const defaultWeightsForStreams = (streams: number): number[] => {
  if (streams <= 1) return [1];
  // The first stream is video, the remaining ones are audio tracks.
  return [0.9, ...Array.from({ length: streams - 1 }, () => 0.1 / (streams - 1))];
};

const createTracker = (hint: ProgressHint | null, mode: DownloadMode): ProgressTracker => ({
  itemIndex: 0,
  itemCount: 1,
  hint,
  weights: hint ? weightsForHint(hint) : mode === 'video' ? [...DEFAULT_VIDEO_WEIGHTS] : [...DEFAULT_AUDIO_WEIGHTS],
  streams: [],
  shownPercent: 0,
  speedBytes: null,
  etaSec: null,
});

const cloneTracker = (tracker: ProgressTracker): ProgressTracker => ({
  ...tracker,
  weights: [...tracker.weights],
  streams: tracker.streams.map((stream) => ({ ...stream })),
});

const addStream = (tracker: ProgressTracker, dest: string | null, finished = false): StreamProgress => {
  if (tracker.streams.length >= tracker.weights.length) {
    const last = tracker.weights[tracker.weights.length - 1];
    tracker.weights.push(last != null && last > 0 ? last : 1);
  }
  const stream = createStream(dest, finished);
  tracker.streams.push(stream);
  return stream;
};

const itemFraction = (tracker: ProgressTracker): number => {
  const totalWeight = tracker.weights.reduce((sum, weight) => sum + weight, 0);
  if (!(totalWeight > 0)) return 0;
  let weighted = 0;
  for (let i = 0; i < tracker.weights.length; i += 1) {
    const fraction = tracker.streams[i]?.fraction ?? 0;
    weighted += tracker.weights[i] * Math.min(1, Math.max(0, fraction));
  }
  return Math.min(1, Math.max(0, weighted / totalWeight));
};

const totalTextFor = (tracker: ProgressTracker): string | null => {
  if (tracker.hint) {
    return fmtEstimate(tracker.hint.totalBytes * Math.max(1, tracker.itemCount)) || null;
  }
  const streams = tracker.streams;
  if (streams.length === 0) return null;
  if (streams.length === 1) return streams[0].exactTotalText;

  let sum = 0;
  for (const stream of streams) {
    const bytes = stream.finished
      ? (stream.finalBytes ?? stream.exactTotalBytes)
      : stream.exactTotalBytes;
    if (bytes != null) sum += bytes;
  }
  return sum > 0 ? fmtEstimate(sum) : null;
};

const updateEta = (tracker: ProgressTracker): void => {
  const hint = tracker.hint;
  if (!hint) return;
  const total = hint.totalBytes * Math.max(1, tracker.itemCount);
  const remaining = Math.max(0, total * (1 - tracker.shownPercent / 100));
  if (tracker.shownPercent >= 99.95 || remaining <= total * 0.0005) {
    tracker.etaSec = 0;
    return;
  }
  if (!tracker.speedBytes || tracker.speedBytes <= 0) {
    tracker.etaSec = null;
    return;
  }
  const raw = remaining / tracker.speedBytes;
  tracker.etaSec = tracker.etaSec == null ? raw : tracker.etaSec * 0.65 + raw * 0.35;
};

const finishProgress = (
  prev: JobProgress,
  tracker: ProgressTracker,
  parsed: ParsedProgressLine | null,
  etaOverride?: string | null,
): JobProgress => {
  const overall = ((tracker.itemIndex + itemFraction(tracker)) / Math.max(1, tracker.itemCount)) * 100;
  const clamped = Math.min(100, Math.max(0, overall));
  // Never let the shown percentage move backwards, even across stream/item boundaries.
  tracker.shownPercent = Math.max(tracker.shownPercent, clamped);

  let speed = prev.speed;
  if (parsed) speed = parsed.speed;

  let eta: string | null;
  if (tracker.hint) {
    if (parsed && parsed.speedBytes != null && parsed.speedBytes > 0) {
      tracker.speedBytes = parsed.speedBytes;
    }
    if (parsed) updateEta(tracker);
    eta = tracker.etaSec == null ? null : formatEta(tracker.etaSec);
  } else {
    eta = parsed ? parsed.eta : etaOverride !== undefined ? etaOverride : prev.eta;
  }
  if (eta == null && tracker.shownPercent >= 99.95) eta = '00:00';

  return {
    percent: tracker.shownPercent,
    total: totalTextFor(tracker),
    speed,
    eta,
    tracker,
  };
};

/**
 * Folds one yt-dlp output line into the job progress.
 *
 * - Fragmented downloads (HLS/DASH) report a `~` running-average total estimate and a
 *   wildly jittering raw percent. We ignore that estimate and track completed fragments.
 * - Video+audio jobs download two streams sequentially; their fractions are combined
 *   using size weights from the preview so the bar does not restart at 0%.
 * - The displayed percent is a high-water mark, so it never goes backwards.
 * - The displayed total stays stable: the preview estimate if available, otherwise an
 *   exact yt-dlp total (and never the jittering `~` estimate).
 */
export const advanceProgress = (
  prev: JobProgress,
  line: string,
  context: ProgressContext,
): JobProgress => {
  const text = line.trim();
  if (!text || !text.startsWith('[')) return prev;

  const tracker = prev.tracker ?? null;
  const makeTracker = () => {
    const base = tracker ? cloneTracker(tracker) : createTracker(context.hint ?? null, context.mode);
    if (!base.hint && context.hint) base.hint = context.hint;
    return base;
  };

  const itemMatch = /^\[download\]\s+Downloading item\s+(\d+)\s+of\s+(\d+)\b/i.exec(text);
  if (itemMatch) {
    const t = makeTracker();
    const count = Math.max(1, Number(itemMatch[2]));
    t.itemIndex = Math.max(0, Math.min(count - 1, Number(itemMatch[1]) - 1));
    t.itemCount = count;
    t.streams = [];
    t.speedBytes = null;
    t.etaSec = null;
    return finishProgress(prev, t, null, null);
  }

  const formatMatch = /^\[info\]\s+.*?:\s+Downloading\s+\d+\s+format\(s\):\s*(.+?)\s*$/i.exec(text);
  if (formatMatch) {
    const t = makeTracker();
    if (t.streams.length === 0) {
      const specs = formatMatch[1].split(',').map((spec) => spec.trim()).filter(Boolean);
      const streams = Math.max(1, ...specs.map((spec) => spec.split('+').length));
      if (streams <= 1) {
        t.weights = [1];
      } else if (!t.hint || t.hint.streams < 2) {
        t.weights = defaultWeightsForStreams(streams);
      }
    }
    return { ...prev, tracker: t };
  }

  const destMatch = /^\[download\]\s+Destination:\s*(.+?)\s*$/.exec(text);
  if (destMatch) {
    const t = makeTracker();
    const path = destMatch[1];
    const last = t.streams[t.streams.length - 1];
    if (!last) {
      addStream(t, path);
    } else if (!last.sawProgress && !last.finished && (last.dest == null || last.dest === path)) {
      last.dest = path;
    } else {
      addStream(t, path);
    }
    return finishProgress(prev, t, null, null);
  }

  const existingMatch = /^\[download\]\s+(.+?)\s+has already been downloaded\s*$/.exec(text);
  if (existingMatch) {
    const t = makeTracker();
    const path = existingMatch[1].trim();
    // The whole item is already on disk: mark every stream of it as finished so the
    // weighted progress does not stop at the video share (e.g. 96.7%).
    for (const stream of t.streams) {
      stream.dest = stream.dest ?? path;
      stream.finished = true;
      stream.fraction = 1;
      stream.sawProgress = true;
    }
    while (t.streams.length < Math.max(1, t.weights.length)) addStream(t, path, true);
    return finishProgress(prev, t, null, null);
  }

  const parsed = parseProgressLine(text);
  if (!parsed) return prev;

  const t = makeTracker();
  if (t.streams.length === 0) addStream(t, null);
  const stream = t.streams[t.streams.length - 1];
  stream.sawProgress = true;
  if (parsed.estimated) stream.estimated = true;
  if (parsed.totalBytes != null) {
    if (!parsed.estimated) {
      stream.exactTotalBytes = parsed.totalBytes;
      stream.exactTotalText = parsed.totalText;
    }
    if (parsed.summary) stream.finalBytes = parsed.totalBytes;
  }

  if (!stream.finished) {
    if (parsed.fragCount != null && parsed.fragCount > 0 && parsed.fragIndex != null) {
      // `frag N/M` counts completed fragments and is reliable while the byte estimate is not.
      stream.fragCount = parsed.fragCount;
      const index = Math.max(0, Math.min(parsed.fragCount, parsed.fragIndex));
      stream.maxFragIndex = Math.max(stream.maxFragIndex, index);
      stream.fraction = Math.max(stream.fraction, Math.min(1, stream.maxFragIndex / parsed.fragCount));
    } else if (!parsed.estimated || (parsed.fragIndex == null && stream.fragCount == null)) {
      // Non-fragmented streams report the percent against an exact or fixed approximate total.
      stream.fraction = Math.max(stream.fraction, Math.min(1, Math.max(0, parsed.percent) / 100));
    }
    // Estimated progress tied to fragments without a fragment counter is left alone:
    // its raw percent is derived from the same shifting estimate and would jump at the start.

    if (parsed.summary || (!parsed.estimated && parsed.percent >= 100)) {
      stream.fraction = 1;
      stream.finished = true;
      if (stream.finalBytes == null && !parsed.estimated && parsed.totalBytes != null) {
        stream.finalBytes = parsed.totalBytes;
      }
    }
  }

  return finishProgress(prev, t, parsed);
};
