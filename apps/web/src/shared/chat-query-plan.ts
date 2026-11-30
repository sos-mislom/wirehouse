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

export function chatMessagesFromSnapshots(
  targets: Ticket[],
  snapshots: { data?: { items: TicketComment[] } }[],
  tenant: boolean,
): ChatMessage[] {
  return targets.flatMap((ticket, index) =>
    (snapshots[index]?.data?.items ?? []).map(comment => ({
      id: comment.id,
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      authorName: comment.authorName ?? '—',
      authorRole: comment.authorRole,
      sourceChannel: comment.sourceChannel,
      audience: comment.audience,
      content: comment.content,
      createdAt: comment.createdAt,
      direction: (tenant ? comment.authorRole === 'tenant' : comment.authorRole !== 'tenant')
        ? 'outgoing' as const : 'incoming' as const,
    })),
  ).sort((a,b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}
