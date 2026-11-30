export function hasKnownReadingTariff(tariff: unknown, accountingOwned = false) {
  return (
    typeof tariff === "number" &&
    Number.isFinite(tariff) &&
    !(accountingOwned && tariff === 0)
  );
}
