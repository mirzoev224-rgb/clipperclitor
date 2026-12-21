export type Info = {
  title: string;
  duration: number | null;
  thumbnail: string | null;
  channel?: string | null;
  formats: { format_id: string; ext: string; height: number | null; resolution: string | null; note: string | null }[];
  sizes?: Record<string, Record<string, number | null>>;
  audio_sizes?: Record<string, number | null>;
};

export type Log = { id: string; line: string };

export type JobStatus = 'downloading' | 'cancelling' | 'done' | 'cancelled' | 'error';

export type DownloadMode = 'video' | 'audio';
export type VideoContainer = 'mp4' | 'webm';

export type DownloadRequest = {
  url: string;
  mode: DownloadMode;
  quality: string;
  container: VideoContainer;
  folder: string;
  start: string | null;
  end: string | null;
  exact: boolean;
  subs: boolean;
  thumb: boolean;
  metadata: boolean;
  sponsor: boolean;
  playlist: boolean;
};

export type ProgressHint = {
  /** Estimated size of one downloaded item (video + audio), clip-adjusted. */
  totalBytes: number;
  /** Estimated audio stream size inside totalBytes (video mode only, 0 otherwise). */
  audioBytes: number;
  /** Download streams per item: 2 for video+audio, 1 for audio-only / muxed. */
  streams: number;
};

export type StreamProgress = {
  /** Last `[download] Destination:` path seen for this stream. */
  dest: string | null;
  /** Monotonic 0..1 progress of this stream. */
  fraction: number;
  /** True once yt-dlp reported the stream download as finished. */
  finished: boolean;
  /** Exact total size from a non-estimated yt-dlp line. */
  exactTotalBytes: number | null;
  /** Exact yt-dlp total text for display (e.g. `120,45 МБ`). */
  exactTotalText: string | null;
  /** Final size reported by the summary line (`100% of X in ...`). */
  finalBytes: number | null;
  /** Highest fragment index seen for fragmented downloads. */
  maxFragIndex: number;
  fragCount: number | null;
  /** True when a progress line for this stream used an estimated `~` total. */
  estimated: boolean;
  /** True once at least one progress line arrived. */
  sawProgress: boolean;
};

export type ProgressTracker = {
  itemIndex: number;
  itemCount: number;
  hint: ProgressHint | null;
  /** Byte weights for the streams inside one item (normalized on use). */
  weights: number[];
  streams: StreamProgress[];
  /** High-water mark for the overall job percent. */
  shownPercent: number;
  /** Smoothed bytes/sec used for overall ETA when a size hint is known. */
  speedBytes: number | null;
  etaSec: number | null;
};

export type JobProgress = {
  percent: number | null;
  total: string | null;
  speed: string | null;
  eta: string | null;
  tracker?: ProgressTracker | null;
};

export type AnalysisState = 'idle' | 'pending' | 'loading' | 'success' | 'error';

export type Job = {
  id: string;
  url: string;
  name: string;
  thumbnail: string | null;
  mode: DownloadMode;
  status: JobStatus;
  logs: string[];
  logsOpen?: boolean;
  request: DownloadRequest;
  progress: JobProgress;
  sizeHint?: ProgressHint | null;
  filePath: string | null;
  filePathFinal: boolean;
  createdAt: number;
  finishedAt?: number;
};

export type Egg = 'none' | 'rusik' | 'ruslan';

export type ComponentVersions = { ytdlp: string; ffmpeg: string };
export type CacheClearResult = { freed: number; remaining: number };
export type ComponentProgress = { component: string; stage: string; downloaded: number; total: number };
export type UpdateInfo = { version: string; body?: string | null; date?: string | null };
export type Page = 'download' | 'queue' | 'settings';
export type Extras = { subs: boolean; thumb: boolean; metadata: boolean; sponsor: boolean; playlist: boolean };
