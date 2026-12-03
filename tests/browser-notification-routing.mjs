import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Notification targets open immediately in each role workspace",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/notification-routing-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    t.after(() => {
      assert.ok(
        fs.realpathSync(directory).startsWith(fs.realpathSync(base) + path.sep),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    });
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {useNavigationActions} from '../../../apps/web/src/state/actions/navigation.ts';
    function Harness() {
      const role = new URLSearchParams(location.search).get('role') || 'worker';
      const [selectedSection,setSelectedSection]=useState('service');
      const [managerScreen,setManagerScreen]=useState('notifications');
      const [selectedPropertyId,setSelectedPropertyId]=useState('other-property');
      const [ticketFrom,setTicketFrom]=useState('tickets');
      const [ticketId,setSelectedTicketId]=useState('');
      const [recordId,setServiceRecordId]=useState('');
      const [reading,setReadingNotification]=useState(null);
      const [ticketNotification,setTicketNotification]=useState(null);
      const [handover,setHandoverNotification]=useState(null);
      const [operations,setOperationsRoute]=useState({tab:'equipment',recordId:'other-record',propertyId:'other-property'});
      const [overview,setOverview]=useState({notifications:[{id:'notice-a',unread:true}],leases:[],units:[]});
      const actions=useNavigationActions({
        selectedSection,setSelectedSection,selectedPropertyId,setSelectedPropertyId,
        setManagerScreen,managerScreen,ticketFrom,setTicketFrom,overview,
        setSelectedTenantId:()=>{},setTenantDetailTab:()=>{},setSelectedUnitId:()=>{},
        setSelectedTicketId,setServiceRecordId,setReadingNotification,setTicketNotification,setOperationsRoute,setHandoverNotification,
        setDocumentNotification:()=>{},setAnnouncementNotification:()=>{},setAccountingNotification:()=>{},
        isManagerShell:role==='manager',session:{token:'fixture-token',user:{role}},
        setOverview,setError:()=>{},refreshWorkspace:async()=>{},
      });
      window.fixture={actions,state:{selectedSection,managerScreen,ticketId,recordId,reading,operations,overview,ticketNotification,handover}};
      return <pre>{JSON.stringify(window.fixture.state)}</pre>;
    }
    createRoot(document.getElementById('root')).render(<Harness/>);
  `,
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const server = http.createServer((request, response) => {
      const requested = path.resolve(
        root,
        "." + new URL(request.url, "http://localhost").pathname,
      );
      if (!requested.startsWith(root + path.sep) && requested !== root) {
        response.writeHead(403).end();
        return;
      }
      const file =
        requested === root || !fs.existsSync(requested)
          ? path.join(root, "index.html")
          : requested;
      response.setHeader(
        "Content-Type",
        file.endsWith(".js") ? "text/javascript" : "text/html",
      );
      response.end(fs.readFileSync(file));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? {channel:process.env.PLAYWRIGHT_CHANNEL} : {});
    t.after(() => browser.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    for (const role of ["worker", "tenant", "manager"]) {
      await t.test(
        `${role}: ticket and exact reading target; mark-read never delays navigation`,
        async () => {
          const page = await browser.newPage();
          const errors = [];
          page.on("pageerror", (e) => errors.push(e.message));
          let acknowledge;
          await page.route(
            "**/api/notifications/notice-a/read",
            async (route) => {
              await new Promise((resolve) => {
                acknowledge = resolve;
              });
              await route.fulfill({
                status: 503,
                contentType: "application/json",
                body: '{"error":"offline"}',
              });
            },
          );
          try {
            await page.goto(origin + "/?role=" + role);
            await page.waitForFunction(() => window.fixture);
            await page.evaluate(() => {
              void window.fixture.actions.openNotification({
                id: "notice-a",
                unread: true,
                entityType: "ticket",
                entityId: "ticket-a",
                type: "ticket_comment_added",
              });
            });
            await page.waitForFunction(
              () => window.fixture.state.ticketId === "ticket-a",
            );
            const ticket = await page.evaluate(() => window.fixture.state);
            assert.equal(ticket.overview.notifications[0].unread, false);
            assert.equal(ticket.ticketNotification.view, "discussion");
            assert.equal(
              role === "manager"
                ? ticket.managerScreen
                : ticket.selectedSection,
              role === "manager" ? "ticket-detail" : "service",
            );
            if (role !== "manager") assert.equal(ticket.recordId, "ticket-a");
            while (!acknowledge)
              await new Promise((resolve) => setTimeout(resolve, 10));
            acknowledge();
            await page.evaluate(() =>
              window.fixture.actions.openNotificationTarget({
                entityType: "reading_submission",
                entityId: "reading-a",
              }),
            );
            await page.waitForFunction(
              () => window.fixture.state.reading?.id === "reading-a",
            );
            const reading = await page.evaluate(() => window.fixture.state);
            assert.equal(reading.recordId, "");
            assert.equal(reading.ticketNotification, null);
            assert.equal(
              role === "manager"
                ? reading.managerScreen
                : reading.selectedSection,
              role === "manager"
                ? "operations"
                : role === "worker"
                  ? "service"
                  : "leases",
            );
            if (role === "manager")
              assert.deepEqual(reading.operations, {
                tab: "meters",
                recordId: "",
                propertyId: "",
              });
            await page.evaluate(() => window.fixture.actions.openNotificationTarget({
              entityType:"lease",entityId:"lease-a",handoverId:"inspection-b",type:"handover_scheduled"
            }));
            await page.waitForFunction(()=>window.fixture.state.handover?.id==="inspection-b");
            await page.evaluate(() =>
              window.fixture.actions.openNotificationTarget({
                entityType: "ticket",
                entityId: "ticket-b",
              }),
            );
            await page.waitForFunction(
              () => window.fixture.state.ticketId === "ticket-b",
            );
            assert.equal(
              await page.evaluate(() => window.fixture.state.reading),
              null,
            );
            assert.equal(await page.evaluate(()=>window.fixture.state.handover),null);
            assert.deepEqual(errors, []);
          } finally {
            acknowledge?.();
            await page.close();
          }
        },
      );
    }
  },
);
