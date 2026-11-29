const begin = "// BEGIN WarehouseSecureSession generated source";
const end = "// END WarehouseSecureSession generated source";
export function stripIosSecureSession(source) {
  const hasBegin = source.includes(begin),
    hasEnd = source.includes(end);
  if (hasBegin !== hasEnd)
    throw Error("Incomplete iOS secure session source marker");
  if (!hasBegin) return source;
  const start = source.indexOf(begin),
    finish = source.indexOf(end) + end.length;
  if (source.indexOf(begin, start + begin.length) !== -1)
    throw Error("Duplicate iOS secure session source marker");
  return (
    (source.slice(0, start).trimEnd() + source.slice(finish)).trimEnd() + "\n"
  );
}
export function withIosSecureSession(source, pluginSource) {
  const clean = stripIosSecureSession(source);
  if (
    !/class\s+AppDelegate\s*:/.test(clean) ||
    !pluginSource.includes("class WarehouseSecureSessionPlugin") ||
    !pluginSource.includes("class WarehouseBridgeViewController")
  )
    throw Error("Unrecognized iOS secure session template");
  if (clean.includes("class WarehouseSecureSessionPlugin"))
    throw Error("Unmanaged iOS secure session plugin");
  return `${clean.trimEnd()}\n\n${begin}\n${pluginSource.trim()}\n${end}\n`;
}
export function withIosSecureStoryboard(source) {
  let count = 0;
  const result = source.replace(
    /<viewController\b[^>]*\bcustomClass="(?:CAPBridgeViewController|WarehouseBridgeViewController)"[^>]*\/>/g,
    (tag) => {
      count++;
      return tag
        .replace(
          /customClass="[^"]+"/,
          'customClass="WarehouseBridgeViewController"',
        )
        .replace(/\s+customModule="[^"]*"/g, "")
        .replace(/\s+customModuleProvider="[^"]*"/g, "")
        .replace(
          /\s*\/>$/,
          ' customModule="App" customModuleProvider="target"/>',
        );
    },
  );
  if (count !== 1)
    throw Error("Expected one iOS Capacitor storyboard controller");
  return result;
}
