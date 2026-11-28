import test from "node:test";
import assert from "node:assert/strict";
import { withAndroidImeResize } from "../apps/mobile/scripts/android-insets.mjs";

test("IME preparation modifies only the owned activity and remains idempotent", () => {
  const manifest = `<manifest><application>
<activity android:name=".MainActivity" android:exported="true"><intent-filter /></activity>
<activity android:name="com.provider.Other" android:windowSoftInputMode="adjustPan" />
</application><uses-permission android:name="android.permission.POST_NOTIFICATIONS" /></manifest>`;
  const result = withAndroidImeResize(manifest);
  assert.match(
    result,
    /android:name="\.MainActivity"[^>]*android:windowSoftInputMode="adjustResize"/,
  );
  assert.ok(
    result.includes(
      '<activity android:name="com.provider.Other" android:windowSoftInputMode="adjustPan" />',
    ),
  );
  assert.ok(result.includes("<intent-filter />"));
  assert.ok(result.includes("android.permission.POST_NOTIFICATIONS"));
  assert.equal(withAndroidImeResize(result), result);
});

test("a previously prepared adjustPan MainActivity is corrected without a duplicate attribute", () => {
  const manifest =
    '<activity android:windowSoftInputMode="stateHidden|adjustPan" android:name="ru.skladkontur.app.MainActivity" />';
  const result = withAndroidImeResize(manifest);
  assert.equal((result.match(/android:windowSoftInputMode=/g) || []).length, 1);
  assert.match(result, /android:windowSoftInputMode="adjustResize"/);
});

test("an unexpected Capacitor activity template fails before silently preparing an unprotected build", () => {
  assert.throws(
    () =>
      withAndroidImeResize('<activity android:name=".DifferentActivity" />'),
    /Expected one/,
  );
  assert.throws(
    () =>
      withAndroidImeResize(
        '<activity android:name=".MainActivity"/><activity android:name=".MainActivity"/>',
      ),
    /Expected one/,
  );
});

test("a self-closing MainActivity stays self-closing when adding the resize attribute", () => {
  const result = withAndroidImeResize('<activity android:name=".MainActivity" />');
  assert.match(result, /android:windowSoftInputMode="adjustResize"\s*\/>$/);
  assert.equal(withAndroidImeResize(result), result);
});
