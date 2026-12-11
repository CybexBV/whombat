/**
 * A home's name on this phone (docs/decisions/multi-box.md): the phone's own list keeps the name the home has, so the
 * name menu and Your Whombats show a new name at once, the one given in its Settings here or on another device.
 */
import { homeDiscoverySpoken } from '@whombat/client/home-box-app';
import { useHomePlace } from '@whombat/client/home-box-app/react';
import { useEffect } from 'react';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

export function useKeepHomeName(here: HomeBoxHere | null): void {
  const device = useHomeDevice();
  const spoken = here?.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const place = useHomePlace(here?.app ?? null, spoken);
  const name = place.data?.name ?? null;
  const box = here?.box ?? null;
  useEffect(() => {
    if (!device || !box || !name) return;
    const own = device.own.list().find((b) => b.box === box);
    if (own && own.name !== name) device.own.put({ ...own, name });
  }, [device, box, name]);
}
