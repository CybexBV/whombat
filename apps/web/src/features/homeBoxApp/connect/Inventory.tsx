/** What is connected: a card for each brand, what needs a look first, and a brand's devices. */
import type { DeviceRow, HomeViewOptions } from '@whombat/client/home-box';
import { homeSince } from '@whombat/client/home-box';
import {
  type ConnectorDirectoryAction,
  connectorDirectoryWords,
  connectorGroupings,
  connectorLogo,
  deviceIssue,
} from '@whombat/client/home-box-app';
import type { ConnectorInventory } from '@whombat/client/home-box-app/react';
import { ChevronRight, CircleAlert, Clock, Plus, RefreshCw, Search, Settings2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Input } from '../../../components/Input';
import { useWebI18n } from '../../../i18n/provider';
import { HomeBrandMark } from '../../homeBox/HomeBrandMark';
import a from './AddDevice.module.css';
import s from './Connect.module.css';
import type { Connect } from './connect';
import { Busy, Button, useConnectWords } from './frame';
import v from './Inventory.module.css';
import { InventoryDevice } from './InventoryDevice';
import { LogoTile } from './LogoTile';

interface Props extends Connect {
  inventory: ConnectorInventory;
  back: ReactNode;
  /** What waits for the owner after a restore, above the rest. */
  note: ReactNode;
}

export function Inventory(props: Props) {
  const { inventory, here, o, choose, back } = props;
  const { move, inspected } = inventory;
  return (
    <div className={cx(s.page, v.page)} data-connector-inventory="">
      {back}
      {inspected ? (
        <InventoryDevice
          key={inspected.id}
          here={here}
          o={o}
          id={inspected.id}
          move={move && { label: move.action.label, run: () => choose(move.action, move.family.id) }}
        />
      ) : inventory.group ? (
        <Group {...props} group={inventory.group} />
      ) : (
        <Brands {...props} />
      )}
    </div>
  );
}

function Failed({ inventory, o }: Pick<Props, 'inventory' | 'o'>) {
  const w = connectorDirectoryWords(o.locale);
  return inventory.failed ? (
    <div>
      <Button icon={RefreshCw} onClick={inventory.refresh}>
        {w.inventory.failedDevices} {w.refresh}
      </Button>
    </div>
  ) : null;
}

function Device({ row, o, open }: { row: DeviceRow; o: HomeViewOptions; open: (device: string) => void }) {
  const w = connectorDirectoryWords(o.locale).inventory;
  const issue = deviceIssue(row);
  return (
    <li>
      <button type="button" data-connector-device="" className={v.device} onClick={() => open(row.id)}>
        <HomeBrandMark kind={row.kind} tile size={19} />
        <span className={s.words}>
          <b>{row.name}</b>
          <small>{row.roomName ?? w.noRoom}</small>
        </span>
        {issue ? <span className={v.issue}>{w[issue]}</span> : null}
        <Icon icon={ChevronRight} size={17} className={s.mut} />
      </button>
    </li>
  );
}

function Brands(props: Props) {
  const { inventory, d, o, place, choose, note } = props;
  const { t } = useWebI18n();
  const w = connectorDirectoryWords(o.locale);
  const words = useConnectWords();
  const { groups, issues } = inventory;
  // What came back from a backup has a card of its own above.
  const held = new Set(d.connections?.connections.filter((c) => c.state === 'held').map((c) => c.connection));
  const connections = inventory.connections.filter((x) => !held.has(x.c.id as never));
  const troubled = new Set(connections.map((x) => x.f.id));
  const logo = (id: string | null) => {
    const family = d.families.find((f) => f.id === id);
    return family ? connectorLogo(family) : null;
  };
  return (
    <>
      <header className={v.head}>
        <div>
          <h1 tabIndex={-1}>{w.title}</h1>
          <p className={s.mut}>{w.subtitle}</p>
        </div>
        <Button primary icon={Plus} onClick={() => place.go({ add: true })}>
          {w.inventory.addConnector}
        </Button>
      </header>
      {note}
      <Failed {...props} />
      {d.pending.length ? (
        <section className={a.section} data-home-connector-list="pending">
          <h2 className={s.h2}>{words.title.half}</h2>
          <ul className={a.cards}>
            {d.pending.map((p) => {
              const mark = logo(p.family);
              return (
                <li key={p.setup} className={a.card} data-home-connector-row="pending">
                  {mark ? <LogoTile logo={mark} size={44} /> : null}
                  <div className={s.words}>
                    <h3 className={s.h3}>{p.name}</h3>
                    <small>
                      <Icon icon={Clock} size={13} className={s.inline} />{' '}
                      {t('homeSettings.expires', { when: homeSince(p.expires, o) })}
                    </small>
                  </div>
                  <Button
                    label={`${p.action.label} · ${p.name}`}
                    data-home-connector-action="resume"
                    onClick={() => choose(p.action as ConnectorDirectoryAction, p.family)}
                  >
                    {p.action.label}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {connections.length + issues.length > 0 ? (
        <section className={a.section} data-connect-attention={connections.length + issues.length}>
          <h2 className={s.h2}>{w.inventory.attention}</h2>
          <ul className={v.list}>
            {connections.map(({ c, f }) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={v.device}
                  onClick={() => place.go({ connector: f.id })}
                  data-home-connector-row="attention"
                >
                  <LogoTile logo={connectorLogo(f)} size={36} />
                  <span className={s.words}>
                    <b>{c.name}</b>
                    <small className={s.warn}>{c.status}</small>
                  </span>
                  <Icon icon={ChevronRight} size={17} className={s.mut} />
                </button>
              </li>
            ))}
            {issues.map((row) => (
              <Device
                key={row.id}
                row={row}
                o={o}
                open={(device) => {
                  const group = groups.find((g) => g.devices.some((x) => x.id === device));
                  if (group) place.go({ of: group.key, device });
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}
      <section className={a.section} data-home-connector-list="connected">
        <h2 className={s.h2}>{w.connected}</h2>
        <ul className={a.cards}>
          {groups.map((group) => {
            const family = group.families[0];
            if (!family) return null;
            const attention = group.families.some((f) => troubled.has(f.id));
            return (
              <li key={group.key}>
                <button
                  type="button"
                  className={cx(a.card, v.brand)}
                  data-connector-group={group.key}
                  onClick={() => {
                    inventory.setSearch('');
                    inventory.setBy('allDevices');
                    // Without devices the connector's own page says the most.
                    place.go(group.count ? { of: group.key } : { connector: family.id });
                  }}
                >
                  <LogoTile logo={connectorLogo(family)} size={44} />
                  <span className={s.words}>
                    <b>{group.title}</b>
                    <small>{w.devices(group.count)}</small>
                  </span>
                  {attention ? <Icon icon={CircleAlert} size={18} className={s.warn} /> : null}
                  <Icon icon={ChevronRight} size={17} className={s.mut} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

function Group(props: Props & { group: NonNullable<ConnectorInventory['group']> }) {
  const { inventory, group, o, place } = props;
  const w = connectorDirectoryWords(o.locale);
  const i = w.inventory;
  const family = group.families[0];
  return (
    <>
      <header className={v.head}>
        {family ? <LogoTile logo={connectorLogo(family)} size={56} /> : null}
        <div>
          <h1 tabIndex={-1}>{group.title}</h1>
          <p className={s.mut}>{w.devices(group.count)}</p>
        </div>
        {group.families.length === 1 && family ? (
          <Button primary icon={Plus} onClick={() => place.go({ connector: family.id })}>
            {i.addDevice}
          </Button>
        ) : null}
      </header>
      <Failed {...props} />
      <div className={v.tools}>
        <div className={a.search}>
          <Icon icon={Search} size={18} />
          <Input
            type="search"
            aria-label={i.searchDevices}
            placeholder={i.searchDevices}
            value={inventory.search}
            onChange={(e) => inventory.setSearch(e.currentTarget.value)}
          />
        </div>
        <select
          aria-label={i.allDevices}
          value={inventory.by}
          onChange={(e) => inventory.setBy(e.target.value as typeof inventory.by)}
        >
          {connectorGroupings.map((k) => (
            <option key={k} value={k}>
              {i[k]}
            </option>
          ))}
        </select>
      </div>
      {inventory.loading ? (
        <Busy>{w.access.loading}</Busy>
      ) : !inventory.rows.length && !inventory.failed ? (
        <p role="status" className={s.mut}>
          {i.emptyDevices}
        </p>
      ) : null}
      {inventory.rows.map(([heading, rows]) => (
        <section key={heading} className={s.part}>
          {heading ? <h2 className={s.h3}>{heading}</h2> : null}
          <ul className={v.list}>
            {rows.map((row) => (
              <Device key={row.id} row={row} o={o} open={(device) => place.go({ of: group.key, device })} />
            ))}
          </ul>
        </section>
      ))}
      {group.families.map((f) => (
        <button
          type="button"
          key={f.id}
          className={v.settings}
          onClick={() => place.go({ connector: f.id })}
          data-connect-settings={f.id}
        >
          <Icon icon={Settings2} size={18} />
          <span>
            {group.families.length > 1 ? `${f.title} · ` : ''}
            {i.settings}
          </span>
          <Icon icon={ChevronRight} size={17} />
        </button>
      ))}
    </>
  );
}
