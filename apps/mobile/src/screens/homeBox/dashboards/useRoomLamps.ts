/**
 * The rooms of Home's built-in start with the one lamp each may have, so a bulb there is that lamp's switch as on a
 * dashboard. The start has no rows of lights: a room with one light names its lamp once the app read the room's own page,
 * which is then kept current here; a room nobody opened isn't read for its bulb. A tap that didn't go says so once.
 */
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import {
  type DashRoomGroup,
  dashRoomPageCurrent,
  dashRoomPageLamp,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { useHomeDashboardAct } from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useRef } from 'react';
import { showToast } from '../../../data/toast';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import type { RoomActions } from './luminous';

export function useRoomLamps(
  groups: readonly DashRoomGroup[],
  allowed: boolean,
  o: HomeViewOptions,
): { groups: readonly DashRoomGroup[]; taps: RoomActions['taps'] } {
  const here = useHomeBoxScope();
  const api = here?.api ?? null;
  const { act, press } = useHomeDashboardAct(allowed ? (here?.app ?? null) : null);
  const cache = useQueryClient();
  const rooms = useMemo(
    () => groups.flatMap((g) => g.rooms.flatMap((r) => (r.lightsOf === 1 ? [r.room] : []))),
    [groups],
  );
  const pages = useQueries({
    queries: rooms.map((room) => ({
      queryKey: homeBoxQueryKey('room', { room }),
      queryFn: () => {
        if (!api) throw new Error('no home open');
        return api.call('room', { room: room as never });
      },
      staleTime: 60_000,
      enabled: allowed && api !== null && cache.getQueryData(homeBoxQueryKey('room', { room })) !== undefined,
    })),
    combine: (read) => read.map((r) => (dashRoomPageCurrent(r) ? r.data : undefined)),
  });
  const named = useMemo(() => {
    const pageOf = new Map(rooms.map((room, i) => [room, pages[i]]));
    return groups.map((g) => ({
      ...g,
      rooms: g.rooms.map((r) => ({ ...r, lamp: r.lamp ?? dashRoomPageLamp(pageOf.get(r.room), o) })),
    }));
  }, [groups, rooms, pages, o]);

  const told = useRef<typeof press>(null);
  useEffect(() => {
    if (!press || press === told.current) return;
    told.current = press;
    const w = homeDashboardWords(o.locale).page;
    if (press.state === 'paused') showToast(w.paused);
    else if (press.state === 'failed') showToast(w.failedAct);
    else if (press.state === 'not_confirmed')
      showToast(homeBoxWords(o.locale).control.notConfirmedNote.other);
  }, [press, o.locale]);

  return { groups: named, taps: allowed ? { act: (key, what) => void act(key, what), press } : undefined };
}
