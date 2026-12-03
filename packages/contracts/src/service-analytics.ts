import { z } from 'zod';

export const serviceUnits = ['m2', 'equipment_unit', 'm3', 'kwh', 'hour', 'piece', 'fixed'] as const;
export type ServiceUnit = typeof serviceUnits[number];
const identity = z.string().regex(/^[a-zA-Z0-9-]{1,100}$/);
export const serviceCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/);
export const serviceAnalyticsFields = {
  code: serviceCode.nullable().optional(),
  parentId: identity.nullable().optional(),
  unit: z.enum(serviceUnits).nullable().optional(),
};
export const serviceAnalyticsInput = z.strictObject(serviceAnalyticsFields);
export const expenseAnalyticsFields = {
  serviceId: identity.nullable().optional(),
  costArticle: z.string().trim().min(1).max(300).nullable().optional(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional(),
};
export const expenseAnalyticsInput = z.strictObject(expenseAnalyticsFields);
export const workLogServiceInput = z.strictObject({ serviceId: identity.nullable().optional() });
