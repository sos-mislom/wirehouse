import type { ChatMessage, Ticket, TicketComment } from './types';

export function chatThreadKey(ticket: Pick<Ticket, 'id' | 'tenantId'>): string {
  return ticket.tenantId || `ticket:${ticket.id}`;
}

export function chatQueryTickets(
  worker: boolean,
  tickets: Ticket[],
  selected: Ticket | null,
): Ticket[] {
  if (!worker) return tickets;
  const current = selected && tickets.find(ticket => ticket.id === selected.id);
  return current ? [current] : [];
}

export function chatHistoryPath(targets: Ticket[]): string {
  if (!targets.length) return "";
  if (targets.length === 1) return `/api/tickets/${encodeURIComponent(targets[0].id)}/comments`;
  const tenantId = targets[0].tenantId;
  return tenantId ? `/api/chat/comments?tenantId=${encodeURIComponent(tenantId)}` : "";
}

export function chatMessagesForTickets(
  targets: Ticket[],
  comments: TicketComment[],
  tenant: boolean,
  /** Whose screen this is: only their own messages sit on the right. */
  viewerId?: string,
): ChatMessage[] {
  const byId = new Map(targets.map(ticket => [ticket.id, ticket]));
  const messages: ChatMessage[] = [];
  for (const comment of comments) {
    const ticket = byId.get(comment.ticketId);
    if (!ticket) continue;
    messages.push({
      id: comment.id,
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      authorName: comment.authorName ?? '—',
      authorRole: comment.authorRole,
      sourceChannel: comment.sourceChannel,
      audience: comment.audience,
      content: comment.content,
      createdAt: comment.createdAt,
      direction: (viewerId && comment.authorId
        ? comment.authorId === viewerId
        : tenant ? comment.authorRole === 'tenant' : comment.authorRole !== 'tenant')
        ? 'outgoing' : 'incoming',
    });
  }
  return messages;
}
