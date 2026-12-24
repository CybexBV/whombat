/** Whole public lists, per supported OS release. A failed refresh never overwrites the last good copy. */
import type { Services } from '../services';
import { type DistroFix, type DistroRead, refreshDistro } from './distros';
import type { FeedStore } from './store';

export async function releasesFor(
  services: Services,
  store: FeedStore,
  releases: ReadonlySet<string>,
  refresh: boolean,
) {
  const fixes: DistroFix[] = [];
  const stale = new Set<string>();
  const available = new Set<string>();
  const now = refresh ? services.clock() : new Date();
  for (const release of releases) {
    if (release.startsWith('debian:')) continue;
    let kept: { at: number; list: DistroRead } | null = null;
    try {
      const data = await store.distribution(release);
      if (data) {
        const cached = JSON.parse(data);
        if (cached?.list?.release === release && Array.isArray(cached.list.fixes) && cached.list.fixes.length)
          kept = cached;
      }
      if (refresh && (!kept || now.getTime() - kept.at >= 3600000)) {
        const list = await refreshDistro(services, release, kept?.list, now);
        kept = { at: now.getTime(), list };
        await store.saveDistribution(release, JSON.stringify(kept));
      }
    } catch {
      stale.add(release);
      services.log.warn({ release }, 'security: a distribution list was not refreshed');
    }
    if (kept) {
      available.add(release);
      for (const f of kept.list.fixes) fixes.push(f);
    }
  }
  return { fixes, available, stale };
}
