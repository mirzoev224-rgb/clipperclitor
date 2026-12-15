# ClipperClitor — рабочий MVP

Графическая оболочка для yt-dlp под Windows: React + Tauri 2 + Rust.

## Что реализовано

- Анализ URL через `yt-dlp --dump-single-json`: название, длительность, обложка и доступные видеоформаты.
- Выбор Видео/Аудио, качества видео и формата аудио.
- Загрузка в выбранную папку с объединением потоков через FFmpeg.
- Обрезка по временному диапазону; точный режим добавляет `--force-keyframes-at-cuts`.
- Субтитры, обложка, метаданные и SponsorBlock.
- Очередь задач, вывод консоли и отмена активной загрузки.
- Автоматическая загрузка `yt-dlp.exe` и FFmpeg essentials build при первом запуске.
- Автообновление самого ClipperClitor через GitHub Releases (Tauri Updater).
- Кнопки обновления yt-dlp и переустановки FFmpeg в настройках.

## Обновления

В разделе «Настройки» есть:

- **Обновления ClipperClitor** — проверка новой версии на GitHub, просмотр заметок к релизу, скачивание и установка с прогрессом.
- **yt-dlp** — кнопка «Обновить» запускает `yt-dlp -U`.
- **FFmpeg** — кнопка «Переустановить» скачивает свежий essentials build (~40 МБ). Активные загрузки лучше остановить.

При запуске приложение один раз в фоне проверяет обновления. Если новая версия есть, в меню «Все настройки» появляется жёлтая точка.

Обновления подписаны ключом Tauri. Публичный ключ уже прописан в `src-tauri/tauri.conf.json`, приватный ключ и пароль должны храниться только у тебя и в GitHub Secrets.

### 1. Репозиторий GitHub

Содержимое этой папки должно лежать в корне репозитория. Workflow находится в `.github/workflows/release.yml`.

Endpoint уже настроен на репозиторий `mirzoev224-rgb/clipperclitor`:

```json
"endpoints": ["https://github.com/mirzoev224-rgb/clipperclitor/releases/latest/download/latest.json"]
```

Если репозиторий будет переименован, обнови эту строку в `src-tauri/tauri.conf.json` и пересобери приложение.

### 2. Секреты GitHub

В настройках репозитория: **Settings → Secrets and variables → Actions → New repository secret**.

- `TAURI_SIGNING_PRIVATE_KEY` — полное содержимое файла приватного ключа (не путь).
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — пароль ключа.

`GITHUB_TOKEN` workflow получает автоматически.

### 3. Выпуск новой версии

1. Подними версию в трёх файлах: `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`.
2. Закоммить изменения и создай тег с версией, например `v0.2.0`.
3. Отправь тег: `git push origin v0.2.0` (или запусти workflow вручную на вкладке Actions).
4. GitHub Actions соберёт NSIS-установщик, подпишет его и создаст релиз с `latest.json`.
5. У пользователей кнопка «Проверить обновления» увидит новую версию.

Важно: endpoint `releases/latest/download/latest.json` работает только для опубликованного (не draft) последнего релиза.

## Сборка на Windows

Нужны Node.js LTS, Rust stable (MSVC), Microsoft C++ Build Tools и WebView2 Runtime.

```powershell
npm install
npm run tauri dev
```

Сборка установщика и артефактов обновления:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\Users\<user>\.tauri\clipper.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<пароль ключа>"
npm run tauri build
```

Результат:

- `src-tauri\target\release\ClipperClitor.exe` — portable exe.
- `src-tauri\target\release\bundle\nsis\ClipperClitor_<version>_x64-setup.exe` — установщик.
- `.sig` и `latest.json` — артефакты автообновления (для GitHub Releases).

Только портативный exe, без установщика:

```powershell
npm run tauri build -- --no-bundle
```

## Важно

- Это MVP, а не готовый релиз.
- При первом запуске нужен интернет: скачиваются `yt-dlp.exe` и `ffmpeg.exe` в `%APPDATA%\app.clipper.desktop\tools`.
- Для автообновлений нужен твой GitHub-репозиторий с релизами.
- Приватный ключ подписи нельзя терять: без него новые обновления не установятся у уже установленных копий.
- Проверь лицензии и условия распространения каждого компонента перед передачей установщика другим людям.
