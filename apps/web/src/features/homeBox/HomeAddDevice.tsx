/**
 * The ways to add a device by hand on “Everything Home saw”: Zigbee, a Philips Hue Bridge and Matter, each a tile that
 * opens its connector's own steps, and HomeWizard's instruction under a meter that needs it.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type ConnectorDirectoryAction, homeDeviceSetupWords } from '@whombat/client/home-box-app';
import { ChevronRight, Plus } from 'lucide-react';
import { Icon } from '../../components/Icon';
import a from './HomeAddDevice.module.css';
import { HomeBrandMark } from './HomeBrandMark';
import ds from './HomeDiscovery.module.css';

type Device = Extract<ConnectorDirectoryAction, { kind: 'device' }>;

// The advanced list uses the same device routes as Connectors, including the guided Hue path.
export function AddDeviceCard({
  o,
  choices,
  choose,
}: {
  o: HomeViewOptions;
  choices: Partial<Record<Device['maker'], ConnectorDirectoryAction>>;
  choose: (action: ConnectorDirectoryAction) => void;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const tiles = [
    { kind: 'zigbee', brand: 'zigbee', title: w.add.zigbee, sub: w.add.zigbeeSub },
    { kind: 'hue', brand: 'philips-hue', title: w.add.hue, sub: w.add.hueSub },
    { kind: 'matter', brand: 'matter', title: w.add.matter, sub: w.add.matterSub },
  ] as const;
  return (
    <section className={ds.card} data-home-add-device="">
      <div className={ds.groupHead}>
        <span className={ds.brandTile} aria-hidden="true">
          <Icon icon={Plus} size={18} />
        </span>
        <div>
          <h2 className={ds.groupTitle}>{w.add.title}</h2>
          <span className={ds.groupMeta}>{w.add.lead}</span>
        </div>
      </div>
      <div className={a.tiles}>
        {tiles.map((t) => {
          const action = choices[t.kind];
          return action ? (
            <button
              key={t.kind}
              type="button"
              className={a.tile}
              onClick={() => choose(action)}
              data-home-add={t.kind}
            >
              <HomeBrandMark brand={t.brand} size={20} tile />
              <span className={ds.itemInfo}>
                <span className={ds.itemName}>{t.title}</span>
                <span className={a.tileSub}>{t.sub}</span>
              </span>
              <Icon icon={ChevronRight} size={16} />
            </button>
          ) : null;
        })}
      </div>
    </section>
  );
}

/** HomeWizard's own instruction: where to switch on its local API, under a meter that needs it. */
export function HomeWizardHelp({ o }: { o: HomeViewOptions }) {
  const w = homeDeviceSetupWords(o.locale).homeWizard;
  return (
    <span className={a.help} data-home-homewizard-help="">
      <b className={a.helpTitle}>{w.title}</b>
      {w.text}
    </span>
  );
}
