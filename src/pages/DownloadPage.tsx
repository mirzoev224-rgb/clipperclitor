import type { KeyboardEvent, RefObject } from 'react';
import {
  AltArrowDownIcon,
  CheckCircleIcon,
  ClipboardPasteIcon,
  ClockCircleIcon,
  CloseIcon,
  DangerCircleIcon,
  DangerTriangleIcon,
  DownloadIcon,
  FolderIcon,
  GalleryWideIcon,
  LayersMinimalisticIcon,
  LinkIcon,
  LoaderIcon,
  MusicNoteIcon,
  PlayCircleIcon,
  RefreshIcon,
  ScissorsIcon,
  SparklesIcon,
  UserCircleIcon,
  VideocameraIcon,
} from '@solar-icons/react/linear';
import type {
  AnalysisState,
  DownloadMode,
  Extras,
  Info,
  VideoContainer,
} from '../types';
import { fmt, fmtEstimate, middleTruncate } from '../lib/format';
import { localizePhrases } from '../lib/phrases';
import { Badge } from '../ui/Badge';
import { Button, IconButton } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Chip } from '../ui/Chip';
import { FieldError, InlineError } from '../ui/InlineError';
import { RangeSlider } from '../ui/RangeSlider';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Skeleton } from '../ui/Skeleton';
import { Switch, SwitchRow } from '../ui/Switch';
import { cx } from '../ui/cx';

type Tr = (ru: string, uk: string) => string;

type DownloadPageProps = {
  tr: Tr;
  ua: boolean;
  url: string;
  urlError: string;
  urlInputRef: RefObject<HTMLInputElement>;
  onUrlChange: (value: string) => void;
  onUrlKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onPaste: () => void;
  onClear: () => void;
  autoAnalyze: boolean;
  analysisState: AnalysisState;
  info: Info | null;
  analysisError: string;
  onAnalyze: () => void;
  mode: DownloadMode;
  onModeChange: (mode: DownloadMode) => void;
  quality: string;
  onQualityChange: (quality: string) => void;
  container: VideoContainer;
  onContainerChange: (container: VideoContainer) => void;
  clipOn: boolean;
  onClipToggle: (checked: boolean) => void;
  clipAvailable: boolean;
  clipMax: number;
  clipStart: number;
  clipEnd: number;
  onSliderChange: (start: number, end: number) => void;
  startInput: string;
  endInput: string;
  onStartInput: (value: string) => void;
  onEndInput: (value: string) => void;
  onStartBlur: () => void;
  onEndBlur: () => void;
  clipError: string | null;
  clipStartInvalid: boolean;
  clipEndInvalid: boolean;
  clipLength: number | null;
  exact: boolean;
  onExactChange: (checked: boolean) => void;
  extras: Extras;
  onExtraChange: (key: keyof Extras, value: boolean) => void;
  extrasOpen: boolean;
  onExtrasToggle: () => void;
  extrasToggleRef: RefObject<HTMLButtonElement>;
  folder: string;
  folderMissing: boolean;
  onChooseFolder: () => void;
  blockReason: string;
  canDownload: boolean;
  ctaMeta: string;
  submitting: boolean;
  submitError: string;
  onDownload: () => void;
};

const EXTRAS: [keyof Extras, string, string][] = [
  ['subs', 'Субтитры', 'Скачать субтитры, если они есть.'],
  ['thumb', 'Встроить обложку', 'Вшить превью в файл.'],
  ['metadata', 'Метаданные', 'Название, автор и дата в тегах.'],
  ['sponsor', 'SponsorBlock', 'Вырезать спонсорские вставки.'],
  ['playlist', 'Скачать весь плейлист', 'Будет скачан весь плейлист из ссылки.'],
];

const EXTRAS_UK: Record<string, string> = {
  'Субтитры': 'Субтитри',
  'Скачать субтитры, если они есть.': 'Завантажити субтитри, якщо вони є.',
  'Встроить обложку': 'Вбудувати обкладинку',
  'Вшить превью в файл.': 'Вшити прев’ю у файл.',
  'Метаданные': 'Метадані',
  'Название, автор и дата в тегах.': 'Назва, автор і дата в тегах.',
  'SponsorBlock': 'SponsorBlock',
  'Вырезать спонсорские вставки.': 'Вирізати спонсорські вставки.',
  'Скачать весь плейлист': 'Завантажити весь плейлист',
  'Будет скачан весь плейлист из ссылки.': 'Буде завантажено весь плейлист із посилання.',
};

export function DownloadPage(props: DownloadPageProps) {
  const { tr, ua, info, analysisState } = props;
  const t = (ru: string, uk?: string) => (uk != null ? tr(ru, uk) : ua ? (EXTRAS_UK[ru] ?? ru) : ru);

  const analyzing = analysisState === 'pending' || analysisState === 'loading';
  const qOptions: [string, string][] =
    props.mode === 'video'
      ? [
          ['best', tr('Лучшее', 'Найкраще')],
          ['2160p', '2160p'],
          ['1440p', '1440p'],
          ['1080p', '1080p'],
          ['720p', '720p'],
          ['480p', '480p'],
          ['360p', '360p'],
        ]
      : [
          ['mp3', 'MP3'],
          ['m4a', 'M4A'],
          ['wav', 'WAV'],
          ['flac', 'FLAC'],
        ];

  const activeExtras = [
    props.extras.subs,
    props.extras.thumb,
    props.extras.metadata,
    props.extras.sponsor,
    props.extras.playlist,
  ].filter(Boolean).length;

  const previewState: 'loading' | 'error' | 'success' | 'empty' =
    analyzing ? 'loading' : analysisState === 'error' ? 'error' : info ? 'success' : 'empty';

  const clipLengthText = props.clipOn && props.clipLength != null ? fmt(props.clipLength) : '—';
  const clipRatio =
    props.clipOn && props.clipLength != null && info?.duration != null && info.duration > 0
      ? props.clipLength / info.duration
      : null;
  const estimateFor = (base?: number | null): string => {
    if (!base || base <= 0) return '';
    const bytes = clipRatio != null ? Math.max(1, Math.round(base * clipRatio)) : base;
    return fmtEstimate(bytes);
  };
  const qualityEstimate = (value: string): string =>
    props.mode === 'video'
      ? estimateFor(info?.sizes?.[props.container]?.[value])
      : estimateFor(info?.audio_sizes?.[value]);

  return (
    <main className="page page--download" aria-label={tr('Загрузка', 'Завантаження')}>
      <div className="page-head">
        <div className="page-head__group">
          <h1 className="page-title">{tr('Новая загрузка', 'Нове завантаження')}</h1>
          <p className="lede">
            <ScissorsIcon />
            <span>
              {tr(
                'Вставь ссылку - остальное выбери кнопками. И соси писюн',
                'Встав посилання - решту вибери кнопками. І соси пісюн',
              )}
            </span>
          </p>
        </div>
      </div>

      <div className="url-field">
        <label className="field-label" htmlFor="url-input">
          {tr('Ссылка на видео или плейлист', 'Посилання на відео або плейлист')}
        </label>
        <div className="url-row">
          <div className={cx('url-input', Boolean(props.urlError) && 'has-error')}>
            <LinkIcon className="url-input__icon" />
            <input
              id="url-input"
              ref={props.urlInputRef}
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={props.url}
              onChange={(event) => props.onUrlChange(event.target.value)}
              onKeyDown={props.onUrlKeyDown}
              placeholder="https://…"
              aria-label={tr('Ссылка на видео или плейлист', 'Посилання на відео або плейлист')}
              aria-invalid={Boolean(props.urlError)}
              aria-describedby={props.urlError ? 'url-error' : undefined}
            />
            {analyzing && (
              <span className="url-input__spinner" role="status" aria-label={tr('Анализ ссылки', 'Аналіз посилання')}>
                <LoaderIcon className="spin" />
              </span>
            )}
            {props.url.length > 0 && (
              <IconButton
                label={tr('Очистить ссылку', 'Очистити посилання')}
                title={tr('Очистить ссылку', 'Очистити посилання')}
                variant="ghost"
                size="md"
                className="url-input__clear"
                onClick={props.onClear}
              >
                <CloseIcon />
              </IconButton>
            )}
            <Button
              variant="secondary"
              size="md"
              className="url-input__paste"
              onClick={props.onPaste}
              aria-label={tr('Вставить из буфера обмена', 'Вставити з буфера обміну')}
            >
              <ClipboardPasteIcon />
              <span>{tr('Вставить', 'Вставити')}</span>
            </Button>
          </div>
          {!props.autoAnalyze && (
            <Button
              variant="primary"
              size="lg"
              className="url-analyze"
              onClick={props.onAnalyze}
              disabled={analyzing}
            >
              {analyzing ? <LoaderIcon className="spin" /> : <SparklesIcon />}
              <span>{tr('Анализ', 'Аналіз')}</span>
            </Button>
          )}
        </div>
        {props.urlError && (
          <div className="url-feedback">
            <FieldError id="url-error">{localizePhrases(props.urlError, ua)}</FieldError>
          </div>
        )}
      </div>

      <section
        className={cx('preview-card', `preview-card--${previewState}`)}
        aria-label={tr('Предпросмотр видео', 'Попередній перегляд відео')}
        aria-busy={analyzing}
      >
        {previewState === 'loading' && (
          <>
            <Skeleton className="preview-card__skeleton-media" />
            <div className="preview-card__skeleton-body">
              <Skeleton width="78%" height={18} />
              <Skeleton width="52%" height={18} />
              <Skeleton width="36%" height={16} />
              <Skeleton width="46%" height={14} />
            </div>
            <span className="sr-only" role="status">
              {tr('Анализируем ссылку…', 'Аналізуємо посилання…')}
            </span>
          </>
        )}

        {previewState === 'empty' && (
          <div className="preview-card__empty">
            <span className="preview-card__empty-icon" aria-hidden="true">
              <PlayCircleIcon />
            </span>
            <div>
              <p className="preview-card__empty-title">{tr('Предпросмотр видео', 'Попередній перегляд відео')}</p>
              <p className="preview-card__empty-desc">
                {tr(
                  'Вставь ссылку — анализ запустится сам. Здесь появятся название, обложка и длительность.',
                  'Встав посилання — аналіз запуститься сам. Тут з’являться назва, обкладинка й тривалість.',
                )}
              </p>
            </div>
          </div>
        )}

        {previewState === 'error' && (
          <div className="preview-card__error">
            <span className="preview-card__error-icon" aria-hidden="true">
              <DangerTriangleIcon />
            </span>
            <div className="preview-card__error-body" role="status" aria-live="polite">
              <p className="preview-card__error-title">
                {tr('Не получилось получить информацию о видео', 'Не вдалося отримати інформацію про відео')}
              </p>
              <p className="preview-card__error-desc">
                {tr(
                  'Проверь ссылку и интернет — потом попробуй ещё раз. Скачать можно и без анализа.',
                  'Перевір посилання й інтернет — потім спробуй ще раз. Завантажити можна й без аналізу.',
                )}
              </p>
            </div>
            <Button variant="secondary" size="md" onClick={props.onAnalyze}>
              <RefreshIcon />
              <span>{tr('Повторить', 'Повторити')}</span>
            </Button>
          </div>
        )}

        {previewState === 'success' && info && (
          <>
            <div className="preview-card__media">
              <span className="preview-card__media-fallback" aria-hidden="true">
                <GalleryWideIcon />
              </span>
              {info.thumbnail && (
                <img
                  src={info.thumbnail}
                  alt=""
                  loading="lazy"
                  onError={(event) => {
                    event.currentTarget.style.visibility = 'hidden';
                  }}
                />
              )}
              <span className="preview-duration" title={tr('Длительность', 'Тривалість')}>
                <ClockCircleIcon />
                <span>{fmt(info.duration)}</span>
              </span>
            </div>
            <div className="preview-card__body">
              <h2 className="preview-card__title" title={info.title}>
                {info.title}
              </h2>
              <p className="preview-card__channel">
                <UserCircleIcon />
                <span>{info.channel?.trim() || tr('Канал не указан', 'Канал не вказано')}</span>
              </p>
            </div>
          </>
        )}
      </section>

      {previewState === 'error' && props.analysisError && (
        <details className="raw-details">
          <summary>{tr('Подробности ошибки', 'Подробиці помилки')}</summary>
          <pre>{localizePhrases(props.analysisError, ua)}</pre>
        </details>
      )}

      <section className="format-section" aria-label={tr('Параметры загрузки', 'Параметри завантаження')}>
        <div className="type-row">
          <span className="section-label" id="type-label">
            {tr('Тип', 'Тип')}
          </span>
          <SegmentedControl
            className="type-segmented"
            value={props.mode}
            onChange={props.onModeChange}
            ariaLabel={tr('Тип загрузки', 'Тип завантаження')}
            options={[
              {
                value: 'video',
                label: (
                  <>
                    <VideocameraIcon />
                    <span>{tr('Видео', 'Відео')}</span>
                  </>
                ),
              },
              {
                value: 'audio',
                label: (
                  <>
                    <MusicNoteIcon />
                    <span>{tr('Аудио', 'Аудіо')}</span>
                  </>
                ),
              },
            ]}
          />
        </div>

        <div className="quality-block">
          <div className="quality-head">
            <span className="section-label" id="quality-label">
              {props.mode === 'video' ? tr('Качество видео', 'Якість відео') : tr('Формат аудио', 'Формат аудіо')}
            </span>
          </div>
          <div className="chips" role="group" aria-labelledby="quality-label">
            {qOptions.map(([value, label]) => {
              const estimate = qualityEstimate(value);
              return (
                <Chip
                  key={value}
                  selected={props.quality === value}
                  onClick={() => props.onQualityChange(value)}
                >
                  <span className="chip__label">{label}</span>
                  {estimate && <span className="chip__meta">· ≈ {estimate}</span>}
                </Chip>
              );
            })}
          </div>
        </div>

        {props.mode === 'video' && (
          <div className="quality-block">
            <div className="quality-head">
              <span className="section-label" id="format-label">
                {tr('Формат видео', 'Формат відео')}
              </span>
            </div>
            <div className="chips" role="group" aria-labelledby="format-label">
              {(['mp4', 'webm'] as VideoContainer[]).map((value) => (
                <Chip
                  key={value}
                  selected={props.container === value}
                  onClick={() => props.onContainerChange(value)}
                >
                  <span className="chip__label">{value === 'mp4' ? 'MP4' : 'WebM'}</span>
                </Chip>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className={cx('clip-card', props.clipOn && 'is-open')} aria-label={tr('Фрагмент', 'Фрагмент')}>
        <div className="clip-card__head">
          <div className="clip-card__heading">
            <span className="clip-card__icon" aria-hidden="true">
              <ScissorsIcon />
            </span>
            <div>
              <h2 className="clip-card__title">{tr('Фрагмент', 'Фрагмент')}</h2>
              <p className="clip-card__desc">{tr('Скачать только фрагмент', 'Завантажити лише фрагмент')}</p>
            </div>
          </div>
          <div className="clip-card__controls">
            {!props.clipAvailable && (
              <span className="clip-card__lock">{tr('После анализа', 'Після аналізу')}</span>
            )}
            <Switch
              checked={props.clipOn}
              onChange={props.onClipToggle}
              disabled={!props.clipAvailable}
              ariaLabel={tr('Скачать только фрагмент', 'Завантажити лише фрагмент')}
              title={
                props.clipAvailable
                  ? tr('Скачать только фрагмент', 'Завантажити лише фрагмент')
                  : tr('Сначала вставь ссылку — длительность появится после анализа', 'Спочатку встав посилання — тривалість з’явиться після аналізу')
              }
            />
          </div>
        </div>

        {props.clipOn && (
          <div className="clip-card__body">
            <RangeSlider
              min={0}
              max={props.clipMax}
              valueStart={props.clipStart}
              valueEnd={props.clipEnd}
              onChange={props.onSliderChange}
              disabled={!props.clipAvailable}
              startLabel={tr('Начало фрагмента', 'Початок фрагмента')}
              endLabel={tr('Конец фрагмента', 'Кінець фрагмента')}
              formatValue={fmt}
            />
            <div className="clip-card__fields">
              <div className="time-field">
                <label htmlFor="clip-start">{tr('Начало (ЧЧ:ММ:СС)', 'Початок (ГГ:ХХ:СС)')}</label>
                <input
                  id="clip-start"
                  type="text"
                  inputMode="numeric"
                  value={props.startInput}
                  onChange={(event) => props.onStartInput(event.target.value)}
                  onBlur={props.onStartBlur}
                  placeholder="00:00:00"
                  aria-invalid={props.clipStartInvalid}
                  aria-describedby={props.clipError ? 'clip-error' : undefined}
                />
              </div>
              <div className="time-field">
                <label htmlFor="clip-end">{tr('Конец (ЧЧ:ММ:СС)', 'Кінець (ГГ:ХХ:СС)')}</label>
                <input
                  id="clip-end"
                  type="text"
                  inputMode="numeric"
                  value={props.endInput}
                  onChange={(event) => props.onEndInput(event.target.value)}
                  onBlur={props.onEndBlur}
                  placeholder={fmt(props.clipMax)}
                  aria-invalid={props.clipEndInvalid}
                  aria-describedby={props.clipError ? 'clip-error' : undefined}
                />
              </div>
            </div>
            {props.clipError && (
              <div className="clip-card__errors">
                <FieldError id="clip-error">{props.clipError}</FieldError>
              </div>
            )}
            <div className="clip-card__footer">
              <span className="clip-length">
                {tr('Длина фрагмента', 'Довжина фрагмента')}: <strong>{clipLengthText}</strong>
              </span>
              <Checkbox
                className="clip-exact"
                checked={props.exact}
                onChange={props.onExactChange}
                label={
                  <>
                    <strong>{tr('Точная обрезка (медленнее)', 'Точне обрізання (повільніше)')}</strong>
                    {' — '}
                    {tr('режет по кадрам, зато точно', 'ріже по кадрах, зате точно')}
                  </>
                }
              />
            </div>
          </div>
        )}
      </section>

      <section className={cx('extras', props.extrasOpen && 'is-open')} aria-label={tr('Дополнительно', 'Додатково')}>
        <button
          ref={props.extrasToggleRef}
          type="button"
          className="extras__toggle"
          aria-expanded={props.extrasOpen}
          aria-controls="extras-panel"
          onClick={props.onExtrasToggle}
        >
          <span className="extras__toggle-left">
            <span className="extras__icon" aria-hidden="true">
              <LayersMinimalisticIcon />
            </span>
            <span className="extras__titles">
              <span className="extras__title">{tr('Дополнительно', 'Додатково')}</span>
              <span className="extras__summary">
                {tr(
                  'Субтитры, обложка, метаданные, SponsorBlock, плейлист',
                  'Субтитри, обкладинка, метадані, SponsorBlock, плейлист',
                )}
              </span>
            </span>
          </span>
          <span className="extras__toggle-right">
            {activeExtras > 0 && (
              <Badge tone="accent" icon={<CheckCircleIcon />}>
                {activeExtras}
              </Badge>
            )}
            <AltArrowDownIcon className="extras__chevron" />
          </span>
        </button>

        {props.extrasOpen && (
          <div id="extras-panel" className="extras__panel">
            <div className="switch-list">
              {EXTRAS.map(([key, ruTitle, ruDesc]) => (
                <SwitchRow
                  key={key}
                  checked={props.extras[key]}
                  onChange={(checked) => props.onExtraChange(key, checked)}
                  title={t(ruTitle)}
                  description={t(ruDesc)}
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {props.submitError && (
        <div className="download-error">
          <InlineError>{localizePhrases(props.submitError, ua)}</InlineError>
        </div>
      )}

      <div className="action-bar" role="group" aria-label={tr('Скачать', 'Завантажити')}>
        <div className={cx('folder-field', props.folderMissing && 'has-error')}>
          <FolderIcon className="folder-field__icon" />
          <div className="folder-field__body">
            <div className="folder-field__label">
              {props.folderMissing ? (
                <span className="folder-field__error" id="folder-error">
                  <DangerCircleIcon />
                  <span>{tr('Выбери папку сохранения', 'Вибери папку збереження')}</span>
                </span>
              ) : (
                <span>{tr('Папка сохранения', 'Папка збереження')}</span>
              )}
            </div>
            <div className="folder-field__path" title={props.folder || undefined}>
              {props.folder ? middleTruncate(props.folder, 40) : tr('Папка не выбрана', 'Папку не вибрано')}
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="folder-field__change"
            onClick={props.onChooseFolder}
            aria-describedby={props.folderMissing ? 'folder-error' : undefined}
          >
            <span>{tr('Изменить', 'Змінити')}</span>
          </Button>
        </div>

        <div className="action-bar__cta">
          {props.blockReason && (
            <span id="download-reason" className="cta-reason" role="status" aria-live="polite">
              {props.blockReason}
            </span>
          )}
          <Button
            variant="primary"
            size="md"
            className="cta"
            onClick={props.onDownload}
            disabled={!props.canDownload}
            aria-describedby={props.blockReason ? 'download-reason' : undefined}
          >
            {props.submitting ? <LoaderIcon className="spin" /> : <DownloadIcon />}
            <span className="cta__label">{tr('Скачать', 'Завантажити')}</span>
            {props.ctaMeta && <span className="cta__meta">{props.ctaMeta}</span>}
          </Button>
        </div>
      </div>
    </main>
  );
}
