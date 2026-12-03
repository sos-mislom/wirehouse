import crypto from "node:crypto";
import { contextCan, requireContext } from "./context-access.js";
import {
  businessError,
  requiredRecord,
  currentRecord,
  enqueueExchange,
} from "./accounting.js";
import { postAcceptedReading } from "../operations.js";
import { meterIntegration, meterRegistration } from "./meter-registration.js";
import {validateMeterValue,meterSpecification,meterConsumption} from "./meter-specifications.js";
import { meterReadingBaseline } from "./meter-baseline.js";
import { assertSourceContextActive } from "./accounting-lifecycle.js";
import { nativeReadingResult } from "../../../../packages/contracts/src/accounting.ts";
import { safeTraceCode } from "../http/request-trace.js";
const now = () => new Date().toISOString();
function photoCorrectionHistory(db, submissionId) {
  return db.data.audit_log
    .filter(
      (event) =>
        event.action === "reading_photo_corrected" &&
        event.entityType === "reading_submissions" &&
        event.entityId === submissionId,
    )
    .map((event) => ({
      id: event.id,
      previousPhotoDocumentId: event.changes.previousPhotoDocumentId ?? null,
      photoDocumentId: event.changes.photoDocumentId,
      reason: event.changes.reason,
      correctedAt: event.createdAt,
      correctedBy: event.actorId ?? null,
      actorName: event.actorName ?? null,
    }));
}
function ownAccountingMessage(row, period, message) {
  if (row.status !== "accepted" || !row.sourceId || !row.outboxId ||
      message?.id !== row.outboxId || message.sourceId !== row.sourceId ||
      message.kind !== "readings") return null;
  const payload = message.payload;
  if (payload?.submissionId !== row.id || payload.previous !== row.previous ||
      payload.value !== row.value || payload.period !== period) return null;
  return message;
}
function accountingTransferredAt(row, period, message) {
  if (!ownAccountingMessage(row, period, message) || message.status !== "applied") return null;
  const payload = message.payload;
  // A queued ID or a legacy ACK without posting facts does not prove delivery.
  const parsed = nativeReadingResult.safeParse(message.result);
  if (!parsed.success) return null;
  const proof = parsed.data;
  return proof.submissionId === row.id && proof.meterId === payload.meterExternalId &&
    proof.previous === row.previous && proof.value === row.value && proof.date.slice(0, 7) === period &&
    typeof message.updatedAt === "string" && Number.isFinite(Date.parse(message.updatedAt))
    ? message.updatedAt : null;
}
const nativeReadingFailures = new Map([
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
function publicAccountingError(error) {
  const code = safeTraceCode(error, "NATIVE_READING_REJECTED"), details = nativeReadingFailures.get(code);
  // Only reviewed adapter codes have public copy. Never copy native free text,
  // stack traces, identifiers or transport credentials into an engineer DTO.
  return details
    ? { code, message: details[0], ...(details[1] ? { field: details[1] } : {}) }
    : { code: "NATIVE_READING_REJECTED", message: "1С отклонила показание. Проверьте настройки обмена и повторите передачу." };
}
function publicSubmission(db, actor, row, outboxById) {
  const corrections = photoCorrectionHistory(db, row.id);
  const meter=db.getById('meters',row.meterId),period=db.getById('reading_periods',row.periodId)?.startsOn?.slice(0,7);
  // Accepted facts have their own IDs. The meter/month pair is unique in SQL;
  // rejected or pending submissions must never borrow that month's fact.
  const fact=row.status==='accepted'&&period?db.data.resource_readings.find(r=>r.meterId===row.meterId&&r.period===period&&r.value===row.value&&r.previous===row.previous):null;
  const rawDelta=meterConsumption({coefficient:1},row.value,row.previous);
  const consumption=fact?.consumption??meterConsumption(row.meterSpecification??meter,row.value,row.previous);
  const message=outboxById ? outboxById.get(row.outboxId) : db.getById("exchange_outbox",row.outboxId);
  const ownMessage = ownAccountingMessage(row, period, message);
  const transferredAt = accountingTransferredAt(row, period, message);
  const accountingStatus = !row.sourceId ? "not_required" : row.status !== "accepted" ? "not_accepted" :
    transferredAt ? "transferred" : ownMessage?.status === "failed" ? "failed" : ownMessage?.status === "applied" ? "unconfirmed" : "pending";
  const accountingError = accountingStatus === "failed" && contextCan(db, actor, "readings.review", "meters", row.meterId)
    ? publicAccountingError(ownMessage.error) : null;
  return {...row,rawDelta,consumption,accountingTransferredAt:transferredAt,accountingStatus,accountingError,...(corrections.length?{photoCorrections:corrections}:{})};
}

export function correctReadingPhoto(db, actor, id, body) {
  if (!["admin", "manager"].includes(actor.role))
    throw businessError("Фотографию уточняет инженер или администратор", 403);
  const row = requiredRecord(db, "reading_submissions", id);
  requireContext(db, actor, "readings.review", "meters", row.meterId);
  currentRecord(db, "reading_submissions", id, body.updatedAt);
  const reason = body.reason.trim();
  if (!reason) throw businessError("Укажите причину уточнения фотографии");
  if (row.photoDocumentId === body.photoDocumentId)
    throw businessError("Эта фотография уже прикреплена", 409);
  const doc = requiredRecord(db, "entity_documents", body.photoDocumentId);
  if (
    doc.category !== "photo" ||
    !doc.mimeType?.startsWith("image/") ||
    doc.uploadedBy !== actor.id ||
    doc.propertyId !== row.propertyId ||
    !db.data.document_links.some(
      (link) =>
        link.documentId === doc.id &&
        link.entityType === "meters" &&
        link.entityId === row.meterId &&
        link.phase === "general",
    )
  )
    throw businessError("Нужна загруженная вами фотография этого прибора");
  const previousPhotoDocumentId = row.photoDocumentId ?? null;
  row.photoDocumentId = doc.id;
  row.updatedAt = new Date(
    Math.max(Date.now(), Date.parse(row.updatedAt) + 1),
  ).toISOString();
  db.audit(actor, "reading_photo_corrected", "reading_submissions", row.id, {
    previousPhotoDocumentId,
    photoDocumentId: doc.id,
    reason,
  });
  return publicSubmission(db, actor, row);
}
export function saveReadingPeriod(db, actor, body) {
  requireContext(db, actor, "meters.write", "properties", body.propertyId);
  if (
    db.data.reading_periods.some(
      (p) =>
        p.propertyId === body.propertyId &&
        p.startsOn <= body.endsOn &&
        p.endsOn >= body.startsOn,
    )
  )
    throw businessError("Периоды ввода пересекаются", 409);
  const row = {
    ...body,
    id: crypto.randomUUID(),
    createdBy: actor.id,
    createdAt: now(),
    updatedAt: now(),
  };
  db.data.reading_periods.push(row);
  return row;
}
function authoritativeMeterLink(db, meterId) {
  const links = db.data.external_links.filter(link => link.entityType === "meters" && link.localId === meterId);
  const masters = links.filter(link => (link.syncMode ?? "master") === "master");
  if (links.length && masters.length !== 1)
    throw businessError("Выберите основной источник учёта прибора", 409, "METER_SOURCE_AMBIGUOUS");
  return masters[0] ?? null;
}
export function submitReading(db, actor, body) {
  const meter = requiredRecord(db, "meters", body.meterId),
    period = requiredRecord(db, "reading_periods", body.periodId),
    day = now().slice(0, 10);
  requireContext(db, actor, "readings.submit", "meters", meter.id);
  assertSourceContextActive(db, { meterId: meter.id, propertyId: meter.propertyId, unitId: meter.unitId });
  if (actor.role === "worker" && meter.responsibleId !== actor.id)
    throw businessError("Прибор закреплен за другим сотрудником", 403);
  if (!meter.active || meter.propertyId !== period.propertyId)
    throw businessError("Прибор не относится к периоду или отключен");
  const spec=validateMeterValue(meter,body.value);
  if(spec.commissionedOn&&(spec.commissionedOn>day||spec.commissionedOn>period.endsOn))throw businessError("Прибор ещё не введён в эксплуатацию в этом периоде",409,"METER_NOT_COMMISSIONED");
  if (day < period.startsOn || day > period.endsOn)
    throw businessError("Период ввода закрыт", 409);
  if (
    db.data.reading_submissions.some(
      (r) =>
        r.meterId === meter.id &&
        r.periodId === period.id &&
        r.status !== "rejected",
    )
  )
    throw businessError("Показание уже отправлено", 409);
  const baseline = meterReadingBaseline(db, meter),
    previous = baseline.value;
  if (baseline.period >= period.startsOn.slice(0, 7))
    throw businessError("Этот или более поздний месяц уже принят", 409);
  if (body.value < previous)
    throw businessError(
      "Новое значение меньше предыдущего. Замену прибора оформляет инженер",
    );
  if (period.photoRequired && !body.photoDocumentId)
    throw businessError("Прикрепите фотографию прибора");
  if (body.photoDocumentId) {
    const doc = requiredRecord(db, "entity_documents", body.photoDocumentId);
    if (
      !doc.mimeType.startsWith("image/") ||
      doc.uploadedBy !== actor.id ||
      !db.data.document_links.some(
        (l) =>
          l.documentId === doc.id &&
          l.entityType === "meters" &&
          l.entityId === meter.id,
      )
    )
      throw businessError("Нужна ваша фотография этого прибора");
  }
  const meterLink = authoritativeMeterLink(db, meter.id);
  let sourceId = null;
  if (body.accountId) {
    if (meter.scope === "common")
      throw businessError("Общий прибор относится к объекту целиком. Лицевой счёт не требуется", 409, "COMMON_METER_ACCOUNT_FORBIDDEN");
    const account = requiredRecord(db, "personal_accounts", body.accountId),
      lease = requiredRecord(db, "leases", account.leaseId);
    if (account.status !== "active" || lease.unit_id !== meter.unitId)
      throw businessError("ЛС не относится к прибору");
    requireContext(
      db,
      actor,
      "readings.submit",
      "personal_accounts",
      account.id,
    );
    assertSourceContextActive(db, { meterId: meter.id, leaseId: lease.id });
    sourceId = account.sourceId;
    if (meterLink && meterLink.sourceId !== sourceId)
      throw businessError("Лицевой счёт относится к другому источнику учёта прибора", 409, "METER_ACCOUNT_SOURCE_MISMATCH");
  } else if (actor.role === "tenant")
    throw businessError("Выберите лицевой счет");
  else if (meterLink) {
    if (meter.scope !== "common" || meter.unitId !== null)
      throw businessError("Выберите лицевой счёт прибора", 409, "METER_ACCOUNT_REQUIRED");
    sourceId = meterLink.sourceId;
  }
  if (sourceId && !requiredRecord(db, "accounting_sources", sourceId).active)
    throw businessError("Источник учёта отключён", 409, "SOURCE_INACTIVE");
  const delta = meterConsumption(meter,body.value,previous),
    lastDelta = baseline.consumption;
  const anomaly = (spec.maxConsumption!==null&&meterConsumption(meter,body.value,previous)>spec.maxConsumption) ||
    lastDelta !== undefined &&
    (lastDelta === 0
      ? delta > 0
      : (Math.abs(delta - lastDelta) / lastDelta) * 100 >
        period.thresholdPercent);
  const row = {
    ...body,
    id: crypto.randomUUID(),
    propertyId: meter.propertyId,
    sourceId,
    outboxId: null,
    submittedBy: actor.id,
    reviewedBy: null,
    status: "pending",
    reason: null,
    previous,
    meterSpecification:spec,
    anomaly,
    createdAt: now(),
    updatedAt: now(),
    reviewedAt: null,
  };
  db.data.reading_submissions.push(row);
  db.audit(actor, "reading_submitted", "reading_submissions", row.id, { status: "pending", queuedForReviewAt: row.createdAt });
  return row;
}
export function reviewReading(db, actor, id, body) {
  const row = currentRecord(db, "reading_submissions", id, body.updatedAt);
  requireContext(db, actor, "readings.review", "meters", row.meterId);
  if (row.status !== "pending") throw businessError("Решение уже принято", 409);
  if ((row.anomaly || !body.accepted) && !body.reason.trim())
    throw businessError("Укажите обоснование решения инженера");
  if (body.accepted) {
    const meter = requiredRecord(db, "meters", row.meterId),
      period = requiredRecord(db, "reading_periods", row.periodId),
      baseline = meterReadingBaseline(db, meter),
      previous = baseline.value;
    validateMeterValue(meter,row.value);
    // PostgreSQL JSONB does not preserve key order. Compare the same typed
    // projection on both sides, not the serialized storage representation.
    if(row.meterSpecification&&JSON.stringify(meterSpecification(row.meterSpecification))!==JSON.stringify(meterSpecification(meter)))throw businessError("Параметры прибора изменились. Отклоните показание и запросите новое",409,"METER_SPECIFICATION_CHANGED");
    if (previous !== row.previous)
      throw businessError(
        "Предыдущее показание изменилось. Отклоните и запросите новое",
        409,
      );
    if (baseline.period >= period.startsOn.slice(0, 7))
      throw businessError("Этот или более поздний месяц уже принят в 1С", 409, "PERIOD_ALREADY_RECEIVED");
    let mapping = null,
      account = null;
    if (row.sourceId) {
      const source = requiredRecord(db, "accounting_sources", row.sourceId);
      if (!source.active) throw businessError("Источник учета отключен", 409);
      mapping = authoritativeMeterLink(db, meter.id);
      if (!mapping || mapping.sourceId !== row.sourceId)
        throw businessError(
          "Сначала сопоставьте прибор с источником учета",
          422,
        );
      const registration = meterRegistration(db, meter.id, source.id);
      if (registration && registration.status !== "applied")
        throw businessError(
          "Прибор ещё регистрируется в 1С. Дождитесь подтверждения обмена.",
          422,
          "METER_REGISTRATION_PENDING",
        );
      if (meter.scope === "common") {
        if (row.accountId || meter.unitId !== null)
          throw businessError("Общий прибор относится к объекту без лицевого счёта", 409, "COMMON_METER_ACCOUNT_FORBIDDEN");
      } else {
        account = requiredRecord(db, "personal_accounts", row.accountId);
        const lease = requiredRecord(db, "leases", account.leaseId);
        if (account.sourceId !== row.sourceId || account.status !== "active" || lease.unit_id !== meter.unitId)
          throw businessError("Лицевой счёт прибора изменился. Запросите новое показание", 409, "METER_ACCOUNT_CHANGED");
      }
    }
    row.status = "accepted";
    postAcceptedReading(db, actor, row.id);
    if (row.sourceId) {
      row.outboxId = enqueueExchange(
        db,
        row.sourceId,
        "readings",
        `reading-${row.id}`,
        {
          schemaVersion: 1,
          submissionId: row.id,
          period: period.startsOn.slice(0, 7),
          meterExternalId: mapping.externalId,
          accountExternalId: account?.externalId ?? null,
          value: row.value,
          previous: row.previous,
          photoDocumentId: row.photoDocumentId,
        },
      ).id;
    }
  } else row.status = "rejected";
  row.reason = body.reason;
  row.reviewedBy = actor.id;
  row.reviewedAt = now();
  row.updatedAt = row.reviewedAt;
  db.audit(actor, "reading_reviewed", "reading_submissions", row.id, { from: "pending", to: row.status, reviewedAt: row.reviewedAt });
  return row;
}
export function readingsWorkspace(db, actor) {
  const meters = db.data.meters.filter((m) =>
    contextCan(db, actor, "workspace.read", "meters", m.id),
  );
  const ids = new Set(meters.map((m) => m.id));
  const outboxById = new Map(db.data.exchange_outbox.map((message) => [message.id, message]));
  return {
    meters: meters.map((meter) => meterIntegration(db, meter)),
    accounts: db.data.personal_accounts
      .filter(
        (a) =>
          a.status === "active" &&
          contextCan(db, actor, "readings.submit", "personal_accounts", a.id),
      )
      .map((a) => ({
        id: a.id,
        number: a.number,
        sourceId: a.sourceId,
        unitId: db.getById("leases", a.leaseId).unit_id,
        sourceName: db.getById("accounting_sources", a.sourceId).name,
      })),
    periods: db.data.reading_periods.filter((p) =>
      meters.some((m) => m.propertyId === p.propertyId),
    ),
    submissions: db.data.reading_submissions
      .filter(
        (s) =>
          ids.has(s.meterId) &&
          contextCan(
            db,
            actor,
            "workspace.read",
            "meters",
            s.meterId,
            undefined,
            s.createdAt.slice(0, 10),
          ) &&
          (actor.role !== "tenant" ||
            s.submittedBy === actor.id ||
            (s.accountId &&
              contextCan(
                db,
                actor,
                "workspace.read",
                "personal_accounts",
                s.accountId,
                undefined,
                s.createdAt.slice(0, 10),
              ))),
      )
      .map((row) => publicSubmission(db, actor, row, outboxById)),
    readings: db.data.resource_readings
      .filter(
        (r) =>
          ids.has(r.meterId) &&
          contextCan(
            db,
            actor,
            "workspace.read",
            "meters",
            r.meterId,
            undefined,
            r.period + "-01",
          ),
      )
      .map(({ allocations, amount, tariff, unallocated, ...r }) => r),
  };
}
