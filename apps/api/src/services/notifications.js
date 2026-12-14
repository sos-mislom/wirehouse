import { contextCan, canSeeProperty } from "../domain/context-access.js";
import { config } from "../config.js";
import {
  canReadNotification,
  canReadReadingNotification,
  canReadStatementNotification,
} from "../domain/notification-access.js";
import { canReadDocument } from "../domain/documents.js";
import { callWithIntegrationCircuit } from "../domain/integration-circuit.js";

export const notificationCategory = (type) => {
  const kind = typeof type === "string" ? type : "";
  return kind === "ticket_comment_added"
    ? "messages"
    : kind.startsWith("reading_")
      ? "readings"
      : kind.startsWith("statement_")
        ? "billing"
        : kind.startsWith("document_")
          ? "documents"
          : kind==='announcement_published' ? 'announcements' : "tickets";
};

export function createNotificationsService({
  db,
  sendEmail,
  push = null,
  deliveryConfig = config,
  backgroundJobs=null,
}) {
  const getNotificationRecipientUsers = ({
    propertyId = null,
    tenantId = null,
    ticketId = null,
    includeTenant = false,
  } = {}) => {
    const users = db.listUsers().filter((user) => user.is_active === 1);
    return users.filter((user) => {
      if (user.role === "tenant" && !includeTenant) return false;
      if (ticketId) {
        const ticket = db.getById("tickets", ticketId);
        return (
          contextCan(db, user, "workspace.read", "tickets", ticketId) &&
          (user.role !== "worker" || ticket?.assigned_to === user.id)
        );
      }
      if (user.role === "tenant") return false;
      return propertyId
        ? canSeeProperty(db, user, propertyId)
        : user.role === "admin";
    });
  };
  const getNotificationEmailForUser = (user) => user.email ?? null;

  const storeNotification = ({
    type,
    title,
    message,
    tone = "info",
    entityType = null,
    entityId = null,
    propertyId = null,
    tenantId = null,
    recipients = [],
    createdBy = null,
    dedupeKey = null,
    audience = "client",
    commentId = null,
    channels = deliveryConfig.notificationChannels,
  }) => {
    const uniqueRecipients = [
      ...new Map(
        recipients
          .filter((user) => user.is_active === 1 && user.id !== createdBy)
          .map((user) => [user.id, user]),
      ).values(),
    ];
    const deliveryRows = [];
    for (const recipient of uniqueRecipients) {
      // Every recipient retains an inbox receipt, independently of optional
      // transport configuration, phone permission or personal mute controls.
      deliveryRows.push({
        channel: "in_app",
        userId: recipient.id,
        status: "delivered",
      });
      const preferences = db.getNotificationPreferences(recipient.id)
        .categories[notificationCategory(type)]??{push:true,email:true};
      deliveryRows.push({
        channel: "push",
        userId: recipient.id,
        status: !preferences.push || !push?.enabled ? "skipped" : "pending",
        error: !preferences.push
          ? "PREFERENCE_DISABLED"
          : !push?.enabled
            ? "PROVIDER_UNAVAILABLE"
            : null,
      });
      if (channels.includes("email")) {
        deliveryRows.push({
          channel: "email",
          userId: recipient.id,
          email: getNotificationEmailForUser(recipient, tenantId),
          status:
            preferences.email &&
            deliveryConfig.smtpHost &&
            getNotificationEmailForUser(recipient)
              ? "pending"
              : "skipped",
          error: !preferences.email
            ? "PREFERENCE_DISABLED"
            : !getNotificationEmailForUser(recipient)
              ? "RECIPIENT_UNAVAILABLE"
              : deliveryConfig.smtpHost
                ? null
                : "PROVIDER_UNAVAILABLE",
        });
      }
    }

    const created = db.createNotification({
      type,
      title,
      message,
      tone,
      entityType,
      entityId,
      propertyId,
      tenantId,
      createdBy,
      dedupeKey,
      audience,
      commentId,
      deliveries: deliveryRows,
    });

    if (!created.duplicate && typeof db.afterCommit === "function")
      db.afterCommit(() => {
        void drainNotificationDeliveries().catch(() =>
          console.error("Notification delivery journal unavailable"),
        );
      });
    return created;
  };

  // Existing callers retain their promise contract. Explicit broadcast uses the
  // synchronous journal writer within its domain transaction; transports remain
  // deferred until the enclosing PostgreSQL commit succeeds.
  const dispatchNotification = async (input) => storeNotification(input);
  let draining;
  // Claim once before external IO. A crash/timeout never causes an automatic
  // repeat of a send whose provider acceptance is unknown.
  const drainNotificationDeliveries = () => {
    if (draining) return draining;
    const scope = (operation, fn) => {
      if (typeof db.deliveryScope === "function") return db.deliveryScope(operation, fn);
      if (typeof db.requestScope === "function")
        return db.requestScope({ readOnly: false, source: "notification-delivery" }, () => fn(db));
      return fn(db);
    };
    const execute = async () => {
      await scope("recover", store => store.recoverNotificationDeliveryAttempts());
      for (let count = 0; count < 100; count++) {
        const job = await scope("claim", db => {
          const next = db.data.notification_deliveries.find(
            (r) =>
              ["email", "push"].includes(r.channel) && r.status === "pending",
          );
          if (!next) return null;
          const claimed = db.claimNotificationDelivery(next.id);
          const actor = db.getById("users", next.recipient_user_id);
          const event = claimed.event;
          const allowed =
            actor &&
            canReadNotification(db, actor, {
              entityType: event.entity_type,
              entityId: event.entity_id,
              audience: event.audience,
              commentId: event.comment_id,
            });
          const enabled =
            actor &&
            db.getNotificationPreferences(actor.id).categories[
              notificationCategory(event.type)
            ][next.channel];
          const available =
            next.channel === "push"
              ? push?.enabled
              : deliveryConfig.smtpHost && actor?.email;
          if (!allowed || !enabled || !available) {
            db.finishNotificationDelivery(claimed.attemptId, {
              status: "skipped",
              errorCode: !allowed
                ? "ACCESS_REVOKED"
                : !enabled
                  ? "PREFERENCE_DISABLED"
                  : "PROVIDER_UNAVAILABLE",
            });
            return { skipped: true };
          }
          return { ...claimed, email: actor.email };
        });
        if (!job) break;
        if (job.skipped) continue;
        let result;
        try {
          if (job.delivery.channel === "push") {
            const send = () => push.send({
              userIds: [job.delivery.recipient_user_id],
              data: {
                type: job.event.type,
                entityType: job.event.entity_type,
                entityId: job.event.entity_id,
              },
              report: true,
            });
            const report = await callWithIntegrationCircuit(db,'push','default',send,{
              classifyOutcome: report => {
                const outcomes=report.results??[];
                if(!outcomes.length||outcomes.every(item=>item.status==='skipped'&&['PROVIDER_UNAVAILABLE','SESSION_INACTIVE'].includes(item.code)))return 'skip';
                return outcomes.some(item=>['failed','unknown'].includes(item.status)&&/(?:TIMEOUT|NETWORK|TRANSPORT|HTTP_[45]\d\d)/.test(item.code??''))?'NETWORK_ERROR':null;
              },
            });
            const outcomes = report.results ?? [];
            const failure = outcomes.find((r) =>
              ["failed", "unknown"].includes(r.status),
            );
            result = {
              status: failure?.status ?? (report.sent ? "accepted" : "skipped"),
              errorCode:
                failure?.code ?? (report.sent ? null : "NO_ACTIVE_DEVICE"),
              outcomes,
            };
          } else {
            await sendEmail({
              to: job.email,
              subject: job.event.title,
              text: job.event.message,
            });
            result = {
              status: "accepted",
              outcomes: [{ provider: "smtp", status: "accepted" }],
            };
          }
        } catch {
          // Free-form provider errors can contain recipient addresses or tokens.
          result = {
            status: "unknown",
            errorCode: "TRANSPORT_OUTCOME_UNKNOWN",
            outcomes: [],
          };
        }
        await scope({ attemptId: job.attemptId }, store => store.finishNotificationDelivery(job.attemptId, result));
      }
    };
    draining = (backgroundJobs?backgroundJobs.run('notification_delivery',execute):execute()).finally(() => {
      draining = null;
    });
    return draining;
  };

  const notifyStatementChanges = async ({ changes = [], actorId = null }) => {
    for (const change of changes) {
      const statement = db.getById("account_statements", change.statementId);
      if (!statement || statement.version !== change.version) continue;
      const account = db.getById("personal_accounts", statement.accountId);
      const lease = db.getById("leases", account.leaseId);
      await dispatchNotification({
        type: "statement_updated",
        title: "Обновлён лицевой счёт",
        message: `ЛС ${account.number} · ${statement.period}`,
        entityType: "account_statement",
        entityId: statement.id,
        propertyId: account.propertyId,
        tenantId: lease?.tenant_id,
        createdBy: actorId,
        dedupeKey: `statement:${statement.sourceId}:${statement.id}:${statement.version}`,
        recipients: db
          .listUsers()
          .filter((user) => canReadStatementNotification(db, user, statement)),
      });
    }
  };

  const notifyDocumentChanges = async ({
    documentId,
    version = 1,
    actorId = null,
  }) => {
    const document = db.getById("entity_documents", documentId);
    if (!document || document.category === "photo") return;
    return dispatchNotification({
      type: "document_added",
      title: "Новый документ",
      message: document.name,
      entityType: "document",
      entityId: document.id,
      propertyId: document.propertyId,
      createdBy: actorId,
      dedupeKey: `document:${document.id}:${version}`,
      recipients: db
        .listUsers()
        .filter(
          (user) =>
            user.is_active === 1 && canReadDocument(db, user, document.id),
        ),
    });
  };
  const notifyAnnouncement = ({record,recipients,actor}) => storeNotification({
    type:'announcement_published',title:record.name,message:record.content,tone:record.tone,
    entityType:'announcement',entityId:record.id,propertyId:record.propertyId,
    createdBy:actor.id,dedupeKey:`announcement:${record.id}:${record.publicationRevision}`,
    recipients,
  });

  const notifyTicketEvent = async ({
    ticket,
    type,
    title,
    message,
    tone = "info",
    actor = null,
    includeTenant = true,
    audience,
    commentId = null,
  }) =>
    dispatchNotification({
      type,
      title,
      message,
      tone,
      entityType: "ticket",
      entityId: ticket.id,
      propertyId: ticket.propertyId ?? ticket.property_id,
      tenantId: ticket.tenantId ?? ticket.tenant_id,
      createdBy: actor?.id ?? null,
      audience: audience ?? (includeTenant ? "client" : "internal"),
      commentId,
      recipients: getNotificationRecipientUsers({
        propertyId: ticket.propertyId ?? ticket.property_id,
        tenantId: ticket.tenantId ?? ticket.tenant_id,
        includeTenant: includeTenant && audience !== "internal",
        ticketId: ticket.id,
      }),
    });
  const notifyReadingEvent = ({ submission, type, actor }) => {
    const meter = db.getById("meters", submission.meterId);
    const titles = {
      reading_submitted: "Показание отправлено на проверку",
      reading_accepted: "Показание принято",
      reading_rejected: "Показание отклонено",
    };
    const recipients = db.listUsers().filter((user) => {
      if (
        user.is_active !== 1 ||
        !canReadReadingNotification(db, user, submission)
      )
        return false;
      if (user.id === submission.submittedBy || user.role === "tenant")
        return true;
      if (user.role === "worker") return meter.responsibleId === user.id;
      return contextCan(
        db,
        user,
        "readings.review",
        "meters",
        submission.meterId,
      );
    });
    return dispatchNotification({
      type,
      title: titles[type],
      message: `${meter.name}${type === "reading_rejected" && submission.reason ? ` · ${submission.reason}` : ""}`,
      tone:
        type === "reading_accepted"
          ? "success"
          : type === "reading_rejected"
            ? "warning"
            : "info",
      entityType: "reading_submission",
      entityId: submission.id,
      propertyId: submission.propertyId,
      tenantId: submission.accountId
        ? (db.getById(
            "leases",
            db.getById("personal_accounts", submission.accountId)?.leaseId,
          )?.tenant_id ?? null)
        : null,
      createdBy: actor.id,
      recipients,
    });
  };
  return {
    getNotificationRecipientUsers,
    getNotificationEmailForUser,
    dispatchNotification,
    notifyTicketEvent,
    notifyReadingEvent,
    notifyStatementChanges,
    notifyDocumentChanges,
    notifyAnnouncement,
    drainNotificationDeliveries,
  };
}
