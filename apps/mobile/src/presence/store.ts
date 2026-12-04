/**
 * The houses this phone reports Home or Away to, in a small JSON file in the app's documents (like the list of
 * Whombats beside it). It holds each house's circle, the Whombat it belongs to and what was last seen and sent; never
 * where the phone was. Not in the keystore: the phone reads it when a crossing wakes the app on a locked iPhone, and
 * the circles are the ones the phone's geofencing keeps anyway.
 */
import type { TextFile } from '../managed/stores';
import type { PresenceStore } from './engine';
import type { PresenceSeen, PresenceTarget } from './model';

export const PRESENCE_FILE = 'whombat-presence.json';

interface Saved {
  v: 1;
  targets: PresenceTarget[];
}

function isSeen(v: unknown): v is PresenceSeen {
  const s = v as PresenceSeen | null;
  return !!s && (s.state === 'home' || s.state === 'away') && Number.isFinite(s.at);
}

function isTarget(v: unknown): v is PresenceTarget {
  const t = v as PresenceTarget | null;
  return (
    !!t &&
    typeof t.key === 'string' &&
    typeof t.orgId === 'string' &&
    typeof t.device === 'string' &&
    typeof t.peerId === 'string' &&
    typeof t.registry === 'string' &&
    typeof t.burrow === 'string' &&
    typeof t.houseId === 'string' &&
    !!t.spot &&
    Number.isFinite(t.spot.lat) &&
    Number.isFinite(t.spot.lon) &&
    Number.isFinite(t.spot.radiusM) &&
    (t.seen === null || isSeen(t.seen)) &&
    (t.sent === null || isSeen(t.sent))
  );
}

/** The store over one file; a file it can't read counts as no houses (the person turns sharing on again). */
export function filePresenceStore(file: TextFile): PresenceStore {
  return {
    async read() {
      try {
        const raw = file.read();
        if (!raw) return [];
        const saved = JSON.parse(raw) as Partial<Saved>;
        if (saved.v !== 1 || !Array.isArray(saved.targets)) return [];
        return saved.targets.filter(isTarget).map((t) => ({
          ...t,
          community: t.community === true,
          backgroundTold: typeof t.backgroundTold === 'boolean' ? t.backgroundTold : null,
          reporter: typeof t.reporter === 'string' ? t.reporter : null,
        }));
      } catch {
        return [];
      }
    },
    async write(targets) {
      if (targets.length === 0) {
        file.remove();
        return;
      }
      const saved: Saved = { v: 1, targets };
      file.write(JSON.stringify(saved));
    },
  };
}
