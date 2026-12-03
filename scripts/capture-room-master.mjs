import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const [rolesFile, sampleFile, png] = process.argv.slice(2);
if (!png) throw Error("Usage: node scripts/capture-room-master.mjs role-file.json verified-room.json result.png");
const read = file => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const { origin, roles } = read(rolesFile);
assert.match(origin, /^https:\/\/[^/]+$/);
const credentials = roles.find(entry => entry.role === "tenant");
const sample = read(sampleFile);
const server = await createServer({ root: path.resolve("apps/web"), configFile: false, plugins: [react()],
  logLevel: "error", server: {host: "127.0.0.1", port: 0, hmr: false}, define: { "import.meta.env.VITE_WAREHOUSE_API_BASE_URL": 'window.location.origin' } });
let browser, authToken;
try {
  await server.listen();
  const local = server.resolvedUrls.local[0];
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHANNEL ? {channel: process.env.PLAYWRIGHT_CHANNEL} : {});
  const page = await browser.newPage({ viewport: {width: 1300, height: 900}, locale:"ru-RU" });
  page.setDefaultTimeout(20000);
  await page.routeWebSocket("**/api/**", socket => socket.close());
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.origin !== new URL(local).origin) return route.abort();
    const allowedPost = ["/api/auth/tenant/password-login", "/api/auth/refresh", "/api/auth/logout"];
    if (request.method() !== "GET" && !(request.method() === "POST" && allowedPost.includes(url.pathname))) return route.abort();
    const response = await route.fetch({ url: origin + url.pathname + url.search,
      headers: { ...request.headers(), origin, host: new URL(origin).host }, maxRedirects: 0, timeout: 20000 });
    if (url.pathname === "/api/auth/tenant/password-login" && response.ok()) authToken = (await response.json()).token;
    await route.fulfill({ response });
  });

  await page.goto(local);
  await page.getByRole("tab", {name:/По телефону|Арендатор|Клиент/i}).click();
  await page.getByRole("button", {name:"Войти с паролем"}).click();
  await page.locator('input[type="tel"],input[name="phone"]').first().fill(credentials.login);
  await page.locator('input[type="password"]').fill(credentials.password);
  await page.locator("form button[type=submit]").first().click();
  await page.waitForSelector("form.auth-form", {state:"hidden"});
  const rentLink = page.getByRole("navigation", {name:"Разделы приложения"}).getByRole("button", {name:/^Аренда/});
  const roomTab = page.getByRole("tab", {name:"Помещения",exact:true});
  if (!await roomTab.isVisible()) await rentLink.click();
  await roomTab.click();
  const card = page.getByRole("article", {name:"Помещение "+sample.unit.number,exact:true});
  for (const value of [sample.property.address, sample.unit.building, ...sample.leases.map(r=>r.contractNumber), ...sample.accounts.map(r=>r.number)])
    await card.getByText(value,{exact:true}).first().waitFor();
  await page.evaluate(()=>document.fonts.ready);
  await card.screenshot({path:png});
  console.log("Verified tenant card",sample.unit.number,png);
} finally {
  if (authToken && browser) {
    const page = browser.contexts()[0]?.pages()[0];
    if (page) await page.request.post(origin + "/api/auth/logout", {headers:{authorization:"Bearer "+authToken,origin}}).catch(()=>{});
  }
  await browser?.close();
  await server.close();
}
