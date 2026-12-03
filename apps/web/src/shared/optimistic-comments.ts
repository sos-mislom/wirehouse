import type { ChatMessage, TicketComment } from "./types";

export type PendingComment = {
  clientId: string;
  owner: string;
  ticketNumber: string;
  comment: TicketComment;
  status: "sending" | "failed" | "queued" | "sent";
};
export type LocalCommentState = { clientId?: string; clientStatus?: PendingComment["status"] };

export function mergePendingComments(comments: TicketComment[], pending: PendingComment[], ticketId: string) {
  const result: (TicketComment & LocalCommentState)[] = [...comments];
  const matched = new Set<string>();
  for (const item of pending.filter((item) => item.comment.ticketId === ticketId)) {
    const exact = result.find((comment) => comment.id === item.comment.id);
    const queued = item.status === "queued" && result.find((comment) =>
      !matched.has(comment.id) && !comment.id.startsWith("pending-") &&
      comment.authorId === item.comment.authorId && comment.content === item.comment.content &&
      comment.audience === item.comment.audience && Date.parse(comment.createdAt) >= Date.parse(item.comment.createdAt) - 5000);
    if (exact) { matched.add(exact.id); continue; }
    if (queued) { matched.add(queued.id); continue; }
    result.push({ ...item.comment, clientId: item.clientId, clientStatus: item.status });
  }
  return result.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function mergePendingChat(messages: ChatMessage[], pending: PendingComment[], ticketIds: string[]) {
  const visibleTickets = new Set(ticketIds);
  const result: (ChatMessage & LocalCommentState)[] = messages.filter(message => visibleTickets.has(message.ticketId));
  const matched = new Set<string>();
  for (const item of pending.filter((item) => visibleTickets.has(item.comment.ticketId))) {
    const exact = result.find((message) => message.id === item.comment.id);
    const queued = item.status === "queued" && result.find((message) =>
      !matched.has(message.id) && !message.id.startsWith("pending-") && message.direction === "outgoing" &&
      message.ticketId === item.comment.ticketId && message.content === item.comment.content &&
      message.audience === item.comment.audience && Date.parse(message.createdAt) >= Date.parse(item.comment.createdAt) - 5000);
    if (exact) { matched.add(exact.id); continue; }
    if (queued) { matched.add(queued.id); continue; }
    result.push({ ...item.comment, authorName: item.comment.authorName ?? "", direction: "outgoing", ticketNumber: item.ticketNumber,
      clientId: item.clientId, clientStatus: item.status });
  }
  return result.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
