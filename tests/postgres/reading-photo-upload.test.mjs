import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { readingFixture } from "../reading-photo-fixture.mjs";
import { startBusinessHttp } from "./http-fixture.mjs";
import { createFixtureAccessToken } from "../session-fixtures.mjs";
import { saveOperation } from "../../apps/api/src/operations.js";

test(
  "Inline reading/photo HTTP is atomic, current-ACL guarded and replays a lost reply exactly once",
  { timeout: 180000 },
  async (t) => {
    if (!process.env.TEST_POSTGRES_URL)
      return t.skip("TEST_POSTGRES_URL is required");
    const f = readingFixture();
    t.after(f.cleanup);
    const outsider = f.db.createUser({
      fullName: "Другой исполнитель",
      email: "foreign-worker@example.invalid",
      password: "test-password-123",
      role: "worker",
      propertyId: f.other.id,
    });
    const foreignMeter = saveOperation(f.db, f.admin, "meters", null, {
      propertyId: f.other.id,
      unitId: f.otherUnit.id,
      name: "Вода другого корпуса",
      resource: "water",
      serialNumber: "34992",
      scope: "individual",
      tariff: 10,
      initialValue: 100,
      active: true,
      responsibleId: outsider.id,
    });
    const server = await startBusinessHttp(t, f);
    const route = "/api/readings/submissions/with-photo";
    const counts = async () => {
      const rows = await server.pg.pool.query(
        "SELECT (SELECT count(*) FROM warehouse.entity_documents)::int documents,(SELECT count(*) FROM warehouse.reading_submissions)::int readings,(SELECT count(*) FROM warehouse.document_links)::int links",
      );
      return {
        ...rows.rows[0],
        files: fs.existsSync(f.dir + "/documents")
          ? fs.readdirSync(f.dir + "/documents").length
          : 0,
      };
    };
    const baseline = await counts();
    assert.equal(
      (
        await server.call(
          route,
          outsider,
          "POST",
          f.body,
          "photo-foreign-context-01",
        )
      ).status,
      403,
    );
    assert.deepEqual(await counts(), baseline);
    assert.equal(
      (await server.call(route, null, "POST", f.body, "photo-no-auth-00001"))
        .status,
      401,
    );
    assert.deepEqual(await counts(), baseline);
    // Real authenticated actor in a foreign context.
    const blocked = await server.call(
      route,
      f.manager,
      "POST",
      { ...f.body, meterId: "00000000-0000-4000-8000-000000000000" },
      "photo-no-context-01",
    );
    assert.ok([400, 404].includes(blocked.status));
    assert.deepEqual(await counts(), baseline);
    const invalid = await server.call(
      route,
      f.actor,
      "POST",
      { ...f.body, value: 99 },
      "photo-invalid-value-01",
    );
    assert.equal(invalid.status, 400);
    assert.deepEqual(await counts(), baseline);
    // The storage write succeeds, but PostgreSQL refuses COMMIT. Its deferred
    // failure must roll back both metadata and the actual filesystem object.
    await server.pg.pool
      .query(`CREATE FUNCTION warehouse.owned_photo_commit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owned deferred photo gate'; END $$;
 CREATE CONSTRAINT TRIGGER owned_photo_commit_failure AFTER INSERT ON warehouse.reading_submissions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION warehouse.owned_photo_commit_failure()`);
    const failedCommit = await server.call(
      route,
      f.actor,
      "POST",
      f.body,
      "photo-commit-failure-01",
    );
    assert.ok(failedCommit.status >= 500);
    assert.deepEqual(await counts(), baseline);
    await server.pg.pool.query(
      "DROP TRIGGER owned_photo_commit_failure ON warehouse.reading_submissions; DROP FUNCTION warehouse.owned_photo_commit_failure()",
    );
    let first = true,
      committedStatus;
    const proxy = http
      .createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const upstream = await fetch(server.base + route, {
          method: "POST",
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        const bytes = Buffer.from(await upstream.arrayBuffer());
        committedStatus = upstream.status;
        if (first) {
          first = false;
          req.socket.destroy();
          return;
        }
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        res.end(bytes);
      })
      .listen(0, "127.0.0.1");
    await once(proxy, "listening");
    t.after(() => new Promise((r) => proxy.close(r)));
    const key = "photo-reading-lost-reply-00001";
    await assert.rejects(
      fetch(`http://127.0.0.1:${proxy.address().port}` + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${createFixtureAccessToken({ sub: f.actor.id, role: f.actor.role }, server.secret)}`,
          "Idempotency-Key": key,
        },
        body: JSON.stringify(f.body),
      }),
    );
    assert.equal(committedStatus, 200);
    const after = await counts();
    assert.equal(after.documents, baseline.documents + 1);
    assert.equal(after.readings, baseline.readings + 1);
    assert.equal(after.files, baseline.files + 1);
    const replay = await server.call(route, f.actor, "POST", f.body, key);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.replayed, "true");
    assert.equal(replay.body.item.status, "pending");
    assert.deepEqual(await counts(), after);
    assert.equal(
      (
        await server.call(
          route,
          f.actor,
          "POST",
          f.body,
          "photo-monthly-duplicate-0001",
        )
      ).status,
      409,
    );
    assert.deepEqual(await counts(), after);
    // Current permission is rechecked even when the old receipt still exists.
    await server.pg.pool.query(
      "UPDATE warehouse.users SET is_active=0 WHERE id=$1",
      [f.actor.id],
    );
    assert.equal(
      (await server.call(route, f.actor, "POST", f.body, key)).status,
      401,
    );
    assert.deepEqual(await counts(), after);
    const evidence = fs.mkdtempSync(path.resolve(".local/reading-photo-pg-"));
    const document = (
      await server.pg.pool.query(
        "SELECT id,sha256,mime_type,size_bytes,capture_local_time FROM warehouse.entity_documents WHERE id=$1",
        [replay.body.item.photoDocumentId],
      )
    ).rows[0];
    fs.writeFileSync(
      path.join(evidence, "proof.json"),
      JSON.stringify(
        {
          actualPostgresHttp: true,
          isolatedFixture: true,
          physicalNative: false,
          fixtureImage: true,
          unauthorizedBeforeFileWrite: true,
          foreignContextBeforeFileWrite: true,
          invalidValueBeforeFileWrite: true,
          deferredCommitRollbackRemovesFile: true,
          lostReplyCommittedStatus: committedStatus,
          replayStatus: replay.status,
          replayed: replay.replayed,
          submissionId: replay.body.item.id,
          document,
          countsBefore: baseline,
          countsAfter: after,
          monthlyDuplicateCreatesNoFile: true,
          revokedActorReplayDenied: true,
        },
        null,
        2,
      ),
    );
    console.log(
      "Atomic reading photo evidence:",
      path.relative(process.cwd(), evidence),
    );
  },
);
