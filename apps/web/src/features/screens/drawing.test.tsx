import { renderHook } from '@testing-library/react';
import type { DeskImage, ScreenApi } from '@whombat/client/desk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCREEN_IMAGES_KEPT, useScreenModeImages } from './drawing';

const picture = (n: number) =>
  ({ thing: `cam-${n}`, ref: `ref-${n}`, shape: 'wide' }) as unknown as DeskImage;

describe('useScreenModeImages', () => {
  let made = 0;
  const revoked: string[] = [];
  const image = vi.fn(async () => ({ type: 'image/jpeg', bytes: new Uint8Array([1]) }));
  const api = () => ({ image }) as unknown as ScreenApi;

  beforeEach(() => {
    made = 0;
    revoked.length = 0;
    image.mockClear();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: () => `blob:${++made}`,
      revokeObjectURL: (url: string) => revoked.push(url),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the pictures used last and revokes the oldest', async () => {
    const { result, unmount } = renderHook(() => useScreenModeImages(api));
    const first = await result.current(picture(0));
    const second = await result.current(picture(1));
    for (let n = 2; n < SCREEN_IMAGES_KEPT; n++) await result.current(picture(n));
    // The first is used again: the second is now the oldest.
    expect(await result.current(picture(0))).toBe(first);
    expect(image).toHaveBeenCalledTimes(SCREEN_IMAGES_KEPT);
    await result.current(picture(SCREEN_IMAGES_KEPT));
    await vi.waitFor(() => expect(revoked).toEqual([second]));
    // A revoked picture is read again when asked for.
    await result.current(picture(1));
    expect(image).toHaveBeenCalledTimes(SCREEN_IMAGES_KEPT + 2);
    unmount();
    await vi.waitFor(() => expect(revoked).toHaveLength(SCREEN_IMAGES_KEPT + 2));
    expect(new Set(revoked).size).toBe(revoked.length);
  });
});
