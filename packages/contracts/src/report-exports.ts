import {z} from 'zod';
export const reportKinds=['access','readings','integration','integration-issues','ticket-deadlines','ticket-summary','ticket-repeats'] as const;
export type ReportExportKind=typeof reportKinds[number];
export const reportExportInput=z.strictObject({
 format:z.enum(['xlsx','csv']),
 ids:z.array(z.string().min(1).max(512)).max(10000).nullable(),
 columns:z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)).min(1).max(40),
 query:z.string().max(300).default(''),
 filters:z.partialRecord(z.enum(['propertyId','teamId','assignedTo','ticketTypeId','from','to','clock','repeatBy','includeMaintenance','status','sourceChannel','workerId','sourceId','groupBy','delivery']),z.string().max(300)).default({}),
 reportId:z.string().min(1).max(128).optional(),
 includeCustomFields:z.boolean().default(false),
}).refine(v=>v.ids!==null||Boolean(v.reportId),'Укажите строки отчёта');
export type ReportExportSelection=z.input<typeof reportExportInput>;
export type ReportExportFile={fileName:string;mimeType:string;contentBase64:string};
export const reportExportContracts=[{method:'POST',path:/^\/api\/reports\/(access|readings|integration|integration-issues|ticket-deadlines|ticket-summary|ticket-repeats)\/export$/,schema:reportExportInput}];
