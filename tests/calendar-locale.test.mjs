import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copy } from "../apps/web/src/projectData.ts";

test("the Russian and English UI dictionaries cover the same labels", () => {
  function keys(value, prefix = "") {
    if (typeof value === "string") {
      assert.ok(value.trim(), prefix);
      return [prefix];
    }
    return Object.entries(value).flatMap(([key, child]) => keys(child, prefix + "." + key)).sort();
  }
  assert.deepEqual(keys(copy.ru), keys(copy.en));
  assert.equal(copy.ru.auth.phone, "Телефон");
});

for (const [zone, day] of [
  ["Asia/Yekaterinburg", "2026-03-01"],
  ["America/Los_Angeles", "2026-02-28"],
  ["UTC", "2026-02-28"],
]) {
  test("calendar forms, dates and deadlines in " + zone, () => {
    const script = `
      import assert from "node:assert/strict";
      import { calendarDate, localDay, remainingDays } from "./apps/web/src/shared/calendar.ts";
      const instant = new Date("2026-02-28T21:30:00Z");
      assert.equal(localDay(instant), ${JSON.stringify(day)});
      assert.equal(localDay(calendarDate("2026-03-01")), "2026-03-01");
      assert.equal(calendarDate("2026-03-01T04:30:00+07:00").getTime(), instant.getTime());
      assert.equal(remainingDays(${JSON.stringify(day)}, instant), 0);
      assert.equal(remainingDays("2026-03-09", new Date(2026, 2, 8, 23)), 1);
      assert.equal(remainingDays("2026-11-02", new Date(2026, 9, 31, 23)), 2);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, TZ: zone }, stdio: "pipe",
    });
  });
}
