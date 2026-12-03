/** A date input represents a calendar day in the operator's time zone. */
export function localDay(date = new Date()): string {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

/** ISO instants retain their offset. A date without a time has no UTC offset. */
export function calendarDate(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T12:00:00" : value);
}

export function remainingDays(value: string, now = new Date()): number {
  const dayMs = 86_400_000;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    // ISO date-only strings give UTC day ordinals even across DST boundaries.
    return (Date.parse(value) - Date.parse(localDay(now))) / dayMs;
  }
  return Math.ceil((Date.parse(value) - now.getTime()) / dayMs);
}
