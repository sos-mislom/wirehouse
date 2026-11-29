// The URI selects the HTTP contract, never permissions or a database/source.
// v1 is an alias of the existing compatible contract. Incompatible changes
// require a separate version; unknown version selectors never fall back.
export const HTTP_API_VERSION = "1";
export type ApiPath = {
  canonicalPath: string;
  apiVersion: "1";
  entry: "legacy" | "v1";
  supported: boolean;
};
export function resolveHttpApiPath(pathname: string): ApiPath {
  const selected = pathname.match(/^\/api\/v(\d[^/]*)(?=\/|$)/);
  if (!selected)
    return {
      canonicalPath: pathname,
      apiVersion: "1",
      entry: "legacy",
      supported: true,
    };
  if (selected[1] !== HTTP_API_VERSION)
    return {
      canonicalPath: pathname,
      apiVersion: "1",
      entry: "legacy",
      supported: false,
    };
  return {
    canonicalPath: "/api" + pathname.slice(selected[0].length),
    apiVersion: "1",
    entry: "v1",
    supported: true,
  };
}
export function versionedApiPath(path: string) {
  const selected = resolveHttpApiPath(path.split(/[?#]/, 1)[0]);
  if (!selected.supported) throw Error("API_VERSION_UNSUPPORTED");
  if (selected.entry === "v1" || !path.startsWith("/api/")) return path;
  return "/api/v1/" + path.slice(5);
}
