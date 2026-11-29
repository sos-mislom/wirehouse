# Реестр маршрутов и DTO

Сгенерировано вместе с [OpenAPI](openapi.json): 203 операций, 175 путей и 106 регулярных шаблонов strict DTO. Проверяется наличие путей и явных веток method/path в текущих обработчиках. Полный HTTP-сценарий, полномочия и бизнес-состояние проверяются отдельно.

Схемы запросов находятся в `components.schemas.Input_*`, точный исходный regex — в `x-request-contract`. TS/handler-проекция ответа не означает установленный runtime-валидатор; открытый JSON не обещает закрытый набор полей. Схемы безопасности обозначают механизм предъявления реквизитов, а не заменяют текущие ACL и ограничения ролей. Пространства `/api/v1` сейчас нет.

| Метод | Путь | Механизм доступа | Тело | Ответ | Обработчик |
|---|---|---|---|---|---|
| DELETE | `/api/leases/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [leases.js](../../apps/api/src/routes/leases.js) |
| PUT | `/api/leases/{id}` | UserAccessBearer | strict Zod | открытый JSON | [leases.js](../../apps/api/src/routes/leases.js) |
| DELETE | `/api/leases/{id}/documents/{id2}` | UserAccessBearer | без DTO тела | открытый JSON | [leases.js](../../apps/api/src/routes/leases.js) |
| GET | `/api/leases/{id}/documents/{id2}` | UserAccessBearer | без DTO тела | файл | [leases.js](../../apps/api/src/routes/leases.js) |
| DELETE | `/api/properties/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [properties.js](../../apps/api/src/routes/properties.js) |
| PUT | `/api/properties/{id}` | UserAccessBearer | strict Zod | открытый JSON | [properties.js](../../apps/api/src/routes/properties.js) |
| DELETE | `/api/structure/buildings/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/structure/buildings/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| DELETE | `/api/structure/entrances/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/structure/entrances/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| DELETE | `/api/structure/floors/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/structure/floors/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| DELETE | `/api/tenant-notes/{id}/attachments/{id2}` | UserAccessBearer | без DTO тела | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| GET | `/api/tenant-notes/{id}/attachments/{id2}` | UserAccessBearer | без DTO тела | файл | [tenants.js](../../apps/api/src/routes/tenants.js) |
| DELETE | `/api/tenants/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| PUT | `/api/tenants/{id}` | UserAccessBearer | strict Zod | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| DELETE | `/api/tickets/{id}/attachments/{id2}` | UserAccessBearer | без DTO тела | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}/attachments/{id2}` | UserAccessBearer | без DTO тела | файл | [tickets.js](../../apps/api/src/routes/tickets.js) |
| DELETE | `/api/units/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [units.js](../../apps/api/src/routes/units.js) |
| PUT | `/api/units/{id}` | UserAccessBearer | strict Zod | открытый JSON | [units.js](../../apps/api/src/routes/units.js) |
| GET | `/api/access/assignments` | UserAccessBearer | без DTO тела | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| POST | `/api/access/assignments` | UserAccessBearer | strict Zod | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| GET | `/api/access/participants` | UserAccessBearer | без DTO тела | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| POST | `/api/access/participants` | UserAccessBearer | strict Zod | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| GET | `/api/accounting` | UserAccessBearer | без DTO тела | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| GET | `/api/accounting/exchange` | UserAccessBearer | без DTO тела | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| GET | `/api/agenda` | UserAccessBearer | без DTO тела | открытый JSON | [agenda.js](../../apps/api/src/routes/agenda.js) |
| GET | `/api/agenda/export.ics` | UserAccessBearer | без DTO тела | файл | [agenda.js](../../apps/api/src/routes/agenda.js) |
| GET | `/api/audit` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| GET | `/api/auth/csrf` | RefreshCookie | без DTO тела | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| GET | `/api/auth/me` | UserAccessBearer | без DTO тела | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| GET | `/api/auth/session-users` | UserAccessBearer | без DTO тела | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| GET | `/api/auth/sessions` | UserAccessBearer | без DTO тела | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| GET | `/api/auth/tenant/onboarding` | публичный / provider envelope | без DTO тела | TS/handler-проекция | [system.js](../../apps/api/src/routes/system.js) |
| GET | `/api/billing/invoices` | UserAccessBearer | без DTO тела | TS/handler-проекция | [billing.js](../../apps/api/src/routes/billing.js) |
| POST | `/api/billing/invoices` | UserAccessBearer | strict Zod | открытый JSON | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/billing/invoices/{id}/closing-pack` | UserAccessBearer | без DTO тела | файл | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/billing/invoices/{id}/export` | UserAccessBearer | без DTO тела | файл | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/billing/payments` | UserAccessBearer | без DTO тела | открытый JSON | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/billing/reconciliation` | UserAccessBearer | без DTO тела | TS/handler-проекция | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/billing/reconciliation/export` | UserAccessBearer | без DTO тела | файл | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/checklist-templates` | UserAccessBearer | без DTO тела | TS/handler-проекция | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/dashboard/overview` | UserAccessBearer | без DTO тела | TS/handler-проекция | [dashboard.js](../../apps/api/src/routes/dashboard.js) |
| GET | `/api/dispatch` | UserAccessBearer | без DTO тела | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/documents` | UserAccessBearer | без DTO тела | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| POST | `/api/documents` | UserAccessBearer | strict Zod | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/{id}` | UserAccessBearer | без DTO тела | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/{id}/file` | UserAccessBearer | без DTO тела | файл | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/{id}/versions` | UserAccessBearer | без DTO тела | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| POST | `/api/documents/{id}/versions` | UserAccessBearer | strict Zod | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/access/{token}` | подписанная URL | без DTO тела | файл | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/contexts` | UserAccessBearer | без DTO тела | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/templates` | UserAccessBearer | без DTO тела | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/templates/{id}/docx` | UserAccessBearer | без DTO тела | файл | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/documents/templates/{id}/pdf` | UserAccessBearer | без DTO тела | файл | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| GET | `/api/exports/{id}` | UserAccessBearer | без DTO тела | файл | [exports.js](../../apps/api/src/routes/exports.js) |
| GET | `/api/import-approvals` | UserAccessBearer | без DTO тела | TS/handler-проекция | [imports.js](../../apps/api/src/routes/imports.js) |
| GET | `/api/import-batches` | UserAccessBearer | без DTO тела | TS/handler-проекция | [imports.js](../../apps/api/src/routes/imports.js) |
| GET | `/api/import-batches/{id}/audit-export` | UserAccessBearer | без DTO тела | файл | [imports.js](../../apps/api/src/routes/imports.js) |
| GET | `/api/import-templates/{id}` | UserAccessBearer | без DTO тела | файл | [imports.js](../../apps/api/src/routes/imports.js) |
| GET | `/api/integrations/accounting/{id}/capabilities` | AccountingSourceBearer | без DTO тела | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| GET | `/api/leases` | UserAccessBearer | без DTO тела | TS/handler-проекция | [leases.js](../../apps/api/src/routes/leases.js) |
| POST | `/api/leases` | UserAccessBearer | strict Zod | открытый JSON | [leases.js](../../apps/api/src/routes/leases.js) |
| GET | `/api/leases/{id}/document` | UserAccessBearer | без DTO тела | файл | [leases.js](../../apps/api/src/routes/leases.js) |
| GET | `/api/leases/{id}/documents` | UserAccessBearer | без DTO тела | TS/handler-проекция | [leases.js](../../apps/api/src/routes/leases.js) |
| POST | `/api/leases/{id}/documents` | UserAccessBearer | strict Zod | открытый JSON | [leases.js](../../apps/api/src/routes/leases.js) |
| GET | `/api/maintenance` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| GET | `/api/maintenance-import/template` | UserAccessBearer | без DTO тела | файл | [maintenance-import.js](../../apps/api/src/routes/maintenance-import.js) |
| GET | `/api/maintenance/options` | UserAccessBearer | без DTO тела | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/maintenance/progress` | UserAccessBearer | без DTO тела | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/maintenance/progress.xlsx` | UserAccessBearer | без DTO тела | файл | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/meter-readings` | UserAccessBearer | без DTO тела | открытый JSON | [billing.js](../../apps/api/src/routes/billing.js) |
| GET | `/api/notifications` | UserAccessBearer | без DTO тела | TS/handler-проекция | [dashboard.js](../../apps/api/src/routes/dashboard.js) |
| GET | `/api/notifications/deliveries` | UserAccessBearer | без DTO тела | открытый JSON | [notification-settings.js](../../apps/api/src/routes/notification-settings.js) |
| GET | `/api/notifications/preferences` | UserAccessBearer | без DTO тела | открытый JSON | [notification-settings.js](../../apps/api/src/routes/notification-settings.js) |
| PUT | `/api/notifications/preferences` | UserAccessBearer | strict Zod | открытый JSON | [notification-settings.js](../../apps/api/src/routes/notification-settings.js) |
| GET | `/api/openapi.json` | публичный / provider envelope | без DTO тела | открытый JSON | [openapi.js](../../apps/api/src/routes/openapi.js) |
| HEAD | `/api/openapi.json` | публичный / provider envelope | без DTO тела | открытый JSON | [openapi.js](../../apps/api/src/routes/openapi.js) |
| GET | `/api/operations` | UserAccessBearer | без DTO тела | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| GET | `/api/properties` | UserAccessBearer | без DTO тела | TS/handler-проекция | [properties.js](../../apps/api/src/routes/properties.js) |
| POST | `/api/properties` | UserAccessBearer | strict Zod | открытый JSON | [properties.js](../../apps/api/src/routes/properties.js) |
| GET | `/api/readings` | UserAccessBearer | без DTO тела | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/realtime/state` | UserAccessBearer | без DTO тела | открытый JSON | [index.js](../../apps/api/src/index.js) |
| GET | `/api/structure` | UserAccessBearer | без DTO тела | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| GET | `/api/system/readiness` | UserAccessBearer | без DTO тела | TS/handler-проекция | [system.js](../../apps/api/src/routes/system.js) |
| GET | `/api/tenant-notes/{id}/attachments` | UserAccessBearer | без DTO тела | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| POST | `/api/tenant-notes/{id}/attachments` | UserAccessBearer | strict Zod | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| GET | `/api/tenants` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tenants.js](../../apps/api/src/routes/tenants.js) |
| POST | `/api/tenants` | UserAccessBearer | strict Zod | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| GET | `/api/tenants/{id}/detail` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tenants.js](../../apps/api/src/routes/tenants.js) |
| GET | `/api/ticket-types` | UserAccessBearer | без DTO тела | открытый JSON | [ticket-catalog.js](../../apps/api/src/routes/ticket-catalog.js) |
| POST | `/api/ticket-types` | UserAccessBearer | strict Zod | открытый JSON | [ticket-catalog.js](../../apps/api/src/routes/ticket-catalog.js) |
| GET | `/api/tickets` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tickets.js](../../apps/api/src/routes/tickets.js) |
| POST | `/api/tickets` | UserAccessBearer | strict Zod | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tickets.js](../../apps/api/src/routes/tickets.js) |
| PUT | `/api/tickets/{id}` | UserAccessBearer | strict Zod | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}/attachments` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tickets.js](../../apps/api/src/routes/tickets.js) |
| POST | `/api/tickets/{id}/attachments` | UserAccessBearer | strict Zod | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}/comments` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tickets.js](../../apps/api/src/routes/tickets.js) |
| POST | `/api/tickets/{id}/comments` | UserAccessBearer | strict Zod | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}/history` | UserAccessBearer | без DTO тела | TS/handler-проекция | [tickets.js](../../apps/api/src/routes/tickets.js) |
| GET | `/api/tickets/{id}/workflow` | UserAccessBearer | без DTO тела | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| GET | `/api/units` | UserAccessBearer | без DTO тела | TS/handler-проекция | [units.js](../../apps/api/src/routes/units.js) |
| POST | `/api/units` | UserAccessBearer | strict Zod | открытый JSON | [units.js](../../apps/api/src/routes/units.js) |
| GET | `/api/units/{id}/export` | UserAccessBearer | без DTO тела | файл | [exports.js](../../apps/api/src/routes/exports.js) |
| GET | `/health` | публичный / provider envelope | без DTO тела | открытый JSON | [system.js](../../apps/api/src/routes/system.js) |
| POST | `/api/access/assignments/{id}/revoke` | UserAccessBearer | strict Zod | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| POST | `/api/accounting/accounts` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/inbox/{id}/retry` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/links` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/links/{id}/authority` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/outbox/{id}/retry` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/sources` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/sources/{id}/messages` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/accounting/sources/{id}/token` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/auth/2fa/confirm` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/2fa/disable` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/2fa/setup` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/logout` | UserAccessBearer / RefreshCookie + CsrfHeader / native body grant | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/password-reset/confirm` | публичный / provider envelope | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/password-reset/request` | публичный / provider envelope | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/refresh` | RefreshCookie + CsrfHeader / native body grant | strict Zod | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/sessions/{id}/block-device` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/sessions/{id}/revoke` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/sessions/{id}/unblock-device` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/sessions/revoke-all` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/staff/enroll-2fa` | публичный / provider envelope | strict Zod | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/staff/login` | публичный / provider envelope | strict Zod | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/staff/verify-2fa` | публичный / provider envelope | strict Zod | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/tenant/request-otp` | публичный / provider envelope | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/auth/tenant/verify-otp` | публичный / provider envelope | strict Zod | TS/handler-проекция | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/billing/invoices/{id}/payments` | UserAccessBearer | strict Zod | открытый JSON | [billing.js](../../apps/api/src/routes/billing.js) |
| POST | `/api/dispatch/rules` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/dispatch/rules/{id}` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/dispatch/teams` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/dispatch/teams/{id}` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/documents/{id}/access` | UserAccessBearer | strict Zod | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| POST | `/api/documents/external` | UserAccessBearer | strict Zod | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| POST | `/api/estimates` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/estimates/{id}/act` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/estimates/{id}/approve` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/estimates/{id}/reject` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/estimates/{id}/submit` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/import-approvals/{id}/approve` | UserAccessBearer | без DTO тела | открытый JSON | [imports.js](../../apps/api/src/routes/imports.js) |
| POST | `/api/import-approvals/{id}/reject` | UserAccessBearer | без DTO тела | открытый JSON | [imports.js](../../apps/api/src/routes/imports.js) |
| POST | `/api/import-batches/{id}/rollback` | UserAccessBearer | без DTO тела | открытый JSON | [imports.js](../../apps/api/src/routes/imports.js) |
| POST | `/api/imports/{id}` | UserAccessBearer | strict Zod | открытый JSON | [imports.js](../../apps/api/src/routes/imports.js) |
| POST | `/api/integrations/accounting/{id}/documents` | AccountingSourceBearer | strict Zod | открытый JSON | [documents-registry.js](../../apps/api/src/routes/documents-registry.js) |
| POST | `/api/integrations/accounting/{id}/messages` | AccountingSourceBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/integrations/accounting/{id}/outbox/{id2}/ack` | AccountingSourceBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/integrations/accounting/{id}/outbox/claim` | AccountingSourceBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/integrations/accounting/{id}/runs` | AccountingSourceBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| POST | `/api/integrations/link-code` | UserAccessBearer | strict Zod | открытый JSON | [authentication.js](../../apps/api/src/routes/authentication.js) |
| POST | `/api/integrations/telegram/webhook` | TelegramWebhookSecret | provider JSON | открытый JSON | [system.js](../../apps/api/src/routes/system.js) |
| POST | `/api/integrations/vk/webhook` | публичный / provider envelope | provider JSON | открытый JSON | [system.js](../../apps/api/src/routes/system.js) |
| POST | `/api/maintenance-import/commit` | UserAccessBearer | strict Zod | открытый JSON | [maintenance-import.js](../../apps/api/src/routes/maintenance-import.js) |
| POST | `/api/maintenance-import/preview` | UserAccessBearer | strict Zod | открытый JSON | [maintenance-import.js](../../apps/api/src/routes/maintenance-import.js) |
| POST | `/api/maintenance/contractors` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/maintenance/materials` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/maintenance/templates` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/maintenance/tickets/{id}/change` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/notifications/{id}/read` | UserAccessBearer | без DTO тела | открытый JSON | [dashboard.js](../../apps/api/src/routes/dashboard.js) |
| POST | `/api/operations/equipment` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/expenses` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/floorplans` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/floorplans/import-dxf` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/operations/meters` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/news` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/plans` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/services` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/operations/tickets/{id}/work` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| POST | `/api/push/devices` | UserAccessBearer | strict Zod | открытый JSON | [push.js](../../apps/api/src/routes/push.js) |
| POST | `/api/push/devices/remove` | UserAccessBearer | strict Zod | открытый JSON | [push.js](../../apps/api/src/routes/push.js) |
| POST | `/api/readings/periods` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/readings/submissions` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/readings/submissions/{id}/review` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/structure/buildings` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/structure/entrances` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/structure/floors` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| POST | `/api/tenants/{id}/notes` | UserAccessBearer | strict Zod | открытый JSON | [tenants.js](../../apps/api/src/routes/tenants.js) |
| POST | `/api/ticket-types/{id}` | UserAccessBearer | strict Zod | открытый JSON | [ticket-catalog.js](../../apps/api/src/routes/ticket-catalog.js) |
| POST | `/api/tickets/{id}/workflow/decision` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/tickets/{id}/workflow/terms` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| POST | `/api/units/{id}/split` | UserAccessBearer | strict Zod | открытый JSON | [units.js](../../apps/api/src/routes/units.js) |
| POST | `/api/users` | UserAccessBearer | strict Zod | открытый JSON | [users.js](../../apps/api/src/routes/users.js) |
| PUT | `/api/access/assignments/{id}` | UserAccessBearer | strict Zod | открытый JSON | [context-access.js](../../apps/api/src/routes/context-access.js) |
| PUT | `/api/accounting/accounts/{id}` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| PUT | `/api/accounting/sources/{id}` | UserAccessBearer | strict Zod | открытый JSON | [accounting.js](../../apps/api/src/routes/accounting.js) |
| PUT | `/api/estimates/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/leases/{id}/renewal` | UserAccessBearer | strict Zod | открытый JSON | [agenda.js](../../apps/api/src/routes/agenda.js) |
| PUT | `/api/maintenance/contractors/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/maintenance/materials/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/maintenance/templates/{id}` | UserAccessBearer | strict Zod | открытый JSON | [platform.js](../../apps/api/src/routes/platform.js) |
| PUT | `/api/operations/equipment/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/expenses/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/floorplans/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/meters/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/news/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/plans/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/operations/services/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |
| PUT | `/api/readings/submissions/{id}/photo` | UserAccessBearer | strict Zod | открытый JSON | [business-workflows.js](../../apps/api/src/routes/business-workflows.js) |
| PUT | `/api/tickets/{id}/checklist/{id2}` | UserAccessBearer | strict Zod | открытый JSON | [tickets.js](../../apps/api/src/routes/tickets.js) |
| PUT | `/api/users/{id}` | UserAccessBearer | strict Zod | открытый JSON | [operations.js](../../apps/api/src/routes/operations.js) |

WebSocket `/api/realtime` описан отдельно в `x-realtime` OpenAPI; это не REST GET.
