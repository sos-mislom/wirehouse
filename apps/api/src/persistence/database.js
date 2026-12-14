import { resourcesForChanges } from "../realtime/topics.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { WarehouseDatabase } from "../database.js";
import { createPool, WRITE_LOCK } from "./pool.js";
import { assertMigrated } from "./migrate.js";
import { loadRows, flushRows } from "./rows.js";
import { withDeliveryJournal } from "./delivery-journal.js";
import { isDeepStrictEqual } from "node:util";
import { appendAudit } from "./audit.js";
import { publicAuditEvent, storedAuditChanges } from "../services/audit-privacy.js";
import { decodeRow } from "./schema.js";
import { tables } from "./schema.js";
import { readChatComments } from "./chat-comments.js";
import { exchangeExportRows, exchangePage } from "./exchange-page.js";
import { literalSearch, searchable } from "./search.js";
import { createAuthRepository } from "./auth-sessions.js";
import { createObservabilityRepository } from "./observability.js";
import {createBackgroundJobsRepository} from './background-jobs.js';
import {createIndexedSearchRepository} from './indexed-search.js';
import { createIntegrationCircuitsRepository } from "./integration-circuits.js";

async function publishChanges(client, resources) {
  if (!resources.length) return;
  const { rows } = await client.query(
    "UPDATE warehouse.realtime_state SET revision=revision+1 WHERE id RETURNING epoch::text, revision::text",
  );
  if (!rows[0]) throw new Error("Realtime checkpoint is missing");
  await client.query("SELECT pg_notify('wirehouse_changes', $1)", [
    JSON.stringify({ type: "invalidate", cursor: rows[0], resources }),
  ]);
}

export async function openDatabase({ databaseUrl }) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const pool = createPool(databaseUrl);
  try {
    await assertMigrated(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const context = new AsyncLocalStorage();
  const api = {
    ...createIndexedSearchRepository({readClient:()=>{
      const scope=context.getStore();
      if(!scope?.readOnly)throw new Error('Search requires a read-only transaction');
      return scope.client;
    }}),
    ...createIntegrationCircuitsRepository(pool),
    ...createBackgroundJobsRepository(pool,{readClient:()=>context.getStore()?.client??pool}),
    ...createObservabilityRepository({
      readClient: () => context.getStore()?.client ?? pool,
      writeClient: () => {
        const scope = context.getStore();
        if (!scope || scope.readOnly) throw new Error("Operational write outside a writable transaction");
        return scope.client;
      },
      poolState: () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }),
    }),
    ...createAuthRepository({
      readClient: () => context.getStore()?.client ?? pool,
      writeClient: () => {
        const scope = context.getStore();
        if (!scope || scope.readOnly) throw new Error("Authentication write outside a writable transaction");
        return scope.client;
      },
      onChange: () => { context.getStore().authChanged = true; },
    }),
    backend: "postgres",
    deliveryScope(operation, fn) {
      if (context.getStore()) throw new Error("Delivery requires a separate transaction");
      return withDeliveryJournal(pool, operation, fn, publishChanges);
    },
    async health() {
      await (context.getStore()?.client ?? pool).query("SELECT 1");
      return true;
    },
    // Coded diagnostics and aggregate service state never load or rewrite a
    // business snapshot. Authentication uses the same live SQL sessions.
    async operationalScope({ readOnly = false } = {}, fn) {
      if (context.getStore()) throw new Error("Nested database scopes are not supported");
      const client = await pool.connect();
      try {
        await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
        await client.query("SET LOCAL lock_timeout = '5s'");
        const result = await context.run({ client, readOnly, audit: { source: "operational", actor: null }, afterCommit: [], afterRollback: [] }, fn);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
    async realtimeState() {
      // Keep the response revision and the data in the same SQL snapshot.
      const { rows } = await (context.getStore()?.client ?? pool).query(
        "SELECT epoch::text, revision::text FROM warehouse.realtime_state WHERE id",
      );
      if (!rows[0]) throw new Error("Realtime checkpoint is missing");
      return rows[0];
    },
    async realtimeIdentity(id) {
      const { rows } = await pool.query(
        "SELECT id, role, is_active, permissions FROM warehouse.users WHERE id=$1",
        [id],
      );
      return rows[0] ? decodeRow("users", rows[0]) : null;
    },
    // Idempotency rows live outside the domain model and are written with the
    // request's own SQL client, so they commit or roll back with the command.
    async findIdempotentResponse(scope, key) {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Idempotency read outside request scope");
      const { rows } = await client.query(
        "SELECT request_hash, status, headers, body FROM warehouse.idempotency_keys WHERE scope=$1 AND key=$2 AND created_at > now() - interval '24 hours'",
        [scope, key],
      );
      return rows[0] ?? null;
    },
    async saveIdempotentResponse({
      scope,
      key,
      requestHash,
      status,
      headers,
      body,
    }) {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Idempotency write outside request scope");
      await client.query(
        "INSERT INTO warehouse.idempotency_keys (scope, key, request_hash, status, headers, body) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (scope, key) DO UPDATE SET request_hash=EXCLUDED.request_hash, status=EXCLUDED.status, headers=EXCLUDED.headers, body=EXCLUDED.body, created_at=now()",
        [scope, key, requestHash, status, headers, body],
      );
    },
    async pruneIdempotentResponses() {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Idempotency cleanup outside request scope");
      await client.query(
        "DELETE FROM warehouse.idempotency_keys WHERE created_at < now() - interval '24 hours'",
      );
    },
    async savePushDevice({ token, userId, platform, authSessionId }) {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Push device write outside request scope");
      const result=await client.query(
        `INSERT INTO warehouse.push_devices (token, user_id, platform,auth_session_id)
         SELECT $1,$2,$3,s.id FROM warehouse.auth_sessions s JOIN warehouse.users u ON u.id=s.user_id
         WHERE s.id=$4 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active=1
           AND ((u.role<>'admin' AND COALESCE(u.totp_enabled,0)=0) OR s.mfa_verified_at IS NOT NULL)
         ON CONFLICT (token) DO UPDATE SET user_id=EXCLUDED.user_id, platform=EXCLUDED.platform,auth_session_id=EXCLUDED.auth_session_id, updated_at=now()`,
        [token, userId, platform,authSessionId],
      );
      if(!result.rowCount)throw Object.assign(new Error("Сессия завершена"),{status:401,code:"SESSION_REVOKED"});
    },
    async removePushDevice({ token, userId }) {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Push device write outside request scope");
      await client.query(
        "DELETE FROM warehouse.push_devices WHERE token=$1 AND user_id=$2",
        [token, userId],
      );
    },
    // Used by the push sender after commit, outside any request scope.
    async listPushDevices(userIds) {
      const { rows } = await pool.query(
        `SELECT d.token,d.platform,d.user_id "userId",d.auth_session_id "sessionId" FROM warehouse.push_devices d
         JOIN warehouse.users u ON u.id=d.user_id JOIN warehouse.auth_sessions s ON s.id=d.auth_session_id AND s.user_id=u.id
         WHERE d.user_id = ANY($1) AND u.is_active=1 AND s.revoked_at IS NULL AND s.expires_at>now()
         AND ((u.role<>'admin' AND COALESCE(u.totp_enabled,0)=0) OR s.mfa_verified_at IS NOT NULL)`,
        [userIds],
      );
      return rows;
    },
    async isPushDeviceActive({token,userId,sessionId}) {
      const {rowCount}=await pool.query(`SELECT 1 FROM warehouse.push_devices d
        JOIN warehouse.users u ON u.id=d.user_id JOIN warehouse.auth_sessions s ON s.id=d.auth_session_id AND s.user_id=u.id
        WHERE d.token=$1 AND d.user_id=$2 AND d.auth_session_id=$3 AND u.is_active=1 AND s.revoked_at IS NULL AND s.expires_at>now()
        AND ((u.role<>'admin' AND COALESCE(u.totp_enabled,0)=0) OR s.mfa_verified_at IS NOT NULL)`,[token,userId,sessionId]);
      return rowCount===1;
    },
    async deletePushDevices(tokens) {
      await pool.query(
        "DELETE FROM warehouse.push_devices WHERE token = ANY($1)",
        [tokens],
      );
    },
    afterCommit(fn) {
      const scope = context.getStore();
      if (!scope) throw new Error("Post-commit action outside a transaction");
      scope.afterCommit.push(fn);
    },
    afterRollback(fn) {
      const scope=context.getStore();
      if(!scope||scope.readOnly)throw new Error("Rollback action outside a writable transaction");
      scope.afterRollback.push(fn);
    },
    setAuditActor(actor) {
      const scope = context.getStore();
      if (scope) scope.audit.actor = actor;
    },
    async auditPage({ query = "", entityId = null, offset = 0, limit = 50 }, { fixtureReceipts = false } = {}) {
      const client = context.getStore()?.client;
      if (!client) throw new Error("Audit read outside request scope");
      query = literalSearch(query);
      const where = `($1::text IS NULL OR entity_id=$1) AND ($2='' OR ${searchable("concat_ws(' ',actor_name,entity_type,entity_id,action)")} LIKE '%' || $2 || '%')`;
      const count = await client.query(
        `SELECT count(*)::int AS total FROM warehouse.audit_log WHERE ${where}`,
        [entityId, query],
      );
      const rows = await client.query(
        `SELECT * FROM warehouse.audit_log WHERE ${where} ORDER BY created_at DESC,_sequence DESC LIMIT $3 OFFSET $4`,
        [entityId, query, limit, offset],
      );
      return {
        items: rows.rows.map(r => {
          const item = decodeRow("audit_log", r);
          if (!fixtureReceipts) return publicAuditEvent(item);
          return { ...item, changes: storedAuditChanges(item.entityType, item.action, item.changes) };
        }),
        total: count.rows[0].total,
        offset,
        limit,
      };
    },
    async readChatComments(actor, selection) {
      const scope = context.getStore();
      if (!scope?.readOnly) throw new Error("Chat history requires a read-only transaction");
      return readChatComments(scope.client, actor, selection);
    },
    async exchangePage(query) {
      const scope = context.getStore();
      if (!scope?.readOnly)
        throw new Error("Exchange page requires a read-only request scope");
      return exchangePage(scope.client, query);
    },
    async exchangeExportRows(query, limit) {
      const scope = context.getStore();
      if (!scope?.readOnly) throw new Error("Exchange export requires a read-only request scope");
      return exchangeExportRows(scope.client, query, limit);
    },
    async requestScope(
      { readOnly = false, source = "system", collections, floorplanRead, operationsView = false, inboxRecipient } = {},
      fn,
    ) {
      if (!readOnly && (collections || floorplanRead || operationsView || inboxRecipient))
        throw new Error("Partial write models are not supported");
      if (context.getStore())
        throw new Error("Nested database request scopes are not supported");
      const client = await pool.connect();
      const afterCommit = [];
      const afterRollback = [];
      let result;
      try {
        await client.query(
          readOnly
            ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
            : "BEGIN",
        );
        if (!readOnly) {
          await client.query("SET LOCAL lock_timeout = '10s'");
          // Serialize domain writes across processes until each aggregate has its
          // own SQL repository. Readers never take this lock or wait for writers.
          await client.query("SELECT pg_advisory_xact_lock($1,$2)", WRITE_LOCK);
        }
        // Resolve the session inside the same read snapshot as its inbox.
        const inboxUserId = inboxRecipient
          ? await context.run({ client, readOnly }, inboxRecipient)
          : undefined;
        const appendDeliveriesOnly = !readOnly && (
          /^POST \/api\/tickets\/[a-zA-Z0-9-]+\/comments$/.test(source) ||
          /^PUT \/api\/tickets\/[a-zA-Z0-9-]+\/checklist\/[a-zA-Z0-9-]+$/.test(source)
        );
        const before = await loadRows(client, {
          inboxUserId,
          appendDeliveriesOnly,
          auditLimit: 200,
          collections,
          floorplanRead,
          operationsView,
          retainReadingPhotoHistory: !operationsView && (
            !collections || collections.includes("reading_submissions") || collections.includes("document_links")
          ),
        });
        const domain = new WarehouseDatabase(before);
        if (readOnly && collections) {
          domain.data = new Proxy(domain.data, {
            get(target, key, receiver) {
              if (
                typeof key === "string" &&
                Object.hasOwn(tables, key) &&
                !Object.hasOwn(target, key)
              )
                throw Object.assign(
                  new Error(`Collection ${key} was not loaded for ${source}`),
                  { status: 500, code: "UNLOADED_COLLECTION" },
                );
              return Reflect.get(target, key, receiver);
            },
          });
        }
        const audit = { source, actor: null };
        const scope = { domain, client, afterCommit, afterRollback, audit, readOnly, authChanged: false };
        result = await context.run(
          scope,
          fn,
        );
        if (readOnly) {
          if (!isDeepStrictEqual(before, domain.data))
            throw new Error(
              "Read-only request attempted to change stored data",
            );
        } else {
          appendAudit(before, domain.data, audit);
          const changed = [];
          await flushRows(client, before, domain.data, {
            appendDeliveriesOnly,
            onTableChange: (name) => changed.push(name),
          });
          const resources = resourcesForChanges(changed);
          if (scope.authChanged && !resources.includes("workspace")) resources.push("workspace");
          await publishChanges(client, resources);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        // Only cleanup of newly created external resources belongs here.
        // Preserve the original business/COMMIT failure if cleanup also fails.
        for(const action of afterRollback){
          try{await action();}catch(cleanupError){console.error("Rollback file cleanup failed",{code:cleanupError.code??"ROLLBACK_CLEANUP_FAILED"});}
        }
        throw error;
      } finally {
        client.release();
      }
      // SQL is already durable. A failed cleanup must not report that the
      // business operation rolled back; retain the unused file and log it.
      for (const action of afterCommit) {
        try {
          await action();
        } catch (error) {
          console.error("Post-commit file cleanup failed", {
            code: error.code,
            message: error.message,
          });
        }
      }
      return result;
    },
  };
  return new Proxy(api, {
    get(target, key) {
      if (key in target)
        return typeof target[key] === "function"
          ? target[key].bind(target)
          : target[key];
      if (key === "then" || typeof key === "symbol") return undefined;
      const domain = context.getStore()?.domain;
      if (!domain)
        throw new Error(
          `Database access outside a request transaction: ${key}`,
        );
      return typeof domain[key] === "function"
        ? domain[key].bind(domain)
        : domain[key];
    },
  });
}
