import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Shared comment audience is explicit, keyboard accessible and fits phone/desktop",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/comment-audience-tests");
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
      '<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="./entry.jsx"></script></html>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{CommentAudience,CommentAudienceLabel}from'../../../apps/web/src/ui/CommentAudience.tsx';
    import{IconButton,Textarea}from'../../../apps/web/src/ui/index.tsx';
    import{ActionIcon}from'../../../apps/web/src/features/business/ActionIcon.tsx';
    import{MessageTime}from'../../../apps/web/src/ui/MessageTime.tsx';
    import{RoleAvatar}from'../../../apps/web/src/ui/RoleAvatar.tsx';
    import{snapshotComment}from'../../../apps/web/src/shared/comment-composer.ts';
    import'../../../apps/web/src/styles.css';import'../../../apps/web/src/ui/conversation.css';import'../../../apps/web/src/features/tickets/workspace.css';import'../../../apps/web/src/features/tickets/ticket-conversation.css';import'./harness.css';
    window.commands=[];
    function Example({role}){const[draft,setDraft]=useState({content:'',audience:'internal'});return <main><h1>Чат</h1><div className="conversation-body" role="log" aria-label="Сообщения"><article className="conversation-message"><strong className="conversation-author"><RoleAvatar role="manager" size={24}/><span>Андрей Соколов</span>{role!=='tenant'&&<CommentAudienceLabel audience="client"/>}</strong><p>Осмотр проведём завтра к десяти. Ответственный на месте?</p><MessageTime at="2026-11-29T10:20:00Z" locale="ru"/></article>{role!=='tenant'&&<article className="conversation-message conversation-message--outgoing"><strong className="conversation-author"><RoleAvatar role="worker" size={24}/><span>Алексей Крылов</span><CommentAudienceLabel audience="internal"/></strong><p>Нужно взять запасной выключатель из мастерской.</p><MessageTime at="2026-11-29T10:21:00Z" locale="ru"/></article>}</div><form className="conversation-compose ticket-comment-compose" onSubmit={event=>{event.preventDefault();window.commands.push(snapshotComment(draft,role));setDraft(current=>({...current,content:''}));}}>{role!=='tenant'&&<CommentAudience value={draft.audience} onChange={audience=>setDraft(current=>({...current,audience}))}/>}<Textarea aria-label="Сообщение" rows={1} value={draft.content} onChange={event=>setDraft(current=>({...current,content:event.target.value}))}/><IconButton variant="primary" label="Отправить" type="submit" disabled={!draft.content.trim()}><ActionIcon name="send"/></IconButton></form></main>}
    function App(){const[role,setRole]=useState('manager');window.changeRole=setRole;return <div className="ticket-record"><Example key={role} role={role}/></div>;}createRoot(document.getElementById('root')).render(<App/>);
  `,
    );
    fs.writeFileSync(
      path.join(directory, "harness.css"),
      "body{margin:0}main{height:100dvh;max-width:760px;margin:auto;display:flex;flex-direction:column;min-width:0}h1{margin:0;padding:16px;font-size:22px;line-height:28px}.conversation-body{min-height:0}.conversation-compose{flex-shrink:0}",
    );
    await build({
      root: directory,
      publicDir: path.resolve("apps/web/public"),
      configFile: false,
      logLevel: "silent",
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist"),
      server = http.createServer((req, res) => {
        const pathname = new URL(req.url, "http://localhost").pathname;
        const file = path.resolve(
          root,
          "." + (pathname === "/" ? "/index.html" : pathname),
        );
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.setHeader(
          "Content-Type",
          file.endsWith(".js")
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
            : file.endsWith(".svg")
              ? "image/svg+xml"
              : "text/html",
        );
        res.end(fs.readFileSync(file));
      });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((r) => server.close(r)));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 320, height: 760 },
      reducedMotion: "reduce",
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("heading", { name: "Чат" }).waitFor();
    const evidence = process.env.WAREHOUSE_COMMENT_UI_EVIDENCE;
    if (evidence) fs.mkdirSync(evidence, { recursive: true });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const role of ["manager", "worker", "admin", "tenant"]) {
        await page.evaluate((role) => window.changeRole(role), role);
        await page.waitForTimeout(40);
        const selector = page.getByRole("combobox", {
          name: "Кому видно сообщение",
        });
        if (role === "tenant") {
          assert.equal(await selector.count(), 0);
          assert.equal(
            await page
              .getByText("Нужно взять запасной выключатель из мастерской.")
              .count(),
            0,
          );
        } else {
          assert.equal(await selector.inputValue(), "internal");
          await selector.focus();
          assert.equal(
            await selector.evaluate((el) => document.activeElement === el),
            true,
          );
          await selector.selectOption("client");
          assert.equal(await selector.inputValue(), "client");
        }
        await page
          .getByRole("textbox", { name: "Сообщение", exact: true })
          .fill("Встречаем в десять");
        await page
          .getByRole("button", { name: "Отправить", exact: true })
          .click();
        assert.equal(
          await page.evaluate(() => window.commands.at(-1).audience),
          "client",
        );
        const geometry = await page.evaluate(() => ({
          width: document.documentElement.clientWidth,
          scroll: document.documentElement.scrollWidth,
          composer: document
            .querySelector(".conversation-compose")
            .getBoundingClientRect()
            .toJSON(),
          selector: document
            .querySelector(".conversation-audience")
            ?.getBoundingClientRect()
            .toJSON(),
          textbox: document.querySelector('textarea').getBoundingClientRect().toJSON(),
          button: document
            .querySelector("button[type=submit]")
            .getBoundingClientRect()
            .toJSON(),
        }));
        assert.ok(
          geometry.scroll <= geometry.width,
          `${role}/${width} overflow`,
        );
        assert.ok(geometry.button.height >= 44);
        assert.ok(geometry.textbox.width >= geometry.composer.width - 82,
          `${role}/${width}: message input must retain the main composer row`);
        assert.ok(Math.abs(geometry.textbox.bottom - geometry.button.bottom) <= 1);
        if (geometry.selector) assert.ok(geometry.selector.bottom <= geometry.textbox.top);
        assert.ok(geometry.composer.bottom <= 801);
        if (geometry.selector)
          assert.ok(geometry.selector.width >= geometry.composer.width - 26);
        if (evidence && ["worker", "tenant"].includes(role))
          await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0));
        if (evidence && ["worker", "tenant"].includes(role))
          await page.screenshot({
            path: path.join(evidence, `comment-audience-${role}-${width}.png`),
            fullPage: true,
          });
      }
    }
    assert.deepEqual(errors, []);
  },
);
