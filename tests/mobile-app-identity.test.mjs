import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  mobileAppIdentity,
  withAndroidIdentity,
} from "../apps/mobile/scripts/app-identity.mjs";

const qa = {
  WAREHOUSE_MOBILE_QA: "1",
  WAREHOUSE_MOBILE_DEV_HTTP: "1",
  VITE_WAREHOUSE_API_BASE_URL: "http://127.0.0.1:5499",
};
test("Public identity stays permanent and local QA is explicitly isolated without provider keys", () => {
  assert.deepEqual(mobileAppIdentity({}), {
    namespace: "ru.skladkontur.app",
    applicationId: "ru.skladkontur.app",
    appName: "Склад Контур",
    qa: false,
  });
  const result = mobileAppIdentity(qa);
  assert.equal(result.applicationId, "ru.skladkontur.qa");
  assert.equal(result.namespace, "ru.skladkontur.app");
  assert.equal(result.appName, "Склад Контур QA");
  for (const overrides of [
    { WAREHOUSE_MOBILE_DEV_HTTP: "0" },
    { VITE_WAREHOUSE_API_BASE_URL: "https://production.invalid" },
    { VITE_WAREHOUSE_API_BASE_URL: "http://192.168.1.2:5499" },
    { WAREHOUSE_GOOGLE_SERVICES_JSON: "private-file" },
    { WAREHOUSE_IOS_PUSH: "1" },
  ])
    assert.throws(() => mobileAppIdentity({ ...qa, ...overrides }));
  assert.throws(() => mobileAppIdentity(qa, "ios"));
  assert.throws(() => mobileAppIdentity({ WAREHOUSE_MOBILE_QA: "true" }));
});
test("QA/public re-preparation preserves native plugin namespace and restores all Android identity strings", () => {
  const original = {
    gradle:
      'android { namespace "ru.skladkontur.app"\n defaultConfig { applicationId "ru.skladkontur.app" } }',
    manifest:
      '<activity android:name=".MainActivity" android:exported="true"/>',
    strings:
      "<resources>" +
      ["app_name", "title_activity_main", "package_name", "custom_url_scheme"]
        .map((name) => `<string name="${name}">old</string>`)
        .join("") +
      "</resources>",
  };
  const result = withAndroidIdentity(original, mobileAppIdentity(qa));
  assert.match(result.gradle, /applicationId "ru.skladkontur.qa"/);
  assert.match(result.gradle, /namespace "ru.skladkontur.app"/);
  assert.match(
    result.manifest,
    /android:name="ru.skladkontur.app.MainActivity"/,
  );
  assert.match(result.strings, /name="app_name">Склад Контур QA</);
  assert.match(result.strings, /name="custom_url_scheme">ru.skladkontur.qa</);
  assert.deepEqual(withAndroidIdentity(result, mobileAppIdentity(qa)), result);
  const restored = withAndroidIdentity(result, mobileAppIdentity({}));
  assert.match(restored.gradle, /applicationId "ru.skladkontur.app"/);
  assert.ok(
    !restored.strings.includes("QA") &&
      !restored.strings.includes("ru.skladkontur.qa"),
  );
  const release = fs.readFileSync(
    "apps/mobile/scripts/android-release.mjs",
    "utf8",
  );
  assert.match(release, /prepared\.qa/);
  assert.match(release, /prepared\.appId !== "ru\.skladkontur\.app"/);
});

test("QA push is separately opted in and never changes public/iOS or origin isolation", () => {
  const allowed={...qa,WAREHOUSE_QA_PUSH:'1',WAREHOUSE_GOOGLE_SERVICES_JSON:'private-qa-config'};
  assert.equal(mobileAppIdentity(allowed).applicationId,'ru.skladkontur.qa');
  for(const overrides of [
    {WAREHOUSE_MOBILE_QA:'0'},
    {WAREHOUSE_GOOGLE_SERVICES_JSON:''},
    {WAREHOUSE_IOS_PUSH:'1'},
    {VITE_WAREHOUSE_API_BASE_URL:'https://production.invalid'},
    {WAREHOUSE_MOBILE_DEV_HTTP:'0'},
    {WAREHOUSE_QA_PUSH:'true'},
  ])assert.throws(()=>mobileAppIdentity({...allowed,...overrides}));
  assert.throws(()=>mobileAppIdentity(allowed,'ios'));
});
