import { z } from "zod";

export const announcementRoles = [
  "admin",
  "manager",
  "worker",
  "tenant",
  "owner",
] as const;
const ids = z
  .array(z.string().min(1).max(100))
  .max(500)
  .refine(
    (v) => new Set(v).size === v.length,
    "Удалите повторяющиеся значения",
  );
export const announcementFilters = z
  .object({
    buildingIds: ids.default([]),
    roles: z
      .array(z.enum(announcementRoles))
      .max(5)
      .refine((v) => new Set(v).size === v.length)
      .default([]),
    userIds: ids.default([]),
  })
  .strict();
export const announcementPreviewInput = z
  .object({
    propertyId: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(10000),
    content: z.string().trim().min(1).max(10000),
    audience: z.enum(["all", "staff", "tenants"]).default("all"),
    tone: z.enum(["info", "warning", "critical", "success"]).default("info"),
    expiresAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    filters: announcementFilters.default({
      buildingIds: [],
      roles: [],
      userIds: [],
    }),
  })
  .strict();
export const announcementContracts = [
  {
    method: "POST",
    path: /^\/api\/announcements\/preview$/,
    schema: announcementPreviewInput,
  },
];
export type AnnouncementFilters = z.infer<typeof announcementFilters>;
export type AnnouncementPreview = {
  hash: string;
  count: number;
  recipients: { id: string; fullName: string; role: string }[];
  truncated: boolean;
};
