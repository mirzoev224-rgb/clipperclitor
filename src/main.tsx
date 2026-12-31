import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { open } from '@tauri-apps/plugin-dialog';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { SolarProvider } from '@solar-icons/react';
import {
  CheckCircleIcon,
  DangerCircleIcon,
  DownloadMinimalisticIcon,
  ListCheckIcon,
  LoaderIcon,
  SettingsIcon,
} from '@solar-icons/react/linear';
import rusikVideo from './assets/rusik.mp4';
import rusikMusic from './assets/rusik.mp3';
import ukraineMusic from './assets/ukraine.mp3';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/pages.css';
import type {
  AnalysisState,
  CacheClearResult,
  ComponentProgress,
  ComponentVersions,
  DownloadMode,
  DownloadRequest,
  Egg,
  Extras,
  Info,
  Job,
  JobStatus,
  Log,
  UpdateInfo,
  VideoContainer,
} from './types';
import { displayVersion, fmt, fmtEstimate, fmtSize, isValidUrl, parseClock } from './lib/format';
import { localizePhrases } from './lib/phrases';
import { advanceProgress, buildProgressHint, emptyProgress, parseOutputLine } from './lib/progress';
import { DownloadPage } from './pages/DownloadPage';
import { QueuePage } from './pages/QueuePage';
import { SettingsPage } from './pages/SettingsPage';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { IconButton } from './ui/Button';
import { Logo } from './ui/Logo';
import { ProgressBar } from './ui/ProgressBar';
import { SegmentedControl } from './ui/SegmentedControl';
import { Tooltip } from './ui/Tooltip';

const DOWNLOAD_FOLDER_KEY = 'clipperclitor.download-folder';
const AUTO_ANALYZE_KEY = 'clipperclitor.auto-analyze';
const OPEN_FOLDER_KEY = 'clipperclitor.open-folder-after-download';

const readStoredBool = (key: string, fallback: boolean): boolean => {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : value === 'true';
  } catch {
    return fallback;
  }
};

const isActiveJob = (job: Job): boolean => job.status === 'downloading' || job.status === 'cancelling';

function App() {
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState('');
  const [mode, setMode] = useState<DownloadMode>('video');
  const [quality, setQuality] = useState('best');
  const [container, setContainer] = useState<VideoContainer>('mp4');
  const [folder, setFolder] = useState(() => {
    try {
      return localStorage.getItem(DOWNLOAD_FOLDER_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [info, setInfo] = useState<Info | null>(null);
  const [analysisState, setAnalysisState] = useState<AnalysisState>('idle');
  const [analysisError, setAnalysisError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [startingDownload, setStartingDownload] = useState(false);
  const [page, setPage] = useState<'download' | 'queue' | 'settings'>('download');
  const [clipOn, setClipOn] = useState(false);
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(0);
  const [startInput, setStartInput] = useState('00:00:00');
  const [endInput, setEndInput] = useState('');
  const [exact, setExact] = useState(true);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [extras, setExtras] = useState<Extras>({ subs: false, thumb: false, metadata: true, sponsor: false, playlist: false });
  const [autoAnalyze, setAutoAnalyze] = useState(() => readStoredBool(AUTO_ANALYZE_KEY, true));
  const [openFolderAfter, setOpenFolderAfter] = useState(() => readStoredBool(OPEN_FOLDER_KEY, false));
  const [jobs, setJobs] = useState<Job[]>([]);
  const [queueActionError, setQueueActionError] = useState('');
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  // Components / tools
  const [tools, setTools] = useState('Проверка компонентов…');
  const [componentProgress, setComponentProgress] = useState<Record<string, ComponentProgress>>({});
  const [ytVersion, setYtVersion] = useState('');
  const [ffVersion, setFfVersion] = useState('');
  const [ytStatus, setYtStatus] = useState('');
  const [ffStatus, setFfStatus] = useState('');
  const [updatingYt, setUpdatingYt] = useState(false);
  const [updatingFf, setUpdatingFf] = useState(false);

  // Cache / temporary files
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const [cacheStatus, setCacheStatus] = useState('');
  const [cacheClearing, setCacheClearing] = useState(false);

  // App updates
  const [appVersion, setAppVersion] = useState('');
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState('');
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{ downloaded: number; total: number } | null>(null);

  // Easter eggs
  const [egg, setEgg] = useState<Egg>('none');
  const eggRef = useRef<Egg>('none');
  const rusikPlayedRef = useRef(false);
  const ruslanPlayedRef = useRef(false);
  const rusikMusicRef = useRef<HTMLAudioElement | null>(null);
  const ukraineMusicRef = useRef<HTMLAudioElement | null>(null);
  const ua = egg === 'ruslan';
  const tr = (ru: string, uk: string) => (ua ? uk : ru);

  // Refs for async work and global shortcuts
  const urlInputRef = useRef<HTMLInputElement>(null);
  const extrasToggleRef = useRef<HTMLButtonElement>(null);
  const lastMainRef = useRef<'download' | 'queue'>('download');
  const pageRef = useRef(page);
  pageRef.current = page;
  const analyzeRunRef = useRef(0);
  const analyzeTimerRef = useRef<number | undefined>(undefined);
  const analyzedUrlRef = useRef('');
  const jobFoldersRef = useRef<Map<string, string>>(new Map());
  const openFolderAfterRef = useRef(openFolderAfter);
  openFolderAfterRef.current = openFolderAfter;
  const downloadActionRef = useRef<() => void>(() => {});

  // Persist folder + behavior settings
  useEffect(() => {
    try {
      if (folder.trim()) localStorage.setItem(DOWNLOAD_FOLDER_KEY, folder);
      else localStorage.removeItem(DOWNLOAD_FOLDER_KEY);
    } catch {
      /* localStorage may be unavailable */
    }
  }, [folder]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTO_ANALYZE_KEY, String(autoAnalyze));
    } catch {
      /* ignore */
    }
  }, [autoAnalyze]);

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_FOLDER_KEY, String(openFolderAfter));
    } catch {
      /* ignore */
    }
  }, [openFolderAfter]);

  // Easter eggs: «rusik» / «русик» and «ruslan» / «руслан» — case and keyboard layout independent
  useEffect(() => {
    let typed = '';
    const cyrToLatin: Record<string, string> = {
      р: 'r', у: 'u', с: 's', и: 'i', к: 'k',
      л: 'l', а: 'a', н: 'n',
    };
    const normalizeKey = (key: string) => {
      const lower = key.toLowerCase();
      return cyrToLatin[lower] ?? (/^[a-z]$/.test(lower) ? lower : '');
    };
    const pause = (audio: HTMLAudioElement | null) => {
      try {
        audio?.pause();
      } catch {
        /* ignore */
      }
    };
    const activate = (next: Egg) => {
      if (eggRef.current === next) return;
      const prev = eggRef.current;
      eggRef.current = next;
      setEgg(next);
      if (prev === 'rusik') pause(rusikMusicRef.current);
      if (prev === 'ruslan') pause(ukraineMusicRef.current);
      if (next === 'rusik' && !rusikPlayedRef.current) {
        rusikPlayedRef.current = true;
        const audio = rusikMusicRef.current;
        if (audio) {
          try {
            audio.currentTime = 0;
          } catch {
            /* ignore */
          }
          void audio.play().catch(() => {});
        }
      }
      if (next === 'ruslan' && !ruslanPlayedRef.current) {
        ruslanPlayedRef.current = true;
        const audio = ukraineMusicRef.current;
        if (audio) {
          try {
            audio.currentTime = 0;
          } catch {
            /* ignore */
          }
          void audio.play().catch(() => {});
        }
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key.length !== 1) return;
      const char = normalizeKey(event.key);
      if (!char) {
        typed = '';
        return;
      }
      typed = (typed + char).slice(-6);
      if (typed.endsWith('ruslan')) {
        typed = '';
        activate('ruslan');
      } else if (typed.endsWith('rusik')) {
        typed = '';
        activate('rusik');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('ukraine', ua);
    document.body.classList.toggle('ukraine', ua);
    document.title = ua ? 'КліперКлітор' : 'ClipperClitor';
    return () => {
      document.documentElement.classList.remove('ukraine');
      document.body.classList.remove('ukraine');
    };
  }, [ua]);

  // Initial component check + app version
  useEffect(() => {
    invoke<string>('ensure_tools')
      .then((message) => {
        setTools(message);
        setComponentProgress({});
      })
      .catch((error) => {
        setTools('Ошибка компонентов: ' + error);
        setComponentProgress({});
      });
    getVersion().then(setAppVersion).catch(() => setAppVersion(''));
  }, []);

  // Download events: logs, parsed progress, output path, finish status
  useEffect(() => {
    let unlistenOutput: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;
    let unlistenComponents: (() => void) | undefined;

    listen<Log>('download-output', (event) => {
      const { id, line } = event.payload;
      const output = parseOutputLine(line);
      setJobs((old) =>
        old.map((job) => {
          if (job.id !== id) return job;
          const next: Job = { ...job, logs: [...job.logs.slice(-79), line] };
          const nextProgress = advanceProgress(job.progress, line, {
            hint: job.sizeHint ?? null,
            mode: job.mode,
          });
          if (nextProgress !== job.progress) next.progress = nextProgress;
          if (output && job.status === 'downloading') {
            next.filePath = output.path;
            next.filePathFinal = output.final;
          }
          return next;
        }),
      );
    }).then((fn) => {
      unlistenOutput = fn;
    });

    listen<{ id: string; success: boolean; cancelled?: boolean; filePath?: string | null }>('download-finished', (event) => {
      const status: JobStatus = event.payload.cancelled ? 'cancelled' : event.payload.success ? 'done' : 'error';
      const finalPath = event.payload.filePath ?? null;
      setJobs((old) =>
        old.map((job) =>
          job.id === event.payload.id
            ? {
                ...job,
                status,
                finishedAt: Date.now(),
                logsOpen: status === 'error' ? true : job.logsOpen,
                filePath: status === 'done' ? finalPath : job.filePath,
                filePathFinal: status === 'done' ? Boolean(finalPath) : job.filePathFinal,
                progress:
                  status === 'done'
                    ? {
                        ...job.progress,
                        percent: 100,
                        eta: '00:00',
                        tracker: job.progress.tracker
                          ? { ...job.progress.tracker, shownPercent: 100, etaSec: 0 }
                          : job.progress.tracker,
                      }
                    : job.progress,
              }
            : job,
        ),
      );
      if (status === 'done' && openFolderAfterRef.current) {
        const jobFolder = jobFoldersRef.current.get(event.payload.id);
        if (jobFolder) {
          void invoke('open_path', { path: jobFolder }).catch((error) => setQueueActionError(String(error)));
        }
      }
    }).then((fn) => {
      unlistenDone = fn;
    });

    listen<ComponentProgress>('component-progress', (event) => {
      const progress = event.payload;
      setComponentProgress((old) => {
        const next = { ...old };
        if (progress.stage === 'done') delete next[progress.component];
        else next[progress.component] = progress;
        return next;
      });
    }).then((fn) => {
      unlistenComponents = fn;
    });

    return () => {
      unlistenOutput?.();
      unlistenDone?.();
      unlistenComponents?.();
    };
  }, []);

  // Silent update check at startup
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void checkUpdates(true);
    }, 3000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Component versions and cache size are loaded when Settings opens
  useEffect(() => {
    if (page === 'settings') {
      void loadComponentVersions();
      setCacheStatus('');
      void loadCacheSize();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  // Auto-analysis with 400ms debounce (can be disabled in Settings)
  useEffect(() => {
    const trimmed = url.trim();
    window.clearTimeout(analyzeTimerRef.current);
    analyzeTimerRef.current = undefined;

    if (!trimmed || !isValidUrl(trimmed)) {
      analyzeRunRef.current += 1;
      if (analyzedUrlRef.current) setClipOn(false);
      analyzedUrlRef.current = '';
      setInfo(null);
      setAnalysisError('');
      setAnalysisState('idle');
      return undefined;
    }

    if (analyzedUrlRef.current === trimmed) return undefined;

    if (!autoAnalyze) {
      analyzeRunRef.current += 1;
      analyzedUrlRef.current = '';
      setInfo(null);
      setAnalysisError('');
      setAnalysisState('idle');
      setClipOn(false);
      return undefined;
    }

    analyzeRunRef.current += 1;
    analyzedUrlRef.current = '';
    setInfo(null);
    setAnalysisError('');
    setAnalysisState('pending');
    setClipOn(false);
    analyzeTimerRef.current = window.setTimeout(() => {
      analyzeTimerRef.current = undefined;
      void runAnalyze(trimmed);
    }, 400);

    return () => {
      window.clearTimeout(analyzeTimerRef.current);
      analyzeTimerRef.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, autoAnalyze]);

  // Escape closes the extras accordion (ConfirmDialog handles its own Escape in capture phase)
  useEffect(() => {
    if (!extrasOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setExtrasOpen(false);
      extrasToggleRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [extrasOpen]);

  // Ctrl+Enter downloads from the download screen
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (pageRef.current !== 'download') return;
        event.preventDefault();
        downloadActionRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---------- Derived info / clip validation ----------
  const clipMax = useMemo(() => (info?.duration && info.duration > 0 ? Math.floor(info.duration) : 0), [info]);
  const clipAvailable = analysisState === 'success' && info !== null && clipMax > 0;
  const startParsed = useMemo(() => parseClock(startInput), [startInput]);
  const endParsed = useMemo(() => parseClock(endInput), [endInput]);

  let clipError: string | null = null;
  let clipStartInvalid = false;
  let clipEndInvalid = false;
  if (clipOn && clipAvailable) {
    if (startParsed == null) {
      clipError = tr('Начало: формат ЧЧ:ММ:СС, например 00:00:10.', 'Початок: формат ГГ:ХХ:СС, наприклад 00:00:10.');
      clipStartInvalid = true;
    } else if (endParsed == null) {
      clipError = tr('Конец: формат ЧЧ:ММ:СС, например 00:01:30.', 'Кінець: формат ГГ:ХХ:СС, наприклад 00:01:30.');
      clipEndInvalid = true;
    } else if (startParsed >= endParsed) {
      clipError = tr('Начало должно быть меньше конца.', 'Початок має бути меншим за кінець.');
      clipStartInvalid = true;
      clipEndInvalid = true;
    } else if (endParsed > clipMax) {
      clipError = `${tr('Конец не может быть больше длительности видео', 'Кінець не може бути більшим за тривалість відео')} (${fmt(clipMax)}).`;
      clipEndInvalid = true;
    }
  }
  const clipValid = !clipOn || (clipAvailable && clipError === null);
  const clipLength =
    clipOn && clipAvailable && startParsed != null && endParsed != null && startParsed < endParsed && endParsed <= clipMax
      ? endParsed - startParsed
      : null;

  const analyzing = analysisState === 'pending' || analysisState === 'loading';
  const folderMissing = folder.trim().length === 0;
  const validUrl = isValidUrl(url);

  let blockReason = '';
  if (!url.trim()) blockReason = tr('Сначала вставь ссылку', 'Спочатку встав посилання');
  else if (!validUrl) blockReason = tr('Это не похоже на ссылку. Проверь адрес.', 'Це не схоже на посилання. Перевір адресу.');
  else if (clipOn && !clipValid) blockReason = tr('Проверь начало и конец фрагмента', 'Перевір початок і кінець фрагмента');
  else if (startingDownload) blockReason = tr('Запускаем загрузку…', 'Запускаємо завантаження…');
  else if (folderMissing) blockReason = tr('Выбери папку сохранения', 'Вибери папку збереження');

  // Analysis is optional: never block download while the preview is still loading.
  // This restores the 0.2.x behaviour for throttled/blocked YouTube metadata.
  const canDownload = blockReason === '' && validUrl && !folderMissing && !startingDownload && clipValid;

  const ctaMeta = useMemo(() => {
    if (!info || analysisState !== 'success' || !validUrl) return '';
    let sizeText = '';
    const base = mode === 'video' ? info.sizes?.[container]?.[quality] : info.audio_sizes?.[quality];
    if (base && base > 0) {
      let bytes = base;
      if (clipOn && clipLength != null && info.duration && info.duration > 0) {
        bytes = Math.max(1, Math.round(base * (clipLength / info.duration)));
      }
      const estimate = fmtEstimate(bytes);
      if (estimate) sizeText = `≈ ${estimate}`;
    }
    const durationSeconds =
      clipOn && clipLength != null
        ? clipLength
        : info.duration != null && info.duration > 0
          ? Math.floor(info.duration)
          : null;
    const durationText = durationSeconds != null ? fmt(durationSeconds) : '';
    return [sizeText, durationText].filter(Boolean).join(' · ');
  }, [info, analysisState, validUrl, mode, container, quality, clipOn, clipLength]);

  // Component status text (full string for tooltip and settings)
  const componentsLabel = useMemo(() => {
    const active = Object.entries(componentProgress);
    if (!active.length) return localizePhrases(tools, ua);
    const names: Record<string, string> = { ytdlp: 'yt-dlp', ffmpeg: 'FFmpeg', tools: 'ClipperClitor' };
    return active
      .map(([key, progress]) => {
        const name = names[key] ?? key;
        if (key === 'tools' && progress.stage === 'wait') {
          return tr('Ожидание другой копии ClipperClitor…', 'Очікування іншої копії ClipperClitor…');
        }
        if (progress.stage === 'download') {
          if (progress.total > 0) {
            const percent = Math.min(100, Math.floor((progress.downloaded / progress.total) * 100));
            return `${name}: ${percent}% (${fmtSize(progress.downloaded)} ${tr('из', 'з')} ${fmtSize(progress.total)})`;
          }
          return `${name}: ${fmtSize(progress.downloaded)}`;
        }
        if (progress.stage === 'unpack') return `${tr('Установка', 'Встановлення')} ${name}…`;
        if (progress.stage === 'check') return `${tr('Проверка', 'Перевірка')} ${name}…`;
        return `${name}…`;
      })
      .join(' · ');
  }, [componentProgress, tools, ua]);

  const activeProgressEntries = Object.entries(componentProgress);
  const toolsError = tools.startsWith('Ошибка компонентов');
  const toolsReady = tools.startsWith('yt-dlp и FFmpeg готовы');
  const chipLoading = activeProgressEntries.length > 0 || tools.startsWith('Проверка');
  const chipState = chipLoading ? 'loading' : toolsError ? 'error' : toolsReady ? 'ready' : 'neutral';

  let chipLabel = toolsCheckingLabel(tools, chipLoading, ua, tr);
  let chipBarValue: number | null = null;
  let chipPercent: number | null = null;
  if (activeProgressEntries.length > 0) {
    const names: Record<string, string> = { ytdlp: 'yt-dlp', ffmpeg: 'FFmpeg', tools: 'ClipperClitor' };
    const [key, progress] = activeProgressEntries[0];
    const name = names[key] ?? key;
    if (key === 'tools' && progress.stage === 'wait') {
      chipLabel = tr('Ожидание другой копии…', 'Очікування іншої копії…');
    } else if (progress.stage === 'download') {
      chipLabel = name;
      if (progress.total > 0) {
        chipPercent = Math.min(100, Math.floor((progress.downloaded / progress.total) * 100));
        chipBarValue = chipPercent;
      }
    } else if (progress.stage === 'unpack') {
      chipLabel = `${name}: ${tr('установка', 'встановлення')}…`;
    } else if (progress.stage === 'check') {
      chipLabel = `${name}: ${tr('проверка', 'перевірка')}…`;
    } else {
      chipLabel = `${name}…`;
    }
  }

  const activeJobsCount = jobs.filter(isActiveJob).length;
  const finishedJobsCount = jobs.length - activeJobsCount;
  const cacheDisabled =
    cacheClearing ||
    analysisState === 'pending' ||
    analysisState === 'loading' ||
    startingDownload ||
    activeJobsCount > 0 ||
    updatingYt ||
    updatingFf ||
    updateInstalling ||
    chipLoading;

  // ---------- Actions ----------
  async function runAnalyze(target: string) {
    const trimmed = target.trim();
    window.clearTimeout(analyzeTimerRef.current);
    analyzeTimerRef.current = undefined;
    const runId = ++analyzeRunRef.current;
    setAnalysisState('loading');
    setAnalysisError('');
    setInfo(null);
    setClipOn(false);
    setSubmitError('');
    // Don't let a slow/blocked YouTube metadata request hang the preview forever:
    // after the timeout the preview fails, but downloading stays available.
    const timeoutId = window.setTimeout(() => {
      if (runId !== analyzeRunRef.current) return;
      analyzeRunRef.current += 1;
      analyzedUrlRef.current = '';
      setAnalysisError('Анализ занял слишком много времени. Можно скачать сразу — кнопка «Скачать» работает и без анализа.');
      setAnalysisState('error');
    }, 25000);
    try {
      const data = await invoke<Info>('get_video_info', { url: trimmed });
      if (runId !== analyzeRunRef.current) return;
      analyzedUrlRef.current = trimmed;
      setInfo(data);
      const max = data.duration && data.duration > 0 ? Math.floor(data.duration) : 0;
      setClipStart(0);
      setClipEnd(max);
      setStartInput('00:00:00');
      setEndInput(max > 0 ? fmt(max) : '');
      setAnalysisState('success');
    } catch (error) {
      if (runId !== analyzeRunRef.current) return;
      analyzedUrlRef.current = '';
      setAnalysisError(String(error));
      setAnalysisState('error');
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  function manualAnalyze() {
    const target = url.trim();
    if (!target) {
      setUrlError('Сначала вставь ссылку');
      urlInputRef.current?.focus();
      return;
    }
    if (!isValidUrl(target)) {
      setUrlError(tr('Это не похоже на ссылку. Проверь адрес', 'Це не схоже на посилання. Перевір адресу'));
      urlInputRef.current?.focus();
      return;
    }
    setUrlError('');
    void runAnalyze(target);
  }

  function handleUrlChange(value: string) {
    setUrl(value);
    setUrlError('');
    setSubmitError('');
  }

  function clearUrl() {
    window.clearTimeout(analyzeTimerRef.current);
    analyzeTimerRef.current = undefined;
    analyzeRunRef.current += 1;
    analyzedUrlRef.current = '';
    setUrl('');
    setUrlError('');
    setSubmitError('');
    setInfo(null);
    setAnalysisError('');
    setAnalysisState('idle');
    setClipOn(false);
    urlInputRef.current?.focus();
  }

  function handleUrlKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      manualAnalyze();
    }
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      handleUrlChange(text.trim());
      setUrlError('');
    } catch {
      setUrlError('Не удалось прочитать буфер обмена. Вставь ссылку сочетанием Ctrl+V.');
    }
  }

  async function chooseFolder() {
    setSubmitError('');
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === 'string') setFolder(selected);
    } catch (error) {
      setSubmitError(String(error));
    }
  }

  function handleModeChange(nextMode: DownloadMode) {
    setMode(nextMode);
    setQuality(nextMode === 'video' ? 'best' : 'mp3');
  }

  function handleClipToggle(checked: boolean) {
    if (!clipAvailable) return;
    setClipOn(checked);
  }

  function handleSliderChange(nextStart: number, nextEnd: number) {
    setClipStart(nextStart);
    setClipEnd(nextEnd);
    setStartInput(fmt(nextStart));
    setEndInput(fmt(nextEnd));
  }

  function handleStartInput(value: string) {
    setStartInput(value);
    const parsed = parseClock(value);
    if (parsed != null && parsed < clipEnd && parsed <= clipMax) setClipStart(parsed);
  }

  function handleEndInput(value: string) {
    setEndInput(value);
    const parsed = parseClock(value);
    if (parsed != null && parsed > clipStart && parsed <= clipMax) setClipEnd(parsed);
  }

  function handleStartBlur() {
    const parsed = parseClock(startInput);
    if (parsed != null) setStartInput(fmt(parsed));
  }

  function handleEndBlur() {
    const parsed = parseClock(endInput);
    if (parsed != null) setEndInput(fmt(parsed));
  }

  async function download() {
    setSubmitError('');
    if (!url.trim()) {
      setUrlError('Сначала вставь ссылку');
      urlInputRef.current?.focus();
      return;
    }
    if (!validUrl) {
      setUrlError(tr('Это не похоже на ссылку. Проверь адрес', 'Це не схоже на посилання. Перевір адресу'));
      urlInputRef.current?.focus();
      return;
    }
    if (!canDownload) return;
    // Starting a download no longer waits for the preview. Stop the pending
    // analysis so its late result can't overwrite the queue state.
    if (analysisState === 'pending' || analysisState === 'loading') {
      window.clearTimeout(analyzeTimerRef.current);
      analyzeTimerRef.current = undefined;
      analyzeRunRef.current += 1;
      setAnalysisError('');
      setAnalysisState(info ? 'success' : 'idle');
    }
    const folderValue = folder.trim();
    const request: DownloadRequest = {
      url: url.trim(),
      mode,
      quality,
      container,
      folder: folderValue,
      start: clipOn ? fmt(startParsed ?? 0) : null,
      end: clipOn ? fmt(endParsed ?? 0) : null,
      exact,
      subs: extras.subs,
      thumb: extras.thumb,
      metadata: extras.metadata,
      sponsor: extras.sponsor,
      playlist: extras.playlist,
    };
    const clipRatio =
      clipOn && clipLength != null && info?.duration && info.duration > 0 ? clipLength / info.duration : 1;
    const sizeHint = buildProgressHint(info, request.mode, request.quality, request.container, clipRatio);
    setStartingDownload(true);
    try {
      const id = await invoke<string>('start_download', {
        options: {
          url: request.url,
          mode: request.mode,
          quality: request.quality,
          container: request.container,
          folder: request.folder,
          start: request.start,
          end: request.end,
          exact: request.exact,
          subs: request.subs,
          thumb: request.thumb,
          metadata: request.metadata,
          sponsor: request.sponsor,
          playlist: request.playlist,
        },
      });
      const job: Job = {
        id,
        url: request.url,
        name: info?.title ?? request.url,
        thumbnail: info?.thumbnail ?? null,
        mode: request.mode,
        status: 'downloading',
        logs: [],
        logsOpen: false,
        request,
        sizeHint,
        progress: emptyProgress(),
        filePath: null,
        filePathFinal: false,
        createdAt: Date.now(),
      };
      jobFoldersRef.current.set(id, request.folder);
      setJobs((old) => [job, ...old]);
      setQueueActionError('');
      setPage('queue');
    } catch (error) {
      setSubmitError(String(error));
    } finally {
      setStartingDownload(false);
    }
  }
  downloadActionRef.current = () => {
    void download();
  };

  async function cancelJob(id: string) {
    setQueueActionError('');
    setJobs((old) => old.map((job) => (job.id === id ? { ...job, status: 'cancelling' } : job)));
    try {
      await invoke('cancel_download', { id });
    } catch (error) {
      setQueueActionError(String(error));
      setJobs((old) =>
        old.map((job) => (job.id === id && job.status === 'cancelling' ? { ...job, status: 'downloading' } : job)),
      );
    }
  }

  async function retryJob(job: Job) {
    setQueueActionError('');
    const request: DownloadRequest = { ...job.request };
    try {
      const id = await invoke<string>('start_download', {
        options: {
          url: request.url,
          mode: request.mode,
          quality: request.quality,
          container: request.container,
          folder: request.folder,
          start: request.start,
          end: request.end,
          exact: request.exact,
          subs: request.subs,
          thumb: request.thumb,
          metadata: request.metadata,
          sponsor: request.sponsor,
          playlist: request.playlist,
        },
      });
      jobFoldersRef.current.set(id, request.folder);
      const next: Job = {
        id,
        url: request.url,
        name: job.name,
        thumbnail: job.thumbnail,
        mode: request.mode,
        status: 'downloading',
        logs: [],
        logsOpen: false,
        request,
        sizeHint: job.sizeHint ?? null,
        progress: emptyProgress(),
        filePath: null,
        filePathFinal: false,
        createdAt: Date.now(),
      };
      setJobs((old) => [next, ...old]);
    } catch (error) {
      setQueueActionError(String(error));
    }
  }

  function openJobFolder(job: Job) {
    setQueueActionError('');
    const hasFinalFile = job.status === 'done' && Boolean(job.filePath);
    const command = hasFinalFile ? 'reveal_path' : 'open_path';
    const path = hasFinalFile ? (job.filePath as string) : job.request.folder;
    void invoke(command, { path }).catch((error) => setQueueActionError(String(error)));
  }

  function openJobFile(job: Job) {
    if (!job.filePath) return;
    setQueueActionError('');
    void invoke('open_path', { path: job.filePath }).catch((error) => setQueueActionError(String(error)));
  }

  function toggleJobLogs(id: string) {
    setJobs((old) => old.map((job) => (job.id === id ? { ...job, logsOpen: !job.logsOpen } : job)));
  }

  function removeFinishedJobs() {
    setJobs((old) => old.filter(isActiveJob));
    setClearConfirmOpen(false);
  }

  function handleClearClick() {
    if (finishedJobsCount === 0) return;
    if (activeJobsCount > 0) {
      setClearConfirmOpen(true);
      return;
    }
    removeFinishedJobs();
  }

  // ---------- Updates & components ----------
  async function checkUpdates(silent = false) {
    setUpdateChecking(true);
    if (!silent) setUpdateStatus('Проверка обновлений…');
    try {
      const found = await check({ timeout: 20000 });
      if (found) {
        setPendingUpdate(found);
        setUpdateInfo({ version: found.version, body: found.body, date: found.date });
        setUpdateStatus(`Доступна новая версия ${displayVersion(found.version)}.`);
      } else {
        setPendingUpdate(null);
        setUpdateInfo(null);
        setUpdateStatus('Установлена последняя версия.');
      }
    } catch (error) {
      console.error('Ошибка проверки обновлений:', error);
      if (!silent) {
        setPendingUpdate(null);
        setUpdateInfo(null);
        setUpdateStatus(
          'Не удалось проверить обновления. Проверь интернет и адрес GitHub-репозитория (endpoint) в настройках сборки.',
        );
      }
    } finally {
      setUpdateChecking(false);
    }
  }

  async function installUpdate() {
    if (!pendingUpdate) return;
    setUpdateInstalling(true);
    setUpdateProgress(null);
    setUpdateStatus('Скачивание обновления…');
    try {
      let total = 0;
      let downloaded = 0;
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
          setUpdateProgress({ downloaded: 0, total });
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          setUpdateProgress({ downloaded, total });
        } else if (event.event === 'Finished') {
          setUpdateStatus('Загрузка завершена. Установка…');
        }
      });
      setUpdateStatus('Обновление установлено. Перезапуск…');
      await relaunch();
    } catch (error) {
      setUpdateStatus('Ошибка обновления: ' + String(error));
      setUpdateInstalling(false);
    }
  }

  async function loadComponentVersions() {
    try {
      const versions = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(versions.ytdlp);
      setFfVersion(versions.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (error) {
      setYtStatus('Не удалось получить версии компонентов: ' + String(error));
    } finally {
      setComponentProgress({});
    }
  }

  async function updateYtdlp() {
    setUpdatingYt(true);
    setYtStatus('Проверка и обновление yt-dlp…');
    try {
      const message = await invoke<string>('update_ytdlp');
      setYtStatus(message);
      const versions = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(versions.ytdlp);
      setFfVersion(versions.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (error) {
      setYtStatus('Ошибка обновления yt-dlp: ' + String(error));
    } finally {
      setUpdatingYt(false);
      setComponentProgress({});
    }
  }

  async function updateFfmpeg() {
    setUpdatingFf(true);
    setFfStatus('Скачивание и установка FFmpeg (~40 МБ)…');
    try {
      const version = await invoke<string>('update_ffmpeg');
      setFfStatus('FFmpeg обновлён: ' + version);
      const versions = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(versions.ytdlp);
      setFfVersion(versions.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (error) {
      setFfStatus('Ошибка обновления FFmpeg: ' + String(error));
    } finally {
      setUpdatingFf(false);
      setComponentProgress({});
    }
  }

  function recheckComponents() {
    setTools('Проверка…');
    setComponentProgress({});
    invoke<string>('ensure_tools')
      .then((message) => {
        setTools(message);
        setComponentProgress({});
      })
      .catch((error) => {
        setTools('Ошибка компонентов: ' + error);
        setComponentProgress({});
      });
  }

  async function loadCacheSize() {
    setCacheBytes(null);
    try {
      const bytes = await invoke<number>('get_cache_size');
      setCacheBytes(bytes);
    } catch (error) {
      console.error('Ошибка подсчёта кэша:', error);
      setCacheStatus('Не удалось посчитать кэш: ' + String(error));
    }
  }

  async function clearCache() {
    if (cacheClearing) return;
    setCacheClearing(true);
    setCacheStatus('Очистка кэша…');
    try {
      const result = await invoke<CacheClearResult>('clear_cache');
      setCacheBytes(result.remaining);
      // Avoid showing "0,0 МБ" for tiny leftovers that WebView recreates right away.
      if (result.freed >= 50 * 1024) {
        setCacheStatus(
          result.remaining >= 1024 * 1024
            ? `Очищено: ${fmtSize(result.freed)} · осталось ${fmtSize(result.remaining)}`
            : `Очищено: ${fmtSize(result.freed)}`,
        );
      } else if (result.remaining >= 1024 * 1024) {
        setCacheStatus('Не удалось очистить: файлы используются');
      } else {
        setCacheStatus('Кэш уже пуст');
      }
    } catch (error) {
      console.error('Ошибка очистки кэша:', error);
      setCacheStatus('Не удалось очистить кэш: ' + String(error));
    } finally {
      setCacheClearing(false);
    }
  }

  function handleNavChange(next: 'download' | 'queue') {
    lastMainRef.current = next;
    setPage(next);
  }

  function openSettings() {
    if (page !== 'settings') {
      if (page === 'queue') lastMainRef.current = 'queue';
      else if (page === 'download') lastMainRef.current = 'download';
      setPage('settings');
    } else {
      setPage(lastMainRef.current);
    }
  }

  function goToNewDownload() {
    lastMainRef.current = 'download';
    setPage('download');
    window.setTimeout(() => urlInputRef.current?.focus(), 0);
  }

  return (
    <>
      {ua && <div className="ukraine-bg" aria-hidden="true" />}
      <div className="shell">
        <header className="topbar">
          <div className="brand">
            {egg === 'rusik' ? (
              <video className="logo easter-video" src={rusikVideo} autoPlay muted loop playsInline aria-label="бустер 1 сентября" />
            ) : egg === 'ruslan' ? (
              <div className="logo easter-flag" role="img" aria-label="Прапор України" />
            ) : (
              <Logo className="logo" />
            )}
            <div className="brand__text">
              <b>{egg === 'ruslan' ? 'КліперКлітор' : egg === 'rusik' ? 'бустер 1 сентября' : 'ClipperClitor'}</b>
              <small className="brand__tagline">
                {egg === 'ruslan' ? 'Завантажувач на базі yt-dlp. Слава Україні!' : 'Загрузчик на базе yt-dlp'}
              </small>
            </div>
          </div>

          <nav className="nav" aria-label={tr('Разделы', 'Розділи')}>
            <SegmentedControl
              value={page === 'settings' ? null : page}
              onChange={handleNavChange}
              ariaLabel={tr('Разделы', 'Розділи')}
              options={[
                {
                  value: 'download',
                  label: (
                    <span className="nav__tab-label">
                      <DownloadMinimalisticIcon />
                      <span>{tr('Загрузка', 'Завантаження')}</span>
                    </span>
                  ),
                },
                {
                  value: 'queue',
                  label: (
                    <span className="nav__tab-label">
                      <ListCheckIcon />
                      <span>{tr('Очередь', 'Черга')}</span>
                      {activeJobsCount > 0 && <span className="nav__badge">{activeJobsCount}</span>}
                    </span>
                  ),
                  ariaLabel:
                    activeJobsCount > 0
                      ? `${tr('Очередь', 'Черга')} — ${activeJobsCount} ${tr('активных', 'активних')}`
                      : undefined,
                },
              ]}
            />
          </nav>

          <div className="topbar__right">
            <Tooltip
              id="components-tooltip"
              content={
                <div className="tooltip-content">
                  <strong>{tr('Системные компоненты', 'Системні компоненти')}</strong>
                  <span>{componentsLabel}</span>
                </div>
              }
            >
              <span
                className={`status status-chip status-chip--${chipState}`}
                tabIndex={0}
                role="status"
                aria-live="polite"
                aria-label={`${tr('Системные компоненты', 'Системні компоненти')}: ${componentsLabel}`}
              >
                {chipLoading ? (
                  <>
                    <LoaderIcon className="spin status-chip__loader" />
                    <span className="status-chip__label">{chipLabel}</span>
                    <ProgressBar
                      className="progress--mini status-chip__mini"
                      value={chipBarValue}
                      label={tr('Прогресс компонентов', 'Прогрес компонентів')}
                      valueText={chipPercent != null ? `${chipPercent}%` : undefined}
                    />
                    {chipPercent != null && <span className="status-chip__percent">{chipPercent}%</span>}
                  </>
                ) : toolsError ? (
                  <>
                    <DangerCircleIcon />
                    <span className="status-chip__label">{tr('Компоненты: ошибка', 'Компоненти: помилка')}</span>
                  </>
                ) : toolsReady ? (
                  <span className="status-chip__pair">
                    <span className="status-chip__item">
                      yt-dlp <CheckCircleIcon />
                    </span>
                    <span className="status-chip__sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="status-chip__item">
                      FFmpeg <CheckCircleIcon />
                    </span>
                  </span>
                ) : (
                  <span className="status-chip__label">{localizePhrases(tools, ua)}</span>
                )}
              </span>
            </Tooltip>
            <Tooltip
              id="settings-tooltip"
              content={page === 'settings' ? tr('Назад', 'Назад') : tr('Настройки', 'Налаштування')}
            >
              <IconButton
                label={tr('Настройки', 'Налаштування')}
                variant="secondary"
                className={`topbar__settings${page === 'settings' ? ' is-active' : ''}`}
                aria-pressed={page === 'settings'}
                onClick={openSettings}
              >
                <SettingsIcon />
              </IconButton>
            </Tooltip>
          </div>
        </header>

        {page === 'download' && (
          <DownloadPage
            tr={tr}
            ua={ua}
            url={url}
            urlError={urlError}
            urlInputRef={urlInputRef}
            onUrlChange={handleUrlChange}
            onUrlKeyDown={handleUrlKeyDown}
            onPaste={pasteFromClipboard}
            onClear={clearUrl}
            autoAnalyze={autoAnalyze}
            analysisState={analysisState}
            info={info}
            analysisError={analysisError}
            onAnalyze={manualAnalyze}
            mode={mode}
            onModeChange={handleModeChange}
            quality={quality}
            onQualityChange={setQuality}
            container={container}
            onContainerChange={setContainer}
            clipOn={clipOn}
            onClipToggle={handleClipToggle}
            clipAvailable={clipAvailable}
            clipMax={clipMax}
            clipStart={clipStart}
            clipEnd={clipEnd}
            onSliderChange={handleSliderChange}
            startInput={startInput}
            endInput={endInput}
            onStartInput={handleStartInput}
            onEndInput={handleEndInput}
            onStartBlur={handleStartBlur}
            onEndBlur={handleEndBlur}
            clipError={clipError}
            clipStartInvalid={clipStartInvalid}
            clipEndInvalid={clipEndInvalid}
            clipLength={clipLength}
            exact={exact}
            onExactChange={setExact}
            extras={extras}
            onExtraChange={(key, value) => setExtras((old) => ({ ...old, [key]: value }))}
            extrasOpen={extrasOpen}
            onExtrasToggle={() => setExtrasOpen((openState) => !openState)}
            extrasToggleRef={extrasToggleRef}
            folder={folder}
            folderMissing={folderMissing}
            onChooseFolder={chooseFolder}
            blockReason={blockReason}
            canDownload={canDownload}
            ctaMeta={ctaMeta}
            submitting={startingDownload}
            submitError={submitError}
            onDownload={download}
          />
        )}

        {page === 'queue' && (
          <QueuePage
            tr={tr}
            ua={ua}
            jobs={jobs}
            actionError={queueActionError}
            onCancel={cancelJob}
            onRetry={retryJob}
            onOpenFolder={openJobFolder}
            onOpenFile={openJobFile}
            onToggleLogs={toggleJobLogs}
            onNewDownload={goToNewDownload}
            onClear={handleClearClick}
          />
        )}

        {page === 'settings' && (
          <SettingsPage
            tr={tr}
            ua={ua}
            appVersion={appVersion}
            pendingUpdateAvailable={Boolean(pendingUpdate)}
            updateInfo={updateInfo}
            updateStatus={updateStatus}
            updateChecking={updateChecking}
            updateInstalling={updateInstalling}
            updateProgress={updateProgress}
            onCheckUpdates={() => void checkUpdates(false)}
            onInstallUpdate={() => void installUpdate()}
            ytVersion={ytVersion}
            ffVersion={ffVersion}
            ytStatus={ytStatus}
            ffStatus={ffStatus}
            updatingYt={updatingYt}
            updatingFf={updatingFf}
            toolsText={localizePhrases(tools, ua)}
            componentProgress={componentProgress}
            onUpdateYtdlp={() => void updateYtdlp()}
            onUpdateFfmpeg={() => void updateFfmpeg()}
            onRecheckComponents={recheckComponents}
            autoAnalyze={autoAnalyze}
            onAutoAnalyzeChange={setAutoAnalyze}
            openFolderAfter={openFolderAfter}
            onOpenFolderAfterChange={setOpenFolderAfter}
            cacheBytes={cacheBytes}
            cacheStatus={cacheStatus}
            cacheClearing={cacheClearing}
            cacheDisabled={cacheDisabled}
            onClearCache={() => void clearCache()}
            onBack={() => setPage(lastMainRef.current)}
          />
        )}

        <audio ref={rusikMusicRef} src={rusikMusic} preload="auto" />
        <audio ref={ukraineMusicRef} src={ukraineMusic} preload="auto" />
        <footer>
          {egg === 'ruslan' ? 'КліперКлітор' : 'ClipperClitor'} {displayVersion(appVersion) || '1.0.8'} ·{' '}
          {tr('Неофициальный графический интерфейс для yt-dlp', 'Неофіційний графічний інтерфейс для yt-dlp')}
        </footer>
      </div>

      <ConfirmDialog
        open={clearConfirmOpen}
        title={tr('Очистить завершённые?', 'Очистити завершені?')}
        description={
          <>
            {tr(
              'Активные загрузки продолжат работать — мы уберём только завершённые задачи.',
              'Активні завантаження продовжать працювати — ми приберемо лише завершені завдання.',
            )}{' '}
            {tr('Завершённых задач', 'Завершених завдань')}: {finishedJobsCount}.
          </>
        }
        confirmLabel={tr('Очистить завершённые', 'Очистити завершені')}
        cancelLabel={tr('Отмена', 'Скасувати')}
        tone="danger"
        onConfirm={removeFinishedJobs}
        onCancel={() => setClearConfirmOpen(false)}
      />
    </>
  );
}

function toolsCheckingLabel(tools: string, loading: boolean, ua: boolean, tr: (ru: string, uk: string) => string): string {
  if (!loading) return localizePhrases(tools, ua);
  if (tools.startsWith('Проверка')) return tr('Проверка…', 'Перевірка…');
  return localizePhrases(tools, ua);
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <SolarProvider size={20} strokeWidth={1.5}>
      <App />
    </SolarProvider>
  </React.StrictMode>,
);
