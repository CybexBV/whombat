/** A family is what Home supports. Connections, unfinished setups and nearby equipment each have their own row. */
import { Link } from '@tanstack/react-router';
import { type HomeViewOptions, homeSince } from '@whombat/client/home-box';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  type ConnectorDirectoryAction as Action,
  type ConnectorDirectoryConnection as Connection,
  type ConnectorDirectoryDestination,
  connectorDirectoryIntents,
  connectorDirectoryWords,
  type ConnectorDirectoryFamily as Family,
  type ConnectorDirectoryFound as Found,
  fillWords,
  homeDiscoveryWords,
  homeQuestionWords,
  type ConnectorDirectorySetup as Pending,
} from '@whombat/client/home-box-app';
import { type ConnectorDirectory, useHomeAgentLink } from '@whombat/client/home-box-app/react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Clock,
  Info,
  Plug,
  Radar,
  Search,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { HomeBrandMark } from '../homeBox/HomeBrandMark';
import hs from '../homeBox/Household.module.css';
import { homePath } from '../homeBox/homeParts';
import { Notice } from '../homeBox/householdParts';
import { webHomeAgentLinks } from './agentLinks';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import s from './HomeConnectors.module.css';
import frame from './HomePeoplePage.module.css';
import { HomeAsk, useHomeAskChats } from './HomeQuestion';
import settings from './HomeSettingsDirectory.module.css';

interface Actions {
  choose: (action: Action, family?: Family | null) => void;
  enabled: (action: Action) => boolean;
}
interface View extends Actions {
  d: ConnectorDirectory;
  o: HomeViewOptions;
}
type FamilyHint = Extract<ConnectorDirectoryDestination, { kind: 'family' }> | null;

function ActionButton({
  action,
  family,
  name,
  primary,
  choose,
  enabled,
}: Actions & {
  action: Action | null;
  family?: Family | null;
  name?: string;
  primary?: boolean;
}) {
  if (!action || !enabled(action)) return null;
  return (
    <button
      type="button"
      className={cx(hs.button, s.action, primary && hs.primary)}
      data-home-connector-action={action.kind}
      aria-label={name ? `${action.label} · ${name}` : undefined}
      onClick={() => choose(action, family)}
    >
      {action.label}
    </button>
  );
}

/** Keep all sections in reach on a small screen, even with hundreds of devices. */
function List<T>({
  kind,
  title,
  rows,
  render,
  limit = 4,
}: {
  kind: string;
  title: string;
  rows: T[];
  render: (row: T) => ReactNode;
  limit?: number;
}) {
  const { t } = useWebI18n();
  const id = useId();
  const [all, expand] = useState(false);
  if (!rows.length) return null;
  return (
    <section aria-labelledby={id} data-home-connector-list={kind} className={s.section}>
      <h2 className={cx(settings.groupTitle, s.listTitle)} id={id} tabIndex={-1}>
        {title}
        <span className={s.count} aria-hidden="true">
          {rows.length}
        </span>
      </h2>
      <div className={cx(settings.list, s.list)}>
        {(all ? rows : rows.slice(0, limit)).map(render)}
        {rows.length > limit && (
          <button className={s.more} type="button" onClick={() => expand(!all)} aria-expanded={all}>
            <Icon icon={all ? ChevronUp : ChevronDown} size={16} />
            {t(all ? 'homeSettings.fewer' : 'homeSettings.more')}
          </button>
        )}
      </div>
    </section>
  );
}

function Origin({ family }: { family: Family }) {
  const { t } = useWebI18n();
  return (
    <>
      {family.originLabel}
      {family.installed && family.origin !== 'built_in' && <> · {t('homeSettings.added')}</>}
    </>
  );
}

function Browse({ family, open }: { family: Family; open: (family: Family) => void }) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const model = family.model ?? '';
  const count = family.legacyDevices ?? family.connections.reduce((n, c) => n + c.devices, 0);
  return (
    <button
      type="button"
      className={cx(settings.row, s.browse)}
      data-home-connector-family={family.maker}
      onClick={() => open(family)}
    >
      <HomeBrandMark brand={family.brand} maker={family.maker} tile size={21} />
      <span className={settings.copy}>
        <b>{family.title}</b>
        <small>
          <Origin family={family} />
          {count > 0 && <> · {w.devices(count)}</>}
        </small>
        {(family.evidence === 'unverified' || family.evidence === 'simulated' || model) && (
          <small className={family.evidence === 'hardware' ? undefined : s.evidence}>
            {model && <>{model} · </>}
            {w.evidence[family.evidence]}
          </small>
        )}
      </span>
      <Icon icon={ChevronRight} size={17} className={settings.arrow} />
    </button>
  );
}

function Tools({ d, choose, enabled }: View) {
  const { t } = useWebI18n();
  const shortcuts = d.shortcuts.filter(enabled);
  return (
    <List
      kind="tools"
      title={t('homeSettings.setupTools')}
      rows={shortcuts}
      limit={shortcuts.length}
      render={(action) => {
        const key = action.kind === 'device' ? action.maker : action.kind;
        const icon =
          action.kind === 'sources'
            ? Settings2
            : action.kind === 'discovery'
              ? Radar
              : action.kind === 'learning'
                ? Sparkles
                : Plug;
        return (
          <button
            key={key}
            type="button"
            className={cx(settings.row, s.browse)}
            data-home-connector-shortcut={key}
            onClick={() => choose(action)}
          >
            <span className={settings.tile}>
              <Icon icon={icon} size={19} />
            </span>
            <span className={settings.copy}>
              <b>{action.label}</b>
              {action.kind === 'discovery' && <small>{t('homeSettings.advanced')}</small>}
            </span>
            <Icon icon={ChevronRight} size={17} className={settings.arrow} />
          </button>
        );
      }}
    />
  );
}

function Scan({ d, o }: Pick<View, 'd' | 'o'>) {
  const { tag, t } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  if (!d.canScan) return null;
  return (
    <div className={s.scan}>
      <div role="status" className={s.stamp}>
        {d.scanFailed || d.discoveryFailed ? (
          <span className={s.warn}>{w.discoveryFailed}</span>
        ) : d.lastScanAt ? (
          <time dateTime={d.lastScanAt}>
            {fillWords(homeDiscoveryWords(tag).lastScan, { when: homeSince(d.lastScanAt, o) })}
          </time>
        ) : (
          t('homeSettings.noScan')
        )}
      </div>
      <button
        type="button"
        className={cx(hs.button, s.action)}
        data-home-connector-scan=""
        disabled={d.scanning}
        onClick={() => void d.scan()}
      >
        <Icon icon={Radar} size={17} />
        {d.scanning ? w.scanning : w.scan}
      </button>
    </div>
  );
}

export function ConnectorIndex(props: View & { open: (f: Family) => void }) {
  const { d, open } = props;
  const { tag, t } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const haveRows = !!(d.connected.length || d.pending.length || d.found.length);
  const empty = !d.browse.length && !haveRows;
  return (
    <>
      <header className={s.header}>
        <div>
          <h1 className={frame.title} tabIndex={-1}>
            {w.title}
          </h1>
          <p className={frame.lead}>{w.subtitle}</p>
        </div>
        <label className={cx(settings.search, s.search)}>
          <Icon icon={Search} size={17} />
          <input
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label={w.search}
            placeholder={w.search}
            value={d.query}
            onChange={(event) => d.setQuery(event.target.value)}
          />
        </label>
      </header>
      {d.legacy && <Notice icon={Info}>{w.older}</Notice>}
      {d.categories.length > 1 && (
        <fieldset className={s.filters} aria-label={t('homeSettings.filters')}>
          {d.categories.map((category) => (
            <button
              key={category}
              type="button"
              aria-pressed={d.category === category}
              onClick={() => d.setCategory(category)}
            >
              {w.category[category]}
            </button>
          ))}
        </fieldset>
      )}
      <Scan {...props} />
      {empty && (!d.legacy || d.query.trim()) && (
        <p className={s.notice} role="status">
          {w.empty}
        </p>
      )}
      <div className={s.columns} aria-busy={d.refreshing}>
        {haveRows && (
          <div className={s.block}>
            <Equipment {...props} />
          </div>
        )}
        <div className={s.block}>
          {d.legacy && <Tools {...props} />}
          <List
            kind="browse"
            title={w.browse}
            rows={d.browse}
            limit={16}
            render={(family) => <Browse key={family.id} family={family} open={open} />}
          />
          {!d.legacy && <Tools {...props} />}
        </div>
      </div>
    </>
  );
}

type EquipmentProps = View & {
  family?: Family;
  hint?: FamilyHint;
  open?: (family: Family) => void;
};

/** Always distinguish equipment with the same name. The setup button also names its own equipment. */
function Item({
  name,
  address,
  family,
  open,
  brand,
  suggested,
  action,
  children,
  extra,
  choose,
  enabled,
  kind,
}: Actions & {
  name: string;
  address: string | null;
  family: Family | null;
  open: EquipmentProps['open'];
  brand?: string;
  suggested?: boolean;
  action: Action | null;
  children: ReactNode;
  extra?: ReactNode;
  kind: 'connection' | 'pending' | 'found';
}) {
  const { t } = useWebI18n();
  const title = (
    <>
      <b>{name}</b>
      {address && <small>{address}</small>}
    </>
  );
  const label = [name, address].filter(Boolean).join(' · ');
  return (
    <div
      className={cx(s.item, suggested && s.suggested)}
      data-home-connector-found={kind === 'found' ? '' : undefined}
      data-home-connector-row={kind}
    >
      <div className={s.itemTop}>
        <HomeBrandMark brand={family?.brand ?? brand ?? null} maker={family?.maker ?? null} tile size={20} />
        <div className={cx(settings.copy, s.info)}>
          {suggested && (
            <span className={s.suggestion}>
              <Icon icon={Check} size={14} />
              {t('homeSettings.suggested')}
            </span>
          )}
          {family && open ? (
            <button className={s.name} type="button" onClick={() => open(family)}>
              <span>{title}</span>
              <Icon icon={ChevronRight} size={15} />
            </button>
          ) : (
            title
          )}
          {children}
        </div>
        <ActionButton
          choose={choose}
          enabled={enabled}
          family={family}
          action={action}
          name={label}
          primary={!!suggested}
        />
      </div>
      {extra}
    </div>
  );
}

export function Equipment({ family, d, hint, o, open, ...actions }: EquipmentProps) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const byId = (id: string | null) => family ?? d.families.find((f) => f.id === id) ?? null;
  const resume = hint?.action?.kind === 'resume' ? hint.action.setup : null;
  const discovery = hint?.discovery;
  const pending = family?.pending ?? d.pending;
  const connected = family?.connections ?? d.connected;
  const found = family?.found ?? d.found;
  const nearby = (
    <List
      kind="found"
      title={w.found}
      rows={first(found, (f) => f.item.id === discovery)}
      render={({ item, family: id, note, action }: Found) => {
        const match = byId(id);
        const suggested = discovery === item.id;
        return (
          <Item
            key={item.id}
            kind="found"
            name={item.name}
            address={item.address}
            family={match}
            brand={item.brand}
            open={open}
            {...actions}
            suggested={suggested}
            action={suggested && hint?.action ? hint.action : action}
          >
            {item.model && item.model !== item.name && <small>{item.model}</small>}
            {note && <small>{note}</small>}
          </Item>
        );
      }}
    />
  );
  return (
    <>
      <List
        kind="pending"
        title={w.pending}
        rows={first(pending, (p) => p.setup === resume)}
        render={(p: Pending) => (
          <Item
            key={p.setup}
            kind="pending"
            name={p.name}
            address={p.address}
            family={byId(p.family)}
            open={open}
            {...actions}
            suggested={p.setup === resume}
            action={p.action}
          >
            <small className={s.status}>
              <Icon icon={Clock} size={14} />
              <Expiry iso={p.expires} o={o} />
            </small>
          </Item>
        )}
      />
      {discovery && nearby}
      <List
        kind="connected"
        title={w.connected}
        rows={first(connected, (c) => c.attention)}
        render={(c: Connection) => (
          <Item
            key={c.id}
            kind="connection"
            name={c.name}
            address={c.address}
            family={byId(c.family)}
            open={open}
            {...actions}
            action={family || c.attention ? c.action : null}
            extra={family && c.devices > 0 && <Devices row={c} />}
          >
            <small className={cx(s.status, c.attention && s.warn)}>
              <Icon icon={c.attention ? CircleAlert : CircleCheck} size={14} />
              {c.status} · {w.devices(c.devices)}
            </small>
          </Item>
        )}
      />
      {!discovery && nearby}
    </>
  );
}

function first<T>(rows: T[], show: (row: T) => boolean) {
  return [...rows.filter(show), ...rows.filter((r) => !show(r))];
}

function Expiry({ iso, o }: { iso: string; o: HomeViewOptions }) {
  const { t } = useWebI18n();
  return <time dateTime={iso}>{t('homeSettings.expires', { when: homeSince(iso, o) })}</time>;
}

function Devices({ row }: { row: Connection }) {
  const here = useHomeBoxHere();
  const [all, expand] = useState(false);
  const { t, tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  return (
    <div className={s.devices}>
      {!!row.deviceIds.length && (
        <DeviceNames ids={row.deviceIds.slice(0, all ? undefined : 5)} cursors={[]} />
      )}
      {row.deviceIds.length > 5 && (
        <button type="button" aria-expanded={all} onClick={() => expand(!all)}>
          {t(all ? 'homeSettings.fewer' : 'homeSettings.more')}
        </button>
      )}
      {here && row.devices > row.deviceIds.length && (
        <Link to={`${here.base}/devices` as never} className={s.device}>
          {w.deviceList}
        </Link>
      )}
    </div>
  );
}

/** Reuse the paged Devices reads. Stop as soon as every visible name is accounted for. */
function DeviceNames({ ids, cursors }: { ids: string[]; cursors: string[] }) {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const after = cursors.at(-1);
  const query = useHomeDevices(here?.api ?? null, { limit: 200, ...(after && { after }) });
  if (!here) return null;
  if (!query.data || query.isError)
    return query.isError ? (
      <button type="button" onClick={() => void query.refetch()}>
        {w.refresh}
      </button>
    ) : (
      <span role="status">{w.access.loading}</span>
    );
  const { rows, next } = query.data;
  const names = rows.filter((r) => ids.includes(r.id));
  const missing = ids.filter((id) => !names.some((r) => r.id === id));
  return (
    <>
      {names.map((row) => (
        <Link
          key={row.id}
          to={homePath({ kind: 'device', device: row.id }, here.base).to as never}
          className={s.device}
        >
          <span>
            {row.name}
            {row.roomName && <small> · {row.roomName}</small>}
          </span>
          <Icon icon={ChevronRight} size={15} />
        </Link>
      ))}
      {missing.length > 0 &&
        (next && !cursors.includes(next) ? (
          <DeviceNames ids={missing} cursors={[...cursors, next]} />
        ) : (
          <Link to={`${here.base}/devices` as never} className={s.device}>
            {w.deviceList}
          </Link>
        ))}
    </>
  );
}

export function ConnectorDetail({
  here,
  family: f,
  hint,
  ...view
}: View & {
  here: HomeBoxHere;
  family: Family;
  hint: FamilyHint;
}) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const items = f.actions.filter(view.enabled);
  const equipment = !!(f.found.length || f.connections.length || f.pending.length);
  const info = !!(
    f.requires.length ||
    f.reads?.length ||
    f.controls ||
    f.protocols.length ||
    f.models.length ||
    f.limits.length
  );
  const highlighted = f.evidence === 'simulated' || f.evidence === 'unverified';
  return (
    <div className={s.block} data-home-connector-detail={f.maker}>
      <header className={s.header}>
        <div className={s.hero}>
          <HomeBrandMark brand={f.brand} maker={f.maker} size={28} tile className={s.mark} />
          <div>
            <h1 className={frame.title} tabIndex={-1}>
              {f.title}
            </h1>
            <p className={frame.lead}>
              <Origin family={f} />
              {f.operation && <> · {f.operation}</>}
              {f.legacyDevices !== null && <> · {w.devices(f.legacyDevices)}</>}
            </p>
          </div>
        </div>
        {items.length > 0 && (
          <div className={s.actions}>
            {items.map((action, i) => (
              <ActionButton key={action.kind} {...view} family={f} action={action} primary={i === 0} />
            ))}
          </div>
        )}
      </header>
      {f.family && (
        <div className={cx(s.notice, highlighted && s.warn)}>
          <Icon icon={highlighted ? CircleAlert : Info} size={18} />
          <div>
            {f.model && <b>{f.model} · </b>}
            {w.evidence[f.evidence]}
          </div>
        </div>
      )}
      {f.note && <p className={s.note}>{f.note}</p>}
      {f.legacyDevices !== null && f.legacyDevices > 0 && (
        <Link to={`${here.base}/devices` as never} className={s.device}>
          {w.deviceList}
          <Icon icon={ArrowRight} size={16} />
        </Link>
      )}
      <div className={s.columns}>
        {equipment && (
          <div className={s.block}>
            <Equipment {...view} family={f} hint={hint} />
            <Scan {...view} />
          </div>
        )}
        <div className={s.block}>
          {!equipment && <Scan {...view} />}
          {info && (
            <section className={cx(settings.list, s.facts)}>
              <Facts title={w.requires} values={f.requires} bullets />
              <Facts title={w.reads} values={f.reads} />
              <Facts title={w.controls} values={f.controls?.length === 0 ? [w.noControls] : f.controls} />
              <Facts title={w.limits} values={f.limits} bullets />
              <Facts title={w.protocols} values={f.protocols} />
              {!!f.models.length && (
                <div>
                  <h2>{w.models}</h2>
                  {f.models.map((m) => (
                    <p key={m.model}>
                      <b>{m.model}</b> · {w.evidence[m.evidence]}
                    </p>
                  ))}
                </div>
              )}
            </section>
          )}
          {here.hub.assistantSources &&
            here.state.phase === 'open' &&
            here.state.route !== 'whombat' &&
            f.family && <Questions here={here} person={here.state.you.person} family={f} d={view.d} />}
        </div>
      </div>
    </div>
  );
}

function Facts({ title, values, bullets }: { title: string; values: string[] | null; bullets?: boolean }) {
  if (!values?.length) return null;
  const unique = [...new Set(values)];
  return (
    <div>
      <h2>{title}</h2>
      {bullets && unique.length > 1 ? (
        <ul>
          {unique.map((value) => (
            <li key={value}>{value}</li>
          ))}
        </ul>
      ) : (
        <p>{unique.join(' · ')}</p>
      )}
    </div>
  );
}

const noSources = () => [];
const noSubscription = () => () => {};

/** An intent prepares a question once. HomeAsk still owns the choice of assistant, preview and consent. */
function Questions({
  here,
  person,
  family,
  d,
}: {
  here: HomeBoxHere;
  person: string;
  family: Family;
  d: ConnectorDirectory;
}) {
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const { link } = useHomeAgentLink({
    who: { home: here.box, person },
    connection: here.connection,
    store: webHomeAgentLinks(),
    sources: noSources,
    subscribe: noSubscription,
    locale: tag,
  });
  const offered = !!link && link.kind !== 'off';
  const chats = useHomeAskChats(here, offered);
  const [start, setStart] = useState<ReturnType<ConnectorDirectory['question']>>(null);
  const intents = connectorDirectoryIntents(family);
  const current = start && intents.some((i) => i === start.intent) ? start : null;
  if (!offered || !intents.length || !(link.kind === 'chosen' ? chats.sources() : chats.askable()).length)
    return null;
  return (
    <section className={cx(settings.list, s.questions)}>
      <h2>
        <Icon icon={Sparkles} size={17} />
        {w.destination}
      </h2>
      <div className={s.actions}>
        <label>
          {w.topic}
          <select
            value={current?.intent ?? ''}
            onChange={(event) => {
              const selected = intents.find((i) => i === event.target.value);
              setStart(selected ? d.question(family.id, selected) : null);
            }}
          >
            <option value="">{w.choose}</option>
            {intents.map((i) => (
              <option key={i} value={i}>
                {w.connector.intent[i]}
              </option>
            ))}
          </select>
        </label>
        {current && <HomeAsk start={current} key={current.intent} />}
      </div>
    </section>
  );
}
