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
  dashRoomLampStill,
  dashRoomReadLamp,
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
      // The home says when a room changed, so its page doesn't grow old by itself.
      staleTime: Number.POSITIVE_INFINITY,
      enabled: allowed && api !== null && cache.getQueryData(homeBoxQueryKey('room', { room })) !== undefined,
    })),
  });
  const named = useMemo(() => {
    const lampOf = new Map(pages.map((page, i) => [rooms[i], dashRoomReadLamp(page, o)]));
    return groups.map((g) => ({
      ...g,
      rooms: g.rooms.map((r) => ({ ...r, lamp: r.lamp ?? lampOf.get(r.room) ?? null })),
    }));
  }, [groups, rooms, pages, o]);
  // By the room that was tapped: while two rooms swap their lamps, both name the same one.
  const send = (key: string, what: Parameters<typeof act>[1], room: string) => {
    const page = pages[rooms.indexOf(room)];
    if (page) void act(key, what, () => dashRoomLampStill(page, key, o));
  };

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

  return { groups: named, taps: allowed ? { act: send, press } : undefined };
}
