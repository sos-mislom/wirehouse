# Сторонние компоненты и заменяемость

Реестр относится к исходному коду проекта. Наличие интеграции в таблице не
означает, что конкретный сервер или сборка включили её ключи. Секреты, адреса
получателей и идентификаторы облачных проектов в реестр не попадают.

## Версии и лицензии библиотек

[DEPENDENCY_INVENTORY.json](DEPENDENCY_INVENTORY.json) воспроизводимо строится
из `package-lock.json`: все установки npm-пакетов, включая вложенные,
development и optional зависимости. Каждая строка содержит версию, заявленную
SPDX-лицензию и путь lockfile; SHA-256 связывает реестр с точным lockfile.
Версии в декларациях могут быть диапазонами, версии установок всегда точные.

```sh
node scripts/dependency-inventory.mjs
node scripts/dependency-inventory.mjs --check
```

| Компонент | Лицензия / условия | Граница замены |
|---|---|---|
| Capacitor 7 и плагины App, Filesystem, Preferences, Push, Share | MIT, тексты в npm-пакетах; точные версии в реестре | `platform/native.ts`, `secure-session.ts`, `secure-records.ts`, `push.ts`; другой native bridge должен сохранить атомарное защищённое хранение и lifecycle |
| Firebase Messaging Android | SDK Apache-2.0; установленный плагин задаёт default Maven `firebase-messaging:24.1.0`; фактическое разрешение Maven проверяется конкретной сборкой | `services/push.js` и native push plugin; другой Android-провайдер потребует нового адаптера токенов и повторной проверки холодного/тёплого открытия |
| AWS SDK for JavaScript v3 / S3 client | Apache-2.0; [официальная лицензия](https://github.com/aws/aws-sdk-js-v3/blob/main/LICENSE) | `file-storage.js`: `put/get/delete/exists/check/keyFor`; локальный драйвер уже есть, S3-совместимый сервис задаётся конфигурацией |
| PostgreSQL / node-postgres | PostgreSQL License для СУБД; MIT для `pg` по lockfile; [лицензия СУБД](https://www.postgresql.org/about/licence/) | Репозиторий `persistence`; другой PostgreSQL-хост без смены модели, другая СУБД потребует миграции и проверки транзакций |
| React / React DOM, Vite, TypeScript, ws, dxf-parser, ExcelJS | Заявленные лицензии по точным версиям в реестре | Компоненты UI, realtime-адаптер, парсер DXF и генераторы XLSX; замена требует тестов существующих контрактов |
| Electron и electron-builder | Заявленные лицензии npm в реестре; Chromium и встроенные третьи компоненты имеют собственные NOTICE | `apps/desktop-windows`; можно поставлять браузерный интерфейс вместо desktop-оболочки |
| Onest Variable 5.3.1 | SIL OFL-1.1, `apps/mobile/assets/ONEST-LICENSE.txt` | Локальные шрифты и `--font-sans`; замена проверяется на переносах/метриках |
| Open Peeps / DiceBear-ремикс | CC0-1.0, [источник лицензии](https://www.dicebear.com/styles/open-peeps/) | 12 локальных SVG, `assets/avatars/sources.json`; удалённый сервис аватаров не вызывается |
| Android SDK / Android WebView | Условия Android SDK и лицензии ОС/Chromium, отдельно от MIT Capacitor | Версионированный native template и Gradle; иной runtime требует сборки и проверки на устройстве |
| iOS SDK / Security / CryptoKit / APNs | Условия Apple SDK / Developer Program, [действующие соглашения](https://developer.apple.com/support/terms/) | `secure-session-source.mjs`, native delivery; нельзя заменить Keychain/защищённый ключ простым plaintext fallback |
| ClamAV (опциональный отдельный процесс) | GPL-2.0 для ClamAV, собственные условия базы сигнатур | `services/file-scanner.js`: INSTREAM-адаптер; другой scanner должен сохранить fail-closed и ограничения размера/времени |
| 1С:Предприятие и ЭЛИАС «Аренда и управление недвижимостью» | Проприетарные лицензии платформы/конфигурации заказчика; demo не предоставляет права произвольного распространения | Источники бухгалтерского обмена и versioned adapter `integrations/one-c`; смена конфигурации требует проверки native-метаданных и штатного проведения |
| Python / pywin32==312 | Python PSF; метаданные [pywin32 312](https://pypi.org/project/pywin32/312/) указывают PSF, а upstream отдельно требует учитывать разные LICENSE и copyright отдельных модулей | `native_connection.py` / `wirehouse_bridge.py`; основная native-передача в расширении не требует Python-процесса, Windows COM bridge остаётся отдельным вариантом |

Цепочка ExcelJS → старый unzipper → binary → `buffers@0.1.1` удалена из
текущего lockfile. Для точного ExcelJS 4.4.0 задан узкий override
`unzipper: 0.12.5`: этот опубликованный пакет заявляет MIT и не зависит от
binary/buffers. Совместимость проверяется настоящими ExcelJS streaming
writer/WorkbookReader, русским текстом, суммами, датами, стилями, ZIP drain и
отказами повреждённых/прерванных потоков (`tests/xlsx-unzipper-compat.test.mjs`).
Для ExcelJS 4.4.0 обнаружена преждевременная обработка события `end` ZIP-парсера,
терявшая ещё буферизованные листы и метаданные. `services/exceljs.js` загружает
изолированный экземпляр исходного MIT WorkbookReader с ограниченной зависимостью:
Node async iterator сначала исчерпывает ZIP entries, затем завершает readable.
Точные версии и SHA-256 двух vendor-модулей проверяются до загрузки; обновление
требует пересмотра совместимости. Исходники зависимостей, глобальный require cache
и исходные package exports не меняются. Обычный Workbook/JSZip и streaming Writer
остаются исходными API; четыре серверных XLSX-пути используют общий адаптер.
Старому пакету не приписывается чужая лицензия. Текущий реестр содержит ноль
`UNKNOWN`; применение lockfile к конкретной сборке подтверждается её `npm ci`
и квитанцией сборки, а не одним изменением декларации.

После разрешённых patch-обновлений полный npm audit lockfile сообщает шесть
moderate находок в build-цепочке electron-builder → @electron/universal →
minimatch. Исправленный minimatch 11 выходит за диапазоны текущих родителей;
major override или автоматическое понижение electron-builder не применяются
без проверки сборки. Это известный остаточный риск инструментов упаковки,
не заявление об отсутствии всех уязвимостей. High/critical в текущем отчёте нет.

Реестр npm не является полным SBOM Maven/CocoaPods/ОС. Native-транзитивные
компоненты и их NOTICE проверяются по разрешённому dependency graph релизной
сборки; iOS runtime-проверка требует Mac и устройства. Нет заявления о проверке
неисполненной сборки.

## Внешние сервисы

| Сервис | Условия / передаваемые данные | Как заменить |
|---|---|---|
| Firebase Cloud Messaging | [Firebase Terms](https://firebase.google.com/terms), для FCM отдельно применимы Google APIs Terms и Data Processing Terms. Передаются device token, фиксированный нейтральный текст и opaque type/entity ID | `services/push.js`; inbox остаётся источником содержания. Отключение push не удаляет inbox |
| Apple Push Notification service | Apple Developer agreements; токен устройства и нейтральные ссылки на сущности | Отдельный APNs-адаптер `services/push.js`; на iOS системный удалённый push использует APNs |
| Telegram Bot API | [Bot Developer Terms](https://telegram.org/tos/bot-developers); доставка по явно связанному пользователю | `services/bots/telegram.js`; OTP и уведомления можно переводить на иной проверенный канал |
| VK API / сообщения сообщества | Условия VK API и приложения/сообщества, зависящие от владельца доступа; проверяются владельцем при подключении | `services/bots/vk.js`; замена отдельного канала не меняет доменные события |
| SMTP | Договор и правила выбранного почтового провайдера; адрес и письмо | SMTP-конфигурация и `sendEmail` адаптер; доменные уведомления и журнал попыток сохраняются |
| S3-совместимое хранилище | Договор выбранного провайдера, не лицензия AWS SDK; туда отправляются загруженные файлы | endpoint/region/bucket или локальный драйвер; перед сменой нужно перенести и сверить SHA-256 файлов |
| Хостинг PostgreSQL / Redis / VPS | Договор хостинга и лицензия конкретного серверного дистрибутива/образа. Redis опционален, лицензия зависит от выбранного образа | PostgreSQL connection / Redis connection / Docker infrastructure; образ и его LICENSE фиксируют перед развёртыванием |
| npm registry и GitHub Actions/Dependabot | Сервисы разработки: версии зависимостей, публичные advisory и исходный репозиторий. Это не runtime-сервисы пользователей | Registry/CI можно заменить при сохранении lockfile integrity и тех же проверок |

Платёжного SDK, рекламного SDK, сторонней аналитики, сервиса карт или удалённого
генератора аватаров в текущем клиентском коде нет. Локальные чертежи DXF и аватары
не отправляются таким сервисам.

## Регулярная проверка зависимостей

`.github/workflows/dependency-security.yml` запускает `npm ci --ignore-scripts`,
проверку актуальности реестра и полный `npm audit` на push/PR, вручную и по
понедельникам. Проверяются также development-зависимости; high/critical либо
ошибка соединения завершают job с ошибкой. JSON отчёта сохраняется 30 дней.
Low/moderate видны в отчёте и требуют разбора, но не блокируют этот job.
[Семантика audit-level](https://docs.npmjs.com/cli/audit/) относится к коду выхода,
а не скрывает находки.

Дополнительно `check-python-dependencies.mjs` проверяет все exact pins из
`integrations/one-c/requirements.txt` через официальный [OSV querybatch](https://google.github.io/osv.dev/post-v1-querybatch/),
включая Windows-only зависимости на Linux CI. Скрипт не устанавливает пакеты и
не запускает COM; находка либо недоступный/некорректный ответ завершают job с ошибкой.

`.github/dependabot.yml` планирует weekly PR для npm, Python и GitHub Actions.
[Dependabot](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-version-updates)
не выполняет автоматическое слияние. Изменения SDK проходят обычные проверки,
а native-изменения — новую сборку/проверку устройства. Успешное создание workflow
не объявляется успешным удалённым запуском GitHub Actions до фактического run.
