import { hasPermission } from "../../../../packages/contracts/src/permissions.ts";
import { canReadCommentAudience } from "../domain/comment-audience.js";
import { grants, visibleTicket } from "./read-access-sql.js";

export async function readChatComments(client, actor, { tenantId, ticketId }) {
  if (!hasPermission(actor, "workspace.read")) return null;
  const { rows } = await client.query(
    `${grants}
     SELECT c.id, c.ticket_id, c.author_id, c.source_channel, c.content, c.audience, c.created_at,
            author.full_name AS author_name, author.role AS author_role
     FROM warehouse.tickets t
     LEFT JOIN warehouse.ticket_workflows w ON w.ticket_id=t.id
     LEFT JOIN warehouse.ticket_comments c ON c.ticket_id=t.id AND ($6 OR c.audience='client')
     LEFT JOIN warehouse.users author ON author.id=c.author_id
     WHERE ${ticketId ? "t.id" : "t.tenant_id"}=$5 AND ${visibleTicket}
     ORDER BY c.created_at, c._sequence`,
    [actor.id, actor.role, new Date().toISOString().slice(0,10), "workspace.read",
      ticketId ?? tenantId, canReadCommentAudience(actor, { audience: "internal" })],
  );
  // A visible ticket with no readable messages still opens an empty conversation.
  return rows.length ? rows.filter(row => row.id !== null) : null;
}
