import {
  AddCircleIcon,
  AltArrowDownIcon,
  CheckCircleIcon,
  ClockCircleIcon,
  CloseCircleIcon,
  DangerCircleIcon,
  FileVideoCameraIcon,
  FolderOpenIcon,
  GalleryWideIcon,
  ListCheckIcon,
  LoaderIcon,
  MusicNoteIcon,
  RestartIcon,
  SpeedometerLowIcon,
  StopCircleIcon,
  TrashBinMinimalisticIcon,
} from '@solar-icons/react/linear';
import type { Job, JobStatus } from '../types';
import { localizePhrases } from '../lib/phrases';
import { formatPercent } from '../lib/progress';
import { Badge, type BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { InlineError } from '../ui/InlineError';
import { ProgressBar, type ProgressTone } from '../ui/ProgressBar';
import { cx } from '../ui/cx';

type Tr = (ru: string, uk: string) => string;

type QueuePageProps = {
  tr: Tr;
  ua: boolean;
  jobs: Job[];
  actionError: string;
  onCancel: (id: string) => void;
  onRetry: (job: Job) => void;
  onOpenFolder: (job: Job) => void;
  onOpenFile: (job: Job) => void;
  onToggleLogs: (id: string) => void;
  onNewDownload: () => void;
  onClear: () => void;
};

const isActiveStatus = (status: JobStatus) => status === 'downloading' || status === 'cancelling';

function qualityLabel(quality: string, t: Tr): string {
  if (quality === 'best') return t('Лучшее', 'Найкраще');
  return quality.toUpperCase();
}

function StatusBadge({ status, tr }: { status: JobStatus; tr: Tr }) {
  const config: Record<JobStatus, { tone: BadgeTone; label: string; spin?: boolean }> = {
    downloading: { tone: 'accent', label: tr('Загружается', 'Завантажується'), spin: true },
    cancelling: { tone: 'warning', label: tr('Отменяется…', 'Скасовується…'), spin: true },
    done: { tone: 'success', label: tr('Готово', 'Готово') },
    cancelled: { tone: 'muted', label: tr('Отменено', 'Скасовано') },
    error: { tone: 'danger', label: tr('Завершено с ошибкой', 'Завершено з помилкою') },
  };
  const item = config[status];
  const icon =
    status === 'done' ? (
      <CheckCircleIcon />
    ) : status === 'error' ? (
      <DangerCircleIcon />
    ) : status === 'cancelled' ? (
      <CloseCircleIcon />
    ) : (
      <LoaderIcon className={item.spin ? 'spin' : undefined} />
    );
  return (
    <Badge tone={item.tone} icon={icon}>
      {item.label}
    </Badge>
  );
}

function JobCard({
  job,
  tr,
  onCancel,
  onRetry,
  onOpenFolder,
  onOpenFile,
  onToggleLogs,
}: {
  job: Job;
  tr: Tr;
  onCancel: (id: string) => void;
  onRetry: (job: Job) => void;
  onOpenFolder: (job: Job) => void;
  onOpenFile: (job: Job) => void;
  onToggleLogs: (id: string) => void;
}) {
  const active = isActiveStatus(job.status);
  const logsId = `job-log-${job.id}`;
  const percent = job.progress.percent;

  const progressTone: ProgressTone =
    job.status === 'done'
      ? 'success'
      : job.status === 'error'
        ? 'danger'
        : job.status === 'cancelled'
          ? 'muted'
          : job.status === 'cancelling'
            ? 'warning'
            : 'accent';

  const barValue = job.status === 'done' ? 100 : percent;

  const formatLine =
    job.mode === 'video'
      ? `${tr('Видео', 'Відео')} · ${qualityLabel(job.request.quality, tr)} · ${job.request.container.toUpperCase()}`
      : `${tr('Аудио', 'Аудіо')} · ${job.request.quality.toUpperCase()}`;
  const hasClip = Boolean(job.request.start && job.request.end);

  const showMetrics =
    active || percent != null || job.status === 'error' || job.status === 'done';

  return (
    <article className="job-card" data-job-id={job.id} data-status={job.status}>
      <div className="job-card__main">
        <div className="job-card__thumb" aria-hidden="true">
          <span className="job-card__thumb-fallback">
            {job.mode === 'video' ? <GalleryWideIcon /> : <MusicNoteIcon />}
          </span>
          {job.thumbnail && (
            <img
              src={job.thumbnail}
              alt=""
              loading="lazy"
              onError={(event) => {
                event.currentTarget.style.visibility = 'hidden';
              }}
            />
          )}
        </div>

        <div className="job-card__body">
          <div className="job-card__title-row">
            <h3 className="job-card__title" title={job.name}>
              {job.name || job.url}
            </h3>
            <StatusBadge status={job.status} tr={tr} />
          </div>
          <p className="job-card__url" title={job.url}>
            {job.url}
          </p>
          <p className="job-card__meta">
            <span>{formatLine}</span>
            {hasClip && (
              <>
                <span className="job-card__separator" aria-hidden="true">
                  ·
                </span>
                <span>{tr('фрагмент', 'фрагмент')}</span>
              </>
            )}
            {job.request.playlist && (
              <>
                <span className="job-card__separator" aria-hidden="true">
                  ·
                </span>
                <span>{tr('плейлист', 'плейлист')}</span>
              </>
            )}
          </p>

          <div className="job-card__actions">
            {job.status === 'downloading' && (
              <Button variant="danger" size="md" onClick={() => onCancel(job.id)}>
                <CloseCircleIcon />
                <span>{tr('Отменить', 'Скасувати')}</span>
              </Button>
            )}
            {job.status === 'cancelling' && (
              <Button variant="danger" size="md" disabled>
                <LoaderIcon className="spin" />
                <span>{tr('Отменяется…', 'Скасовується…')}</span>
              </Button>
            )}
            {job.status === 'done' && job.filePath && (
              <Button variant="secondary" size="md" onClick={() => onOpenFile(job)}>
                <FileVideoCameraIcon />
                <span>{tr('Открыть файл', 'Відкрити файл')}</span>
              </Button>
            )}
            {job.status === 'error' && (
              <Button variant="primary" size="md" onClick={() => onRetry(job)}>
                <RestartIcon />
                <span>{tr('Повторить', 'Повторити')}</span>
              </Button>
            )}
            {job.status === 'cancelled' && (
              <Button variant="secondary" size="md" onClick={() => onRetry(job)}>
                <RestartIcon />
                <span>{tr('Повторить', 'Повторити')}</span>
              </Button>
            )}
            {job.status !== 'cancelled' && (
              <Button variant="secondary" size="md" onClick={() => onOpenFolder(job)}>
                <FolderOpenIcon />
                <span>{tr('Открыть папку', 'Відкрити папку')}</span>
              </Button>
            )}
            {job.status === 'cancelled' && (
              <Button variant="ghost" size="md" onClick={() => onOpenFolder(job)}>
                <FolderOpenIcon />
                <span>{tr('Открыть папку', 'Відкрити папку')}</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {showMetrics && (
        <div className="job-card__progress">
          <ProgressBar
            value={barValue}
            tone={progressTone}
            label={`${tr('Прогресс загрузки', 'Прогрес завантаження')}: ${job.name || job.url}`}
            valueText={
              barValue == null
                ? undefined
                : job.status === 'done'
                  ? '100%'
                  : percent != null
                    ? formatPercent(percent)
                    : `${Math.round(barValue)}%`
            }
          />
          <div className="job-card__metrics">
            {active && percent == null && (
              <span className="metric metric--waiting">{tr('Ожидание вывода yt-dlp…', 'Очікування виводу yt-dlp…')}</span>
            )}
            {(percent != null || job.status === 'done') && (
              <span className="metric metric--percent">
                {job.status === 'done' ? '100%' : formatPercent(percent ?? 0)}
              </span>
            )}
            {percent != null && job.progress.total && active && (
              <span className="metric">
                {tr('из', 'з')} {job.progress.total}
              </span>
            )}
            {active && (
              <>
                <span className="metric">
                  <SpeedometerLowIcon />
                  <span>
                    {tr('Скорость', 'Швидкість')}: {job.progress.speed ?? '—'}
                  </span>
                </span>
                <span className="metric">
                  <ClockCircleIcon />
                  <span>
                    ETA: {job.progress.eta ?? '—'}
                  </span>
                </span>
              </>
            )}
            {!active && job.status === 'error' && percent == null && (
              <span className="metric metric--waiting">
                <StopCircleIcon />
                <span>{tr('Загрузка прервалась', 'Завантаження перервалося')}</span>
              </span>
            )}
          </div>
        </div>
      )}

      <div className="job-card__details-wrap">
        <Button
          variant="ghost"
          size="sm"
          className={cx('job-card__details-btn', job.logsOpen && 'is-open')}
          aria-expanded={Boolean(job.logsOpen)}
          aria-controls={logsId}
          onClick={() => onToggleLogs(job.id)}
        >
          <span>{job.logsOpen ? tr('Скрыть подробности', 'Сховати подробиці') : tr('Подробности', 'Подробиці')}</span>
          <AltArrowDownIcon />
        </Button>
        {job.logsOpen && (
          <pre id={logsId} className="job-card__log" tabIndex={0}>
            {job.logs.length > 0
              ? job.logs.join('\n')
              : tr('Ожидание вывода yt-dlp…', 'Очікування виводу yt-dlp…')}
          </pre>
        )}
      </div>
    </article>
  );
}

export function QueuePage({
  tr,
  ua,
  jobs,
  actionError,
  onCancel,
  onRetry,
  onOpenFolder,
  onOpenFile,
  onToggleLogs,
  onNewDownload,
  onClear,
}: QueuePageProps) {
  const activeJobs = jobs.filter((job) => isActiveStatus(job.status));
  const finishedJobs = jobs.filter((job) => !isActiveStatus(job.status));

  const renderJob = (job: Job) => (
    <JobCard
      key={job.id}
      job={job}
      tr={tr}
      onCancel={onCancel}
      onRetry={onRetry}
      onOpenFolder={onOpenFolder}
      onOpenFile={onOpenFile}
      onToggleLogs={onToggleLogs}
    />
  );

  return (
    <main className="page page--queue" aria-label={tr('Очередь загрузок', 'Черга завантажень')}>
      <div className="queue-head">
        <div className="queue-head__title">
          <h1 className="page-title">{tr('Очередь загрузок', 'Черга завантажень')}</h1>
          <p className="page-sub">{tr('Активные и завершённые загрузки.', 'Активні та завершені завантаження.')}</p>
        </div>
        {jobs.length > 0 && (
          <div className="queue-head__actions">
            <Button variant="secondary" size="md" onClick={onNewDownload}>
              <AddCircleIcon />
              <span>{tr('Новая загрузка', 'Нове завантаження')}</span>
            </Button>
            <Button
              variant="danger"
              size="md"
              onClick={onClear}
              disabled={finishedJobs.length === 0}
              title={
                finishedJobs.length === 0
                  ? tr('Нет завершённых задач', 'Немає завершених завдань')
                  : tr('Убрать завершённые задачи из очереди', 'Прибрати завершені завдання з черги')
              }
            >
              <TrashBinMinimalisticIcon />
              <span>{tr('Очистить', 'Очистити')}</span>
            </Button>
          </div>
        )}
      </div>

      {actionError && (
        <div className="queue-error">
          <InlineError>{localizePhrases(actionError, ua)}</InlineError>
        </div>
      )}

      {jobs.length === 0 ? (
        <EmptyState
          icon={<ListCheckIcon />}
          title={tr('Очередь пока пуста.', 'Черга поки порожня.')}
          description={tr(
            'Вставь ссылку на вкладке «Загрузка» - загрузки появятся здесь.',
            'Встав посилання на вкладці «Завантаження» - завантаження з’являться тут.',
          )}
          action={
            <Button variant="primary" size="md" onClick={onNewDownload}>
              <AddCircleIcon />
              <span>{tr('Новая загрузка', 'Нове завантаження')}</span>
            </Button>
          }
        />
      ) : (
        <>
          {activeJobs.length > 0 && (
            <section className="job-group" aria-label={tr('Активные', 'Активні')}>
              <h2 className="job-group__title">
                <span>{tr('Активные', 'Активні')}</span>
                <span className="job-group__count">{activeJobs.length}</span>
              </h2>
              <div className="job-list">{activeJobs.map(renderJob)}</div>
            </section>
          )}
          {finishedJobs.length > 0 && (
            <section className="job-group" aria-label={tr('Завершённые', 'Завершені')}>
              <h2 className="job-group__title">
                <span>{tr('Завершённые', 'Завершені')}</span>
                <span className="job-group__count">{finishedJobs.length}</span>
              </h2>
              <div className="job-list">{finishedJobs.map(renderJob)}</div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
