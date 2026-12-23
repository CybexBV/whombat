/** What to do with something once it is connected: each a way into a place Home already has. */
import type { StoryAfter, StoryDoor } from '@whombat/client/home-box-app';
import { homeEnergySetupSpoken } from '@whombat/client/home-box-app';
import { Icon } from '../../../components/Icon';
import type { HomeBoxHere } from '../context';
import s from './Connect.module.css';
import { Button, useConnectWords } from './frame';
import { STORY_ICONS } from './icons';

/** Where Home's scenes are, on Rooms. */
export const HOME_SCENES = 'home-scenes';

export interface AfterPlace {
  to: string;
  search?: object;
  state?: object;
  hash?: string;
}

/**
 * Where a suggestion's door is on the web. `camera`: the one just connected, so its form opens filled in. Null for
 * `devices`, which is a step on the connector's own page.
 */
export function afterPlace(
  door: StoryDoor,
  { base, version }: Pick<HomeBoxHere, 'base' | 'version'>,
  camera?: string | null,
): AfterPlace | null {
  switch (door) {
    case 'routine':
      return { to: `${base}/automations/new` };
    case 'scene':
      return { to: `${base}/rooms`, hash: HOME_SCENES };
    case 'pictures':
      return {
        to: `${base}/settings`,
        search: { section: 'security' },
        ...(camera && { state: { homeCameraAccess: camera } }),
      };
    case 'warnings':
      return { to: `${base}/settings`, search: { section: 'security' } };
    case 'energy':
      return { to: `${base}/energy` };
    case 'control':
      return { to: homeEnergySetupSpoken(version) ? `${base}/energy/setup` : `${base}/energy` };
    case 'dashboard':
      return { to: `${base}/dashboards` };
    case 'devices':
      return null;
  }
}

export function AfterList({ list, open }: { list: readonly StoryAfter[]; open: (one: StoryAfter) => void }) {
  const w = useConnectWords();
  return (
    <ul className={s.next} data-connect-after="">
      {list.map((one) => (
        <li key={one.key} className={s.row}>
          <span className={s.icon} aria-hidden="true">
            <Icon icon={STORY_ICONS[one.icon]} size={18} />
          </span>
          <div className={s.words}>
            <h3 className={s.h3}>{one.title}</h3>
            <small>{one.text}</small>
          </div>
          <Button
            label={`${w.done.setUp} · ${one.title}`}
            onClick={() => open(one)}
            data-connect-door={one.door}
          >
            {w.done.setUp}
          </Button>
        </li>
      ))}
    </ul>
  );
}
