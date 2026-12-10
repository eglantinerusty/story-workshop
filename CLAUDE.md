# Сюжетная мастерская

Настольное приложение (Windows, Electron) для планирования сюжета и мира комикса:
записи в папках с архивом версий, таймлайны с вымышленным календарём, схемы отношений,
доски «пазлы», комментарии, поиск. Публичный репозиторий — выкладывается на GitHub.
Общение и интерфейс — на русском.

## Структура
- `server/` — Node.js 22+ + TypeScript + Fastify, SQLite через встроенный `node:sqlite`
  (нативных зависимостей нет). Собирается esbuild в один файл `dist/server.mjs`.
  - `src/storage.ts` — записи на диске: `data/projects/<id>/files/...` (дерево как в интерфейсе),
    архив `_archive/<id записи>/vNNNN__дата__логин.md` + `history.md`, корзина `_trash/<id>/`.
  - `src/routes/` — projects, nodes (папки/записи/версии/корзина), timelines, diagrams, boards,
    comments, media, search, export, templates, order (ручной порядок перетаскиванием).
  - Защита от затирания: `baseVersion` при сохранении → 409 с текущей версией.
  - Поиск: FTS5 по основам слов (`src/stem.ts` — русский стеммер Snowball), индекс пересобирается
    при каждом запуске. Ссылки на записи — `note:<id>`, картинки — `media:<id>`.
  - Все не-GET запросы к `/api` требуют заголовок `x-requested-with: story-workshop` (CSRF).
  - Режимы: обычный веб (несколько пользователей, вход по логину) и настольный
    (`STORY_DESKTOP=1` — один локальный пользователь «Я» без входа, см. `config.ts` и `auth.ts`).
- `web/` — React 18 + Vite + TipTap (визуальный редактор, хранение в Markdown через tiptap-markdown).
  Таймлайн — `web/src/timeline/` (календарь мира — `web/src/lib/calendar.ts`, время = номер дня),
  схемы — `web/src/diagram/`, пазлы — `web/src/board/`.
- `desktop/` — Electron-обёртка: `src/main.ts` запускает `dist/server.mjs` на свободном порту
  127.0.0.1, окно открывает интерфейс. Папку данных пользователь выбирает при создании первого
  проекта (мост `src/preload.cjs` → ipc `choose-data-folder`; отказ — просто остаёмся на главной)
  и может сменить («Файл → Перенести данные…»); данные лежат в подпапке data выбранной папки,
  в `%AppData%/Сюжетная мастерская/` — только `settings.json` с путём (и копия от версий до 1.2,
  если была). Пока папка не выбрана, сервер работает во временной папке os.tmpdir().
  Тема интерфейса передаётся в main через ipc `theme-changed` (nativeTheme — тёмные рамка и меню).
  Установщик NSIS — с выбором папки (по умолчанию `C:\storyworkshop`, см. `build/installer.nsh`).
  Иконка генерируется `desktop/make-icon.mjs`, лежит в `desktop/build/`.

## Команды
| Что | Команда |
|---|---|
| Проверка типов | `npm run typecheck` (все три workspace) |
| Сборка веб+сервер | `npm run build` (результат в `dist/`) |
| Приложение из исходников | `npm run desktop:dev` (сначала `npm run build`; порт можно закрепить `STORY_PORT=8099`) |
| Установщик + portable | `npm run desktop:dist` → `desktop/release/` |
| Разработка веб-версии | `npm run dev:server` (порт 8090) + `npm run dev:web` (Vite с прокси `/api`) |

## Сборка и релизы
- Версия приложения — `version` в `desktop/package.json` (попадает в «О программе» и имена файлов).
- `npm run desktop:dist` требует точной версии electron в `desktop/package.json` (не диапазон).
- exe не подписан сертификатом — Windows показывает предупреждение SmartScreen.
- Перед выпуском: `npm run typecheck`, затем `npm run desktop:dist`, проверить запуск
  `desktop/release/win-unpacked/`.

## Частные файлы этого репозитория
Приватные данные из рабочей копии сюда не попадают: ни записей пользователей, ни паролей,
ни сведений о серверах. `data/`, `desktop/dev-data/`, `desktop/release/`, `desktop/app-dist/`,
`desktop/dist/` — только на локальной машине (см. `.gitignore`).
