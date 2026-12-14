import {
  createTicketWorkflow,
  guardTicketTransition,
} from "../domain/ticket-workflow.js";
import { contextCan } from "../domain/context-access.js";
import { assertSourceContextActive } from "../domain/accounting-lifecycle.js";
import {
  canReadDocument,
  registerExistingDocument,
  removeExistingDocument,
} from "../domain/documents.js";
import { LeasesDatabase } from "./leases.js";
import {
  resolveNewTicketType,
  validateCustomFields,
  validateTicketTypeValues,
} from "../domain/ticket-catalog.js";
import {
  canReadCommentAudience,
  resolveCommentAudience,
} from "../domain/comment-audience.js";
import { canDispatchTicket } from "../domain/ticket-routing.js";
import { canPlanTicketWork } from "../domain/ticket-work-requirements.js";
import { businessError } from "../domain/accounting.js";
import { nextVersionTime } from "../domain/version-time.js";
import {
  initializeTicketSla,
  synchronizeTicketSla,
  changeTicketDeadline,
  applyPrioritySla,
} from "../domain/ticket-sla.js";
import {
  addHours,
  buildChecklistItems,
  clone,
  compareComments,
  compareTickets,
  createChangeResult,
  isOpenTicket,
  createId,
  nowIso,
  ticketSlaHoursByPriority,
} from "./constants.js";

function countsByTicket(rows, visible = (_row) => true) {
  const counts = new Map();
  for (const row of rows)
    if (visible(row)) counts.set(row.ticket_id, (counts.get(row.ticket_id) ?? 0) + 1);
  return counts;
}

export class TicketsDatabase extends LeasesDatabase {
  listTickets(filters = {}) {
    const comments = countsByTicket(this.data.ticket_comments,
      row => !filters.actor || canReadCommentAudience(filters.actor, row));
    const attachments = countsByTicket(this.data.ticket_attachments);
    const rows = this.data.tickets
      .filter(ticket => !filters.id || ticket.id === filters.id)
      .filter((ticket) =>
        filters.propertyId ? ticket.property_id === filters.propertyId : true,
      )
      .filter((ticket) =>
        filters.status ? ticket.status === filters.status : true,
      )
      .filter((ticket) =>
        filters.tenantId ? ticket.tenant_id === filters.tenantId : true,
      )
      .map((ticket) => {
        const property = this.getPropertyById(ticket.property_id);
        const unit = this.getUnitById(ticket.unit_id);
        const tenant = ticket.tenant_id
          ? this.getTenantById(ticket.tenant_id)
          : null;
        const createdBy = this.getById("users", ticket.created_by);
        const assignedTo = ticket.assigned_to
          ? this.getById("users", ticket.assigned_to)
          : null;
        const commentCount = comments.get(ticket.id) ?? 0;
        const attachmentCount = attachments.get(ticket.id) ?? 0;

        return {
          ...ticket,
          property_name: property?.name ?? null,
          unit_number: unit?.number ?? null,
          tenant_name: tenant?.name ?? null,
          created_by_name: createdBy?.full_name ?? null,
          assigned_to_name: assignedTo?.full_name ?? null,
          comment_count: commentCount,
          attachment_count: attachmentCount,
          // Lists show the same status name as the ticket card ("На приёмке").
          work_state:
            this.data.ticket_workflows.find((w) => w.ticketId === ticket.id)
              ?.state ?? null,
        };
      })
      .sort(compareTickets);

    return clone(rows);
  }

  getTicket(id) {
    const ticket = this.getById("tickets", id);
    return ticket ? clone(ticket) : null;
  }

  createTicket(payload) {
    if (payload.status && !["new", "accepted"].includes(payload.status))
      throw new Error("Новая заявка должна пройти назначение и исполнение");
    const unit = this.requireUnit(payload.unitId);
    const property = this.requireProperty(unit.property_id);
    assertSourceContextActive(this, { propertyId: property.id, unitId: unit.id, tenantId: payload.tenantId, leaseId: payload.leaseId });
    const createdAt = nowIso();
    const type = resolveNewTicketType(this, payload);
    const slaHours =
      (type.snapshot.sla.completionMinutes[payload.priority] ??
        type.snapshot.sla.completionMinutes.medium) / 60;

    if (payload.tenantId) {
      this.requireTenant(payload.tenantId);
    }

    if (payload.assignedTo) {
      const assignee = this.getById("users", payload.assignedTo);
      if (!assignee) {
        throw new Error("Assigned user not found");
      }
    }

    const record = {
      id: createId(),
      number: this.buildTicketNumber(),
      unit_id: unit.id,
      property_id: property.id,
      tenant_id: payload.tenantId ?? null,
      created_by: payload.createdBy,
      assigned_to: payload.assignedTo ?? null,
      category: payload.category,
      priority: payload.priority,
      status: payload.status ?? "new",
      source_channel: payload.sourceChannel ?? "web",
      title: payload.title,
      description: payload.description,
      ticket_type_id: type.typeId,
      ticket_type_snapshot: type.snapshot,
      custom_fields: type.customFields,
      preferred_visit: payload.preferredVisit ?? null,
      sla_hours: slaHours,
      sla_due_at: payload.slaDueAt ?? addHours(new Date(createdAt), slaHours),
      equipment_id: payload.equipmentId ?? null,
      service_id: payload.serviceId ?? null,
      lease_id: payload.leaseId ?? null,
      maintenance_plan_id: payload.maintenancePlanId ?? null,
      maintenance_service_id: payload.maintenanceServiceId ?? null,
      work_logs: [],
      checklist_items:
        payload.checklistItems ??
        buildChecklistItems(payload.category, type.snapshot.checklist),
      created_at: createdAt,
      updated_at: createdAt,
      resolved_at: null,
      closed_at: null,
    };

    this.validateTicketPayload(record);
    this.data.tickets.push(record);
    const workflow=createTicketWorkflow(this, record);
    initializeTicketSla(this,record,workflow);
    this.data.ticket_history.push({
      id: createId(),
      ticket_id: record.id,
      type: "created",
      from_status: null,
      to_status: record.status,
      reason: payload.reason ?? null,
      created_by: payload.createdBy,
      created_at: createdAt,
    });
    return clone(record);
  }

  updateTicket(id, payload) {
    const current = this.getById("tickets", id);
    if (!current) {
      return null;
    }
    if(payload.updatedAt&&payload.updatedAt!==current.updated_at)throw Object.assign(new Error("Заявка изменилась. Обновите карточку"),{status:409,code:"VERSION_CONFLICT"});

    const nextUnitId = payload.unitId ?? current.unit_id;
    const unit = this.requireUnit(nextUnitId);
    const property = this.requireProperty(unit.property_id);
    const nextTenantId =
      payload.tenantId !== undefined ? payload.tenantId : current.tenant_id;

    if (nextTenantId) {
      this.requireTenant(nextTenantId);
    }

    if (payload.assignedTo !== undefined && payload.assignedTo !== null) {
      const assignee = this.getById("users", payload.assignedTo);
      if (!assignee) {
        throw new Error("Assigned user not found");
      }
    }

    const previousStatus = current.status;
    const previous = { ...current };
    const nextStatus = payload.status ?? current.status;
    const nextCategory = payload.category ?? current.category;
    const next = {
      ...current,
      unit_id: unit.id,
      property_id: property.id,
      tenant_id: nextTenantId,
      assigned_to:
        payload.assignedTo !== undefined
          ? payload.assignedTo
          : current.assigned_to,
      category: nextCategory,
      priority: payload.priority ?? current.priority,
      status: nextStatus,
      equipment_id:
        payload.equipmentId !== undefined
          ? payload.equipmentId
          : current.equipment_id,
      service_id:
        payload.serviceId !== undefined
          ? payload.serviceId
          : current.service_id,
      lease_id:
        payload.leaseId !== undefined ? payload.leaseId : current.lease_id,
      source_channel: payload.sourceChannel ?? current.source_channel,
      title: payload.title ?? current.title,
      description: payload.description ?? current.description,
      sla_hours:
        payload.slaHours !== undefined
          ? Number(payload.slaHours)
          : (current.sla_hours ??
            ticketSlaHoursByPriority[payload.priority ?? current.priority] ??
            ticketSlaHoursByPriority.medium),
      sla_due_at:
        payload.slaDueAt ??
        current.sla_due_at ??
        addHours(
          new Date(current.created_at),
          ticketSlaHoursByPriority[payload.priority ?? current.priority] ??
            ticketSlaHoursByPriority.medium,
        ),
      checklist_items:
        payload.resetChecklist === true ||
        !Array.isArray(current.checklist_items)
          ? buildChecklistItems(nextCategory, current.ticket_type_snapshot?.checklist)
          : current.checklist_items,
      updated_at: nextVersionTime(current.updated_at),
      resolved_at: !isOpenTicket(nextStatus)
        ? (current.resolved_at ?? nowIso())
        : nextStatus === "closed"
          ? (current.resolved_at ?? nowIso())
          : null,
      closed_at:
        nextStatus === "closed" ? (current.closed_at ?? nowIso()) : null,
    };
    const reclass =
      next.category !== current.category ||
      next.property_id !== current.property_id ||
      (payload.ticketTypeId !== undefined &&
        payload.ticketTypeId !== current.ticket_type_id);
    const values = {
      unitId: next.unit_id,
      category: next.category,
      description: next.description,
      equipmentId: next.equipment_id,
      serviceId: next.service_id,
      customFields:
        payload.customFields ?? (reclass ? {} : (current.custom_fields ?? {})),
      preferredVisit:
        payload.preferredVisit !== undefined
          ? payload.preferredVisit
          : (current.preferred_visit ?? null),
    };
    if (reclass || payload.resetChecklist === true) {
      const workflow = this.data.ticket_workflows.find(row => row.ticketId === current.id);
      if (current.maintenance_plan_id || workflow?.approvedVersion != null || workflow?.estimateId ||
          current.checklist_items?.some(item => item.completed))
        throw businessError("Нельзя заменить регламент, согласованные условия или выполненные пункты", 409);
      if (payload.resetChecklist === true) {
        const editor = this.getById("users", payload.updatedBy);
        if (!workflow || !canPlanTicketWork(this, editor, current, workflow))
          throw businessError("Изменение плана этой заявки недоступно", 403);
        if (!payload.updatedAt || !payload.reason?.trim())
          throw businessError("Для сброса плана укажите причину и версию заявки", 400);
        this.audit(editor, "ticket_checklist_reset", "tickets", current.id, {
          before: current.checklist_items, after: next.checklist_items, reason: payload.reason,
        });
      }
    }
    if (reclass) {
      const actor = payload.updatedBy
        ? this.getById("users", payload.updatedBy)
        : null;
      if (actor && !["admin", "manager"].includes(actor.role))
        throw Object.assign(new Error("Тип заявки изменяет управляющий"), {
          status: 403,
          code: "FORBIDDEN",
        });
      const type = resolveNewTicketType(
        this,
        { ...values, ticketTypeId: payload.ticketTypeId ?? undefined },
        { creation: false },
      );
      next.ticket_type_id = type.typeId;
      next.ticket_type_snapshot = type.snapshot;
      next.custom_fields = type.customFields;
      next.checklist_items = buildChecklistItems(nextCategory, type.snapshot.checklist);
    } else if (current.ticket_type_snapshot) {
      next.custom_fields = validateTicketTypeValues(
        current.ticket_type_snapshot,
        values,
        { creation: false },
      );
    } else if (payload.customFields !== undefined) {
      next.custom_fields = validateCustomFields([], payload.customFields);
    }
    next.preferred_visit = values.preferredVisit;

    if (
      nextStatus !== previousStatus &&
      ["completed", "resolved", "closed"].includes(next.status) &&
      next.checklist_items.some((item) => item.required && !item.completed)
    )
      throw new Error(
        next.maintenance_plan_id
          ? "Завершите обязательный чек-лист ППР"
          : "Завершите обязательные пункты чек-листа",
      );
    this.validateTicketPayload(next);
    const actor=payload.updatedBy?this.getById("users",payload.updatedBy):null;
    if(actor&&current.status!==next.status&&["waiting_tenant","deferred"].includes(next.status)&&!payload.reason?.trim())throw Object.assign(new Error("Укажите причину приостановки или переноса"),{status:400,code:"PAUSE_REASON_REQUIRED"});
    const priorityChanged = current.priority !== next.priority;
    if (priorityChanged) {
      if (actor && !canDispatchTicket(this, actor, current))
        throw businessError("Приоритет меняет диспетчер объекта", 403, "FORBIDDEN");
      if (!isOpenTicket(current.status))
        throw businessError("Приоритет завершённой заявки менять нельзя", 409, "TICKET_PRIORITY_LOCKED");
      next.updated_at = nextVersionTime(current.updated_at);
    }
    changeTicketDeadline(this,current,next,payload,actor);
    guardTicketTransition(this, current, next, payload);
    const automaticDeadline = priorityChanged && payload.slaDueAt === undefined && payload.slaHours === undefined;
    if (priorityChanged) applyPrioritySla(this, current, next, automaticDeadline);
    Object.assign(current, next);
    if (current.status !== previousStatus) {
      this.data.ticket_history.push({
        id: createId(),
        ticket_id: current.id,
        type: payload.reopenReason ? "reopened" : "status_changed",
        from_status: previousStatus,
        to_status: current.status,
        reason: payload.reopenReason ?? payload.reason ?? null,
        created_by: payload.updatedBy ?? null,
        created_at: nowIso(),
      });
    }
    const userName = (id) =>
      id
        ? (this.getById("users", id)?.full_name ?? "Сотрудник")
        : "Не назначен";
    const categories = {
      gates_ramps: "Ворота, рампы и доки",
      electrical: "Электрика",
      plumbing: "Вода и сантехника",
      heating: "Отопление и температура",
      security: "Охрана, камеры и доступ",
      territory: "Территория, дороги и освещение",
      loading_equipment: "Погрузочное оборудование",
      ventilation: "Вентиляция и климат",
      maintenance: "Эксплуатация",
      billing: "Биллинг",
      access: "Доступ",
      damage: "Повреждение",
      cleaning: "Уборка",
      other: "Прочее",
    };
    const priorities = {
      low: "Низкий",
      medium: "Средний",
      high: "Высокий",
      urgent: "Критичный",
    };
    const changes = [
      [
        "assignment_changed",
        previous.assigned_to !== current.assigned_to,
        `${userName(previous.assigned_to)} → ${userName(current.assigned_to)}`,
      ],
      [
        "category_changed",
        previous.category !== current.category,
        `${categories[previous.category]} → ${categories[current.category]}`,
      ],
      [
        "ticket_type_changed",
        previous.category === current.category &&
          previous.ticket_type_id !== current.ticket_type_id,
        `${previous.ticket_type_snapshot?.title ?? categories[previous.category]} → ${current.ticket_type_snapshot?.title ?? categories[current.category]}`,
      ],
      [
        "priority_changed",
        previous.priority !== current.priority,
        `${priorities[previous.priority]} → ${priorities[current.priority]}`,
      ],
      [
        automaticDeadline ? "sla_recalculated" : "sla_changed",
        previous.sla_hours !== current.sla_hours ||
          previous.sla_due_at !== current.sla_due_at,
        `${previous.sla_hours} ч, ${previous.sla_due_at} → ${current.sla_hours} ч, ${current.sla_due_at}`,
      ],
    ];
    for (const [type, changed, reason] of changes) {
      if (!changed) continue;
      this.data.ticket_history.push({
        id: createId(),
        ticket_id: current.id,
        type,
        from_status: null,
        to_status: null,
        reason: type==="sla_changed"&&payload.reason ? `${reason} · ${payload.reason}` : reason,
        created_by: payload.updatedBy ?? null,
        created_at: current.updated_at,
      });
    }
    synchronizeTicketSla(this,current,this.data.ticket_workflows.find(row=>row.ticketId===current.id),{actor,action:current.assigned_to!==previous.assigned_to?"assign":current.status==="in_progress"?"start":current.status==="completed"?"submit":"",reason:payload.reason,at:current.updated_at});
    return clone(current);
  }

  listTicketHistory(ticketId, actor) {
    const seeFiles = actor && contextCan(this, actor, "documents.read", "tickets", ticketId);
    const events = this.data.ticket_history.filter(event =>
      event.ticket_id === ticketId && (!actor || seeFiles || !["attachment_added", "attachment_removed"].includes(event.type)),
    );
    if (actor) {
      for (const comment of this.listTicketComments(ticketId, actor)) {
        events.push({
          id: "comment-" + comment.id, type: "comment_added", ticket_id: ticketId,
          created_by: comment.author_id, created_at: comment.created_at,
          from_status: null, to_status: null, reason: comment.content,
        });
      }
      if (seeFiles) {
        const ids = new Set(this.data.document_links
          .filter(link => link.entityType === "tickets" && link.entityId === ticketId)
          .map(link => link.documentId));
        for (const id of ids) {
          if (!canReadDocument(this, actor, id)) continue;
          const doc = this.getById("entity_documents", id);
          events.push(this.attachmentHistoryEvent({
            id: doc.id, ticket_id: ticketId, file_name: doc.name,
            uploaded_by: doc.uploadedBy, created_at: doc.createdAt,
          }));
        }
      }
    }
    const rows = events
      .map((event) => {
        const author = event.created_by
          ? this.getById("users", event.created_by)
          : null;
        return {
          ...event,
          created_by_name: author?.full_name ?? null,
        };
      })
      .sort(compareComments);

    return clone(rows);
  }

  updateTicketChecklistItem(ticketId, itemId, payload) {
    const ticket = this.getById("tickets", ticketId);
    if (!ticket) {
      return null;
    }

    if (!Array.isArray(ticket.checklist_items)) {
      ticket.checklist_items = buildChecklistItems(ticket.category, ticket.ticket_type_snapshot?.checklist);
    }

    const item = ticket.checklist_items.find((entry) => entry.id === itemId);
    if (!item) {
      return null;
    }

    if (
      ["awaiting_acceptance", "accepted", "closed"].includes(
        this.data.ticket_workflows.find((w) => w.ticketId === ticketId)?.state,
      )
    )
      throw new Error("Сначала верните результат в работу");
    const completed = Boolean(payload.completed);
    item.completed = completed;
    item.completed_at = completed ? nowIso() : null;
    item.completed_by = completed ? payload.completedBy : null;
    item.completed_by_name = completed
      ? (this.getById("users", payload.completedBy)?.full_name ?? null)
      : null;
    ticket.updated_at = nextVersionTime(ticket.updated_at);

    return clone(item);
  }

  readChatComments(actor, { tenantId, ticketId }) {
    const visible = this.data.tickets.filter(ticket =>
      (ticketId ? ticket.id === ticketId : ticket.tenant_id === tenantId) &&
      contextCan(this, actor, "workspace.read", "tickets", ticket.id));
    if (!visible.length) return null;
    return visible.flatMap(ticket => this.listTicketComments(ticket.id, actor)).sort(compareComments);
  }

  listTicketComments(ticketId, actor) {
    const rows = this.data.ticket_comments
      .filter((comment) => comment.ticket_id === ticketId)
      .filter((comment) => !actor || canReadCommentAudience(actor, comment))
      .map((comment) => {
        const author = this.getById("users", comment.author_id);
        return {
          ...comment,
          author_name: author?.full_name ?? null,
          author_role: author?.role ?? null,
        };
      })
      .sort(compareComments);

    return clone(rows);
  }

  createTicketComment(payload) {
    const ticket = this.getTicket(payload.ticketId);
    if (!ticket) {
      throw new Error("Ticket not found");
    }

    const author = this.getById("users", payload.authorId);
    if (!author) {
      throw new Error("Author not found");
    }

    const record = {
      id: createId(),
      ticket_id: payload.ticketId,
      author_id: payload.authorId,
      source_channel: payload.sourceChannel ?? "web",
      audience: resolveCommentAudience(author, payload.audience),
      content: payload.content,
      created_at: nowIso(),
    };

    this.data.ticket_comments.push(record);

    const storedTicket = this.getById("tickets", payload.ticketId);
    if (storedTicket && record.audience === "client") {
      storedTicket.updated_at = nowIso();
    }

    return clone(record);
  }

  listTicketAttachments(ticketId) {
    return clone(
      this.data.ticket_attachments
        .filter((attachment) => attachment.ticket_id === ticketId)
        .sort((left, right) =>
          String(right.created_at).localeCompare(String(left.created_at)),
        ),
    );
  }

  getTicketAttachment(id) {
    const attachment = this.getById("ticket_attachments", id);
    return attachment ? clone(attachment) : null;
  }

  createTicketAttachment(payload) {
    const ticket = this.getTicket(payload.ticketId);
    if (!ticket) {
      throw new Error("Ticket not found");
    }

    const uploader = this.getById("users", payload.uploadedBy);
    if (!uploader) {
      throw new Error("Uploader not found");
    }

    const record = {
      id: createId(),
      ticket_id: payload.ticketId,
      file_name: payload.fileName,
      stored_name: payload.storedName,
      mime_type: payload.mimeType,
      size_bytes: Number(payload.sizeBytes),
      media_type: payload.mediaType,
      note: payload.note ?? "",
      uploaded_by: payload.uploadedBy,
      uploaded_by_name: uploader.full_name,
      created_at: nowIso(),
    };

    this.data.ticket_attachments.push(record);
    registerExistingDocument(this, "tickets", record);

    const storedTicket = this.getById("tickets", payload.ticketId);
    if (storedTicket) {
      storedTicket.updated_at = nowIso();
    }

    return clone(record);
  }

  attachmentHistoryEvent(attachment) {
    return {
      id: "attachment-" + attachment.id, ticket_id: attachment.ticket_id, type: "attachment_added",
      from_status: null, to_status: null, reason: attachment.file_name,
      created_by: attachment.uploaded_by, created_at: attachment.created_at,
    };
  }

  deleteTicketAttachment(id, actorId) {
    const current = this.getById("ticket_attachments", id);
    if (!current) {
      return { result: createChangeResult(0), attachment: null };
    }

    removeExistingDocument(this, id);
    this.data.ticket_history.push(this.attachmentHistoryEvent(current), {
      id: createId(), ticket_id: current.ticket_id, type: "attachment_removed",
      from_status: null, to_status: null, reason: current.file_name, created_by: actorId ?? null, created_at: nowIso(),
    });
    this.data.ticket_attachments = this.data.ticket_attachments.filter(
      (attachment) => attachment.id !== id,
    );
    const ticket = this.getById("tickets", current.ticket_id);
    if (ticket) {
      ticket.updated_at = nowIso();
    }
    return { result: createChangeResult(1), attachment: clone(current) };
  }
}
