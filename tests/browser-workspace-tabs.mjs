import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Compact mobile tabs keep every destination accessible and preserve desktop keyboard navigation",
  { timeout: 120000 },
  async (t) => {
    const base = path.resolve(".local/workspace-tabs-tests");
    fs.mkdirSync(base, { recursive: true });
    const directory = fs.mkdtempSync(path.join(base, "run-"));
    fs.writeFileSync(
      path.join(directory, "index.html"),
      '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {WorkspaceTabs} from '../../../apps/web/src/ui/WorkspaceTabs.tsx';
    import '../../../apps/web/src/styles.css';
    import '../../../apps/web/src/features/tickets/mobile-service.css';
    import './harness.css';
    const ticket=[{id:'work',label:'Работа'},{id:'files',label:'Фото и файлы',mobileLabel:'Фото',count:2},{id:'discussion',label:'Обсуждение',mobileLabel:'Чат',count:6},{id:'related',label:'Связи'},{id:'conditions',label:'Условия работы'},{id:'history',label:'История решений',disabled:true}];
    const rental=[{id:'accounts',label:'Оплаты'},{id:'leases',label:'Договоры'},{id:'readings',label:'Показания'},{id:'documents',label:'Документы'},{id:'services',label:'Услуги'},{id:'connection',label:'Связь'}];
    function Example({name,title,items,primary}){const[value,setValue]=useState(items[0].id);return <section data-case={name} className={name==='ticket'?'ticket-record--personal':''}><div className="ticket-record-header"><h2>{title}</h2><WorkspaceTabs label={title} items={items} value={value} onChange={setValue} mobilePrimary={primary} idPrefix={name}/></div>{items.map(item=><div role="tabpanel" id={name+'-panel-'+item.id} aria-labelledby={name+'-tab-'+item.id} hidden={item.id!==value} key={item.id}><p>{item.label}</p><button>Действие раздела</button></div>)}</section>}
    createRoot(document.getElementById('root')).render(<main><Example name="ticket" title="Разделы заявки" items={ticket} primary={['work','files','discussion']}/><Example name="rental" title="Моя аренда" items={rental} primary={['accounts','readings']}/><Example name="default" title="Эксплуатация" items={rental}/></main>);
  `,
    );
    fs.writeFileSync(
      path.join(directory, "harness.css"),
      "body{margin:0;background:var(--ui-bg);color:var(--ui-text)}main{max-width:960px;margin:auto;padding:16px;box-sizing:border-box}section[data-case]{margin-bottom:32px;min-width:0}section[data-case]>div[role=tabpanel]{min-height:64px}h2{font-size:20px;margin:0 0 12px}",
    );
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, "http://localhost");
      const file = path.resolve(
        root,
        "." + (url.pathname === "/" ? "/index.html" : url.pathname),
      );
      if (
        !file.startsWith(root + path.sep) ||
        !fs.existsSync(file) ||
        !fs.statSync(file).isFile()
      ) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.setHeader(
        "Content-Type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".woff2")
              ? "font/woff2"
              : "text/html",
      );
      response.end(fs.readFileSync(file));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        server.closeAllConnections();
        await new Promise((resolve, reject) =>
          server.close((error) => error ? reject(error) : resolve()),
        );
      }
    }, { timeout: 15000 });
    browser = await chromium.launch();
    const page = await browser.newPage({
      locale: "ru-RU",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const address = `http://127.0.0.1:${server.address().port}`;
    const labelsValid = async () =>
      assert.deepEqual(
        await page.locator('[role="tabpanel"]').evaluateAll((panels) =>
          panels.flatMap((panel) => {
            const id = panel.getAttribute("aria-labelledby");
            return document.querySelectorAll('[id="' + id + '"]').length === 1
              ? []
              : [id];
          }),
        ),
        [],
      );
    const singleRow = async (scope) => {
      const layout = await scope
        .locator(".ui-workspace-tabs-mobile")
        .evaluate((node) => ({
          overflow: node.scrollWidth > node.clientWidth + 1,
          tops: [
            ...node.querySelectorAll("[role=tab],.ui-workspace-tabs-more"),
          ].map((button) => Math.round(button.getBoundingClientRect().top)),
          height: node.getBoundingClientRect().height,
        }));
      assert.equal(layout.overflow, false);
      assert.equal(new Set(layout.tops).size, 1);
      assert.ok(layout.height <= 56, JSON.stringify(layout));
    };
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(address);
      const ticket = page.locator("[data-case=ticket]");
      await ticket.getByRole("tab", { name: "Работа", exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await ticket.getByRole("tab").count(), 3);
      assert.equal(
        await ticket
          .getByRole("tab", { name: "Фото: Фото и файлы", exact: true })
          .count(),
        1,
      );
      assert.equal(
        await page.locator("[data-case=rental]").getByRole("tab").count(),
        2,
      );
      assert.equal(
        await page.locator("[data-case=default]").getByRole("tab").count(),
        3,
      );
      await labelsValid();
      for (const name of ["ticket", "rental", "default"])
        await singleRow(page.locator("[data-case=" + name + "]"));
      // Narrow displays must not split Russian words into individual syllables.
      const directoryTabs = page.locator("[data-case=default]");
      await directoryTabs.getByRole("button", { name: "Ещё", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Документы" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await singleRow(directoryTabs);
      if (width === 320) {
        const hidden = directoryTabs.locator('[role="tab"][aria-hidden="true"]').first();
        const label = await hidden.getAttribute("title");
        await directoryTabs.getByRole("tab", { selected: true }).click();
        const picker = page.getByRole("dialog");
        await picker.getByRole("button", { name: label, exact: true }).click();
        await picker.waitFor({ state: "detached" });
        assert.equal(await directoryTabs.getByRole("tab", { selected: true }).getAttribute("title"), label);
      }
      assert.equal(
        await directoryTabs.getByRole("tablist").evaluate((list) => {
          const active = list.querySelector('[aria-selected="true"]').getBoundingClientRect();
          const bar = list.getBoundingClientRect();
          return active.left >= bar.left - 1 && active.right <= bar.right + 1 &&
            list.scrollWidth <= list.clientWidth + 1 &&
            [...list.querySelectorAll(".ui-workspace-tab__label")].every((label) =>
              label.getBoundingClientRect().height <= parseFloat(getComputedStyle(label).lineHeight) + 1
            );
        }),
        true,
      );
      await page.screenshot({
        path: path.join(directory, `tabs-${width}.png`),
        fullPage: true,
      });
      await ticket.getByRole("button", { name: "Ещё", exact: true }).click();
      const sheet = page.getByRole("dialog", {
        name: "Разделы заявки",
        exact: true,
      });
      await sheet.waitFor();
      const box = await sheet.boundingBox();
      assert.ok(
        Math.abs(box.y + box.height - 900) <= 2,
        "Chooser must be a bottom sheet",
      );
      assert.equal(
        await sheet
          .getByRole("button", { name: "История решений", exact: true })
          .isDisabled(),
        true,
      );
      if (width === 390)
        await page.screenshot({
          path: path.join(directory, "tabs-390-more.png"),
          fullPage: true,
        });
      await sheet.getByRole("button", { name: "Связи", exact: true }).click();
      const selected = ticket.getByRole("tab", {
        name: "Ещё: Связи",
        exact: true,
      });
      await selected.waitFor();
      assert.equal(await selected.getAttribute("aria-selected"), "true");
      assert.equal(
        await ticket.locator("#ticket-panel-related").isVisible(),
        true,
      );
      await labelsValid();
      await singleRow(ticket);
      assert.equal(await ticket.getByRole("tab").count(), 4);
      await selected.click();
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      assert.equal(
        await selected.evaluate((node) => node === document.activeElement),
        true,
        "Escape returns focus to current destination",
      );
      if (width === 390)
        await page.screenshot({
          path: path.join(directory, "tabs-390-selected.png"),
          fullPage: true,
        });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        true,
      );
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(address);
    const desktop = page.locator("[data-case=ticket]");
    await desktop.getByRole("tab", { name: "Работа", exact: true }).waitFor();
    assert.equal(await desktop.getByRole("tab").count(), 6);
    assert.equal(
      await page.getByRole("button", { name: "Ещё", exact: true }).count(),
      0,
    );
    const work = desktop.getByRole("tab", { name: "Работа", exact: true });
    await work.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(
      await desktop
        .getByRole("tab", { name: "Фото и файлы", exact: false })
        .getAttribute("aria-selected"),
      "true",
    );
    await page.keyboard.press("End");
    assert.equal(
      await desktop
        .getByRole("tab", { name: "Условия работы", exact: true })
        .getAttribute("aria-selected"),
      "true",
    );
    await page.keyboard.press("ArrowRight");
    assert.equal(await work.getAttribute("aria-selected"), "true");
    await page.keyboard.press("Home");
    assert.equal(
      await work.evaluate((node) => node === document.activeElement),
      true,
    );
    await labelsValid();
    await page.screenshot({
      path: path.join(directory, "tabs-1440.png"),
      fullPage: true,
    });
    // A viewport change must preserve the destination and dismiss its mobile
    // chooser without leaving focus on the removed disclosure trigger.
    await page.setViewportSize({ width: 390, height: 900 });
    await desktop.getByRole("button", { name: "Ещё", exact: true }).click();
    const chooser = page.getByRole("dialog", {
      name: "Разделы заявки",
      exact: true,
    });
    await chooser.getByRole("button", { name: "Связи", exact: true }).click();
    await desktop.getByRole("tab", { name: "Ещё: Связи", exact: true }).click();
    await chooser.waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await chooser.waitFor({ state: "detached" });
    const restored = desktop.getByRole("tab", { name: "Связи", exact: true });
    assert.equal(await restored.getAttribute("aria-selected"), "true");
    await page.waitForFunction(
      () => document.activeElement?.id === "ticket-tab-related",
    );
    await page.setViewportSize({ width: 360, height: 900 });
    await desktop
      .getByRole("tab", { name: "Ещё: Связи", exact: true })
      .waitFor();
    await labelsValid();
    await singleRow(desktop);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        componentHarness: true,
        productionRequests: 0,
        widths: [320, 360, 390, 1440],
        screenshots: directory,
        desktopKeyboard: true,
        stableAriaLabels: true,
        secondarySelection: true,
        bottomSheetEscape: true,
        liveViewportTransition: true,
      }),
    );
  },
);
