/** A single, canonical, private IPv4 address. A home address is never taken from a link or discovered. */
export function privateHomeAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const address = value.trim();
  if (address.length > 15) return null;
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.join('.') !== address ||
    !octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  )
    return null;
  const [a, b] = octets;
  return a === 10 || (a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168)
    ? address
    : null;
}
