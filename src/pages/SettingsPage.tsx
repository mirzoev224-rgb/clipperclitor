import {
  AltArrowLeftIcon,
  DownloadIcon,
  LoaderIcon,
  RefreshIcon,
  TrashBinMinimalisticIcon,
} from '@solar-icons/react/linear';
import smileImage from '../assets/smile.png';
import type { ComponentProgress, UpdateInfo } from '../types';
import { displayVersion, fmtSize } from '../lib/format';
import { localizePhrases } from '../lib/phrases';
import { Button } from '../ui/Button';
import { ProgressBar } from '../ui/ProgressBar';
import { SwitchRow } from '../ui/Switch';
import { cx } from '../ui/cx';

type Tr = (ru: string, uk: string) => string;

type SettingsPageProps = {
  tr: Tr;
  ua: boolean;
  appVersion: string;
  pendingUpdateAvailable: boolean;
  updateInfo: UpdateInfo | null;
  updateStatus: string;
  updateChecking: boolean;
  updateInstalling: boolean;
  updateProgress: { downloaded: number; total: number } | null;
  onCheckUpdates: () => void;
  onInstallUpdate: () => void;
  ytVersion: string;
  ffVersion: string;
  ytStatus: string;
  ffStatus: string;
  updatingYt: boolean;
  updatingFf: boolean;
  toolsText: string;
  componentProgress: Record<string, ComponentProgress>;
  onUpdateYtdlp: () => void;
  onUpdateFfmpeg: () => void;
  onRecheckComponents: () => void;
  autoAnalyze: boolean;
  onAutoAnalyzeChange: (checked: boolean) => void;
  openFolderAfter: boolean;
  onOpenFolderAfterChange: (checked: boolean) => void;
  cacheBytes: number | null;
  cacheStatus: string;
  cacheClearing: boolean;
  cacheDisabled: boolean;
  onClearCache: () => void;
  onBack: () => void;
};

const statusTone = (text: string): 'error' | 'success' | 'accent' | 'muted' => {
  if (!text) return 'muted';
  if (/^(Ошибка|Не удалось|Помилка|Не вдалося)/.test(text)) return 'error';
  if (/^(Установлена последняя версия|Встановлено останню версію)/.test(text)) return 'success';
  if (/^(Доступна новая версия|Доступна нова версія|FFmpeg обновлён|FFmpeg оновлено)/.test(text)) return 'accent';
  return 'muted';
};

export function SettingsPage(props: SettingsPageProps) {
  const { tr, ua } = props;
  const updatePercent =
    props.updateProgress && props.updateProgress.total > 0
      ? Math.min(100, Math.round((props.updateProgress.downloaded / props.updateProgress.total) * 100))
      : null;

  const progressEntries = Object.entries(props.componentProgress);
  const downloadingEntry = progressEntries.find(([, value]) => value.stage === 'download');
  const componentsPercent =
    downloadingEntry && downloadingEntry[1].total > 0
      ? Math.min(100, Math.floor((downloadingEntry[1].downloaded / downloadingEntry[1].total) * 100))
      : null;

  const hasUpdateProgress = props.updateInstalling || props.updateProgress !== null;
  const updateBarValue = updatePercent != null ? updatePercent : props.updateInstalling ? null : 0;
  const cacheStatusText = props.cacheStatus ? localizePhrases(props.cacheStatus, ua) : '';
  const cacheStatusTone = /^(Ошибка|Помилка|Не удалось|Не вдалося)/.test(cacheStatusText)
    ? 'error'
    : /^(Очищено|Кэш уже пуст|Кеш уже порожній)/.test(cacheStatusText)
      ? 'success'
      : 'muted';

  return (
    <main className="page page--settings" aria-label={tr('Настройки', 'Налаштування')}>
      <div className="settings-head">
        <div className="settings-head__title">
          <h1 className="page-title">{tr('Настройки', 'Налаштування')}</h1>
          <p className="page-sub">
            {tr(
              'Обновления, системные компоненты и параметры приложения.',
              'Оновлення, системні компоненти та параметри застосунку.',
            )}
          </p>
        </div>
        <Button variant="secondary" size="md" onClick={props.onBack}>
          <AltArrowLeftIcon />
          <span>{tr('Назад', 'Назад')}</span>
        </Button>
      </div>

      <section className="settings-group" aria-labelledby="group-app">
        <h2 className="group-title" id="group-app">
          {tr('Приложение', 'Застосунок')}
        </h2>
        <div className="group-card">
          <div className="setting-row">
            <div className="setting-row__main">
              <div className="setting-row__text">
                <div className="setting-row__title-wrap">
                  <span className="setting-row__title">
                    {tr('Обновления ClipperClitor', 'Оновлення КліперКлітор')}
                  </span>
                  <span className="version-pill" title={tr('Текущая версия', 'Поточна версія')}>
                    {tr('Версия', 'Версія')} {displayVersion(props.appVersion) || '…'}
                  </span>
                </div>
                <div
                  className={cx(
                    'setting-row__status',
                    `setting-row__status--${statusTone(localizePhrases(props.updateStatus, ua))}`,
                  )}
                  role="status"
                  aria-live="polite"
                >
                  {props.updateStatus
                    ? localizePhrases(props.updateStatus, ua)
                    : tr('Проверяем обновления при запуске…', 'Перевіряємо оновлення під час запуску…')}
                </div>
              </div>
            </div>
            <div className="setting-row__action">
              <Button
                variant="secondary"
                size="md"
                onClick={props.onCheckUpdates}
                disabled={props.updateChecking || props.updateInstalling}
              >
                {props.updateChecking ? <LoaderIcon className="spin" /> : <RefreshIcon />}
                <span>{tr('Проверить', 'Перевірити')}</span>
              </Button>
            </div>
          </div>

          {props.updateInfo && (
            <div className="update-card" aria-live="polite">
              <div className="update-card__head">
                <span className="update-card__title">
                  {tr('Доступна версия', 'Доступна версія')} {displayVersion(props.updateInfo.version)}
                </span>
                {props.updateInfo.date && (
                  <span className="update-card__date">
                    {new Date(props.updateInfo.date).toLocaleDateString(ua ? 'uk-UA' : 'ru-RU')}
                  </span>
                )}
              </div>
              {props.updateInfo.body && <p className="update-card__body">{props.updateInfo.body}</p>}
              {hasUpdateProgress && (
                <div className="update-card__progress">
                  <div className="update-card__progress-head">
                    <span>
                      {props.updateInstalling
                        ? localizePhrases(props.updateStatus || 'Скачивание обновления…', ua)
                        : tr('Загрузка обновления', 'Завантаження оновлення')}
                    </span>
                    <span className="update-card__percent">{updatePercent != null ? `${updatePercent}%` : '…'}</span>
                  </div>
                  <ProgressBar
                    value={updateBarValue}
                    label={tr('Загрузка обновления', 'Завантаження оновлення')}
                    valueText={updatePercent != null ? `${updatePercent}%` : undefined}
                  />
                  {props.updateProgress && props.updateProgress.total > 0 && (
                    <span className="setting-row__status">
                      {tr('Скачано', 'Завантажено')} {fmtSize(props.updateProgress.downloaded)} {tr('из', 'із')}{' '}
                      {fmtSize(props.updateProgress.total)} ({updatePercent ?? 0}%)
                    </span>
                  )}
                </div>
              )}
              <Button
                variant="primary"
                size="md"
                className="update-card__action"
                onClick={props.onInstallUpdate}
                disabled={props.updateInstalling}
              >
                {props.updateInstalling ? <LoaderIcon className="spin" /> : <DownloadIcon />}
                <span>{tr('Скачать и установить', 'Завантажити та встановити')}</span>
              </Button>
            </div>
          )}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="group-components">
        <h2 className="group-title" id="group-components">
          {tr('Компоненты', 'Компоненти')}
        </h2>
        <div className="group-card">
          <div className="setting-row">
            <div className="setting-row__main">
              <div className="setting-row__text">
                <span className="setting-row__title">yt-dlp</span>
                <span className="setting-row__desc">
                  {tr('Версия', 'Версія')}: {props.ytVersion || '…'}
                </span>
                {props.ytStatus && (
                  <span
                    className={cx(
                      'setting-row__status',
                      `setting-row__status--${statusTone(localizePhrases(props.ytStatus, ua))}`,
                    )}
                    role="status"
                    aria-live="polite"
                  >
                    {localizePhrases(props.ytStatus, ua)}
                  </span>
                )}
              </div>
            </div>
            <div className="setting-row__action">
              <Button variant="secondary" size="md" onClick={props.onUpdateYtdlp} disabled={props.updatingYt}>
                {props.updatingYt ? <LoaderIcon className="spin" /> : <RefreshIcon />}
                <span>{tr('Обновить', 'Оновити')}</span>
              </Button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-row__main">
              <div className="setting-row__text">
                <span className="setting-row__title">FFmpeg</span>
                <span className="setting-row__desc">
                  {tr('Версия', 'Версія')}: {props.ffVersion || '…'}
                </span>
                {props.ffStatus && (
                  <span
                    className={cx(
                      'setting-row__status',
                      `setting-row__status--${statusTone(localizePhrases(props.ffStatus, ua))}`,
                    )}
                    role="status"
                    aria-live="polite"
                  >
                    {localizePhrases(props.ffStatus, ua)}
                  </span>
                )}
              </div>
            </div>
            <div className="setting-row__action">
              <Button variant="secondary" size="md" onClick={props.onUpdateFfmpeg} disabled={props.updatingFf}>
                {props.updatingFf ? <LoaderIcon className="spin" /> : <RefreshIcon />}
                <span>{tr('Переустановить (~40 МБ)', 'Перевстановити (~40 МБ)')}</span>
              </Button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-row__main">
              <div className="setting-row__text">
                <span className="setting-row__title">
                  {tr('Системные компоненты', 'Системні компоненти')}
                </span>
                <span className="setting-row__desc" role="status" aria-live="polite">
                  {props.toolsText}
                </span>
                {progressEntries.length > 0 && (
                  <div className="setting-row__mini-progress">
                    <ProgressBar
                      className="progress--mini"
                      value={componentsPercent}
                      label={tr('Установка компонентов', 'Встановлення компонентів')}
                      valueText={componentsPercent != null ? `${componentsPercent}%` : undefined}
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="setting-row__action">
              <Button variant="secondary" size="md" onClick={props.onRecheckComponents}>
                <RefreshIcon />
                <span>{tr('Проверить / установить', 'Перевірити / встановити')}</span>
              </Button>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="group-behavior">
        <h2 className="group-title" id="group-behavior">
          {tr('Поведение', 'Поведінка')}
        </h2>
        <div className="group-card">
          <SwitchRow
            checked={props.autoAnalyze}
            onChange={props.onAutoAnalyzeChange}
            title={tr('Автоанализ ссылки', 'Автоаналіз посилання')}
            description={tr(
              'Анализировать ссылку через 400 мс после ввода.',
              'Аналізувати посилання через 400 мс після введення.',
            )}
          />
          <SwitchRow
            checked={props.openFolderAfter}
            onChange={props.onOpenFolderAfterChange}
            title={tr('Открывать папку после загрузки', 'Відкривати папку після завантаження')}
            description={tr(
              'Проводник откроется, когда файл будет готов.',
              'Провідник відкриється, коли файл буде готовий.',
            )}
          />
        </div>
      </section>

      <section className="settings-group" aria-labelledby="group-storage">
        <h2 className="group-title" id="group-storage">
          {tr('Хранилище', 'Сховище')}
        </h2>
        <div className="group-card">
          <div className="setting-row">
            <div className="setting-row__main">
              <div className="setting-row__text">
                <span className="setting-row__title">
                  {tr('Кэш и временные файлы', 'Кеш і тимчасові файли')}
                </span>
                <span className="setting-row__desc">
                  {tr(
                    'Кэш WebView, временные файлы yt-dlp и установщика обновлений. Настройки и скачанные видео не затрагиваются.',
                    'Кеш WebView, тимчасові файли yt-dlp і інсталятора оновлень. Налаштування й завантажені відео не зачіпаються.',
                  )}
                </span>
                <span
                  className={cx(
                    'setting-row__status',
                    props.cacheStatus
                      ? `setting-row__status--${cacheStatusTone}`
                      : 'setting-row__status--muted',
                  )}
                  role="status"
                  aria-live="polite"
                >
                  {props.cacheStatus
                    ? cacheStatusText
                    : props.cacheBytes != null
                      ? props.cacheBytes >= 50 * 1024
                        ? `${tr('Занято', 'Зайнято')}: ${fmtSize(props.cacheBytes)}`
                        : tr('Кэш пуст', 'Кеш порожній')
                      : tr('Подсчёт…', 'Підрахунок…')}
                </span>
              </div>
            </div>
            <div className="setting-row__action">
              <Button
                variant="secondary"
                size="md"
                onClick={props.onClearCache}
                disabled={props.cacheClearing || props.cacheDisabled}
              >
                {props.cacheClearing ? <LoaderIcon className="spin" /> : <TrashBinMinimalisticIcon />}
                <span>{tr('Очистить кэш', 'Очистити кеш')}</span>
              </Button>
            </div>
          </div>
        </div>
      </section>

      <p className="disclaimer-card">
        <img className="disclaimer-card__smile" src={smileImage} alt="" aria-hidden="true" width={20} height={20} />
        <span>
          {tr('Братик, скачивай все что хочешь короче', 'Братику, завантажуй усе, що хочеш, коротше')}
        </span>
      </p>
    </main>
  );
}
