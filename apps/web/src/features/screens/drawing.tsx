/**
 * What the web app gives `@whombat/screen/react`'s drawing (Whombat desk-display.md DK-141, DK-142;
 * desk-display-web.md AP-5957): the pictures a view names, loaded the way this page may — the person's app through the
 * session's `thing-image` download (its object URL cache), a screen elsewhere through `screen.image` — and nothing
 * needing the person while there's no answer yet.
 */
import { COUNCIL_ROOM_URL, ELDER_URLS } from '@whombat/avatars/elder-urls';
import { WhombatAvatar } from '@whombat/avatars/react';
import type { DeskAttention, DeskImage, ScreenApi } from '@whombat/client/desk';
import { thingImageResource } from '@whombat/client/session';
import type { ScreenProps } from '@whombat/screen/react';
import { useCallback, useEffect, useMemo } from 'react';
import { useOptionalAppServices } from '../../app/providers';

export const NO_ATTENTION: DeskAttention = { items: [], more: 0 };

/** The Software page's paintings: the council's elders and their room, and the assistant in the page's mood. */
export const COUNCIL_ART = {
  elderPicture: (elder, pose) => ELDER_URLS[elder][pose].x2,
  councilRoom: COUNCIL_ROOM_URL,
  renderFigure: (size, mood) => <WhombatAvatar size={size} state={mood} crop="bust" />,
} satisfies Pick<ScreenProps, 'elderPicture' | 'councilRoom' | 'renderFigure'>;

/** The most a picture may be (the contract's pictures are 480 px on their longest side). */
const PICTURE_MAX_BYTES = 4_000_000;

/** Pictures for the person's app (Settings' thumbnails, the editor): the burrow's `thing-image` download. */
export function useScreenImages(burrow?: string): ((image: DeskImage) => Promise<string>) | undefined {
  const cache = useOptionalAppServices()?.thingImages ?? null;
  return useMemo(
    () =>
      cache && burrow
        ? (image: DeskImage) =>
            cache
              .get(thingImageResource(burrow, image.thing, image.ref), { maxBytes: PICTURE_MAX_BYTES })
              .then((e) => e.url)
        : undefined,
    [cache, burrow],
  );
}

/**
 * How many pictures a screen elsewhere keeps read: more than one screen shows at once, few enough that a camera's new
 * snapshot every few seconds doesn't pile up in memory.
 */
export const SCREEN_IMAGES_KEPT = 48;

/**
 * Pictures for a screen elsewhere (`screen.image`): each read once and kept as an object URL while the page shows, the
 * `SCREEN_IMAGES_KEPT` used last; one older than those, and all when the page goes, are revoked.
 */
export function useScreenModeImages(api: () => ScreenApi | null): (image: DeskImage) => Promise<string> {
  const held = useMemo(() => new Map<string, Promise<string>>(), []);
  useEffect(
    () => () => {
      for (const url of held.values()) revokeLater(url);
      held.clear();
    },
    [held],
  );
  return useCallback(
    (image: DeskImage) => {
      const key = `${image.thing}\n${image.ref}`;
      let url = held.get(key);
      if (url) {
        // Used again: the newest, so the last to go.
        held.delete(key);
        held.set(key, url);
        return url;
      }
      const now = api();
      if (!now) return Promise.reject(new Error('Not connected.'));
      const read = now
        .image({ thing: image.thing, ref: image.ref })
        .then(({ type, bytes }) => URL.createObjectURL(new Blob([bytes as BlobPart], { type })));
      url = read;
      // A picture that couldn't be read is asked again next time.
      read.catch(() => {
        if (held.get(key) === read) held.delete(key);
      });
      held.set(key, read);
      for (const [oldest, kept] of held) {
        if (held.size <= SCREEN_IMAGES_KEPT) break;
        held.delete(oldest);
        revokeLater(kept);
      }
      return url;
    },
    [api, held],
  );
}

/** Revokes an object URL once its read is done (nothing for one that failed). */
function revokeLater(url: Promise<string>): void {
  void url.then((u) => URL.revokeObjectURL(u)).catch(() => {});
}
