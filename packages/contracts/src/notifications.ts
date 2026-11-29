import { z } from "zod";

export const optionalNotificationCategories = [
  "tickets",
  "messages",
  "readings",
  "billing",
  "documents",
  'announcements',
] as const;
export const notificationPreferenceInput = z
  .object({
    categories: z
      .object({
        tickets: z.object({ push: z.boolean(), email: z.boolean() }).strict(),
        messages: z.object({ push: z.boolean(), email: z.boolean() }).strict(),
        readings: z.object({ push: z.boolean(), email: z.boolean() }).strict(),
        billing: z.object({ push: z.boolean(), email: z.boolean() }).strict(),
        documents: z.object({ push: z.boolean(), email: z.boolean() }).strict(),
        announcements: z.object({push:z.boolean(),email:z.boolean()}).strict().default({push:true,email:true}),
      })
      .strict(),
  })
  .strict();
export type NotificationPreferences = z.infer<
  typeof notificationPreferenceInput
>;
export type NotificationDeliveryLogItem = {
  id: string;
  createdAt: string;
  type: string;
  channel: string;
  status: string;
  attempts: number;
  errorCode: string | null;
  finishedAt: string | null;
  outcomes: { provider: string; status: string; code?: string }[];
};
