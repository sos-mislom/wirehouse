import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../fixtures.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";

test(
  "Actual SLA/parent/report HTTP preserves pauses, reasons, current ACL and one scheduled escalation",
  { timeout: 360000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = fixture();
    t.after(f.cleanup);
    const outsider = f.db.createUser({
      fullName: "Другой исполнитель",
      email: "other-worker@test.local",
      password: "test-password-123",
      role: "worker",
      propertyId: f.other.id,
    });
    const { pg, call, base, secret } = await startBusinessHttp(t, f);
    const create = (title) =>
      call("/api/tickets", f.manager, "POST", {
        unitId: f.unit.id,
        tenantId: f.tenant.id,
        assignedTo: f.worker.id,
        category: "other",
        priority: "medium",
        title,
        description: "Осмотр помещения",
      });
    const a = await create("Первичный осмотр");
    assert.equal(a.status, 201, JSON.stringify(a.body));
    let ticket = a.body.item;
    console.log("SLA gate: fixture and creation ready");
    const control = () => call(`/api/tickets/${ticket.id}/control`, f.manager);
    let response = await control();
    assert.equal(response.status, 200);
    assert.equal(response.body.sla.tracking, true);
    assert.equal(response.body.sla.reaction.finishedAt, null);
    const decide = async (action, actor = f.worker, reason = "") => {
      const current = await call(`/api/tickets/${ticket.id}/workflow`, actor);
      assert.equal(current.status, 200);
      return call(
        `/api/tickets/${ticket.id}/workflow/decision`,
        actor,
        "POST",
        { action, reason, updatedAt: current.body.item.updatedAt },
      );
    };
    assert.equal((await decide("acknowledge")).status, 200);
    const firstResponse = (await control()).body.sla.reaction.finishedAt;
    assert.ok(firstResponse);
    assert.equal((await decide("start")).status, 200);
    assert.equal((await decide("pause", f.worker, "")).status, 400);
    assert.equal(
      (await decide("pause", f.worker, "Ждём доступа к помещению")).status,
      200,
    );
    response = await control();
    assert.equal(response.body.sla.paused, true);
    assert.equal(response.body.sla.pauseReason, "Ждём доступа к помещению");
    console.log("SLA gate: acknowledge/start/pause guards passed");
    ticket = (await call(`/api/tickets/${ticket.id}`, f.manager)).body.item;
    const future = new Date(Date.now() + 86400000).toISOString();
    const missing = await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
      updatedAt: ticket.updatedAt,
      slaDueAt: future,
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "DEADLINE_REASON_REQUIRED");
    assert.equal(
      (
        await call(`/api/tickets/${ticket.id}`, f.worker, "PUT", {
          updatedAt: ticket.updatedAt,
          slaDueAt: future,
          reason: "Перенос",
        })
      ).status,
      403,
    );
    const changed = await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
      updatedAt: ticket.updatedAt,
      slaDueAt: future,
      reason: "Запасная деталь поступит завтра",
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(
      (
        await call(`/api/tickets/${ticket.id}`, f.manager, "PUT", {
          updatedAt: ticket.updatedAt,
          slaDueAt: future,
          reason: "Старая команда",
        })
      ).status,
      409,
    );
    assert.equal((await decide("resume")).status, 200);
    const prepared = (await call(`/api/tickets/${ticket.id}`, f.manager)).body
      .item;
    for (const item of prepared.checklistItems)
      assert.equal(
        (
          await call(
            `/api/tickets/${ticket.id}/checklist/${item.id}`,
            f.worker,
            "PUT",
            { completed: true },
          )
        ).status,
        200,
      );
    assert.equal((await decide("submit")).status, 200);
    response = await control();
    assert.ok(response.body.sla.completion.finishedAt);
    assert.equal(response.body.sla.reaction.finishedAt, firstResponse);
    assert.equal(
      (await decide("return", f.manager, "Проверить крепление повторно"))
        .status,
      200,
    );
    assert.equal((await control()).body.sla.completion.finishedAt, null);
    assert.equal((await decide("submit")).status, 200);
    assert.equal((await decide("accept", f.manager)).status, 200);
    assert.equal((await decide("close")).status, 200);
    console.log(
      "SLA gate: reasoned deadline and returned result/accept/close passed",
    );
    const b = await create("Повторный осмотр");
    assert.equal(b.status, 201);
    const child = b.body.item;
    let linked = await call(
      `/api/tickets/${child.id}/parent`,
      f.manager,
      "POST",
      {
        updatedAt: child.updatedAt,
        parentId: ticket.id,
        kind: "repeat",
        reason: "Повторная неисправность того же узла",
      },
    );
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.item.parent.id, ticket.id);
    assert.equal((await control()).body.relations.children[0].id, child.id);
    const parent = (await call(`/api/tickets/${ticket.id}`, f.manager)).body
      .item;
    assert.equal(
      (
        await call(`/api/tickets/${ticket.id}/parent`, f.manager, "POST", {
          updatedAt: parent.updatedAt,
          parentId: child.id,
          kind: "parent",
          reason: "Цикл",
        })
      ).status,
      409,
    );
    assert.equal(
      (await call(`/api/tickets/${child.id}/control`, outsider)).status,
      403,
      "A current valid session cannot read another property",
    );
    // Shift only this owned fixture clock; the actual application's 60s scheduler
    // must create the durable receipt and authoritative inbox event itself.
    await pg.pool.query(
      "UPDATE warehouse.ticket_sla_tracks SET reaction_base_due_at=now()-interval '2 minutes' WHERE ticket_id=$1",
      [child.id],
    );
    console.log(
      "SLA gate: reciprocal links and ACL passed; waiting for actual scheduler",
    );
    let events = [];
    for (const deadline = performance.now() + 85000; performance.now() < deadline;) {
      events = (
        await pg.pool.query(
          "SELECT id,audience FROM warehouse.notification_events WHERE type='ticket_sla_breached' AND entity_id=$1",
          [child.id],
        )
      ).rows;
      if (events.length) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.equal(
      events.length,
      1,
      "Scheduler creates one real escalation event",
    );
    assert.equal(events[0].audience, "internal");
    const state = await pg.readState();
    assert.equal(
      state.ticket_sla_escalations.filter(
        (row) => row.ticketId === child.id && row.clock === "reaction",
      ).length,
      1,
    );
    assert.equal(
      state.ticket_sla_tracks.find((row) => row.ticketId === ticket.id)
        .reactedAt,
      firstResponse,
    );
    assert.ok(
      state.ticket_history.some(
        (row) =>
          row.ticket_id === ticket.id &&
          row.type === "sla_changed" &&
          row.reason.includes("Запасная деталь"),
      ),
    );
    const report = await call(
      "/api/tickets/oversight?clock=reaction",
      f.manager,
    );
    assert.equal(report.status, 200, JSON.stringify(report.body));
    assert.equal(
      report.body.items.some((row) => row.id === child.id),
      true,
    );
    assert.equal(
      report.body.items.some((row) => row.id === ticket.id),
      false,
    );
    assert.equal((await call("/api/tickets/oversight", f.worker)).status, 403);
    const download = await fetch(base + "/api/tickets/oversight.xlsx", {
      headers: {
        Authorization: `Bearer ${(await import("../session-fixtures.mjs")).createFixtureAccessToken({ sub: f.manager.id, role: f.manager.role }, secret)}`,
      },
    });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type"), /spreadsheetml/);
    assert.ok((await download.arrayBuffer()).byteLength > 1000);
  },
);
