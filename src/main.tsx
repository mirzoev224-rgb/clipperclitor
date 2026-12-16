import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getVersion } from '@tauri-apps/api/app';
import { open } from '@tauri-apps/plugin-dialog';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  AudioLines, Check, ChevronDown, Clipboard, Download, Folder, Gauge, Link2, ListVideo,
  LoaderCircle, Music2, Play, RefreshCw, Scissors, Settings, Sparkles, Subtitles, Video, X,
} from 'lucide-react';
import './style.css';

type Info = {
  title: string;
  duration: number | null;
  thumbnail: string | null;
  formats: { format_id: string; ext: string; height: number | null; resolution: string | null; note: string | null }[];
  sizes?: Record<string, Record<string, number | null>>;
};
type Log = { id: string; line: string };
type Job = { id: string; url: string; name: string; status: string; logs: string[] };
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
      const status = e.payload.cancelled ? 'Отменено' : e.payload.success ? 'Готово' : 'Завершено с ошибкой';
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
    if (!active.length) return tools;
    const names: Record<string, string> = { ytdlp: 'yt-dlp', ffmpeg: 'FFmpeg' };
    return active.map(([key, progress]) => {
      const name = names[key] ?? key;
      if (key === 'tools' && progress.stage === 'wait') return 'Ожидание другой копии ClipperClitor…';
      if (progress.stage === 'download') {
        if (progress.total > 0) {
          const percent = Math.min(100, Math.floor((progress.downloaded / progress.total) * 100));
          return `${name}: ${percent}% (${fmtSize(progress.downloaded)} из ${fmtSize(progress.total)})`;
        }
        return `${name}: ${fmtSize(progress.downloaded)}`;
      }
      if (progress.stage === 'unpack') return `Установка ${name}…`;
      if (progress.stage === 'check') return `Проверка ${name}…`;
      return `${name}…`;
    }).join(' · ');
  }, [componentProgress, tools]);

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
      setJobs((old) => [{ id, url, name: info?.title ?? url, status: 'Загружается', logs: [] }, ...old]);
      setPage('queue');
    } catch (e) {
      setError(String(e));
    }
  }

  async function cancel(id: string) {
    setJobs((old) => old.map((j) => (j.id === id ? { ...j, status: 'Отменяется…' } : j)));
    try {
      await invoke('cancel_download', { id });
    } catch (e) {
      setError(String(e));
      setJobs((old) => old.map((j) => (j.id === id ? { ...j, status: 'Загружается' } : j)));
    }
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
    ? [['best', 'Лучшее'], ['2160p', '2160p'], ['1440p', '1440p'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'], ['360p', '360p']]
    : [['mp3', 'MP3'], ['m4a', 'M4A'], ['wav', 'WAV'], ['flac', 'FLAC']];

  return (
    <div className="shell">
      <header>
        <div className="brand">
          <div className="logo">CC</div>
          <div><b>ClipperClitor</b><small>Загрузчик на базе yt-dlp</small></div>
        </div>
        <div className="topright">
          <span className="status" title={componentsLabel}><i /> {componentsLabel}</span>
          <button className="iconbtn" onClick={() => setPage('settings')}><Settings size={17} /> Настройки</button>
        </div>
      </header>

      <nav>
        <button className={page === 'download' ? 'active' : ''} onClick={() => setPage('download')}><Download size={16} /> Загрузка</button>
        <button className={page === 'queue' ? 'active' : ''} onClick={() => setPage('queue')}><ListVideo size={16} /> Очередь <em>{jobs.length}</em></button>
        <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
          <Settings size={16} /> Все настройки {updateInfo && <i className="navdot" title="Доступно обновление" />}
        </button>
      </nav>

      {page === 'download' && (
        <div className="grid">
          <main className="panel">
            <div className="paneltitle">
              <div><h2>Новая загрузка</h2><p>Вставь ссылку - остальное выбери кнопками. И соси писюн</p></div>
            </div>
            <label className="label">Ссылка на видео или плейлист</label>
            <div className="urlrow">
              <Link2 size={18} />
              <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && analyze()} placeholder="https://…" />
              <button className="soft" onClick={paste}><Clipboard size={16} /> Вставить</button>
              <button className="blue" onClick={analyze} disabled={busy}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} Анализ
              </button>
            </div>

            {info ? (
              <div className="preview">
                {info.thumbnail ? <img src={info.thumbnail} /> : <div className="thumb"><Video /></div>}
                <div className="previewtext">
                  <b>{info.title}</b>
                  <small>Длительность: {duration} · {info.formats.length} доступных вариантов видео</small>
                  <small className="good"><Check size={13} /> Информация получена через yt-dlp</small>
                </div>
              </div>
            ) : (
              <div className="placeholder">
                <div className="playcircle"><Play size={19} /></div>
                <div><b>Предпросмотр видео</b><small>Вставь ссылку и нажми «Анализ» — здесь появятся название, обложка и длительность.</small></div>
              </div>
            )}

            <div className="switch">
              <button className={mode === 'video' ? 'selected' : ''} onClick={() => { setMode('video'); setQuality('best'); }}><Video size={17} /> Видео</button>
              <button className={mode === 'audio' ? 'selected' : ''} onClick={() => { setMode('audio'); setQuality('mp3'); }}><Music2 size={17} /> Аудио</button>
            </div>
            <div className="sectionhead"><b>{mode === 'video' ? 'Качество видео' : 'Формат аудио'}</b><span>Доступность зависит от источника</span></div>
            <div className="quality">
              {qOptions.map(([v, t]) => (
                <button key={v} className={quality === v ? 'chosen' : ''} onClick={() => setQuality(v)}>{t}{quality === v && <Check size={14} />}</button>
              ))}
            </div>

            {mode === 'video' && (
              <>
                <div className="sectionhead trimhead"><b><Video size={16} /> Формат видео</b><span>Размер — оценка для выбранного качества</span></div>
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
              <b><Scissors size={16} /> Обрезка фрагмента</b>
              <label className="check"><input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} /> Включить</label>
            </div>
            {trim && (
              <div className="trim">
                <div><label className="label">Начало (ЧЧ:ММ:СС)</label><input value={start} onChange={(e) => setStart(e.target.value)} placeholder="00:00:00" /></div>
                <div><label className="label">Конец (ЧЧ:ММ:СС)</label><input value={end} onChange={(e) => setEnd(e.target.value)} placeholder={duration} /></div>
                <label className="check exact"><input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> Точная обрезка (медленнее)</label>
              </div>
            )}

            <details className="extras">
              <summary>Дополнительные параметры <ChevronDown size={16} /></summary>
              <div className="extraGrid">
                {([['subs', 'Субтитры'], ['thumb', 'Встроить обложку'], ['metadata', 'Метаданные'], ['sponsor', 'SponsorBlock'], ['playlist', 'Скачать весь плейлист']] as const).map(([k, t]) => (
                  <label className="check" key={k}><input type="checkbox" checked={extras[k]} onChange={(e) => setExtras((o) => ({ ...o, [k]: e.target.checked }))} />{t}</label>
                ))}
              </div>
              <small>{extras.playlist ? 'Будет скачан весь плейлист из ссылки.' : 'По умолчанию скачивается только видео, даже если ссылка содержит список.'}</small>
            </details>

            {error && <div className="error">{error}</div>}
          </main>

          <aside>
            <section className="panel">
              <h3>Сохранение</h3>
              <label className="label">Папка загрузки</label>
              <div className="folderrow">
                <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Выбери папку…" />
                <button className="soft" onClick={chooseFolder}><Folder size={16} /> Обзор</button>
              </div>
              <div className="hint">Путь запоминается. Файлы сохраняются локально на компьютере.</div>
              <button className="blue download" onClick={download}><Download size={18} /> Скачать</button>
              <div className="footnote">yt-dlp и FFmpeg устанавливаются автоматически при первом запуске.</div>
            </section>
            <section className="panel mini">
              <h3>Быстрые пресеты</h3>
              <button onClick={() => { setMode('audio'); setQuality('mp3'); }}><AudioLines size={16} /> MP3</button>
              <button onClick={() => { setMode('video'); setQuality('1080p'); }}><Video size={16} /> Видео 1080p</button>
              <button onClick={() => { setMode('video'); setQuality('best'); }}><Gauge size={16} /> Лучшее качество</button>
            </section>
          </aside>
        </div>
      )}

      {page === 'queue' && (
        <section className="panel pagepanel">
          <div className="paneltitle">
            <div><h2>Очередь загрузок</h2><p>Активные и завершённые задачи.</p></div>
            <button className="soft" onClick={() => setPage('download')}>＋ Новая загрузка</button>
          </div>
          {jobs.length === 0 ? <div className="empty">Очередь пока пуста.</div> : jobs.map((j) => (
            <div className="job" key={j.id}>
              <div className="jobtop">
                <div><b>{j.name}</b><small>{j.url}</small></div>
                <div className="jobactions">
                  <span>{j.status}</span>
                  {j.status === 'Загружается' && <button className="soft danger" onClick={() => cancel(j.id)}><X size={14} /> Отменить</button>}
                </div>
              </div>
              <div className="console">{j.logs.slice(-5).join('\n') || 'Ожидание вывода yt-dlp…'}</div>
            </div>
          ))}
        </section>
      )}

      {page === 'settings' && (
        <section className="panel pagepanel">
          <div className="paneltitle">
            <div><h2>Настройки</h2><p>Обновления, системные компоненты и параметры приложения.</p></div>
            <button className="soft" onClick={() => setPage('download')}>← Назад</button>
          </div>

          <div className="setting">
            <div>
              <b>Обновления ClipperClitor</b>
              <small>Текущая версия: {appVersion || '…'}</small>
              {updateStatus && <small>{updateStatus}</small>}
            </div>
            <button className="soft" onClick={() => checkUpdates()} disabled={updateChecking || updateInstalling}>
              {updateChecking ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Проверить обновления
            </button>
          </div>

          {updateInfo && (
            <div className="updatebox">
              <div>
                <b>Доступна версия {updateInfo.version}</b>
                {updateInfo.date && <small> · {new Date(updateInfo.date).toLocaleDateString('ru-RU')}</small>}
              </div>
              {updateInfo.body && <p>{updateInfo.body}</p>}
              {updateProgress && <div className="progress"><i style={{ width: `${updatePercent}%` }} /></div>}
              {updateProgress && updateProgress.total > 0 && (
                <small>Скачано {Math.round(updateProgress.downloaded / 1048576)} МБ из {Math.round(updateProgress.total / 1048576)} МБ ({updatePercent}%)</small>
              )}
              <button className="blue" onClick={installUpdate} disabled={updateInstalling}>
                {updateInstalling ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />} Скачать и установить
              </button>
            </div>
          )}

          <div className="setting">
            <div>
              <b>yt-dlp</b>
              <small>Версия: {ytVersion || '…'}</small>
              {ytStatus && <small>{ytStatus}</small>}
            </div>
            <button className="soft" onClick={updateYtdlp} disabled={updatingYt}>
              {updatingYt ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Обновить
            </button>
          </div>

          <div className="setting">
            <div>
              <b>FFmpeg</b>
              <small>Версия: {ffVersion || '…'}</small>
              {ffStatus && <small>{ffStatus}</small>}
            </div>
            <button className="soft" onClick={updateFfmpeg} disabled={updatingFf}>
              {updatingFf ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Переустановить (~40 МБ)
            </button>
          </div>

          <div className="setting">
            <div><b>Системные компоненты</b><small>{tools}</small></div>
            <button className="soft" onClick={() => {
              setTools('Проверка…');
              setComponentProgress({});
              invoke<string>('ensure_tools')
                .then((msg) => { setTools(msg); setComponentProgress({}); })
                .catch((e) => { setTools('Ошибка компонентов: ' + e); setComponentProgress({}); });
            }}>Проверить / установить</button>
          </div>
          <div className="setting">
            <div><b>Рабочая папка</b><small>Выбирается на главном экране перед загрузкой.</small></div>
          </div>
          <div className="setting">
            <div><b>Диагностика</b><small>В случае ошибки сохрани текст из очереди загрузок.</small></div>
          </div>
          <p className="disclaimer">ClipperClitor использует yt-dlp и FFmpeg как отдельные компоненты. Скачивай только тот контент, на который у тебя есть права или разрешение.</p>
        </section>
      )}

      <footer>ClipperClitor {appVersion || '0.2.7'} · Неофициальный графический интерфейс для yt-dlp</footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
