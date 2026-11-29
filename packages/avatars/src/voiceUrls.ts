/**
 * Dusty dressed for each way of talking (Settings → Agent → Way of talking): plain as he is, technical with a pencil
 * and a spanner, mysterious in sunglasses and a long coat, direct with his clipboard. Busts of 240 × 240, for a tile up
 * to 80 px. Vite turns each `new URL('../art/voices/…', import.meta.url)` into a hashed asset; the paths stay literal.
 * The phones `require()` the same files.
 */

/** The ways of talking that have a picture, by their stored face (contracts `TALK_FACES`). */
export const VOICE_FACES = ['dusty', 'banjo', 'neo', 'hazel'] as const;
export type VoiceFace = (typeof VOICE_FACES)[number];

export const VOICE_URLS: Record<VoiceFace, string> = {
  dusty: new URL('../art/voices/dusty.webp', import.meta.url).href,
  banjo: new URL('../art/voices/banjo.webp', import.meta.url).href,
  neo: new URL('../art/voices/neo.webp', import.meta.url).href,
  hazel: new URL('../art/voices/hazel.webp', import.meta.url).href,
};
