import { z } from "zod";
import { identity, label } from "./accounting.ts";

// Integration grouping keys stay compatible. Product types have their own IDs.
export const legacyTicketCategories = [
  "gates_ramps",
  "electrical",
  "plumbing",
  "heating",
  "security",
  "territory",
  "loading_equipment",
  "ventilation",
  "maintenance",
  "billing",
  "access",
  "damage",
  "cleaning",
  "other",
] as const;
export const ticketBaseCategory = z.enum(legacyTicketCategories);
export const defaultTicketPriority = "medium";
export const ticketPriorities = ["urgent", "high", "medium", "low"] as const;
const minutes = z.number().int().min(1).max(525600);
export const ticketSlaPolicy = z.strictObject({
  calendar: z.literal("24x7"),
  reactionMinutes: z.strictObject({
    urgent: minutes,
    high: minutes,
    medium: minutes,
    low: minutes,
  }),
  completionMinutes: z.strictObject({
    urgent: minutes,
    high: minutes,
    medium: minutes,
    low: minutes,
  }),
  pauseStates: z
    .array(
      z.enum(["paused", "awaiting_approval", "awaiting_acceptance", "refused"]),
    )
    .max(4)
    .refine(
      (values) => new Set(values).size === values.length,
      "Статусы не должны повторяться",
    ),
  escalateReaction: z.boolean(),
  escalateCompletion: z.boolean(),
});
const fieldKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,47}$/)
  .refine(
    (value) =>
      ![
        "constructor",
        "prototype",
        "__proto__",
        "status",
        "role",
        "permissions",
        "amount",
        "payment",
        "approval",
      ].includes(value),
    "Используйте другое имя поля",
  );
const commonField = { key: fieldKey, title: label, required: z.boolean() };
export const ticketFieldDefinition = z.discriminatedUnion("type", [
  z.strictObject({
    ...commonField,
    type: z.literal("text"),
    maxLength: z.number().int().min(1).max(10000),
  }),
  z
    .strictObject({
      ...commonField,
      type: z.literal("number"),
      min: z.number().finite().nullable(),
      max: z.number().finite().nullable(),
    })
    .refine(
      (value) =>
        value.min === null || value.max === null || value.min <= value.max,
      "Минимум не должен превышать максимум",
    ),
  z.strictObject({ ...commonField, type: z.literal("date") }),
  z.strictObject({ ...commonField, type: z.literal("boolean") }),
  z.strictObject({
    ...commonField,
    type: z.literal("choice"),
    options: z
      .array(label)
      .min(1)
      .max(50)
      .refine(
        (values) => new Set(values).size === values.length,
        "Варианты не должны повторяться",
      ),
  }),
]);
export const ticketCustomValues = z
  .record(
    fieldKey,
    z.union([
      z.string().max(10000),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ]),
  )
  .refine(
    (value) => Object.keys(value).length <= 30,
    "Слишком много дополнительных полей",
  );
export const ticketTypeInput = z
  .strictObject({
    propertyId: identity,
    title: label,
    baseCategory: ticketBaseCategory,
    active: z.boolean(),
    isDefault: z.boolean(),
    teamId: identity.nullable(),
    reviewerId: identity.nullable(),
    paid: z.boolean(),
    requireBeforePhoto: z.boolean(),
    requireAfterPhoto: z.boolean(),
    requireInitialPhoto: z.boolean(),
    requiredFields: z
      .array(
        z.enum([
          "description",
          "equipmentId",
          "serviceId",
          "initialComment",
          "preferredVisit",
        ]),
      )
      .max(5)
      .refine((values) => new Set(values).size === values.length),
    checklist: z.array(label).max(50),
    fields: z
      .array(ticketFieldDefinition)
      .max(30)
      .refine(
        (values) =>
          new Set(values.map((field) => field.key)).size === values.length,
        "Имена полей не должны повторяться",
      ),
    sla: ticketSlaPolicy,
    updatedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .refine(
    (value) => !value.isDefault || value.active,
    "Основной тип должен быть доступен",
  );
export const preferredVisitInput = z
  .strictObject({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .refine(
    (value) => Date.parse(value.from) <= Date.parse(value.to),
    "Окончание визита должно быть позже начала",
  );
export const initialTicketPhoto = z.strictObject({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  contentBase64: z
    .string()
    .min(1)
    .max(17 * 1024 * 1024),
  capturedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  captureLocalTime: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
    .nullable()
    .optional(),
});
export type TicketFieldDefinition = z.infer<typeof ticketFieldDefinition>;
export type TicketTypeInput = z.infer<typeof ticketTypeInput>;
export type TicketType = Omit<TicketTypeInput, "updatedAt"> & {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type TicketTypeSnapshot = Omit<
  TicketType,
  "active" | "isDefault" | "createdAt" | "updatedAt"
>;
export const ticketCatalogContracts = [
  {
    method: "POST",
    path: /^\/api\/ticket-types(?:\/[a-zA-Z0-9-]+)?$/,
    schema: ticketTypeInput,
  },
];
