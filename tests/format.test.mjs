import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wirehouse-format-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
await build({
  configFile: false,
  logLevel: "silent",
  build: {
    ssr: path.resolve("apps/web/src/shared/format.ts"),
    outDir: dir,
    rollupOptions: { output: { entryFileNames: "format.mjs" } },
  },
});
const { countLabel, formatDuration, formatPercent, formatPhone, personalIdentityCaption } = await import(
  pathToFileURL(path.join(dir, "format.mjs"))
);

test("Russian counts agree with the number", () => {
  const forms = ["действие", "действия", "действий"];
  assert.equal(countLabel(1, forms), "1 действие");
  assert.equal(countLabel(23, forms), "23 действия");
  assert.equal(countLabel(11, forms), "11 действий");
  assert.equal(countLabel(25, forms), "25 действий");
});

test("Shares use one Russian format on every screen", () => {
  assert.equal(formatPercent(53.6, "ru"), "53,6 %");
  assert.equal(formatPercent(100, "ru"), "100 %");
  assert.equal(formatPercent(11.14, "ru"), "11,1 %");
  assert.equal(formatPercent(53.6, "en"), "53.6%");
  assert.equal(formatPercent(null, "ru"), "—");
});

test("Russian phone numbers are grouped, others stay as stored", () => {
  assert.equal(formatPhone("+79123456789"), "+7 912 345-67-89");
  assert.equal(formatPhone("89123456789"), "+7 912 345-67-89");
  assert.equal(formatPhone("+7 (912) 345-67-89"), "+7 912 345-67-89");
  assert.equal(formatPhone("+12025550101"), "+12025550101");
  assert.equal(formatPhone(null), "—");
});

test("Deadlines round the same way in lists and cards", () => {
  assert.equal(formatDuration(0.2, "ru"), "1 ч");
  assert.equal(formatDuration(36, "ru"), "2 дн.");
  assert.equal(formatDuration(24 * 90, "ru"), "3 мес.");
});

test("identity caption shows the tenant's company and properties, not the selected one", () => {
  const properties = [{ id: "a", name: "Логопарк Северный" }, { id: "b", name: "Речной" }];
  const units = [{ id: "u1", propertyId: "a" }, { id: "u2", propertyId: "b" }];
  assert.equal(
    personalIdentityCaption("Арендатор", "tenant", { properties, units, leases: [{ unitId: "u1" }, { unitId: "u2" }], tenants: [{ name: "ООО Кедровая Логистика" }] }),
    "ООО Кедровая Логистика · 2 объекта",
  );
  assert.equal(
    personalIdentityCaption("Арендатор", "tenant", { properties, units, leases: [{ unitId: "u1" }], tenants: [{ name: "ООО Кедровая Логистика" }] }),
    "ООО Кедровая Логистика · Логопарк Северный",
  );
  assert.equal(
    personalIdentityCaption("Исполнитель", "worker", { properties: properties.slice(1), units, leases: [] }),
    "Исполнитель · Речной",
  );
});
