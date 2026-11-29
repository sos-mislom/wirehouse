import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixtures.mjs";
import {
  previewAnnouncement,
  publishAnnouncement,
  canReadAnnouncement,
  announcementOptions,
} from "../apps/api/src/domain/announcements.js";
import { saveOperation, getOperations } from "../apps/api/src/operations.js";
import {
  createNotificationsService,
  notificationCategory,
} from "../apps/api/src/services/notifications.js";
import { canReadNotification } from "../apps/api/src/domain/notification-access.js";
import { privatePushMessage } from "../apps/api/src/services/push.js";
import { parseNativeNotificationTarget } from "../apps/web/src/platform/push-lifecycle.ts";

export function announcementFixture() {
  const f = fixture();
  const tenantUser = f.db.getTenantPortalUser(f.tenant.id);
  const foreign = f.db.createUser({
    fullName: "Другой менеджер",
    role: "manager",
    propertyId: f.other.id,
    email: "foreign@example.test",
    password: "test-password-123",
  });
  const building = f.db.data.buildings.find(
    (b) => b.propertyId === f.property.id && b.name === f.unit.building,
  );
  assert.ok(building);
  const body = {
    propertyId: f.property.id,
    name: "Проверка водоснабжения",
    content: "Завтра с 10 до 12 часов",
    tone: "info",
    audience: "all",
    filters: {
      buildingIds: [building.id],
      roles: ["tenant"],
      userIds: [tenantUser.id],
    },
  };
  return { ...f, tenantUser, foreign, building, body };
}
test("broadcast preview intersects actual building/role/people ACL, excludes actor and rechecks changed recipients", () => {
  const f = announcementFixture();
  try {
    assert.equal(announcementCategory(), "announcements");
    const preview = previewAnnouncement(f.db, f.manager, f.body);
    assert.deepEqual(
      preview.recipients.map((u) => u.id),
      [f.tenantUser.id],
    );
    const saved = saveOperation(f.db, f.manager, "news", null, f.body);
    const record = f.db.getById("announcements", saved.id);
    publishAnnouncement(f.db, f.manager, record, preview.hash);
    assert.equal(canReadAnnouncement(f.db, f.tenantUser, record), true);
    assert.equal(canReadAnnouncement(f.db, f.foreign, record), false);
    assert.equal(canReadAnnouncement(f.db, f.worker, record), false);
    f.db.getById("users", f.tenantUser.id).is_active = 0;
    assert.equal(
      canReadNotification(f.db, f.db.getUserById(f.tenantUser.id), {
        entityType: "announcement",
        entityId: record.id,
      }),
      false,
    );
    assert.throws(
      () => publishAnnouncement(f.db, f.manager, record, preview.hash),
      /недоступен|изменились/,
    );
    assert.equal(getOperations(f.db, f.worker).news.length, 0);
    assert.throws(
      () => announcementOptions(f.db, f.foreign, f.property.id),
      (e) => e.status === 403,
    );
  } finally {
    f.cleanup();
  }
});
const announcementCategory = () =>
  notificationCategory("announcement_published");
test('Broadcast business roles separate owner from tenant and ignore stale staff grants after a role change',()=>{
 const f=announcementFixture();try{
 const assignment=f.db.data.user_assignments.find(a=>a.userId===f.tenantUser.id&&a.scopeId===f.lease.id);
 assert.ok(assignment);assignment.businessRole='owner';
 const body={...f.body,filters:{buildingIds:[],userIds:[],roles:['owner']}};
 assert.deepEqual(previewAnnouncement(f.db,f.manager,body).recipients.map(u=>u.id),[f.tenantUser.id]);
 assert.equal(previewAnnouncement(f.db,f.manager,{...body,filters:{...body.filters,roles:['tenant']}}).count,0);
 f.db.data.user_assignments.push({...assignment,id:'stale-staff-grant',businessRole:'manager',scopeType:'property',scopeId:f.property.id});
 assert.ok(!previewAnnouncement(f.db,f.manager,{...body,filters:{...body.filters,roles:['manager']}}).recipients.some(u=>u.id===f.tenantUser.id));
 }finally{f.cleanup();}
});
test('Manual unbounded tenant grant is capped by lease end for new broadcasts while explicit history remains readable',()=>{
 const f=announcementFixture();try{
 const assignment=f.db.data.user_assignments.find(a=>a.userId===f.tenantUser.id&&a.scopeId===f.lease.id);
 assert.ok(assignment);assignment.origin='manual';assignment.validFrom='2020-01-01';assignment.validTo=null;assignment.retainHistory=true;
 f.db.getById('leases',f.lease.id).end_date='2025-12-31';
 const body={...f.body,filters:{buildingIds:[],userIds:[],roles:['tenant']}};
 assert.equal(previewAnnouncement(f.db,f.manager,body).count,0);
 const old={...body,published:true,publishedAt:'2025-10-01T10:00:00.000Z',recipientIds:[f.tenantUser.id]};
 assert.equal(canReadAnnouncement(f.db,f.tenantUser,old),true);
 assignment.retainHistory=false;assert.equal(canReadAnnouncement(f.db,f.tenantUser,old),false);
 }finally{f.cleanup();}
});
test("explicit broadcast produces deduplicated inbox only for approved recipients; OS copy contains no content", async () => {
  const f = announcementFixture();
  try {
    const preview = previewAnnouncement(f.db, f.manager, f.body),
      item = saveOperation(f.db, f.manager, "news", null, f.body),
      record = f.db.getById("announcements", item.id);
    const recipients = publishAnnouncement(
      f.db,
      f.manager,
      record,
      preview.hash,
    );
    const service = createNotificationsService({
      db: f.db,
      sendEmail: async () => {},
      deliveryConfig: { notificationChannels: ["in_app"], smtpHost: "" },
    });
    await service.notifyAnnouncement({ record, recipients, actor: f.manager });
    await service.notifyAnnouncement({ record, recipients, actor: f.manager });
    assert.equal(f.db.data.notification_events.length, 1);
    assert.deepEqual(
      f.db.data.notification_deliveries
        .filter((r) => r.channel === "in_app")
        .map((r) => r.recipient_user_id),
      [f.tenantUser.id],
    );
    const payload = privatePushMessage({
      type: "announcement_published",
      entityType: "announcement",
      entityId: record.id,
      message: record.content,
    });
    assert.equal(payload.title, "Новое объявление");
    assert.equal(JSON.stringify(payload).includes(record.content), false);
    assert.deepEqual(parseNativeNotificationTarget(payload.data), payload.data);
    assert.equal(
      f.db.data.audit_log.filter(
        (a) => a.action === "announcement_published",
      )[0].changes.count,
      1,
    );
  } finally {
    f.cleanup();
  }
});
