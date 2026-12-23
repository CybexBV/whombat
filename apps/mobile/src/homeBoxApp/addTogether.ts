/**
 * Adding several found devices with one press. Every one gets a result of its own: added, what it still needs, or that
 * it didn't go. Home reads its list once more first, so nothing is added that changed since the person saw it.
 */
import { homeBoxErrorText } from '@whombat/client/home-box';
import {
  type ConnectorLogo,
  type DiscoveredDevice,
  discoveryNeedText,
  readHomeDiscovery,
} from '@whombat/client/home-box-app';
import { useHomeDiscoveryAdd } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { useI18n, useMobileT } from '../i18n';
import { addableDiscovery, sameDiscovery } from './foundDevice';
import type { HomeBoxHere } from './here';

export interface TogetherRow {
  item: DiscoveredDevice;
  is: 'waiting' | 'added' | 'needs' | 'failed';
  text: string | null;
}
export interface Together {
  /** The connector's id in the directory. */
  family: string;
  name: string;
  logo: ConnectorLogo;
  rows: TogetherRow[];
  busy: boolean;
}
/** As many as one call takes. */
const AT_ONCE = 32;

export function useAddTogether(here: HomeBoxHere, refresh: () => void) {
  const { rawLocale: locale } = useI18n();
  const { t } = useMobileT();
  const add = useHomeDiscoveryAdd(here.app);
  const [batch, setBatch] = useState<Together | null>(null);
  const live = useRef(true);
  const running = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function start(what: Pick<Together, 'family' | 'name' | 'logo'>, items: readonly DiscoveredDevice[]) {
    if (running.current || !items.length) return;
    running.current = true;
    const session = here.connection.session();
    const current = () =>
      live.current &&
      !!session &&
      here.connection.session() === session &&
      here.connection.state() === here.state;
    const rows = new Map(
      items.map((item): [string, TogetherRow] => [item.id, { item, is: 'waiting', text: null }]),
    );
    const show = (busy: boolean) => {
      if (live.current) setBatch({ ...what, rows: [...rows.values()], busy });
    };
    const put = (id: string, is: TogetherRow['is'], text: string | null = null) => {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, is, text });
    };
    show(true);
    try {
      const latest = new Map((await readHomeDiscovery(here.app, false)).items.map((i) => [i.id, i]));
      const ready = items.filter((item) => {
        const now = latest.get(item.id);
        const same = !!now && sameDiscovery(item, now) && addableDiscovery(now);
        if (!same) put(item.id, 'failed', t('homeConnect.changed'));
        return same;
      });
      for (let i = 0; i < ready.length; i += AT_ONCE) {
        if (!current()) throw new Error('Home session ended');
        const chunk = ready.slice(i, i + AT_ONCE);
        const out = await add.mutateAsync({ items: chunk.map(({ id }) => ({ id })) });
        for (const { id, need } of out.needsAttention) put(id, 'needs', discoveryNeedText(need, locale));
        const rest = chunk.filter(({ id }) => rows.get(id)?.is === 'waiting');
        // The answer names the new devices, not which find each came from. Only when some are missing is the list read
        // again to tell which.
        const still =
          out.added.length >= rest.length
            ? null
            : new Map((await readHomeDiscovery(here.app, false)).items.map((one) => [one.id, one]));
        for (const { id } of rest) {
          const now = still?.get(id);
          const open = !!now && now.state !== 'added' && !now.existingDevice;
          if (open) put(id, 'failed', t('homeConnect.notAdded'));
          else put(id, 'added');
        }
        show(true);
      }
    } catch (reason) {
      for (const row of rows.values())
        if (row.is === 'waiting') put(row.item.id, 'failed', homeBoxErrorText(reason, { locale }));
    } finally {
      running.current = false;
      show(false);
      if (current()) refresh();
    }
  }
  return { batch, start, clear: () => setBatch(null) };
}
export type AddTogether = ReturnType<typeof useAddTogether>;
