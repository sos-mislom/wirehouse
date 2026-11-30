export function personalAccountTitle(number: string) {
  return /^ЛС(?:[-\s]|$)/iu.test(number) ? number : `ЛС ${number}`;
}
