export const nativeReadingFailures = new Map([
  ["ACCOUNTING_ACK_TIMEOUT", ["1С не подтвердила получение. Перед повтором сверьте журнал обмена."]],
  ["PREVIOUS_READING_CONFLICT", ["Предыдущее показание в 1С изменилось. Сверьте показания перед повторной передачей.", "previous"]],
  ["PERIOD_ALREADY_RECEIVED", ["В 1С уже есть показание за этот или более поздний период.", "period"]],
  ["DECREASING_READING", ["Новое показание меньше предыдущего показания.", "value"]],
  ["METER_NOT_FOUND", ["В 1С не найден прибор учёта.", "meterId"]],
  ["ACCOUNT_NOT_FOUND", ["В 1С не найден лицевой счёт.", "accountId"]],
  ["ACCOUNT_NOT_ACTIVE", ["Лицевой счёт в 1С не действует в выбранном периоде.", "accountId"]],
  ["METER_ACCOUNT_MISMATCH", ["Сверьте привязку прибора к лицевому счёту в 1С.", "accountId"]],
  ["NATIVE_COMMON_ACCOUNT_FORBIDDEN", ["Для общего прибора лицевой счёт определяется распределением в 1С.", "accountId"]],
  ["NATIVE_READING_INTERVAL_AMBIGUOUS", ["В 1С пересекаются периоды привязки прибора.", "period"]],
  ["NATIVE_PREVIOUS_READING_CONFLICT", ["Предыдущее показание в 1С изменилось. Сверьте показания перед повторной передачей.", "previous"]],
  ["NATIVE_PERIOD_ALREADY_RECORDED", ["За этот период в 1С уже зарегистрировано показание.", "period"]],
  ["NATIVE_METER_NOT_IN_CONTRACT", ["Прибор не связан с нужным договором в 1С.", "meterId"]],
  ["NATIVE_METER_NOT_COMMISSIONED", ["Прибор ещё не введён в эксплуатацию в 1С.", "meterId"]],
  ["NATIVE_METER_MEMBERSHIP_AMBIGUOUS", ["В 1С найдены неоднозначные связи прибора с договорами.", "meterId"]],
  ["NATIVE_READING_PRECISION_UNSUPPORTED", ["Точность показания не поддерживается настройками 1С.", "value"]],
  ["NATIVE_READING_FILLING_FAILED", ["Не удалось заполнить документ показания в 1С."]],
  ["NATIVE_READING_NOT_POSTED", ["Документ показания не проведён в 1С."]],
  ["NATIVE_READING_DOCUMENT_REJECTED", ["Документ показания отклонён в 1С."]],
  ["NATIVE_COMMON_READING_NOT_CONFIGURED", ["Для общего прибора не настроено распределение в 1С.", "meterId"]],
  ["NATIVE_RESOURCE_SERVICE_NOT_CONFIGURED", ["Для ресурса прибора не настроена услуга в 1С.", "meterId"]],
]);
// These are constant error identifiers defined by the exchange protocol and
// native transport. Messages, details and codes unknown to this release can
// include connector input and must not be copied to the audit.
const otherProtocolErrors = new Set([
  "MISSING_MAPPING", "STALE_VERSION", "NATIVE_READING_REJECTED", "CRM_UNAVAILABLE",
  "REQUEST_TIMEOUT", "NETWORK_ERROR", "PROVIDER_4XX", "PROVIDER_5XX", "NATIVE_OPERATION_FAILED",
  "STALE_HEARTBEAT", "INTEGRATION_FAILURE", "NATIVE_READING_PROOF_MISMATCH", "NATIVE_READING_PROOF_CONFLICT",
  "NATIVE_ACT_PROOF_MISMATCH", "NATIVE_ACT_PROOF_CONFLICT", "NATIVE_ACCEPTED_WORK_REQUIRED",
  "NATIVE_CONFIRMED_READING_AMBIGUOUS", "NATIVE_CONFIRMED_READING_SCOPE_MISMATCH",
  "NATIVE_CONTRACT_ANALYTICS_REQUIRED", "NATIVE_READING_MOVEMENTS_MISMATCH",
  "NATIVE_REFERENCE_DELETED", "NATIVE_REFERENCE_INVALID", "NATIVE_REFERENCE_NOT_FOUND",
  "NATIVE_REFERENCE_OUTSIDE_SOURCE", "NATIVE_RENT_SERVICE_NOT_FOUND", "NATIVE_TRANSACTION_FORBIDDEN",
  "NATIVE_RECONCILIATION_CACHE_MISMATCH", "NATIVE_RECONCILIATION_HISTORY_LIMIT", "NATIVE_RECONCILIATION_SCOPE_LIMIT",
  "NATIVE_PRINT_CACHE_ACCESS_CHANGED", "NATIVE_PRINT_CHANGED_DURING_RENDER", "NATIVE_PRINT_DOCUMENT_OUTSIDE_SOURCE",
  "NATIVE_PRINT_INVALID_PDF", "NATIVE_PRINT_PENDING_VERSION", "NATIVE_PRINT_REMOTE_LIMIT",
  "NATIVE_PRINT_RENDER_FAILED", "NATIVE_PRINT_RUSSIAN_LOCALE_REQUIRED", "NATIVE_PRINT_SCOPE_LIMIT",
  "NATIVE_PRINT_TOO_LARGE", "NATIVE_TOMBSTONE_SNAPSHOT_MISMATCH", "NATIVE_TOMBSTONE_SNAPSHOT_REQUIRED",
  "NATIVE_WORK_DATE_OUTSIDE_TERMS", "NATIVE_WORK_DOCUMENT_REJECTED", "NATIVE_WORK_FINANCE_NOT_CONFIGURED",
  "NATIVE_WORK_MATERIAL_MAPPING_REQUIRED", "NATIVE_WORK_PRECISION_UNSUPPORTED", "NATIVE_WORK_SERVICE_MAPPING_REQUIRED",
  "NATIVE_WORK_TERMS_AMBIGUOUS", "NATIVE_WORK_TERMS_SCOPE_MISMATCH", "NATIVE_WORK_UNIT_MAPPING_REQUIRED",
  "NATIVE_WORK_VAT_MISMATCH",
]);
export function knownExchangeErrorCode(value) {
  return nativeReadingFailures.has(value) || otherProtocolErrors.has(value);
}
