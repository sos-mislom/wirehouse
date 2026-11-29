// Public namespace stays permanent; Android applicationId is independently
// isolated only for the explicit local-QA flavor. No arbitrary package override.
export function mobileAppIdentity(env = process.env, platform = "android") {
  const flag = env.WAREHOUSE_MOBILE_QA ?? "";
  if (!["", "0", "1"].includes(flag))
    throw Error("Invalid WAREHOUSE_MOBILE_QA flag");
  const qa = flag === "1";
  const pushFlag = env.WAREHOUSE_QA_PUSH ?? "";
  if (!["", "0", "1"].includes(pushFlag))
    throw Error("Invalid WAREHOUSE_QA_PUSH flag");
  const qaPush = pushFlag === "1";
  if (qaPush && (!qa || !env.WAREHOUSE_GOOGLE_SERVICES_JSON))
    throw Error("Explicit QA push requires the QA app and its Android Firebase configuration");
  if (qa) {
    const origin = new URL(env.VITE_WAREHOUSE_API_BASE_URL ?? "");
    if (
      platform !== "android" ||
      env.WAREHOUSE_MOBILE_DEV_HTTP !== "1" ||
      origin.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "10.0.2.2"].includes(origin.hostname) ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      (env.WAREHOUSE_GOOGLE_SERVICES_JSON && !qaPush) ||
      env.WAREHOUSE_IOS_PUSH === "1"
    )
      throw Error(
        "QA application requires Android, a local development origin and explicitly enabled QA push",
      );
  }
  return {
    namespace: "ru.skladkontur.app",
    applicationId: qa ? "ru.skladkontur.qa" : "ru.skladkontur.app",
    appName: qa ? "Склад Контур QA" : "Склад Контур",
    qa,
  };
}

export function withAndroidIdentity({ gradle, manifest, strings }, identity) {
  if (!/applicationId\s+"[^"]+"/.test(gradle))
    throw Error("Expected Android applicationId");
  gradle = gradle.replace(
    /applicationId\s+"[^"]+"/,
    `applicationId "${identity.applicationId}"`,
  );
  // Keep our versioned MainActivity/plugins in their permanent Java namespace,
  // even when the independently installed QA package has another identity.
  manifest = manifest.replace(
    /android:name="(?:\.MainActivity|ru\.skladkontur\.app\.MainActivity)"/,
    'android:name="ru.skladkontur.app.MainActivity"',
  );
  for (const [name, value] of [
    ["app_name", identity.appName],
    ["title_activity_main", identity.appName],
    ["package_name", identity.applicationId],
    ["custom_url_scheme", identity.applicationId],
  ]) {
    const pattern = new RegExp(`(<string name="${name}">)[^<]*(</string>)`);
    if (!pattern.test(strings)) throw Error(`Expected Android string ${name}`);
    strings = strings.replace(pattern, `$1${value}$2`);
  }
  return { gradle, manifest, strings };
}
