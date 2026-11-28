import { contextCan, canSeeProperty } from "../domain/context-access.js";
import { config } from "../config.js";
import { canReadReadingNotification } from "../domain/notification-access.js";
export function createNotificationsService({ db, sendEmail, push = null }) {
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

  const dispatchNotification = async ({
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
    channels = config.notificationChannels,
  }) => {
    const uniqueRecipients = [
      ...new Map(recipients.map((user) => [user.id, user])).values(),
    ];
    const deliveryRows = [];
    for (const recipient of uniqueRecipients) {
      if (channels.includes("in_app")) {
        deliveryRows.push({
          channel: "in_app",
          userId: recipient.id,
          status: "delivered",
        });
      }
      if (channels.includes("email")) {
        deliveryRows.push({
          channel: "email",
          userId: recipient.id,
          email: getNotificationEmailForUser(recipient, tenantId),
          status:
            config.smtpHost && getNotificationEmailForUser(recipient)
              ? "pending"
              : "skipped",
          error: !getNotificationEmailForUser(recipient)
            ? "Email пользователя не указан"
            : config.smtpHost
              ? null
              : "SMTP is not configured",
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
      deliveries: deliveryRows,
    });

    // Push mirrors the in-app notification on the recipients' phones. It is
    // sent only after the transaction commits, so a rolled-back change never
    // produces a notification; delivery problems never fail the request.
    if (
      push?.enabled &&
      channels.includes("in_app") &&
      uniqueRecipients.length &&
      typeof db.afterCommit === "function"
    )
      // Not awaited: the HTTP answer must not wait for FCM/APNs.
      db.afterCommit(() => {
        void push
          .send({
            userIds: uniqueRecipients
              .filter((user) => user.id !== createdBy)
              .map((user) => user.id),
            title,
            body: message,
            data: { type, entityType, entityId },
          })
          .catch((error) =>
            console.error("Push notification failed", {
              message: error.message,
            }),
          );
      });

    await Promise.all(
      created.deliveries
        .filter(
          (delivery) =>
            delivery.channel === "email" &&
            delivery.status === "pending" &&
            delivery.recipient_email,
        )
        .map(async (delivery) => {
          try {
            const result = await sendEmail({
              to: delivery.recipient_email,
              subject: title,
              text: message,
            });
            db.updateNotificationDelivery(delivery.id, {
              status: "delivered",
              attempts: Number(delivery.attempts ?? 0) + 1,
              externalMessageId: result.messageId,
            });
          } catch (error) {
            db.updateNotificationDelivery(delivery.id, {
              status: "failed",
              attempts: Number(delivery.attempts ?? 0) + 1,
              error:
                error instanceof Error
                  ? error.message
                  : "Email delivery failed",
            });
          }
        }),
    );

    return created;
  };

  const notifyTicketEvent = async ({
    ticket,
    type,
    title,
    message,
    tone = "info",
    actor = null,
    includeTenant = true,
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
      recipients: getNotificationRecipientUsers({
        propertyId: ticket.propertyId ?? ticket.property_id,
        tenantId: ticket.tenantId ?? ticket.tenant_id,
        includeTenant,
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
  };
}
