// Keep the generated MainActivity manifest entry deterministic when an existing
// Capacitor project is prepared again, including a prior adjustPan setting.
export function withAndroidImeResize(manifest) {
  let activities = 0;
  const result = manifest.replace(/<activity\b[^>]*>/g, (activity) => {
    if (
      !/android:name\s*=\s*"(?:\.MainActivity|ru\.skladkontur\.app\.MainActivity)"/.test(
        activity,
      )
    )
      return activity;
    activities++;
    return /android:windowSoftInputMode\s*=/.test(activity)
      ? activity.replace(
          /android:windowSoftInputMode\s*=\s*"[^"]*"/,
          'android:windowSoftInputMode="adjustResize"',
        )
      : activity.replace(
          /(\s*\/?>)$/,
          '\n            android:windowSoftInputMode="adjustResize"$1',
        );
  });
  if (activities !== 1)
    throw Error("Expected one generated Android MainActivity for IME resize");
  return result;
}
