import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";
import { fixture } from "./fixtures.mjs";
import { startBusinessHttp } from "./postgres/http-fixture.mjs";

test("A manager defines the checklist and photo evidence from the ticket; the assigned worker sees the saved steps", {
  timeout: 120000, skip: !process.env.TEST_POSTGRES_URL,
}, async t => {
  const f = fixture();
  t.after(f.cleanup);
  let browser, web;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await web?.close(); }
  });
  const ticket = f.db.createTicket({unitId:f.unit.id, tenantId:f.tenant.id, leaseId:f.lease.id,
    title:"Нет электропитания", description:"В помещении пропало питание", category:"electrical", priority:"medium",
    createdBy:f.manager.id, assignedTo:f.worker.id});
  const { base, call } = await startBusinessHttp(t, f);
  web = await createServer({root:path.resolve("apps/web"), logLevel:"error",
    define:{"import.meta.env.VITE_WAREHOUSE_API_BASE_URL":"location.origin"},
    server:{host:"127.0.0.1", port:0, proxy:{"/api":{target:base,ws:true}}}});
  await web.listen();
  const origin = "http://127.0.0.1:" + web.httpServer.address().port;
  browser = await chromium.launch({channel:process.platform === "win32" ? "msedge" : undefined});
  const ticketHash = "#screen=ticket-detail&ticket=" + ticket.id + "&ticketFrom=dashboard";
  async function open(actor, width) {
    const page = await browser.newPage({locale:"ru-RU", viewport:{width, height:880}});
    await page.goto(origin);
    await page.locator('input[name="email"]').fill(actor.email);
    await page.locator('input[name="password"]').fill("test-password-123");
    await page.locator('form.auth-form button[type="submit"]').click();
    await page.locator(".auth-form").waitFor({state:"hidden"});
    const hash = actor.role === "worker" ? "#section=service&serviceTicket=" + ticket.id + "&ticket=" + ticket.id : ticketHash;
    await page.evaluate(hash => { location.hash = hash; }, hash);
    await page.getByRole("heading", {name:ticket.title,exact:true}).waitFor({timeout:15000});
    return page;
  }
  const page = await open(f.manager, 1280);
  await page.getByRole("button", {name:"Изменить план работы"}).click();
  const form = page.locator("form.work-requirements");
  await form.getByRole("button", {name:"Добавить пункт"}).click();
  await form.getByRole("textbox", {name:"Пункт 1"}).fill("Проверить вводное напряжение");
  await form.getByLabel("После выполнения").check();
  await form.getByRole("textbox", {name:"Причина изменения"}).fill("Согласован объём проверки");
  await page.setViewportSize({width:390,height:844});
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const saved = page.waitForResponse(r => r.url().endsWith("/tickets/" + ticket.id) && r.request().method() === "PUT");
  await form.getByRole("button", {name:"Сохранить план"}).click();
  assert.equal((await saved).status(), 200);
  const route = "/api/tickets/" + ticket.id;
  const actual = (await call(route, f.manager)).body.item;
  assert.deepEqual(actual.checklistItems.map(i => i.label), ["Проверить вводное напряжение"]);
  const workflow = (await call(route + "/workflow", f.worker)).body;
  assert.equal(workflow.capabilities.planWork, false);
  assert.equal(workflow.item.requireBeforePhoto, false);
  assert.equal(workflow.item.requireAfterPhoto, true);
  const worker = await open(f.worker, 390);
  await worker.getByRole("checkbox", {name:/Проверить вводное напряжение/}).waitFor();
  assert.equal(await worker.getByRole("button", {name:"Изменить план работы"}).count(), 0);
});
