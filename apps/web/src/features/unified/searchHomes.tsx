/** Home search uses links, plus room names Home already sent when this browser opened its session. */
import type { HomeSearchResult, SearchHome } from '@whombat/client/unified';
import { fingerprint } from '@whombat/secure-channel';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon';
import { PERSONAL_LIST, personalPasskeyHere } from '../../managed/personalPasskeyStore';
import { useHomeBoxEntries, useHomeHub, useHomeSeen, useOpenHomeBox } from '../homeBoxApp/homeHubContext';
import { homeBoxUrl } from '../homeBoxApp/homeOnlyPath';
import { homeBoxDisplayName } from '../homeBoxApp/lazyHub';
import { useDocumentVisible } from '../mobile/usePhoneSignIn';
import styles from '../search/SearchScreen.module.css';
import { HOME_ISSUES_CHOICE } from './allHomesIssues';
import { homeIssueTargets } from './allHomesSummary';
import { homeDoorPath, homeRoomPath } from './homeGlance';
import { WhombatMark } from './WhombatMark';

function keptList() {
  return personalPasskeyHere(window.location.hostname) ? PERSONAL_LIST.get() : null;
}

export function useSearchHomes(source: string | null): readonly SearchHome[] {
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const seen = useHomeSeen(hub?.seen && hub.subscribeSeen ? hub : null);
  const visible = useDocumentVisible();
  const [list, setList] = useState(keptList);
  useEffect(() => {
    const refresh = () => setList(keptList());
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);
  const enabled = useSyncExternalStore(
    HOME_ISSUES_CHOICE.subscribe,
    () => !!list && HOME_ISSUES_CHOICE.get(list.record.userHandle),
    () => false,
  );
  return useMemo(() => {
    const homes: SearchHome[] = [];
    for (const entry of entries) {
      if (entry.state !== 'ready' || !entry.reach.length) continue;
      const phase = seen(entry.box)?.phase;
      if (phase === 'refused') continue;
      // connection() can open a session. Only retrieve one the hub already holds open.
      const selected = source === null || source === `home:${entry.box}`;
      const state = visible && selected && phase === 'open' ? hub?.connection(entry.box)?.state() : null;
      const floors = state?.phase === 'open' ? state.start?.overview?.floors : undefined;
      const rooms = floors?.flatMap((floor) =>
        floor.rooms.map(({ id, name }) => ({ id, name, floor: floor.name })),
      );
      homes.push({ box: entry.box, name: homeBoxDisplayName(entry), ...(rooms && { rooms }) });
    }
    // A passkey-only home has no household data here. Keep the Inbox's opt-in and offer page links only.
    if (enabled) {
      const exclude = [...entries.map((e) => e.box), ...PERSONAL_LIST.unlinked()];
      for (const { box } of homeIssueTargets(list, exclude)) {
        try {
          homes.push({ box, name: homeBoxDisplayName({ name: null, fingerprint: fingerprint(box) }) });
        } catch {
          // A malformed key can't open a home.
        }
      }
    }
    return homes;
  }, [source, hub, entries, seen, list, enabled, visible]);
}

export function HomeSearchRow({ result }: { result: HomeSearchResult }) {
  const open = useOpenHomeBox();
  const { box, title, line, page, room } = result;
  const path = room ? homeRoomPath(room) : page === 'home' ? '' : homeDoorPath(page);
  return (
    <a
      href={homeBoxUrl(box, path)}
      className={styles.row}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        open(box, path);
      }}
    >
      <span className={styles.rowMark}>
        <WhombatMark home name={title} small />
      </span>
      <span className={styles.rowText}>
        <strong className={styles.rowTitle}>{title}</strong>
        <small className={styles.rowLine}>{line}</small>
      </span>
      <Icon icon={ChevronRight} size={16} className={styles.rowChevron} />
    </a>
  );
}
