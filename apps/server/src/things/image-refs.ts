/**
 * Pure signed image-ref signing and validation for thing pages and interactive chat cards.
 * Kept separate from `images.ts` (which performs HTTP fetches) so connection adapters and card builders can sign
 * picture refs without pulling in `connections/http` or creating module cycles.
 */
import { timingSafeEqual } from 'node:crypto';
import { type ThingImage, ThingImageRef, type ThingImageShape } from '@whombat/core';
import { z } from 'zod';
import type { CatalogConnectionRow } from '../connections/types';
import type { KeyCustody } from '../keys/custody';

export interface ImageRefContext {
  services: { custody: Pick<KeyCustody, 'mac'> };
  row: Pick<CatalogConnectionRow, 'id'>;
  now: Date;
}

/** How long a ref is good for at least. */
export const IMAGE_REF_TTL_MS = 24 * 3600_000;
/** A ref expires at the end of the next one of these (UTC days): one ref per picture per day. */
export const IMAGE_REF_STEP_MS = 24 * 3600_000;
/** A snapshot's ref changes this often: a page read gives a fresh picture. */
export const SNAPSHOT_REF_STEP_MS = 5_000;
/** A ref's longest form (`ThingImageRef`). */
export const IMAGE_REF_MAX = 600;
/** A path's longest form, so the ref fits. */
export const IMAGE_PATH_MAX = 360;
/** The signing key's label. */
export const IMAGE_KEY_LABEL = 'thing-image';

/**
 * Where a picture comes from:
 * - `'c'`: a path on the connection's own `baseUrl` (fetched with its credential)
 * - `'t'`: a TMDB public poster (`/hash.jpg` on `image.tmdb.org`, fetched unsigned)
 * - `'p'`: a Picnic storefront static product image (`/<imageId>/<size>.png` on Picnic's static host, fetched unsigned)
 */
export type ImageSource = 'c' | 't' | 'p';

/** Allowed Picnic storefront static image sizes (`picnic-api` ImageSize subset). */
export type PicnicImageSize = 'tiny' | 'small' | 'medium' | 'large';

/** What a ref says, once its signature, expiry and form are checked. */
export interface ImageRefPayload {
  c: string;
  s: ImageSource;
  p: string;
  w?: 0;
  l?: 1;
  /** White-background square compositing version marker (busts pre-white client caches). */
  b?: 'w';
  e: number;
}

const Payload = z
  .object({
    c: z.string().min(1).max(64),
    s: z.enum(['c', 't', 'p']),
    p: z.string().min(1).max(IMAGE_PATH_MAX),
    w: z.literal(0).optional(),
    l: z.literal(1).optional(),
    b: z.literal('w').optional(),
    e: z.number().int().positive(),
  })
  .strict();

const REF = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
/** A TMDB poster's path: `/<letters and digits>.jpg`. */
const TMDB_PATH = /^\/[A-Za-z0-9_-]{1,100}\.(?:jpg|jpeg|png|webp)$/;
/** A Picnic static product/recipe image path: `/<id>/<size>.png` or `/<namespace>/<id>/<size>.png`. */
const PICNIC_PATH = /^\/(?:[A-Za-z0-9_-]{1,40}\/)?[A-Za-z0-9_-]{1,120}\/(?:tiny|small|medium|large)\.png$/;
/** Valid raw Picnic imageId from `picnic-api` (optionally namespaced like `recipes/<id>`). */
const PICNIC_IMAGE_ID = /^(?:[A-Za-z0-9_-]{1,40}\/)?[A-Za-z0-9_-]{1,120}$/;

/**
 * Why a path can't be named by a ref, or null: a connection's path starts with one `/` and has no spaces, controls,
 * backslashes or fragment (a query is fine: Plex's transcoder); a TMDB poster's is a file name; a Picnic image is
 * `<imageId>/<size>.png`.
 */
export function imagePathProblem(source: ImageSource, path: string): string | null {
  if (path.length > IMAGE_PATH_MAX) return 'too long';
  if (source === 't') return TMDB_PATH.test(path) ? null : 'not a TMDB poster';
  if (source === 'p') return PICNIC_PATH.test(path) ? null : 'not a Picnic image';
  if (!path.startsWith('/') || path.startsWith('//')) return 'not a path';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
  if (/[\s\\#\u0000-\u001f\u007f]/.test(path)) return 'not a plain path';
  if (/(?:^|\/)\.\.(?:\/|\?|$)/.test(path)) return 'goes up';
  return null;
}

function signature(custody: Pick<KeyCustody, 'mac'>, body: string): string {
  return Buffer.from(custody.mac(IMAGE_KEY_LABEL, body), 'base64url').subarray(0, 16).toString('base64url');
}

/**
 * The expiry a ref made now carries (epoch seconds): the end of the next UTC day, the same all day; a snapshot's 24
 * hours on rounded up to 5 seconds, a new one every 5 seconds.
 */
export function refExpiry(now: Date, snapshot: boolean): number {
  if (snapshot)
    return (
      Math.ceil((now.getTime() + IMAGE_REF_TTL_MS) / SNAPSHOT_REF_STEP_MS) * (SNAPSHOT_REF_STEP_MS / 1000)
    );
  return (Math.floor(now.getTime() / IMAGE_REF_STEP_MS) + 2) * (IMAGE_REF_STEP_MS / 1000);
}

function signed(custody: Pick<KeyCustody, 'mac'>, payload: ImageRefPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const ref = `${body}.${signature(custody, body)}`;
  return ref.length <= IMAGE_REF_MAX ? ref : '';
}

/**
 * A signed ref to a picture of this connection: `path` on the connection (`source: 'c'`, the default), a TMDB poster's
 * path (`'t'`), or a Picnic storefront product image (`'p'`); `snapshot` for a camera's picture (kept 5 seconds);
 * `large` for a screen's photo view (1280 px instead of 480). Empty when the path can't be named.
 */
export function imageRef(
  ctx: ImageRefContext,
  {
    path,
    source = 'c',
    snapshot = false,
    large = false,
  }: { path: string; source?: ImageSource; snapshot?: boolean; large?: boolean },
): string {
  if (imagePathProblem(source, path)) return '';
  return signed(ctx.services.custody, {
    c: ctx.row.id,
    s: source,
    p: path,
    ...(snapshot ? { w: 0 as const } : {}),
    ...(large && !snapshot ? { l: 1 as const } : {}),
    ...(source === 'p' ? { b: 'w' as const } : {}),
    e: refExpiry(ctx.now, snapshot),
  });
}

/**
 * The large form of a page's picture (a screen's photo view): the same picture at 1280 px, signed anew; '' for a ref
 * that isn't good now. A camera's snapshot stays as it is (it is no photo to hang on a wall).
 */
export function largeImageRef(custody: Pick<KeyCustody, 'mac'>, ref: string, now: Date): string {
  const payload = readImageRef(custody, ref, now);
  if (!payload) return '';
  if (payload.w === 0 || payload.l === 1) return ref;
  return signed(custody, { ...payload, l: 1 });
}

/** A page's picture from a ref, its words for those who can't see it, and its box; none without a ref. */
export function thingImage(ref: string, alt: string, shape: ThingImageShape): ThingImage | undefined {
  if (!ref || !ThingImageRef.safeParse(ref).success) return undefined;
  return { ref, alt: alt.slice(0, 120), shape };
}

/** Validates a Picnic `imageId` and formats its static path (`/<imageId>/<size>.png`), or `''` if invalid. */
export function picnicImagePath(
  imageId: string | null | undefined,
  size: PicnicImageSize = 'medium',
): string {
  const trimmed = imageId?.trim();
  if (!trimmed || !PICNIC_IMAGE_ID.test(trimmed)) return '';
  return `/${trimmed}/${size}.png`;
}

/** Signs a Picnic product or recipe image ref for a Picnic connection (`''` if `imageId` is missing/invalid). */
export function picnicImageRef(
  ctx: ImageRefContext,
  imageId: string | null | undefined,
  size: PicnicImageSize = 'medium',
): string {
  const path = picnicImagePath(imageId, size);
  if (!path) return '';
  return imageRef(ctx, { path, source: 'p' });
}

/** Builds a square `ThingImage` for a Picnic product (`undefined` when `imageId` is missing or invalid). */
export function picnicProductImage(
  ctx: ImageRefContext,
  imageId: string | null | undefined,
  alt: string,
  size: PicnicImageSize = 'medium',
): ThingImage | undefined {
  const ref = picnicImageRef(ctx, imageId, size);
  return ref ? thingImage(ref, alt, 'square') : undefined;
}

/**
 * Whether a ref names a camera's snapshot (a fresh picture every few seconds), read without its signature: it only
 * chooses how a picture is shown (a camera on a screen), never whether it may be.
 */
export function isSnapshotRef(ref: string): boolean {
  const m = REF.exec(ref);
  if (!m || ref.length > IMAGE_REF_MAX) return false;
  try {
    return (
      (JSON.parse(Buffer.from(m[1] as string, 'base64url').toString('utf8')) as { w?: unknown })?.w === 0
    );
  } catch {
    return false;
  }
}

/** What a well-signed, unexpired ref says; null for anything else (the route answers 404, never why). */
export function readImageRef(
  custody: Pick<KeyCustody, 'mac'>,
  ref: string,
  now: Date,
): ImageRefPayload | null {
  if (ref.length > IMAGE_REF_MAX) return null;
  const m = REF.exec(ref);
  if (!m) return null;
  const [, body, sig] = m as unknown as [string, string, string];
  const expected = Buffer.from(signature(custody, body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const payload = Payload.safeParse(parsed);
  if (!payload.success) return null;
  if (payload.data.e * 1000 <= now.getTime()) return null;
  if (imagePathProblem(payload.data.s, payload.data.p)) return null;
  return payload.data as ImageRefPayload;
}
