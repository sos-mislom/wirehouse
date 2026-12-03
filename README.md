# bytrix

Android 0.5.11 · [Скачать bytrix для Android](https://sklad-kontur.92.118.115.96.nip.io/downloads/bytrix-0.5.11.apk).

[Скачать расширение bytrix 0.4.6 для «1С:Аренда и управление недвижимостью»](https://sklad-kontur.92.118.115.96.nip.io/downloads/bytrix-1c-rentestate-0.4.6.zip).

Управление складской недвижимостью: помещения, арендаторы, договоры, начисления, заявки и эксплуатация. Браузерный интерфейс с кабинетами управляющего, исполнителя и арендатора; Telegram и VK для привязки и кодов входа.

Интеграция с 1С: [расширение и агент обмена](integrations/one-c/README.md), [новый счётчик: инструкция со снимками экрана](https://sklad-kontur.92.118.115.96.nip.io/downloads/meter-guide-20261130/index.html), [PDF](https://sklad-kontur.92.118.115.96.nip.io/downloads/meter-guide-20261130/instruction.pdf), [процессы по ролям](docs/ROLE_PROCESS_ROADMAPS_20261130_RU.md). В проверенную рабочую конфигурацию ЭЛИАС «Аренда и управление недвижимостью» установлено расширение **0.4.6**, сохранность данных подтверждена. Итог обмена, доступные архивы и границы проверки приведены в [отчёте 0.5.7](docs/DEPLOY_20261130_0_5_7_RU.md). Для клиентского таймера файловой базы «Предприятие» должно оставаться открытым, интервал — 60 секунд. Схема сервера — **39**. [Выкладка сайта и API от 3 декабря](docs/DEPLOY_20261203_BYTRIX_RU.md). Исторические снимки 0.4.4 в руководстве и [прежняя инструкция](https://sklad-kontur.92.118.115.96.nip.io/downloads/guide-20261130/index.html) сохранены.

## Разработка

Требуется Node.js **24.11+** и npm. Node выполняет серверный JavaScript и общие TypeScript-схемы без отдельного серверного транспилятора.

```sh
npm ci --ignore-scripts
cp .env.example .env
npm run dev:api
npm run dev:web
```

API всегда использует PostgreSQL. После настройки `DATABASE_URL` выполните `npm run db:migrate`. Для новой пустой установки создайте первого администратора командой `npm run db:create-admin` с переменными `INITIAL_ADMIN_NAME`, `INITIAL_ADMIN_EMAIL` и `INITIAL_ADMIN_PASSWORD`. Тестовые данные автоматически не создаются.

```sh
npm run check                  # типы, доменные/API-тесты, production-сборка web
npx playwright install chromium
npm run test:browser           # изолированные данные; без сообщений реальным пользователям
```

Инструкции по схеме, обновлению и резервным копиям: [DATABASE.md](docs/DATABASE.md).

`TEST_POSTGRES_URL` включает проверки API и браузера на отдельных временных базах. `npm run test:postgres` проверяет миграции, ограничения и параллельную работу двух API; пользователь тестовой БД должен иметь право `CREATE DATABASE`. Мобильное приложение для Android и iOS — `apps/mobile` ([сборка](apps/mobile/README.md), [решения и выкладка](docs/MOBILE_APP_2026-11-09.md)); оболочка Windows — `apps/desktop-windows`, для запуска Electron после установки с `--ignore-scripts` выполните `npm rebuild electron`.

## Состав

- `apps/web/src/app` — каркас, контекст авторизованного кабинета и обработка ошибок.
- `apps/web/src/features` — страницы и компоненты по функциям; страницы загружаются по мере открытия.
- `apps/web/src/state` — состояние, вычисляемые представления, эффекты и действия по функциям.
- `apps/web/src/ui` — общие контролы и дизайн-токены.
- `apps/api/src/routes` — HTTP-маршруты по предметным областям.
- `apps/api/src/persistence` — SQL-миграции, пул соединений, транзакции и хранение записей.
- `apps/api/src/services` — выборки, доставка, боты, документы и импорт/экспорт.
- `packages/contracts/src` — строгие схемы запросов и общие DTO ответов.
- `tests` — автоматические проверки; `infra/deploy` — актуальное развёртывание и резервные копии.

[Выполнение ТЗ](docs/IMPLEMENTATION_STATUS.md) · [Живые обновления](docs/REALTIME.md) · [Архитектура](docs/ARCHITECTURE.md) · [Контракты API](docs/API.md) · [UI kit](docs/UI_KIT.md) · [Развёртывание](docs/DEPLOYMENT.md) · [Боты](docs/BOTS.md)

Личные ключи, локальные инструменты ассистента, снимки экрана, черновики аудита и устаревшие прототипы исключены из Git. Рабочие тесты, инструкции и скрипты сборки/развёртывания входят в репозиторий.
