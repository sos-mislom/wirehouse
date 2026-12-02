import { z } from "zod";
import { identity, label, note } from "./accounting.ts";
import { MAX_WORK_AMOUNT } from "./operations-platform.ts";
const timestamp = z.iso.datetime({ offset: true });
const reason = note.refine((v) => v.length > 0, "Укажите причину");
const dispatchCategory = z.enum([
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
]);
export const teamInput = z.strictObject({
  propertyId: identity,
  name: label,
  memberIds: z
    .array(identity)
    .max(100)
    .refine((v) => new Set(v).size === v.length),
  active: z.boolean(),
  updatedAt: timestamp.nullable(),
});
export const dispatchRuleInput = z.strictObject({
  propertyId: identity,
  category: dispatchCategory,
  teamId: identity,
  reviewerId: identity,
  active: z.boolean(),
  updatedAt: timestamp.nullable(),
});
export type ServiceTeam = z.infer<typeof teamInput> & {
  id: string;
  updatedAt: string;
  createdAt: string;
};
export type DispatchRule = z.infer<typeof dispatchRuleInput> & {
  id: string;
  updatedAt: string;
  createdAt: string;
};
export const documentEntity = z.enum([
  "properties",
  "buildings",
  "units",
  "equipment",
  "leases",
  "personal_accounts",
  "tickets",
  "meters",
  "maintenance_plans",
]);
export const documentLink = z.strictObject({
  entityType: documentEntity,
  entityId: identity,
  phase: z.enum(["general", "before", "after"]).default("general"),
});
export const documentInput = z.strictObject({
  name: label,
  category: z.enum(["contract", "act", "instruction", "photo", "other"]),
  links: z.array(documentLink).min(1).max(20),
  fileName: label,
  mimeType: label,
  contentBase64: z.string().min(4).max(17_000_000),
  accessLevel: z.enum(["context", "staff"]).default("context"),
  capturedAt: timestamp.nullable().default(null),
  captureLocalTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/).nullable().default(null),
  issuedOn:z.iso.date().nullable().default(null),
});
export const documentVersionInput = documentInput.omit({ links: true }).extend({
  updatedAt: timestamp,
  reason,
});
export const documentAccessInput = z.strictObject({});
export const externalDocumentInput = documentInput.omit({ fileName: true, contentBase64: true }).extend({
  storageKey: z.string().min(1).max(512).regex(/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/).refine((s) => !s.split("/").includes("..")),
  sizeBytes: z.number().int().min(1).max(1024 * 1024 * 1024),
});
export const sourceDocumentInput = documentInput.omit({links:true}).extend({
  externalId:z.string().min(1).max(100).regex(/^[a-zA-Z0-9_:-]+$/),
  version:z.number().int().positive(),
  issuedOn:z.iso.date(),
  category:z.enum(["contract","appendix","invoice","act","payment","receipt","instruction","other"]),
  links:z.array(z.strictObject({entityType:z.enum(["properties","units","leases","personal_accounts","meters"]),externalId:identity})).min(1).max(20),
});
export const termsInput = z
  .strictObject({
    updatedAt: timestamp,
    paid: z.boolean(),
    amount: z.number().finite().min(0).max(MAX_WORK_AMOUNT),
    accountId: identity.nullable(),
    requireBeforePhoto: z.boolean(),
    requireAfterPhoto: z.boolean(),
  })
  .refine(
    (v) => (v.paid ? v.amount > 0 && v.accountId !== null : v.amount === 0),
    "Для платной работы нужны сумма и ЛС; для бесплатной сумма должна быть нулевой",
  );
export const decisionInput = z
  .strictObject({
    updatedAt: timestamp,
    action: z.enum([
      "approve",
      "acknowledge",
      "decline",
      "start",
      "pause",
      "resume",
      "submit",
      "accept",
      "return",
      "close",
      "refuse",
      "confirm_payment",
      "revoke_payment",
    ]),
    reason: note.default(""),
  })
  .refine(
    (v) =>
      !["decline", "pause", "return", "refuse", "confirm_payment", "revoke_payment"].includes(v.action) ||
      v.reason.trim().length > 0,
    "Укажите причину",
  );
export type TicketTermsInput = z.infer<typeof termsInput>;
export const readingPeriodInput = z
  .strictObject({
    propertyId: identity,
    name: label,
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    photoRequired: z.boolean(),
    thresholdPercent: z.number().finite().min(1).max(10000),
  })
  .refine(
    (v) =>
      v.endsOn >= v.startsOn && v.startsOn.slice(0, 7) === v.endsOn.slice(0, 7),
    "Период ввода должен быть внутри одного месяца",
  );
export const readingInput = z.strictObject({
  meterId: identity,
  periodId: identity,
  accountId: identity.nullable(),
  photoDocumentId: identity.nullable(),
  value: z.number().finite().min(0).max(1e12),
});
export const readingWithPhotoInput = readingInput.omit({ photoDocumentId: true }).extend({
  photo: documentInput.pick({ fileName: true, mimeType: true, contentBase64: true,
    capturedAt: true, captureLocalTime: true }),
});
export const readingReviewInput = z.strictObject({
  updatedAt: timestamp,
  accepted: z.boolean(),
  reason: note,
});
export const readingPhotoCorrectionInput = z.strictObject({
  updatedAt: timestamp,
  photoDocumentId: identity,
  reason,
});
export const readingPhotoCorrectionUploadInput = readingPhotoCorrectionInput.omit({photoDocumentId:true}).extend({
  photo: readingWithPhotoInput.shape.photo,
});
export const maintenanceChangeInput = z.strictObject({
  updatedAt: timestamp,
  toDate: timestamp.nullable(),
  reason,
  remark: note,
});
export const participantInput = z.strictObject({
  fullName: label,
  email: z.email(),
  phone: z.string().regex(/^\+?[\d ()-]{10,25}$/),
  password: z.string().min(10).max(256),
});
export type DocumentLink = {
  id: string;
  documentId: string;
  entityType: z.infer<typeof documentEntity>;
  entityId: string;
  phase: "general" | "before" | "after";
  revision: number | null;
  createdAt: string;
};
export type EntityDocument = {
  id: string;
  propertyId: string;
  name: string;
  category: string;
  mimeType: string;
  sizeBytes: number | null;
  url: string | null;
  uploadedBy: string|null;
  authorName?:string|null;
  familyId?: string;
  version?: number;
  previousVersionId?: string | null;
  versionReason?: string | null;
  source?: "site" | "one_c";
  sourceId?: string | null;
  sourceExternalId?: string | null;
  sourceVersion?: number | null;
  accessLevel?: "context" | "staff";
  sha256?: string | null;
  capturedAt?: string | null;
  captureLocalTime?: string|null;
  issuedOn?:string|null;
  external?: boolean;
  createdAt: string;
  updatedAt: string;
  links: DocumentLink[];
};
export type TicketWorkflow = {
  teamName?: string | null;
  reviewerName?: string | null;
  teamId: string | null;
  reviewerId: string | null;
  ticketId: string;
  accountId: string | null;
  estimateId: string | null;
  paid: boolean;
  amount: number;
  requireBeforePhoto: boolean;
  requireAfterPhoto: boolean;
  termsVersion: number;
  approvedVersion: number | null;
  resultVersion: number;
  state: string;
  pauseReason: string | null;
  approvalBy: string | null;
  acceptanceBy: string | null;
  updatedAt: string;
};
export type TicketDecision = {
  id: string;
  ticketId: string;
  action: string;
  actorId: string;
  actorName?: string | null;
  reason: string;
  termsVersion: number;
  resultVersion: number;
  createdAt: string;
};
export type WorkPayment = {
  status: "unconfirmed" | "confirmed" | "previous_terms" | "revoked";
  confirmation: null | {
    id: string;
    amount: number;
    currency: "RUB";
    accountId: string;
    termsVersion: number;
    reference: string;
    confirmedBy: string;
    confirmedByName: string | null;
    confirmedAt: string;
    revokedAt: string | null;
    revokedByName: string | null;
    revocationReason: string | null;
  };
};
export type WorkContact = {
  role: "requester" | "executor" | "reviewer";
  name: string;
  phone: string | null;
  email: string | null;
};
export type ReadingPeriod = z.infer<typeof readingPeriodInput> & {
  id: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};
export type ReadingSubmission = z.infer<typeof readingInput> & {
  rawDelta?:number;
  consumption?:number;
  id: string;
  propertyId: string;
  submittedBy: string;
  reviewedBy: string | null;
  status: "pending" | "accepted" | "rejected";
  reason: string | null;
  previous: number;
  anomaly: boolean;
  sourceId: string | null;
  outboxId: string | null;
  /** Authenticated source ACK with matching native posting facts; absent on older APIs. */
  accountingTransferredAt?: string | null;
  /** Delivery is independent of engineer acceptance; additive for older clients. */
  accountingStatus?: "not_required" | "not_accepted" | "pending" | "failed" | "unconfirmed" | "transferred";
  /** Safe adapter error, only for the current authorized meter reviewer. */
  accountingError?: { code: string; message: string; field?: string } | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  photoCorrections?: {
    id: string;
    previousPhotoDocumentId: string | null;
    photoDocumentId: string;
    reason: string;
    correctedAt: string;
    correctedBy: string | null;
    actorName: string | null;
  }[];
};
export const businessWorkflowContracts = [
  {
    method: "POST",
    path: /^\/api\/dispatch\/teams(?:\/[a-zA-Z0-9-]+)?$/,
    schema: teamInput,
  },
  {
    method: "POST",
    path: /^\/api\/dispatch\/rules(?:\/[a-zA-Z0-9-]+)?$/,
    schema: dispatchRuleInput,
  },
  { method: "POST", path: /^\/api\/documents$/, schema: documentInput },
  { method: "POST", path: /^\/api\/documents\/external$/, schema: externalDocumentInput },
  { method: "POST", path: /^\/api\/documents\/[a-zA-Z0-9-]+\/versions$/, schema: documentVersionInput },
  { method: "POST", path: /^\/api\/documents\/[a-zA-Z0-9-]+\/access$/, schema: documentAccessInput },
  { method:"POST",path:/^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/documents$/,schema:sourceDocumentInput },
  {
    method: "POST",
    path: /^\/api\/tickets\/[a-zA-Z0-9-]+\/workflow\/terms$/,
    schema: termsInput,
  },
  {
    method: "POST",
    path: /^\/api\/tickets\/[a-zA-Z0-9-]+\/workflow\/decision$/,
    schema: decisionInput,
  },
  {
    method: "POST",
    path: /^\/api\/readings\/periods$/,
    schema: readingPeriodInput,
  },
  {
    method: "POST",
    path: /^\/api\/readings\/submissions$/,
    schema: readingInput,
  },
  {
    method: "POST",
    path: /^\/api\/readings\/submissions\/with-photo$/,
    schema: readingWithPhotoInput,
  },
  {
    method: "POST",
    path: /^\/api\/readings\/submissions\/[a-zA-Z0-9-]+\/review$/,
    schema: readingReviewInput,
  },
  {
    method: "PUT",
    path: /^\/api\/readings\/submissions\/[a-zA-Z0-9-]+\/photo$/,
    schema: z.union([readingPhotoCorrectionInput,readingPhotoCorrectionUploadInput]),
  },
  {
    method: "POST",
    path: /^\/api\/maintenance\/tickets\/[a-zA-Z0-9-]+\/change$/,
    schema: maintenanceChangeInput,
  },
  {
    method: "POST",
    path: /^\/api\/access\/participants$/,
    schema: participantInput,
  },
];
