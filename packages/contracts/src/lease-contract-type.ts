import { z } from "zod";

/** The native counterparty-contract enum; never inferred from a lease name. */
export type LeaseContractType = {
  code: string;
  name: string;
  refType: "EnumRef.ВидыДоговоровКонтрагентов";
};
export const leaseContractTypeInput = z.strictObject({
  code: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(300),
  refType: z.literal("EnumRef.ВидыДоговоровКонтрагентов"),
}) satisfies z.ZodType<LeaseContractType>;

export function leaseContractTypeLabel(value: LeaseContractType | null | undefined) {
  return value?.name ?? "Не передан";
}
