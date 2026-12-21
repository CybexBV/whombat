import { HOME_PLACES_MINOR } from '@whombat/home-api/v2';
import { useEffect, useState } from 'react';
import type { HomeAppApi } from './api';

/** Only the list of names is needed in the editor. Don't cache anyone's status or private visits. */
export function useRulePlaces(app: HomeAppApi | null, minor: number) {
  const [result, set] = useState<{ app: HomeAppApi; rows: { id: string; name: string }[] } | null>(null);
  useEffect(() => {
    if (!app || minor < HOME_PLACES_MINOR) return;
    const current = app.reviewSession?.() ?? (() => true);
    let stopped = false;
    void app
      .call('presence', {})
      .then(async (response) => {
        if (!response.places || stopped || !current()) return;
        const { places } = await app.call('presence.places', { action: 'read' });
        if (!stopped && current())
          set({ app, rows: places.filter((p) => p.id !== 'home').map(({ id, name }) => ({ id, name })) });
      })
      .catch(() => {
        if (!stopped) set(null);
      });
    return () => {
      stopped = true;
    };
  }, [app, minor]);
  return result && app === result.app && minor >= HOME_PLACES_MINOR ? result.rows : undefined;
}
