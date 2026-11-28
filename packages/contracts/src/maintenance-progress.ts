import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const maintenanceReportFilter = z.strictObject({
  propertyId: z.string().min(1).max(200).optional(),
  teamId: z.string().min(1).max(200).optional(),
  from: day.optional(),
  to: day.optional(),
});
export type MaintenanceReportFilter = z.infer<typeof maintenanceReportFilter>;
export type MaintenanceReportSummary = {
  planned: number;
  completed: number;
  overdue: number;
  rescheduled: number;
  completionPercent: number;
  actualHours: number;
};
export type MaintenanceReportOptions = {
  properties: { id: string; name: string }[];
  teams: { id: string; name: string; propertyId: string; active: boolean }[];
};
export type MaintenanceReportItem = {
  ticketId: string;
  number: string;
  title: string;
  planId: string;
  propertyId: string;
  propertyName: string;
  teamId: string | null;
  teamName: string | null;
  equipmentName: string | null;
  assignedToName: string | null;
  plannedOn: string;
  dueAt: string;
  completedAt: string | null;
  status: string;
  actualHours: number;
  updatedAt: string;
  overdue: boolean;
  capabilities: { reschedule: boolean; remark: boolean };
  changes: {
    id: string;
    reason: string;
    remark: string;
    fromDate: string | null;
    toDate: string | null;
    createdAt: string;
  }[];
};
export type MaintenanceReport = {
  items: MaintenanceReportItem[];
  summary: MaintenanceReportSummary;
  byProperty: (MaintenanceReportSummary & { id: string; name: string })[];
  byTeam: (MaintenanceReportSummary & { id: string | null; name: string })[];
  filters: MaintenanceReportFilter;
  options: MaintenanceReportOptions;
};
