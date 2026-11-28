type Comment = { id: string; content: string; createdAt: string };
type Target = { message?: string; createdAt?: string };

/** Inbox previews are capped at 240 characters; later replies cannot match an older event. */
export function notificationCommentTarget(comments: Comment[], target: Target) {
  const eventTime = target.createdAt ? Date.parse(target.createdAt) : null;
  if (eventTime !== null && !Number.isFinite(eventTime)) return null;
  const eligible = comments
    .filter((comment) => {
      if (eventTime !== null && Date.parse(comment.createdAt) > eventTime)
        return false;
      return (
        !target.message ||
        comment.content === target.message ||
        (target.message.length === 240 &&
          comment.content.startsWith(target.message))
      );
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return eligible[0]?.id ?? null;
}
