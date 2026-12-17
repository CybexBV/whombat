/** In-memory identifiers for the demo box and its camera grants and sessions. */
export function randomBytes(n: number) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function randomBase32(length = 16) {
  return Array.from(randomBytes(length), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');
}

export function boxId(prefix: 'hp' | 'hw' | 'hi' | 'hj' | 'cg' | 'cs') {
  return `${prefix}_${randomBase32()}`;
}
