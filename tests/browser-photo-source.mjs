import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { build } from "vite";
import { chromium } from "playwright";

test(
  "Native photo sources preserve real form files and workflow phases",
  { timeout: 60000 },
  async (t) => {
    const base = path.resolve(".local/photo-source-tests");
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
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><script>window.Capacitor={isNativePlatform:()=>true}</script><div id="root"></div><script type="module" src="./entry.jsx"></script>',
    );
    fs.writeFileSync(
      path.join(directory, "entry.jsx"),
      `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {ReadingPhotoField} from '../../../apps/web/src/features/business/ReadingsWorkspace.tsx';
    import {TicketWorkPhotos} from '../../../apps/web/src/features/business/TicketWorkPhotos.tsx';
    import {handleNativeBack} from '../../../apps/web/src/platform/native-back.ts';
    window.uploads=[];window.nativeBack=handleNativeBack;
    createRoot(document.getElementById('root')).render(<>
      <form id="reading"><ReadingPhotoField required/><button type="reset">Очистить</button></form>
      <TicketWorkPhotos workflow={{ticketId:'task',state:'in_progress',termsVersion:2,resultVersion:3,requireBeforePhoto:true,requireAfterPhoto:true}} documents={[]} canUpload busy={false} onUpload={(file,phase)=>window.uploads.push({name:file.name,phase})} onDownload={()=>{}}/>
    </>);
  `,
    );
    const workspaceContext = path.join(directory, "workspace-context.jsx").replaceAll("\\", "/");
    fs.writeFileSync(workspaceContext, `export function useWorkspace(){return {session:{token:'isolated-photo-source-token',user:{id:'photo-source-worker',role:'worker'}}};}`);
    await build({
      root: directory,
      configFile: false,
      logLevel: "silent",
      plugins: [{name:"photo-source-workspace-context",enforce:"pre",resolveId(source){if(/(?:^|\/)WorkspaceContext(?:\.tsx)?$/.test(source))return workspaceContext;}}],
      define: {
        "import.meta.env.VITE_WAREHOUSE_MOBILE_ROLES":
          JSON.stringify("tenant,worker"),
      },
      build: { outDir: path.join(directory, "dist") },
    });
    const root = path.join(directory, "dist");
    const server = http.createServer((req, res) => {
      const file = path.resolve(
        root,
        "." + new URL(req.url, "http://localhost").pathname,
      );
      const selected = file === root ? path.join(root, "index.html") : file;
      if (
        !selected.startsWith(root + path.sep) ||
        !fs.existsSync(selected) ||
        !fs.statSync(selected).isFile()
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        selected.endsWith(".js")
          ? "text/javascript"
          : selected.endsWith(".css")
            ? "text/css"
            : "text/html",
      );
      res.end(fs.readFileSync(selected));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === "win32" ? "msedge" : undefined)});
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
      reducedMotion: "reduce",
    });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
      "base64",
    );
    const choose = async (source) => {
      const pending = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: source, exact: true }).click();
      return pending;
    };
    await t.test(
      "Existing photos use the file provider, keep required form validity and can be replaced",
      async () => {
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => form.checkValidity()),
          false,
        );
        await page.getByLabel("Фотография прибора", { exact: true }).click();
        await page
          .getByRole("dialog", { name: "Добавить фотографию", exact: true })
          .waitFor();
        const chooser = await choose("Выбрать файл");
        assert.equal(await chooser.element().getAttribute("capture"), null);
        await chooser.setFiles({
          name: "meter-226.492.png",
          mimeType: "image/png",
          buffer: png,
        });
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => form.checkValidity()),
          true,
        );
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => new FormData(form).get("photo").name),
          "meter-226.492.png",
        );
        await page
          .getByAltText("Фотография прибора: meter-226.492.png")
          .waitFor();
      },
    );
    await t.test(
      "Camera selection transfers the returned file into the submitted photo field",
      async () => {
        await page.getByLabel("Фотография прибора", { exact: true }).click();
        const chooser = await choose("Снять фото");
        assert.equal(
          await chooser.element().getAttribute("capture"),
          "environment",
        );
        await chooser.setFiles({
          name: "camera.png",
          mimeType: "image/png",
          buffer: png,
        });
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => new FormData(form).get("photo").name),
          "camera.png",
        );
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => form.checkValidity()),
          true,
        );
      },
    );
    await t.test(
      "Back dismisses source selection while keeping the selected image; reset restores required validation",
      async () => {
        await page.getByLabel("Фотография прибора", { exact: true }).click();
        assert.equal(await page.evaluate(() => window.nativeBack()), true);
        await page
          .getByRole("dialog", { name: "Добавить фотографию", exact: true })
          .waitFor({ state: "hidden" });
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => new FormData(form).get("photo").name),
          "camera.png",
        );
        await page
          .getByRole("button", { name: "Очистить", exact: true })
          .click();
        assert.equal(
          await page
            .locator("#reading")
            .evaluate((form) => form.checkValidity()),
          false,
        );
      },
    );
    await t.test(
      "Workflow photo sources preserve before/after upload phases",
      async () => {
        await page
          .getByRole("button", {
            name: "Добавить фото до начала работ",
            exact: true,
          })
          .click();
        const before = await choose("Выбрать файл");
        assert.equal(await before.element().getAttribute("capture"), null);
        await before.setFiles({
          name: "before.png",
          mimeType: "image/png",
          buffer: png,
        });
        await page
          .getByRole("button", {
            name: "Добавить фото результата",
            exact: true,
          })
          .click();
        const after = await choose("Снять фото");
        assert.equal(
          await after.element().getAttribute("capture"),
          "environment",
        );
        await after.setFiles({
          name: "after.png",
          mimeType: "image/png",
          buffer: png,
        });
        assert.deepEqual(await page.evaluate(() => window.uploads), [
          { name: "before.png", phase: "before" },
          { name: "after.png", phase: "after" },
        ]);
        assert.deepEqual(errors, []);
      },
    );
  },
);
