import { exchangeAttemptLimit, exchangeRetryAt, expireExchangeClaim } from "../domain/exchange-retry.js";
import { contextCan } from "../domain/context-access.js";
import { parseJsonBody } from "../http/body.js";
import { parseDto } from "../http/body.js";
import { exchangeExportQuery, exchangePageQuery } from "../../../../packages/contracts/src/registry.ts";
import { exchangeJournalReport } from "../services/exchange-journal-report.js";
import { assertPermission } from "../services/permissions.js";
import { applyNativeReadingResult } from "../domain/native-reading-result.js";
import { applyNativeServiceActResult } from "../domain/native-service-act-result.js";
import { reconcileAccountingSource, reconciliationDue } from "../domain/accounting-reconciliation.js";
import { createAccountingBootstrapReport } from "../domain/accounting-bootstrap-report.js";
import { integrationIssueLabel } from "../domain/integration-shared.js";
import { configureIntegrationCircuit, readIntegrationCircuit, recordIntegrationSuccess, recordIntegrationFailure, claimIntegrationProbe } from "../domain/integration-circuit.js";
import {
  businessError,
  requiredRecord,
  publicSource,
  publicAccount,
  publicExternalLink,
  saveSource,
  rotateSourceToken,
  authenticateSource,
  saveExternalLink,
  selectLinkAuthority,
  saveAccount,
  processExchange,
} from "../domain/accounting.js";
const summary = ({ payload, payloadHash, ...row }) => row;
const reportSummary = ({payloadHash,report,...row}) => ({...row,report:{...report,issues:undefined,issueCount:report.issues.length}});
export function createAccountingRoutes({
  db,
  requireAuth,
  ok,
  json,
  getScopedLease,
  exchangeEnvironment,
  notifyStatementChanges = async () => {},
}) {
  async function finishExchange(sourceId, input, actorId = null) {
    const result = processExchange(db, sourceId, input, exchangeEnvironment, { respectSchedule: actorId === null });
    if (result.status === "applied" && result.statementChanges?.length)
      await notifyStatementChanges({ changes: result.statementChanges, actorId });
    return result;
  }
  return async (request, response, url) => {
    const path = url.pathname,
      method = request.method;
    if (!/^\/api\/(accounting|integrations\/accounting)(\/|$)/.test(path))
      return false;
    try {
      const machine = path.match(
        /^\/api\/integrations\/accounting\/([a-zA-Z0-9-]+)\/(capabilities|runs|messages|reconciliation|outbox\/claim|outbox\/([a-zA-Z0-9-]+)\/ack)$/,
      );
      if (machine) {
        const source = authenticateSource(
          db,
          machine[1],
          request.headers.authorization?.replace(/^Bearer /, ""),
        );
        if (source.environment !== exchangeEnvironment)
          throw businessError(
            "Источник другой среды",
            409,
            "ENVIRONMENT_MISMATCH",
          );
        if (machine[2] === "capabilities") {
          if (method !== "GET")
            throw businessError("Метод не поддерживается", 405);
          ok(response, {
            sourceId: source.id,
            environment: exchangeEnvironment,
            schemaVersion: 1,
            reconciliation: true,
            reconciliationDue: reconciliationDue(db, source.id),
            sourceDocuments: true,
            nativeServiceActResults: true,
            maxPdfBytes: 12000000,
            runReports: true,
            incomingKinds: [
              "properties",
              "units",
              "tenants",
              "leases",
              "meters",
              "accounts",
              "statements",
            ],
            outgoingKinds: [
              "readings",
              "work_results",
              "work_reopened",
              "service_acts",
              "meter_registrations",
            ],
          });
          return true;
        }
        if (method !== "POST")
          throw businessError("Метод не поддерживается", 405);
        const input = await parseJsonBody(request);
        if (machine[2] === 'reconciliation') {
          const result = reconcileAccountingSource(db, source.id, input);
          ok(response, {...result,item:reportSummary(result.item)});
          return true;
        }
        if (machine[2] === "runs") {
          if (source.lastRunId !== input.runId) {
            const infrastructureFailure = /^(?:CRM_UNAVAILABLE|CRM_HTTP_(?:429|5\d\d)|EXCHANGE_(?:HTTP|NETWORK|TIMEOUT)|HTTP_(?:TIMEOUT|NETWORK)|NETWORK_ERROR|REQUEST_TIMEOUT)/.test(input.error ?? '');
            const recordCircuit = async () => {
              if (input.status === 'ok') {
                if (db.integrationCircuitSuccess) await db.integrationCircuitSuccess('one_c',source.id,{sourceId:source.id});
                else recordIntegrationSuccess(db,'one_c',source.id,{sourceId:source.id});
              } else if (infrastructureFailure) {
                const options={sourceId:source.id,code:'NETWORK_ERROR',token:input.runId};
                if(db.integrationCircuitFailure)await db.integrationCircuitFailure('one_c',source.id,options);
                else recordIntegrationFailure(db,'one_c',source.id,options);
              }
            };
            // A semantic refusal (wrong period/contract/file/etc.) does not
            // indicate an unavailable transport and must never open a breaker.
            if (db.afterCommit && db.integrationCircuitSuccess) db.afterCommit(recordCircuit);
            else await recordCircuit();
            source.lastSeenAt = new Date().toISOString();
            source.lastRunId = input.runId;
            source.lastError =
              input.status === "failed"
                ? (input.error ?? "EXCHANGE_FAILED")
                : null;
            if (input.status === "ok")
              source.lastSuccessfulAt = source.lastSeenAt;
          }
          ok(response, { accepted: true });
          return true;
        }
        if (machine[2] === "messages")
          ok(
            response,
            await finishExchange(source.id, input),
          );
        else if (machine[2] === "outbox/claim") {
          const probe = db.integrationCircuitClaim ? await db.integrationCircuitClaim('one_c',source.id,{sourceId:source.id}) : claimIntegrationProbe(db, 'one_c', source.id, { sourceId: source.id });
          if (!probe.allowed) { ok(response, { items: [], circuit: { state: probe.circuit.state, retryAt: probe.circuit.nextProbeAt } }); return true; }
          const now = new Date().toISOString();
          for (const row of db.data.exchange_outbox) {
            if (row.sourceId === source.id) expireExchangeClaim(row, now);
          }
          const items = db.data.exchange_outbox
            .filter(
              (r) =>
                r.sourceId === source.id &&
                (input.kinds
                  ? input.kinds.includes(r.kind)
                  : r.kind !== "meter_registrations") &&
                r.status !== "applied" &&
                (r.status !== "failed" || r.attempts < exchangeAttemptLimit) &&
                (!r.nextAttemptAt || r.nextAttemptAt <= now),
            )
            .slice(0, probe.probe ? 1 : input.limit);
          for (const row of items) {
            row.attempts++;
            row.updatedAt = now;
            row.nextAttemptAt = exchangeRetryAt(row.attempts);
          }
          ok(response, {
            items: items.map((r) => ({ ...summary(r), payload: r.payload })),
          });
        } else {
          const row = requiredRecord(db, "exchange_outbox", machine[3]);
          if (row.sourceId !== source.id)
            throw businessError("Сообщение другого источника", 404);
          if (!input.accepted && !input.error?.trim())
            throw businessError("Укажите причину отказа");
          if (input.result) {
            if (row.kind === "service_acts") applyNativeServiceActResult(db, row, input.result);
            else applyNativeReadingResult(db, row, input.result);
          }
          if (row.status === "applied") {
            if (!input.accepted)
              throw businessError("Доставка уже подтверждена", 409);
          } else {
            row.status = input.accepted ? "applied" : "failed";
            row.error = input.accepted ? null : input.error;
            row.updatedAt = new Date().toISOString();
            row.nextAttemptAt = input.accepted || row.attempts >= exchangeAttemptLimit
              ? null
              : exchangeRetryAt(row.attempts);
          }
          ok(response, { item: summary(row) });
        }
        return true;
      }
      const actor = requireAuth(request, response);
      if (!actor) return true;
      const admin = actor.role === "admin";
      if (path === '/api/accounting/operations' && method === 'GET') {
        assertPermission(actor, 'accounting.manage');
        if (!admin) throw businessError('Отчёты доступны администратору', 403);
        const sourceId = url.searchParams.get('sourceId');
        const circuits = db.integrationCircuitList ? await db.integrationCircuitList(sourceId) : db.data.integration_circuits.filter(row => !sourceId || row.sourceId == null || row.sourceId === sourceId);
        const native = await Promise.all(db.data.accounting_sources.filter(source => !sourceId || source.id === sourceId).map(async source => ({sourceId:source.id,due:reconciliationDue(db,source.id),circuit:db.integrationCircuitRead ? await db.integrationCircuitRead('one_c',source.id,source.id) : readIntegrationCircuit(db,'one_c',source.id,source.id)})));
        ok(response, { reports: db.data.integration_reports.filter(row => !sourceId || row.sourceId === sourceId).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,100).map(reportSummary), circuits, native });
        return true;
      }
      const reportPath = path.match(/^\/api\/accounting\/reports\/([a-zA-Z0-9-]+)$/);
      if (reportPath && method === 'GET') {
        assertPermission(actor,'accounting.manage'); if (!admin) throw businessError('Отчёты доступны администратору',403);
        const report=requiredRecord(db,'integration_reports',reportPath[1]);
        const offset=Number(url.searchParams.get('offset')??0), limit=Number(url.searchParams.get('limit')??100);
        if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>200) throw businessError('Проверьте размер страницы');
        ok(response,{item:{...reportSummary(report),report:{...report.report,issues:report.report.issues.slice(offset,offset+limit).map(issue=>({...issue,recordLabel:integrationIssueLabel(db,report.sourceId,issue)}))}},total:report.report.issues.length,offset,limit}); return true;
      }
      if (path === '/api/accounting/circuits' && method === 'PUT') {
        assertPermission(actor, 'accounting.manage');
        if (!admin) throw businessError('Настройки доступны администратору', 403);
        const body=await parseJsonBody(request);
        ok(response, {item:db.integrationCircuitConfigure ? await db.integrationCircuitConfigure(body) : configureIntegrationCircuit(db,body)}); return true;
      }
      const bootstrap = path.match(/^\/api\/accounting\/sources\/([a-zA-Z0-9-]+)\/bootstrap-check$/);
      if (bootstrap && method === 'POST') {
        assertPermission(actor, 'accounting.manage');
        if (!admin) throw businessError('Проверка доступна администратору', 403);
        ok(response, createAccountingBootstrapReport(db,bootstrap[1],await parseJsonBody(request),{actorId:actor.id})); return true;
      }
      if (["/api/accounting/exchange", "/api/accounting/exchange.xlsx"].includes(path) && method === "GET") {
        assertPermission(actor, "exchange.manage");
        if (!admin) throw businessError("Журнал доступен администратору", 403);
        if (path.endsWith(".xlsx")) {
          const query = parseDto(exchangeExportQuery, Object.fromEntries(url.searchParams));
          const file = await exchangeJournalReport(db, query);
          response.writeHead(200, {
            "Content-Type": file.mimeType,
            "Content-Disposition": `attachment; filename="exchange-journal.xlsx"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          });
          response.end(file.content);
          return true;
        }
        const query = parseDto(
          exchangePageQuery,
          Object.fromEntries(url.searchParams),
        );
        ok(response, await db.exchangePage(query));
        return true;
      }
      if (path === "/api/accounting" && method === "GET") {
        const accounts = db.data.personal_accounts.filter((a) =>
          contextCan(db, actor, "finance.read", "personal_accounts", a.id),
        );
        const ids = new Set(accounts.map((a) => a.id));
        const sourceIds = new Set(accounts.map((a) => a.sourceId));
        ok(response, {
          sources: db.data.accounting_sources
            .filter((s) => admin || sourceIds.has(s.id))
            .map(publicSource),
          accounts: accounts.map((account) => publicAccount(db, account)),
          statements: db.data.account_statements.filter(
            (s) =>
              ids.has(s.accountId) &&
              contextCan(
                db,
                actor,
                "finance.read",
                "personal_accounts",
                s.accountId,
                new Date().toISOString().slice(0, 10),
                s.period + "-01",
              ),
          ),
          links: admin ? db.data.external_links.map(publicExternalLink) : [],
        });
        return true;
      }
      const source = path.match(
        /^\/api\/accounting\/sources(?:\/([a-zA-Z0-9-]+))?(?:\/(token|messages))?$/,
      );
      if (source && ["POST", "PUT"].includes(method)) {
        assertPermission(actor, "accounting.manage");
        const body = await parseJsonBody(request);
        if (source[2] === "token")
          ok(response, rotateSourceToken(db, source[1]));
        else if (source[2] === "messages")
          ok(
            response,
            await finishExchange(source[1], body, actor.id),
          );
        else ok(response, { item: saveSource(db, actor, source[1], body) });
        return true;
      }
      if (path === "/api/accounting/links" && method === "POST") {
        assertPermission(actor, "accounting.manage");
        const body = await parseJsonBody(request);
        ok(response, {
          item: publicExternalLink(
            db.transaction(() => saveExternalLink(db, body)),
          ),
        });
        return true;
      }
      const authority = path.match(
        /^\/api\/accounting\/links\/([a-zA-Z0-9-]+)\/authority$/,
      );
      if (authority && method === "POST") {
        assertPermission(actor, "accounting.manage");
        if (!admin)
          throw businessError("Основной источник выбирает администратор", 403);
        const body = await parseJsonBody(request);
        ok(response, {
          item: publicExternalLink(selectLinkAuthority(db, authority[1], body)),
        });
        return true;
      }
      const account = path.match(
        /^\/api\/accounting\/accounts(?:\/([a-zA-Z0-9-]+))?$/,
      );
      if (account && ["POST", "PUT"].includes(method)) {
        assertPermission(actor, "leases.write");
        const body = await parseJsonBody(request);
        if (
          !getScopedLease(actor, body.leaseId) ||
          !contextCan(db, actor, "leases.write", "leases", body.leaseId) ||
          (account[1] &&
            !getScopedLease(
              actor,
              requiredRecord(db, "personal_accounts", account[1]).leaseId,
            ))
        )
          throw businessError("Нет доступа к договору", 403);
        ok(response, {
          item: db.transaction(() => saveAccount(db, account[1], body)),
        });
        return true;
      }
      const retry = path.match(
        /^\/api\/accounting\/(inbox|outbox)\/([a-zA-Z0-9-]+)\/retry$/,
      );
      if (retry && method === "POST") {
        assertPermission(actor, "exchange.manage");
        await parseJsonBody(request);
        const row = requiredRecord(
          db,
          retry[1] === "inbox" ? "exchange_inbox" : "exchange_outbox",
          retry[2],
        );
        if (retry[1] === "outbox") {
          if (row.status === "applied")
            throw businessError("Доставка уже подтверждена", 409);
          row.status = "pending";
          row.nextAttemptAt = null;
          row.updatedAt = new Date().toISOString();
          ok(response, { item: summary(row) });
          return true;
        }
        ok(
          response,
          await finishExchange(row.sourceId, row.payload, actor.id),
        );
        return true;
      }
      throw businessError("Маршрут не найден", 404);
    } catch (error) {
      if (path === "/api/accounting/exchange.xlsx" && !error.status) {
        json(response, 500, { error: "Не удалось сформировать журнал обмена", code: "REPORT_EXPORT_FAILED" });
        return true;
      }
      json(response, error.status ?? 400, {
        error: error.message,
        code: error.code ?? "INVALID_REQUEST",
        ...(error.fields ? { fields: error.fields } : {}),
      });
    }
    return true;
  };
}
