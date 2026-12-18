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

export type JobProgress = {
  percent: number | null;
  total: string | null;
  speed: string | null;
  eta: string | null;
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
  filePath: string | null;
  filePathFinal: boolean;
  createdAt: number;
  finishedAt?: number;
};

export type Egg = 'none' | 'rusik' | 'ruslan';

export type ComponentVersions = { ytdlp: string; ffmpeg: string };
export type ComponentProgress = { component: string; stage: string; downloaded: number; total: number };
export type UpdateInfo = { version: string; body?: string | null; date?: string | null };
export type Page = 'download' | 'queue' | 'settings';
export type Extras = { subs: boolean; thumb: boolean; metadata: boolean; sponsor: boolean; playlist: boolean };
