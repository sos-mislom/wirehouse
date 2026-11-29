export type CommentDraft = { content: string; audience: "internal" | "client" };
export function snapshotComment(
  draft: CommentDraft,
  role: string,
): CommentDraft {
  return {
    content: draft.content,
    audience: role === "tenant" ? "client" : draft.audience,
  };
}
export function clearSubmittedComment(
  current: CommentDraft,
  submitted: CommentDraft,
): CommentDraft {
  return current.content === submitted.content &&
    current.audience === submitted.audience
    ? { ...current, content: "" }
    : current;
}
