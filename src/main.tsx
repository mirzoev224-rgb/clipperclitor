import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { open } from '@tauri-apps/plugin-dialog';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  AudioLines, Check, ChevronDown, Clipboard, Download, Folder, Gauge, Link2, ListVideo,
  LoaderCircle, Music2, Play, RefreshCw, Scissors, Settings, Sparkles, Subtitles, Trash2, Video, X,
} from 'lucide-react';
import rusikVideo from './assets/rusik.mp4';
import rusikMusic from './assets/rusik.mp3';
import ukraineMusic from './assets/ukraine.mp3';
import './style.css';

type Info = {
  title: string;
  duration: number | null;
  thumbnail: string | null;
  formats: { format_id: string; ext: string; height: number | null; resolution: string | null; note: string | null }[];
  sizes?: Record<string, Record<string, number | null>>;
};
type Log = { id: string; line: string };
type JobStatus = 'downloading' | 'cancelling' | 'done' | 'cancelled' | 'error';
type Job = { id: string; url: string; name: string; status: JobStatus; logs: string[] };
type Egg = 'none' | 'rusik' | 'ruslan';
type ComponentVersions = { ytdlp: string; ffmpeg: string };
type ComponentProgress = { component: string; stage: string; downloaded: number; total: number };
type UpdateInfo = { version: string; body?: string | null; date?: string | null };

const DOWNLOAD_FOLDER_KEY = 'clipperclitor.download-folder';

const fmt = (s: number | null) => {
  if (s == null) return '—';
  const n = Math.floor(s);
  return `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
};

const fmtSize = (bytes: number) => {
  if (!bytes) return '0 МБ';
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1).replace('.', ',')} МБ`;
};

const trimZeros = (s: string) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',');
const fmtEstimate = (bytes?: number | null) => {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  const roundedMb = mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10;
  if (roundedMb >= 1024) {
    const gb = mb / 1024;
    return `${gb >= 100 ? Math.round(gb) : trimZeros(gb.toFixed(gb >= 10 ? 1 : 2))} ГБ`;
  }
  return `${mb >= 100 ? Math.round(mb) : trimZeros(mb.toFixed(1))} МБ`;
};

const UA_PHRASES: [string, string][] = [
  ['Не удалось прочитать буфер обмена. Вставь ссылку сочетанием Ctrl+V.', 'Не вдалося прочитати буфер обміну. Встав посилання сполученням Ctrl+V.'],
  ['Сначала вставь ссылку', 'Спочатку встав посилання'],
  ['Выбери папку сохранения', 'Вибери папку збереження'],
  ['Проверка компонентов…', 'Перевірка компонентів…'],
  ['yt-dlp и FFmpeg готовы', 'yt-dlp і FFmpeg готові'],
  ['Ошибка компонентов: ', 'Помилка компонентів: '],
  ['Проверка…', 'Перевірка…'],
  ['Проверка обновлений…', 'Перевірка оновлень…'],
  ['Установлена последняя версия.', 'Встановлено останню версію.'],
  ['Доступна новая версия ', 'Доступна нова версія '],
  ['Не удалось проверить обновления. Проверь интернет и адрес GitHub-репозитория (endpoint) в настройках сборки.', 'Не вдалося перевірити оновлення. Перевір інтернет і адресу GitHub-репозиторію (endpoint) у налаштуваннях збірки.'],
  ['Скачивание обновления…', 'Завантаження оновлення…'],
  ['Загрузка завершена. Установка…', 'Завантаження завершено. Встановлення…'],
  ['Обновление установлено. Перезапуск…', 'Оновлення встановлено. Перезапуск…'],
  ['Ошибка обновления: ', 'Помилка оновлення: '],
  ['Не удалось получить версии компонентов: ', 'Не вдалося отримати версії компонентів: '],
  ['Проверка и обновление yt-dlp…', 'Перевірка та оновлення yt-dlp…'],
  ['Ошибка обновления yt-dlp: ', 'Помилка оновлення yt-dlp: '],
  ['Скачивание и установка FFmpeg (~40 МБ)…', 'Завантаження та встановлення FFmpeg (~40 МБ)…'],
  ['FFmpeg обновлён: ', 'FFmpeg оновлено: '],
  ['Ошибка обновления FFmpeg: ', 'Помилка оновлення FFmpeg: '],
  ['Ожидание другой копии ClipperClitor…', 'Очікування іншої копії ClipperClitor…'],
  ['Установка ', 'Встановлення '],
  ['Проверка ', 'Перевірка '],
];

const localizePhrases = (text: string, ua: boolean) => {
  if (!ua || !text) return text;
  let out = text;
  for (const [ru, uk] of UA_PHRASES) out = out.split(ru).join(uk);
  return out;
};

function App() {
  const [url, setUrl] = useState('');
  const [mode, setMode] = useState<'video' | 'audio'>('video');
  const [quality, setQuality] = useState('best');
  const [container, setContainer] = useState<'mp4' | 'webm'>('mp4');
  const [folder, setFolder] = useState(() => {
    try { return localStorage.getItem(DOWNLOAD_FOLDER_KEY) ?? ''; } catch { return ''; }
  });
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState<'download' | 'queue' | 'settings'>('download');
  const [trim, setTrim] = useState(false);
  const [start, setStart] = useState('00:00:00');
  const [end, setEnd] = useState('');
  const [exact, setExact] = useState(true);
  const [extras, setExtras] = useState({ subs: false, thumb: false, metadata: true, sponsor: false, playlist: false });
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tools, setTools] = useState('Проверка компонентов…');
  const [componentProgress, setComponentProgress] = useState<Record<string, ComponentProgress>>({});
  const [egg, setEgg] = useState<Egg>('none');
  const eggRef = useRef<Egg>('none');
  const rusikPlayedRef = useRef(false);
  const ruslanPlayedRef = useRef(false);
  const rusikMusicRef = useRef<HTMLAudioElement | null>(null);
  const ukraineMusicRef = useRef<HTMLAudioElement | null>(null);
  const ua = egg === 'ruslan';
  const tr = (ru: string, uk: string) => (ua ? uk : ru);

  // Обновления приложения
  const [appVersion, setAppVersion] = useState('');
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState('');
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInstalling, setUpdateInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{ downloaded: number; total: number } | null>(null);

  // Компоненты yt-dlp / FFmpeg
  const [ytVersion, setYtVersion] = useState('');
  const [ffVersion, setFfVersion] = useState('');
  const [ytStatus, setYtStatus] = useState('');
  const [ffStatus, setFfStatus] = useState('');
  const [updatingYt, setUpdatingYt] = useState(false);
  const [updatingFf, setUpdatingFf] = useState(false);

  useEffect(() => {
    try {
      if (folder.trim()) localStorage.setItem(DOWNLOAD_FOLDER_KEY, folder);
      else localStorage.removeItem(DOWNLOAD_FOLDER_KEY);
    } catch {}
  }, [folder]);

  // Пасхалки: «rusik» / «русик» и «ruslan» / «руслан» — регистр букв и раскладка не важны
  useEffect(() => {
    let typed = '';
    const cyrToLatin: Record<string, string> = {
      'р': 'r', 'у': 'u', 'с': 's', 'и': 'i', 'к': 'k',
      'л': 'l', 'а': 'a', 'н': 'n',
    };
    const normalizeKey = (key: string) => {
      const lower = key.toLowerCase();
      return cyrToLatin[lower] ?? (/^[a-z]$/.test(lower) ? lower : '');
    };
    const pause = (audio: HTMLAudioElement | null) => {
      try { audio?.pause(); } catch {}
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
          try { audio.currentTime = 0; } catch {}
          void audio.play().catch(() => {});
        }
      }
      if (next === 'ruslan' && !ruslanPlayedRef.current) {
        ruslanPlayedRef.current = true;
        const audio = ukraineMusicRef.current;
        if (audio) {
          try { audio.currentTime = 0; } catch {}
          void audio.play().catch(() => {});
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key.length !== 1) return;
      const char = normalizeKey(e.key);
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

  useEffect(() => {
    invoke<string>('ensure_tools')
      .then((msg) => { setTools(msg); setComponentProgress({}); })
      .catch((e) => { setTools('Ошибка компонентов: ' + e); setComponentProgress({}); });
    getVersion().then(setAppVersion).catch(() => setAppVersion(''));
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;
    let unlistenComponents: (() => void) | undefined;
    listen<Log>('download-output', (e) => {
      setJobs((old) => old.map((j) => (j.id === e.payload.id ? { ...j, logs: [...j.logs.slice(-80), e.payload.line] } : j)));
    }).then((f) => (unlisten = f));
    listen<{ id: string; success: boolean; cancelled?: boolean }>('download-finished', (e) => {
      const status: JobStatus = e.payload.cancelled ? 'cancelled' : e.payload.success ? 'done' : 'error';
      setJobs((old) => old.map((j) => (j.id === e.payload.id ? { ...j, status } : j)));
    }).then((f) => (unlistenDone = f));
    listen<ComponentProgress>('component-progress', (e) => {
      const progress = e.payload;
      setComponentProgress((old) => {
        const next = { ...old };
        if (progress.stage === 'done') delete next[progress.component];
        else next[progress.component] = progress;
        return next;
      });
    }).then((f) => (unlistenComponents = f));
    return () => { unlisten?.(); unlistenDone?.(); unlistenComponents?.(); };
  }, []);

  // Тихая автопроверка обновлений при запуске
  useEffect(() => {
    const timer = window.setTimeout(() => { void checkUpdates(true); }, 3000);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (page === 'settings') void loadComponentVersions();
  }, [page]);

  const duration = useMemo(() => fmt(info?.duration ?? null), [info]);
  const updatePercent = updateProgress && updateProgress.total > 0
    ? Math.min(100, Math.round((updateProgress.downloaded / updateProgress.total) * 100))
    : 0;
  const componentsLabel = useMemo(() => {
    const active = Object.entries(componentProgress);
    if (!active.length) return localizePhrases(tools, ua);
    const names: Record<string, string> = { ytdlp: 'yt-dlp', ffmpeg: 'FFmpeg' };
    return active.map(([key, progress]) => {
      const name = names[key] ?? key;
      if (key === 'tools' && progress.stage === 'wait') return tr('Ожидание другой копии ClipperClitor…', 'Очікування іншої копії ClipperClitor…');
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
    }).join(' · ');
  }, [componentProgress, tools, ua]);

  async function analyze() {
    setError('');
    setInfo(null);
    setBusy(true);
    try {
      const data = await invoke<Info>('get_video_info', { url });
      setInfo(data);
      setEnd(fmt(data.duration));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function paste() {
    try {
      setUrl(await navigator.clipboard.readText());
    } catch {
      setError('Не удалось прочитать буфер обмена. Вставь ссылку сочетанием Ctrl+V.');
    }
  }

  async function chooseFolder() {
    try {
      const p = await open({ directory: true, multiple: false });
      if (typeof p === 'string') setFolder(p);
    } catch (e) {
      setError(String(e));
    }
  }

  async function download() {
    setError('');
    if (!url.trim()) { setError('Сначала вставь ссылку'); return; }
    if (!folder) { setError('Выбери папку сохранения'); return; }
    try {
      const id = await invoke<string>('start_download', {
        options: { url, mode, quality, container, folder, start: trim ? start : null, end: trim ? end : null, exact, subs: extras.subs, thumb: extras.thumb, metadata: extras.metadata, sponsor: extras.sponsor, playlist: extras.playlist },
      });
      setJobs((old) => [{ id, url, name: info?.title ?? url, status: 'downloading', logs: [] }, ...old]);
      setPage('queue');
    } catch (e) {
      setError(String(e));
    }
  }

  async function cancel(id: string) {
    setJobs((old) => old.map((j) => (j.id === id ? { ...j, status: 'cancelling' } : j)));
    try {
      await invoke('cancel_download', { id });
    } catch (e) {
      setError(String(e));
      setJobs((old) => old.map((j) => (j.id === id ? { ...j, status: 'downloading' } : j)));
    }
  }

  function clearQueue() {
    const active = jobs.filter((j) => j.status === 'downloading' || j.status === 'cancelling').map((j) => j.id);
    setJobs([]);
    for (const id of active) void invoke('cancel_download', { id }).catch(() => {});
  }

  async function checkUpdates(silent = false) {
    setUpdateChecking(true);
    if (!silent) setUpdateStatus('Проверка обновлений…');
    try {
      const u = await check({ timeout: 20000 });
      if (u) {
        setPendingUpdate(u);
        setUpdateInfo({ version: u.version, body: u.body, date: u.date });
        setUpdateStatus(`Доступна новая версия ${u.version}.`);
      } else {
        setPendingUpdate(null);
        setUpdateInfo(null);
        setUpdateStatus('Установлена последняя версия.');
      }
    } catch (e) {
      console.error('Ошибка проверки обновлений:', e);
      if (!silent) {
        setPendingUpdate(null);
        setUpdateInfo(null);
        setUpdateStatus('Не удалось проверить обновления. Проверь интернет и адрес GitHub-репозитория (endpoint) в настройках сборки.');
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
    } catch (e) {
      setUpdateStatus('Ошибка обновления: ' + String(e));
      setUpdateInstalling(false);
    }
  }

  async function loadComponentVersions() {
    try {
      const v = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(v.ytdlp);
      setFfVersion(v.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (e) {
      setYtStatus('Не удалось получить версии компонентов: ' + String(e));
    } finally {
      setComponentProgress({});
    }
  }

  async function updateYtdlp() {
    setUpdatingYt(true);
    setYtStatus('Проверка и обновление yt-dlp…');
    try {
      const msg = await invoke<string>('update_ytdlp');
      setYtStatus(msg);
      const v = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(v.ytdlp);
      setFfVersion(v.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (e) {
      setYtStatus('Ошибка обновления yt-dlp: ' + String(e));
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
      const v = await invoke<ComponentVersions>('get_component_versions');
      setYtVersion(v.ytdlp);
      setFfVersion(v.ffmpeg);
      setTools('yt-dlp и FFmpeg готовы');
    } catch (e) {
      setFfStatus('Ошибка обновления FFmpeg: ' + String(e));
    } finally {
      setUpdatingFf(false);
      setComponentProgress({});
    }
  }

  const qOptions = mode === 'video'
    ? [['best', tr('Лучшее', 'Найкраще')], ['2160p', '2160p'], ['1440p', '1440p'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'], ['360p', '360p']]
    : [['mp3', 'MP3'], ['m4a', 'M4A'], ['wav', 'WAV'], ['flac', 'FLAC']];

  const jobStatusLabel = (status: JobStatus) => ({
    downloading: tr('Загружается', 'Завантажується'),
    cancelling: tr('Отменяется…', 'Скасовується…'),
    done: tr('Готово', 'Готово'),
    cancelled: tr('Отменено', 'Скасовано'),
    error: tr('Завершено с ошибкой', 'Завершено з помилкою'),
  })[status];

  return (
    <>
    {ua && <div className="ukraine-bg" aria-hidden="true" />}
    <div className="shell">
      <header>
        <div className="brand">
          {egg === 'rusik' ? (
            <video className="logo easter-video" src={rusikVideo} autoPlay muted loop playsInline aria-label="бустер 1 сентября" />
          ) : egg === 'ruslan' ? (
            <div className="logo easter-flag" aria-label="Прапор України" />
          ) : (
            <div className="logo">CC</div>
          )}
          <div>
            <b>{egg === 'ruslan' ? 'КліперКлітор' : egg === 'rusik' ? 'бустер 1 сентября' : 'ClipperClitor'}</b>
            <small>{egg === 'ruslan' ? 'Завантажувач на базі yt-dlp. Слава Україні!' : 'Загрузчик на базе yt-dlp'}</small>
          </div>
        </div>
        <div className="topright">
          <span className="status" title={componentsLabel}><i /> {componentsLabel}</span>
          <button className="iconbtn" onClick={() => setPage('settings')}><Settings size={17} /> {tr('Настройки', 'Налаштування')}</button>
        </div>
      </header>

      <nav>
        <button className={page === 'download' ? 'active' : ''} onClick={() => setPage('download')}><Download size={16} /> {tr('Загрузка', 'Завантаження')}</button>
        <button className={page === 'queue' ? 'active' : ''} onClick={() => setPage('queue')}><ListVideo size={16} /> {tr('Очередь', 'Черга')} <em>{jobs.length}</em></button>
        <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
          <Settings size={16} /> {tr('Все настройки', 'Усі налаштування')} {updateInfo && <i className="navdot" title={tr('Доступно обновление', 'Доступне оновлення')} />}
        </button>
      </nav>

      {page === 'download' && (
        <div className="grid">
          <main className="panel">
            <div className="paneltitle">
              <div><h2>{tr('Новая загрузка', 'Нове завантаження')}</h2><p>{tr('Вставь ссылку - остальное выбери кнопками. И соси писюн', 'Встав посилання - решту вибери кнопками. І соси пісюн')}</p></div>
            </div>
            <label className="label">{tr('Ссылка на видео или плейлист', 'Посилання на відео або плейлист')}</label>
            <div className="urlrow">
              <Link2 size={18} />
              <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && analyze()} placeholder="https://…" />
              <button className="soft" onClick={paste}><Clipboard size={16} /> {tr('Вставить', 'Вставити')}</button>
              <button className="blue" onClick={analyze} disabled={busy}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} {tr('Анализ', 'Аналіз')}
              </button>
            </div>

            {info ? (
              <div className="preview">
                {info.thumbnail ? <img src={info.thumbnail} /> : <div className="thumb"><Video /></div>}
                <div className="previewtext">
                  <b>{info.title}</b>
                  <small>{tr('Длительность', 'Тривалість')}: {duration} · {info.formats.length} {tr('доступных вариантов видео', 'доступних варіантів відео')}</small>
                  <small className="good"><Check size={13} /> {tr('Информация получена через yt-dlp', 'Інформацію отримано через yt-dlp')}</small>
                </div>
              </div>
            ) : (
              <div className="placeholder">
                <div className="playcircle"><Play size={19} /></div>
                <div><b>{tr('Предпросмотр видео', 'Попередній перегляд відео')}</b><small>{tr('Вставь ссылку и нажми «Анализ» — здесь появятся название, обложка и длительность.', 'Встав посилання й натисни «Аналіз» — тут з’являться назва, обкладинка й тривалість.')}</small></div>
              </div>
            )}

            <div className="switch">
              <button className={mode === 'video' ? 'selected' : ''} onClick={() => { setMode('video'); setQuality('best'); }}><Video size={17} /> {tr('Видео', 'Відео')}</button>
              <button className={mode === 'audio' ? 'selected' : ''} onClick={() => { setMode('audio'); setQuality('mp3'); }}><Music2 size={17} /> {tr('Аудио', 'Аудіо')}</button>
            </div>
            <div className="sectionhead"><b>{mode === 'video' ? tr('Качество видео', 'Якість відео') : tr('Формат аудио', 'Формат аудіо')}</b></div>
            <div className="quality">
              {qOptions.map(([v, t]) => (
                <button key={v} className={quality === v ? 'chosen' : ''} onClick={() => setQuality(v)}>{t}{quality === v && <Check size={14} />}</button>
              ))}
            </div>

            {mode === 'video' && (
              <>
                <div className="sectionhead trimhead"><b><Video size={16} /> {tr('Формат видео', 'Формат відео')}</b></div>
                <div className="formats">
                  {(['mp4', 'webm'] as const).map((c) => {
                    const size = fmtEstimate(info?.sizes?.[c]?.[quality]);
                    return (
                      <button key={c} className={container === c ? 'chosen' : ''} onClick={() => setContainer(c)}>
                        {c === 'mp4' ? 'MP4' : 'WebM'}
                        {size && <small>≈ {size}</small>}
                        {container === c && <Check size={14} />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <div className="sectionhead trimhead">
              <b><Scissors size={16} /> {tr('Обрезка фрагмента', 'Обрізання фрагмента')}</b>
              <label className="check"><input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} /> {tr('Включить', 'Увімкнути')}</label>
            </div>
            {trim && (
              <div className="trim">
                <div><label className="label">{tr('Начало (ЧЧ:ММ:СС)', 'Початок (ГГ:ХХ:СС)')}</label><input value={start} onChange={(e) => setStart(e.target.value)} placeholder="00:00:00" /></div>
                <div><label className="label">{tr('Конец (ЧЧ:ММ:СС)', 'Кінець (ГГ:ХХ:СС)')}</label><input value={end} onChange={(e) => setEnd(e.target.value)} placeholder={duration} /></div>
                <label className="check exact"><input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> {tr('Точная обрезка (медленнее)', 'Точне обрізання (повільніше)')}</label>
              </div>
            )}

            <details className="extras">
              <summary>{tr('Дополнительные параметры', 'Додаткові параметри')} <ChevronDown size={16} /></summary>
              <div className="extraGrid">
                {([
                  ['subs', tr('Субтитры', 'Субтитри')],
                  ['thumb', tr('Встроить обложку', 'Вбудувати обкладинку')],
                  ['metadata', tr('Метаданные', 'Метадані')],
                  ['sponsor', 'SponsorBlock'],
                  ['playlist', tr('Скачать весь плейлист', 'Завантажити весь плейлист')],
                ] as const).map(([k, label]) => (
                  <label className="check" key={k}><input type="checkbox" checked={extras[k]} onChange={(e) => setExtras((o) => ({ ...o, [k]: e.target.checked }))} />{label}</label>
                ))}
              </div>
              <small>{extras.playlist ? tr('Будет скачан весь плейлист из ссылки.', 'Буде завантажено весь плейлист із посилання.') : tr('По умолчанию скачивается только видео, даже если ссылка содержит список.', 'За замовчуванням завантажується лише відео, навіть якщо посилання містить список.')}</small>
            </details>

            {error && <div className="error">{localizePhrases(error, ua)}</div>}
          </main>

          <aside>
            <section className="panel">
              <h3>{tr('Сохранение', 'Збереження')}</h3>
              <label className="label">{tr('Папка загрузки', 'Папка завантаження')}</label>
              <div className="folderrow">
                <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={tr('Выбери папку…', 'Вибери папку…')} />
                <button className="soft" onClick={chooseFolder}><Folder size={16} /> {tr('Обзор', 'Огляд')}</button>
              </div>
              <div className="hint">{tr('Путь запоминается. Файлы сохраняются локально на компьютере.', 'Шлях запам’ятовується. Файли зберігаються локально на комп’ютері.')}</div>
              <button className="blue download" onClick={download}><Download size={18} /> {tr('Скачать', 'Завантажити')}</button>
              <div className="footnote">{tr('yt-dlp и FFmpeg устанавливаются автоматически при первом запуске.', 'yt-dlp і FFmpeg встановлюються автоматично під час першого запуску.')}</div>
            </section>
            <section className="panel mini">
              <h3>{tr('Быстрые пресеты', 'Швидкі пресети')}</h3>
              <button onClick={() => { setMode('audio'); setQuality('mp3'); }}><AudioLines size={16} /> MP3</button>
              <button onClick={() => { setMode('video'); setQuality('1080p'); }}><Video size={16} /> {tr('Видео 1080p', 'Відео 1080p')}</button>
              <button onClick={() => { setMode('video'); setQuality('best'); }}><Gauge size={16} /> {tr('Лучшее качество', 'Найкраща якість')}</button>
            </section>
          </aside>
        </div>
      )}

      {page === 'queue' && (
        <section className="panel pagepanel">
          <div className="paneltitle">
            <div><h2>{tr('Очередь загрузок', 'Черга завантажень')}</h2><p>{tr('Активные и завершённые задачи.', 'Активні та завершені завдання.')}</p></div>
            <div className="queueactions">
              <button className="soft" onClick={() => setPage('download')}>＋ {tr('Новая загрузка', 'Нове завантаження')}</button>
              <button className="soft danger" onClick={clearQueue}><Trash2 size={14} /> {tr('Очистить', 'Очистити')}</button>
            </div>
          </div>
          {jobs.length === 0 ? <div className="empty">{tr('Очередь пока пуста.', 'Черга поки порожня.')}</div> : jobs.map((j) => (
            <div className="job" key={j.id}>
              <div className="jobtop">
                <div><b>{j.name}</b><small>{j.url}</small></div>
                <div className="jobactions">
                  <span>{jobStatusLabel(j.status)}</span>
                  {j.status === 'downloading' && <button className="soft danger" onClick={() => cancel(j.id)}><X size={14} /> {tr('Отменить', 'Скасувати')}</button>}
                </div>
              </div>
              <div className="console">{j.logs.slice(-5).join('\n') || tr('Ожидание вывода yt-dlp…', 'Очікування виводу yt-dlp…')}</div>
            </div>
          ))}
        </section>
      )}

      {page === 'settings' && (
        <section className="panel pagepanel">
          <div className="paneltitle">
            <div><h2>{tr('Настройки', 'Налаштування')}</h2><p>{tr('Обновления, системные компоненты и параметры приложения.', 'Оновлення, системні компоненти та параметри застосунку.')}</p></div>
            <button className="soft" onClick={() => setPage('download')}>← {tr('Назад', 'Назад')}</button>
          </div>

          <div className="setting">
            <div>
              <b>{tr('Обновления ClipperClitor', 'Оновлення КліперКлітор')}</b>
              <small>{tr('Текущая версия', 'Поточна версія')}: {appVersion || '…'}</small>
              {updateStatus && <small>{localizePhrases(updateStatus, ua)}</small>}
            </div>
            <button className="soft" onClick={() => checkUpdates()} disabled={updateChecking || updateInstalling}>
              {updateChecking ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} {tr('Проверить обновления', 'Перевірити оновлення')}
            </button>
          </div>

          {updateInfo && (
            <div className="updatebox">
              <div>
                <b>{tr('Доступна версия', 'Доступна версія')} {updateInfo.version}</b>
                {updateInfo.date && <small> · {new Date(updateInfo.date).toLocaleDateString(ua ? 'uk-UA' : 'ru-RU')}</small>}
              </div>
              {updateInfo.body && <p>{updateInfo.body}</p>}
              {updateProgress && <div className="progress"><i style={{ width: `${updatePercent}%` }} /></div>}
              {updateProgress && updateProgress.total > 0 && (
                <small>{tr('Скачано', 'Завантажено')} {Math.round(updateProgress.downloaded / 1048576)} МБ {tr('из', 'із')} {Math.round(updateProgress.total / 1048576)} МБ ({updatePercent}%)</small>
              )}
              <button className="blue" onClick={installUpdate} disabled={updateInstalling}>
                {updateInstalling ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />} {tr('Скачать и установить', 'Завантажити та встановити')}
              </button>
            </div>
          )}

          <div className="setting">
            <div>
              <b>yt-dlp</b>
              <small>{tr('Версия', 'Версія')}: {ytVersion || '…'}</small>
              {ytStatus && <small>{localizePhrases(ytStatus, ua)}</small>}
            </div>
            <button className="soft" onClick={updateYtdlp} disabled={updatingYt}>
              {updatingYt ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} {tr('Обновить', 'Оновити')}
            </button>
          </div>

          <div className="setting">
            <div>
              <b>FFmpeg</b>
              <small>{tr('Версия', 'Версія')}: {ffVersion || '…'}</small>
              {ffStatus && <small>{localizePhrases(ffStatus, ua)}</small>}
            </div>
            <button className="soft" onClick={updateFfmpeg} disabled={updatingFf}>
              {updatingFf ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} {tr('Переустановить (~40 МБ)', 'Перевстановити (~40 МБ)')}
            </button>
          </div>

          <div className="setting">
            <div><b>{tr('Системные компоненты', 'Системні компоненти')}</b><small>{localizePhrases(tools, ua)}</small></div>
            <button className="soft" onClick={() => {
              setTools('Проверка…');
              setComponentProgress({});
              invoke<string>('ensure_tools')
                .then((msg) => { setTools(msg); setComponentProgress({}); })
                .catch((e) => { setTools('Ошибка компонентов: ' + e); setComponentProgress({}); });
            }}>{tr('Проверить / установить', 'Перевірити / встановити')}</button>
          </div>
          <p className="disclaimer">{tr('Братик, скачивай все что хочешь короче', 'Братику, завантажуй усе, що хочеш, коротше')}</p>
        </section>
      )}

      <audio ref={rusikMusicRef} src={rusikMusic} preload="auto" />
      <audio ref={ukraineMusicRef} src={ukraineMusic} preload="auto" />
      <footer>{egg === 'ruslan' ? 'КліперКлітор' : 'ClipperClitor'} {appVersion || '0.2.11'} · {tr('Неофициальный графический интерфейс для yt-dlp', 'Неофіційний графічний інтерфейс для yt-dlp')}</footer>
    </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
