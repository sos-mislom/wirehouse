import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import {
  saveAccount,
  saveSource,
} from "../../apps/api/src/domain/accounting.js";
import { workflowFor } from "../../apps/api/src/domain/ticket-workflow.js";

test(
  "Assigned task shows location, permitted account and live technical documents; the timeline retains deleted attachments and hides internal comments",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL required");
    const f = fixture();
    t.after(f.cleanup);
    const tenant = f.db.getTenantPortalUser(f.tenant.id);
    const source = saveSource(f.db, f.admin, null, {
      name: "Учёт",
      environment: "test",
      active: true,
    });
    const account = saveAccount(f.db, null, {
      sourceId: source.id,
      leaseId: f.lease.id,
      externalId: "ledger1",
      number: "ЛС-101",
      status: "active",
      validFrom: "2020-01-01",
      validTo: null,
    });
    const task = f.db.createTicket({
      unitId: f.unit.id,
      leaseId: f.lease.id,
      tenantId: f.tenant.id,
      createdBy: tenant.id,
      assignedTo: f.worker.id,
      category: "other",
      priority: "medium",
      title: "Осмотр щита",
      description: "Проверить выключатель",
    });
    workflowFor(f.db, task.id).accountId = account.id;
    const { call, base, secret } = await startBusinessHttp(t, f);
    const ticketPath = "/api/tickets/" + task.id;
    const manager = await call(ticketPath + "/workflow", f.manager);
    assert.equal(manager.status, 200);
    assert.equal(manager.body.location.building, "А");
    assert.equal(manager.body.accountNumber, "ЛС-101");
    assert.equal(
      (await call(ticketPath + "/workflow", f.worker)).body.accountNumber,
      null,
    );
    const card = (await call("/api/tickets", f.manager)).body.items.find(
      (row) => row.id === task.id,
    );
    assert.equal(card.propertyName, f.property.name);
    assert.equal(card.unitNumber, "101");
    assert.equal(card.tenantName, f.tenant.name);
    assert.equal(card.createdBy, tenant.id);
    assert.equal(card.personalAccountId, account.id);
    const unassigned = await call("/api/tickets", tenant, "POST", {
      unitId: f.unit.id,
      leaseId: f.lease.id,
      category: "other",
      priority: "medium",
      title: "Осмотр окна",
      description: "Уточнить состояние",
    });
    assert.equal(unassigned.status, 201);
    const created = unassigned.body.item;
    const assigned = await call(
      "/api/tickets/" + created.id,
      f.manager,
      "PUT",
      { updatedAt: created.updatedAt, assignedTo: f.worker.id },
    );
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    assert.ok(
      (await call("/api/notifications", f.worker)).body.items.some(
        (n) =>
          n.entityId === created.id &&
          n.message === "Изменён исполнитель заявки",
      ),
    );
    const future = new Date(Date.now() + 72 * 3600000).toISOString();
    const moved = await call(ticketPath, f.manager, "PUT", {
      updatedAt: card.updatedAt,
      slaDueAt: future,
      reason: "Подготовка площадки",
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const terms = await call(
      ticketPath + "/workflow/terms",
      f.manager,
      "POST",
      {
        updatedAt: (await call(ticketPath + "/workflow", f.manager)).body.item
          .updatedAt,
        paid: true,
        amount: 500,
        accountId: account.id,
        requireBeforePhoto: false,
        requireAfterPhoto: false,
      },
    );
    assert.equal(terms.status, 200, JSON.stringify(terms.body));
    assert.equal(terms.body.item.state, "awaiting_approval");
    const inbox = (await call("/api/notifications", tenant)).body.items;
    assert.ok(
      inbox.some(
        (n) =>
          n.entityId === task.id &&
          n.message.startsWith("Изменён срок выполнения заявки"),
      ),
    );
    assert.ok(
      inbox.some(
        (n) =>
          n.entityId === task.id &&
          n.message === "Требуется согласование условий работы",
      ),
    );
    const bytes = Buffer.from("Отключить питание перед осмотром.");
    const upload = {
      fileName: "Памятка.txt",
      mimeType: "text/plain",
      contentBase64: bytes.toString("base64"),
    };
    async function addDocument(entityId, category, name) {
      const response = await call("/api/documents", f.admin, "POST", {
        ...upload,
        name,
        category,
        accessLevel: "staff",
        links: [{ entityType: "units", entityId, phase: "general" }],
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return response.body.item;
    }
    const doc = await addDocument(f.unit.id, "instruction", "Порядок осмотра");
    await addDocument(f.otherUnit.id, "instruction", "Соседнее помещение");
    await addDocument(f.unit.id, "other", "Внутренняя переписка");
    const list =
      "/api/documents?entityType=tickets&entityId=" +
      task.id +
      "&includeInstructions=1";
    assert.deepEqual(
      (await call(list, f.worker)).body.items.map((x) => x.id),
      [doc.id],
    );
    assert.deepEqual((await call(list, tenant)).body.items, []);
    for (const q of [
      f.admin.full_name,
      doc.createdAt.slice(0, 10),
      "сотрудникам",
      "bytrix",
      "инструкция",
      "помещение",
      f.unit.id,
    ]) {
      assert.deepEqual(
        (
          await call(list + "&q=" + encodeURIComponent(q), f.worker)
        ).body.items.map((x) => x.id),
        [doc.id],
      );
    }
    const { createFixtureAccessToken } =
      await import("../session-fixtures.mjs");
    const download = await fetch(base + "/api/documents/" + doc.id + "/file", {
      headers: {
        Authorization:
          "Bearer " +
          createFixtureAccessToken(
            { sub: f.worker.id, role: f.worker.role },
            secret,
          ),
      },
    });
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    for (const audience of ["internal", "client"]) {
      assert.equal(
        (
          await call(ticketPath + "/comments", f.manager, "POST", {
            content: "Сообщение " + audience,
            audience,
          })
        ).status,
        201,
      );
    }
    const uploaded = await call(
      ticketPath + "/attachments",
      f.worker,
      "POST",
      upload,
    );
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const history = async (person) =>
      (await call(ticketPath + "/history", person)).body.items;
    const privateDoc = await call("/api/documents", f.admin, "POST", {
      ...upload,
      name: "Регламент приёмки",
      category: "instruction",
      accessLevel: "staff",
      links: [{ entityType: "tickets", entityId: task.id, phase: "general" }],
    });
    assert.equal(privateDoc.status, 200);
    assert.equal(
      (await history(tenant)).some(
        (event) => event.reason === "Регламент приёмки",
      ),
      false,
    );
    const before = await history(f.manager);
    assert.equal(before.filter((e) => e.type === "attachment_added").length, 2);
    assert.equal(before.filter((e) => e.type === "comment_added").length, 2);
    assert.equal(
      (await history(tenant)).some((e) => e.reason === "Сообщение internal"),
      false,
    );
    assert.equal(
      (
        await call(
          ticketPath + "/attachments/" + uploaded.body.item.id,
          f.worker,
          "DELETE",
        )
      ).status,
      200,
    );
    const after = await history(f.manager);
    assert.equal(after.filter((e) => e.type === "attachment_added").length, 2);
    assert.equal(
      after.find((e) => e.type === "attachment_removed").createdBy,
      f.worker.id,
    );
    assert.equal(
      (await call(ticketPath + "/history", f.worker, "DELETE")).status,
      404,
    );
  },
);
