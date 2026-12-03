import { parseDto } from '../http/body.js';
import { serviceAnalyticsInput, expenseAnalyticsInput, workLogServiceInput } from '../../../../packages/contracts/src/service-analytics.ts';

const fail = (message, code, status = 400) => { throw Object.assign(new Error(message), { status, code }); };
const serviceInProperty = (db, id, propertyId) => {
  if (id === null) return null;
  const service = db.getById('service_catalog', id);
  if (!service || service.propertyId !== propertyId)
    fail('Услуга недоступна на выбранном объекте', 'SERVICE_CONTEXT_MISMATCH');
  return service;
};

export function serviceAnalytics(db, propertyId, recordId, input, previous) {
  const result = parseDto(serviceAnalyticsInput, {
    code: input.code ?? null, parentId: input.parentId ?? null, unit: input.unit ?? null,
  });
  if (previous?.code != null && previous.code !== result.code)
    fail('Код услуги после заполнения изменить нельзя', 'SERVICE_CODE_IMMUTABLE', 409);
  if (result.code !== null && db.data.service_catalog.some(row => row.id !== recordId && row.propertyId === propertyId && row.code?.toLowerCase() === result.code.toLowerCase()))
    fail('Код услуги уже используется на объекте', 'SERVICE_CODE_CONFLICT', 409);
  let parentId = result.parentId;
  const visited = new Set();
  while (parentId !== null) {
    if (parentId === recordId || visited.has(parentId))
      fail('Иерархия услуг не может содержать цикл', 'SERVICE_HIERARCHY_CYCLE', 409);
    visited.add(parentId);
    parentId = serviceInProperty(db, parentId, propertyId).parentId ?? null;
  }
  return result;
}

export function expenseAnalytics(db, propertyId, input) {
  const result = parseDto(expenseAnalyticsInput, {
    serviceId: input.serviceId ?? null, costArticle: input.costArticle ?? null, period: input.period ?? null,
  });
  serviceInProperty(db, result.serviceId, propertyId);
  return result;
}

export function maintenancePlanService(db, propertyId, value) {
  const { serviceId } = parseDto(workLogServiceInput, { serviceId: value ?? null });
  serviceInProperty(db, serviceId, propertyId);
  return serviceId;
}

export function workLogAnalytics(db, ticket, input) {
  const { serviceId } = parseDto(workLogServiceInput, { serviceId: input.serviceId });
  const rateServiceId = ticket.service_id ?? null;
  serviceInProperty(db, rateServiceId, ticket.property_id);
  const selected = serviceId === undefined ? (ticket.maintenance_service_id ?? rateServiceId) : serviceId;
  serviceInProperty(db, selected, ticket.property_id);
  return { serviceId: selected, rateServiceId };
}
