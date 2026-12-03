import { z } from "zod";
import { sourceDeletionFields } from "./integration-operations.ts";
import { meterMeasurementUnitInput } from "./meter-measurements.ts";
import { leaseContractTypeInput } from "./lease-contract-type.ts";
export const identity = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
export const label = z.string().trim().min(1).max(300);
export const note = z.string().trim().max(10000);
export const environment = z.enum(["test", "production"]);
export const entityType = z.enum([
  "properties",
  "units",
  "tenants",
  "leases",
  "meters",
  "personal_accounts",
]);
const stamp = z.iso.datetime({ offset: true });
const date = z.iso.date();
export const sourceInput = z.strictObject({
  name: label,
  environment,
  active: z.boolean(),
  updatedAt: stamp.optional(),
});
export const accountInput = z
  .strictObject({
    sourceId: identity,
    externalId: label,
    leaseId: identity,
    number: label,
    validFrom: date,
    validTo: date.nullable(),
    status: z.enum(["active", "closed"]),
    updatedAt: stamp.optional(),
  })
  .refine(
    (v) => !v.validTo || v.validTo >= v.validFrom,
    "Конец периода раньше начала",
  );
export const linkInput = z.strictObject({
  sourceId: identity,
  entityType,
  externalId: label,
  localId: identity,
  version: z.number().int().nonnegative(),
  syncMode: z.enum(["master", "reference"]).optional(),
});
export const linkAuthorityInput = z.strictObject({ updatedAt: stamp });
// Accounting details are source facts. Optional fields keep older adapters
// compatible; the CRM must never derive tax, posting or payment from totals.
const statementMoney = z.union([
  z.number(),
  z.string().regex(/^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/).transform(Number),
]).pipe(z.number().finite().min(-1e12).max(1e12).refine(
  value => value === Number(value.toFixed(2)), "Сумма должна быть указана с точностью до копейки",
));
const minorUnits = (value: number) => Math.round(value * 100);

export const statementLineInput = z.strictObject({
  service: label,
  amount: statementMoney,
  externalId: label.optional(),
  status: z.string().trim().min(1).max(120).nullable().optional(),
  vatRate: z
    .union([
      z.number().finite().nonnegative().max(100),
      z.string().trim().min(1).max(100),
    ])
    .nullable()
    .optional(),
  vatAmount: statementMoney.nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});
export type StatementLine = z.infer<typeof statementLineInput>;
export const statementInput = z
  .strictObject({
    externalId: label,
    accountExternalId: label,
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    opening: statementMoney,
    charged: statementMoney,
    paid: statementMoney,
    closing: statementMoney,
    lines: z.array(statementLineInput).max(500),
    asOf: stamp,
    version: z.number().int().positive(),
  })
  .refine(
    (v) => {
      const ids = v.lines.flatMap((line) =>
        line.externalId ? [line.externalId] : [],
      );
      return new Set(ids).size === ids.length;
    },
    {
      message: "Внешние ID строк начисления не должны повторяться",
      path: ["lines"],
    },
  )
  .refine(
    (v) => minorUnits(v.opening) + minorUnits(v.charged) - minorUnits(v.paid) === minorUnits(v.closing),
    "Остаток не сходится с начислениями и оплатами",
  );
export const accountExchangeInput = z.strictObject({
  externalId: label,
  leaseExternalId: label,
  number: label,
  validFrom: date,
  validTo: date.nullable(),
  status: z.enum(["active", "closed"]),
  version: z.number().int().positive(),
});
// Only source-owned fields are accepted. Layout, availability and access rights
// stay in the operational contour. References always use this source's IDs.
const area = z.number().finite().positive().max(1e12);
export const propertyExchangeInput = z
  .strictObject({
    ...sourceDeletionFields,
    externalId: label,
    version: z.number().int().positive(),
    name: label,
    address: label,
    totalArea: area,
    rentableArea: z.number().finite().nonnegative().max(1e12),
    warehouseClass: z.enum(["A+", "A", "B+", "B", "C", "D"]),
  })
  .refine(
    (v) => v.rentableArea <= v.totalArea,
    "Арендуемая площадь больше общей",
  );
export const unitExchangeInput = z.strictObject({
  ...sourceDeletionFields,
  externalId: label,
  version: z.number().int().positive(),
  propertyExternalId: label,
  number: label,
  floor: z.number().int().min(-10).max(300),
  area,
  type: z.enum(["warm", "cold", "freezer", "open", "office"]),
  building: z.string().trim().max(300),
  entrance: z.string().trim().max(300),
});
export const tenantExchangeInput = z.strictObject({
  ...sourceDeletionFields,
  externalId: label,
  version: z.number().int().positive(),
  name: label,
  inn: z.string().regex(/^(\d{10}|\d{12})?$/),
  contactName: z.string().trim().max(300),
  phone: z.string().trim().max(100),
  email: z.union([z.literal(""), z.email()]),
});
export const leaseExchangeInput = z
  .strictObject({
    ...sourceDeletionFields,
    externalId: label,
    version: z.number().int().positive(),
    tenantExternalId: label,
    unitExternalId: label,
    contractNumber: label,
    contractType: leaseContractTypeInput.nullable().optional(),
    startDate: date,
    endDate: date,
    stage: z.enum([
      "draft",
      "formed",
      "sent",
      "signed",
      "active",
      "prolongation",
      "terminated",
    ]),
    ratePerSqm: z.number().finite().nonnegative().max(1e12),
    deposit: z.number().finite().nonnegative().max(1e12),
    indexationPct: z.number().finite().min(0).max(100),
  })
  .refine((v) => v.endDate >= v.startDate, "Конец договора раньше начала");
export const meterExchangeInput = z
  .strictObject({
    ...sourceDeletionFields,
    externalId: label,
    version: z.number().int().positive(),
    propertyExternalId: label,
    unitExternalId: label.nullable(),
    name: label,
    resource: z.enum(["electricity", "water", "heating"]),
    scope: z.enum(["individual", "common"]),
    serialNumber: z.string().trim().max(300),
    measurementUnit: meterMeasurementUnitInput.nullable().optional(),
    commissionedOn:date.nullable().optional(),
    coefficient:z.number().finite().positive().max(1000000).optional(),
    digits:z.number().int().min(1).max(12).optional(),
    decimalPlaces:z.number().int().min(0).max(10).optional(),
    initialValue: z.number().finite().nonnegative().max(1e12),
    confirmedReading: z.strictObject({
      period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      value: z.number().finite().nonnegative().max(1e12),
      documentId: identity,
    }).optional(),
    tariff: z.number().finite().nonnegative().max(1e12),
    active: z.boolean(),
  })
  .refine(
    (v) => v.scope === "common" || v.unitExternalId !== null,
    "Укажите помещение прибора",
  );
export const exchangeMessage = z.strictObject({
  messageId: identity,
  environment,
  schemaVersion: z.literal(1),
  kind: z.enum([
    "properties",
    "units",
    "tenants",
    "leases",
    "meters",
    "accounts",
    "statements",
  ]),
  items: z.array(z.unknown()).min(1).max(500),
});
export type AccountingSource = z.infer<typeof sourceInput> & {
  id: string;
  createdAt: string;
  updatedAt: string;
  tokenConfigured: boolean;
  lastSeenAt?: string | null;
  lastSuccessfulAt?: string | null;
  lastError?: string | null;
};
export type PersonalAccount = z.infer<typeof accountInput> & {
  id: string;
  propertyId: string;
  /** Labels only; seeing an account does not expose the contract's finances. */
  contractNumber?: string | null;
  unitId?: string | null;
  unitBuilding?: string | null;
  unitEntrance?: string | null;
  unitFloor?: number | null;
  unitNumber?: string | null;
  propertyName?: string | null;
  createdAt: string;
  updatedAt: string;
};
export type AccountStatement = z.infer<typeof statementInput> & {
  id: string;
  accountId: string;
  sourceId: string;
  updatedAt: string;
};
const nativeReadingBase = {
  submissionId: identity,
  documentId: identity,
  documentKind: z.literal("АР_АктСнятияПоказанийСчетчика"),
  number: label,
  date,
  posted: z.literal(true),
  meterId: identity,
  previous: z.number().finite().nonnegative().max(1e12),
  value: z.number().finite().nonnegative().max(1e12),
  registerRows: z.number().int().positive().max(10000),
  quantityDecimalPlaces: z.number().int().min(0).max(10).optional(),
};
const nativeAllocation = {
  contractId: identity,
  unitId: identity,
  coefficient: z.number().finite().positive().max(1000000),
  consumption: z.number().finite().nonnegative().max(1e12),
  amount: z.number().finite().min(-1e12).max(1e12),
};
export const nativeReadingResult = z.union([
  z.strictObject({ ...nativeReadingBase, ...nativeAllocation }),
  z.strictObject({ ...nativeReadingBase, allocations: z.array(z.strictObject(nativeAllocation)).min(1).max(500) }),
]);
export const nativeServiceActResult = z.strictObject({
  actId: identity,
  documentId: identity,
  documentKind: z.literal("АР_НачислениеАренднойПлаты"),
  number: label,
  date,
  total: z.number().finite().nonnegative().max(1e12),
  posted: z.literal(true),
  contractId: identity,
  unitId: identity,
  registerRows: z.number().int().nonnegative().max(10000),
  accountingRows: z.number().int().nonnegative().max(10000),
});
export type ExternalLink = z.infer<typeof linkInput> & {
  id: string;
  updatedAt: string;
  snapshotAvailable?: boolean;
};
export type ExchangeEvent = {
  id: string;
  sourceId: string;
  messageId: string;
  kind: string;
  status: "pending" | "applied" | "failed";
  attempts: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  nextAttemptAt?: string | null;
  result: { created: number; updated: number; skipped: number } | z.infer<typeof nativeReadingResult> | z.infer<typeof nativeServiceActResult> | null;
};
export type AccountingWorkspace = {
  sources: AccountingSource[];
  accounts: PersonalAccount[];
  statements: AccountStatement[];
  links: ExternalLink[];
};
export type ExchangeJournalItem = ExchangeEvent & {
  direction: "inbox" | "outbox";
  sourceName: string;
};
export const accountingContracts = [
  {
    method: "POST",
    path: /^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/runs$/,
    schema: z.strictObject({
      runId: identity,
      status: z.enum(["ok", "failed"]),
      error: z
        .string()
        .regex(/^[A-Z0-9_]{1,100}$/)
        .nullable(),
      sent: z.number().int().nonnegative().max(10000),
      received: z.number().int().nonnegative().max(10000),
      rejected: z.number().int().nonnegative().max(10000),
    }),
  },
  { method: "POST", path: /^\/api\/accounting\/sources$/, schema: sourceInput },
  {
    method: "PUT",
    path: /^\/api\/accounting\/sources\/[a-zA-Z0-9-]+$/,
    schema: sourceInput,
  },
  {
    method: "POST",
    path: /^\/api\/accounting\/accounts$/,
    schema: accountInput,
  },
  {
    method: "PUT",
    path: /^\/api\/accounting\/accounts\/[a-zA-Z0-9-]+$/,
    schema: accountInput,
  },
  { method: "POST", path: /^\/api\/accounting\/links$/, schema: linkInput },
  {
    method: "POST",
    path: /^\/api\/accounting\/links\/[a-zA-Z0-9-]+\/authority$/,
    schema: linkAuthorityInput,
  },
  {
    method: "POST",
    path: /^\/api\/accounting\/sources\/[a-zA-Z0-9-]+\/messages$/,
    schema: exchangeMessage,
  },
  {
    method: "POST",
    path: /^\/api\/accounting\/sources\/[a-zA-Z0-9-]+\/token$/,
    schema: z.strictObject({}),
  },
  {
    method: "POST",
    path: /^\/api\/accounting\/(inbox|outbox)\/[a-zA-Z0-9-]+\/retry$/,
    schema: z.strictObject({}),
  },
  {
    method: "POST",
    path: /^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/outbox\/claim$/,
    schema: z.strictObject({
      limit: z.number().int().min(1).max(100),
      kinds: z
        .array(
          z.enum([
            "readings",
            "work_results",
            "work_reopened",
            "service_acts",
            "meter_registrations",
          ]),
        )
        .min(1)
        .max(5)
        .optional(),
    }),
  },
  {
    method: "POST",
    path: /^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/outbox\/[a-zA-Z0-9-]+\/ack$/,
    schema: z.strictObject({ accepted: z.boolean(), error: note.optional(), result: z.union([nativeReadingResult, nativeServiceActResult]).optional() })
      .refine(v => !v.result || v.accepted, "Подтверждение проводки возможно только при успешном обмене"),
  },
  {
    method: "POST",
    path: /^\/api\/integrations\/accounting\/[a-zA-Z0-9-]+\/messages$/,
    schema: exchangeMessage,
  },
];
