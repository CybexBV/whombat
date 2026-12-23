/**
 * Adding devices Home found, one after the other, so each has its own result: added, one step short, or why not. What
 * was on screen is checked against Home's list first, as a device can change between looking and pressing.
 */
import { homeBoxErrorText, type PlainDeviceKind } from '@whombat/client/home-box';
import {
  connectorDirectoryWords,
  type DiscoveredDevice,
  discoveryNeedText,
} from '@whombat/client/home-box-app';
import { useHomeDiscoveryAdd } from '@whombat/client/home-box-app/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAddReview } from '../../homeBox/HomeDiscovery';
import type { HomeBoxHere } from '../context';

export interface AddChoice {
  name?: string;
  room?: string | null;
  kind?: PlainDeviceKind;
  password?: string;
}
export interface AddResult {
  item: DiscoveredDevice;
  is: 'waiting' | 'adding' | 'added' | 'step' | 'failed';
  /** Its own page, once it is added. */
  device: string | null;
  name: string;
  roomName: string | null;
  /** What it needs first, or why it didn't work. */
  text: string | null;
}

/** What a device needs, in words. The page never names the system a home came from. */
export function needText(need: DiscoveredDevice['needs'], locale?: string | null) {
  if (!need) return null;
  return need === 'knx_project_or_ha'
    ? connectorDirectoryWords(locale).note.knx
    : discoveryNeedText(need, locale);
}

export function useAddFound(here: HomeBoxHere, locale?: string | null) {
  const add = useHomeDiscoveryAdd(here.app);
  const review = useAddReview(here);
  const [results, setResults] = useState<readonly AddResult[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const now = useRef({ add, review });
  now.current = { add, review };

  const start = useCallback(
    async (items: readonly DiscoveredDevice[], choices: Readonly<Record<string, AddChoice>> = {}) => {
      if (running.current || !items.length) return;
      running.current = true;
      setBusy(true);
      setProblem(null);
      const put = (id: string, patch: Partial<AddResult>) =>
        live.current && setResults((all) => all.map((r) => (r.item.id === id ? { ...r, ...patch } : r)));
      const names = new Map(items.map((i) => [i.id, choices[i.id]?.name?.trim() || i.name]));
      try {
        const ok = await now.current.review([...items]);
        if (ok !== true) {
          if (ok) setProblem(ok);
          return;
        }
        const waiting = items.map(
          (item): AddResult => ({
            item,
            is: 'waiting',
            device: null,
            name: names.get(item.id) as string,
            roomName: null,
            text: null,
          }),
        );
        setResults((had) => [...had.filter((r) => !names.has(r.item.id)), ...waiting]);
        const valid = here.app.reviewSession?.();
        for (const item of items) {
          if (!live.current || !valid?.()) return;
          const { name, room, kind, password } = choices[item.id] ?? {};
          put(item.id, { is: 'adding' });
          try {
            const out = await now.current.add.mutateAsync({
              items: [
                {
                  id: item.id,
                  ...(name?.trim() && name.trim() !== item.name && { name: name.trim() }),
                  ...(room && { room }),
                  ...(item.maker === 'shelly' && kind && { kind }),
                  ...(password && { password }),
                },
              ],
            });
            const row = out.added[0];
            const need = out.needsAttention.find((n) => n.id === item.id)?.need;
            put(item.id, {
              is: need ? 'step' : 'added',
              text: needText(need ?? null, locale),
              ...(row && { device: row.id, name: row.name, roomName: row.roomName }),
            });
          } catch (error) {
            put(item.id, { is: 'failed', text: homeBoxErrorText(error, { locale }) });
          }
        }
      } catch (error) {
        if (live.current) setProblem(homeBoxErrorText(error, { locale }));
      } finally {
        running.current = false;
        if (live.current) setBusy(false);
      }
    },
    [here.app, locale],
  );
  return { start, results, problem, busy };
}
