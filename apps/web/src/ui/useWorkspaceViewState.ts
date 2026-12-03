import { useEffect, useState } from "react";

export function useWorkspaceViewState<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
  scope: "session" | "local" = "session",
): [T, (value: T) => void] {
  const read = (): T => {
    try {
      const value = (scope === "local" ? localStorage : sessionStorage).getItem(key);
      return value && allowed.includes(value as T) ? (value as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const [stored, setStored] = useState(() => ({ key, value: read() }));
  const candidate = stored.key === key ? stored.value : read();
  const value = allowed.includes(candidate) ? candidate : fallback;
  useEffect(() => {
    if (stored.key === key) {
      try {
        (scope === "local" ? localStorage : sessionStorage).setItem(key, stored.value);
      } catch {
        /* View state remains usable without storage. */
      }
    }
  }, [key, scope, stored]);
  return [
    value,
    (next) => {
      if (allowed.includes(next)) setStored({ key, value: next });
    },
  ];
}
