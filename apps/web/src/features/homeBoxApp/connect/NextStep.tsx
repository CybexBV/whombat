/**
 * The one card of a connector's page: what to do now. What is half set up or connected comes first, then what the
 * person's own Whombat uses, what Home found, a question where Home only knows the maker, and else plainly that it isn't
 * here, with what Home did see and the way on.
 */
import { Link } from '@tanstack/react-router';
import { homeSince } from '@whombat/client/home-box';
import {
  type ConnectorDirectoryConnection as Connection,
  type ConnectorPage,
  type ConnectorRow,
  connectorDirectoryWords,
  connectorStartAt,
  type ConnectorDirectoryFamily as Family,
  type ConnectorDirectoryFound as Found,
  type ConnectorDirectorySetup as Setup,
} from '@whombat/client/home-box-app';
import type { BringForConnectorHook } from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, Clock, Info, LockKeyhole, MapPin, Plus, Radar } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useWebI18n } from '../../../i18n/provider';
import { AddressField } from './AddressField';
import { BringRun, type OpenBringWay } from './Bring';
import s from './Connect.module.css';
import type { Connect } from './connect';
import { DeviceLinks } from './DeviceLinks';
import { Button, LinkButton, Note, Part, StepCard, useConnectWords } from './frame';
import { LogoTile } from './LogoTile';

export interface NextStepProps extends Connect {
  family: Family;
  page: ConnectorPage;
  bring: BringForConnectorHook;
  openWay: OpenBringWay;
  /** Only this one, from a suggestion the person confirmed in Chat. */
  suggested: string | null;
}

const REPAIRS = new Set(['auth', 'changed', 'unreachable', 'crashed']);

export function NextStep(props: NextStepProps) {
  const { page, family, d, bring, choose } = props;
  const w = useConnectWords();
  const { start, next } = page;
  const [byHand, setByHand] = useState(false);
  const run = bring.rows.length > 0 || bring.phase === 'asking' || bring.phase === 'touch' || !!bring.problem;
  const trouble = page.connected.find((c) => c.source.attention);
  const connected = page.connected.length > 0;
  const steps = next === 'found' || next === 'maybe' || next === 'missing' || next === 'start';
  const parts: { key: string; title: string; body: ReactNode }[] = [];
  // What just came along is told with its Undo, once: its own row is there after “Done”.
  const told = run && bring.rows.some((r) => r.tone === 'good');
  if (run)
    parts.push({
      key: 'bring',
      title: told && !bring.busy ? w.title.connected : bring.w.known.title,
      body: <BringRun bring={bring} open={props.openWay} />,
    });
  if (page.pending.length)
    parts.push({ key: 'half', title: w.title.half, body: <Pending {...props} rows={page.pending} /> });
  if (connected && !told)
    parts.push({
      key: 'connected',
      title: w.title.connected,
      body: <Connected {...props} rows={page.connected} />,
    });
  if (!connected && family.legacyDevices)
    parts.push({
      key: 'legacy',
      title: w.title.connected,
      body: <Legacy {...props} count={family.legacyDevices} />,
    });
  if (!run && bring.offers.some((o) => o.use))
    parts.push({ key: 'known', title: w.title.known, body: <Known {...props} /> });
  if (page.found.length)
    parts.push({
      key: 'found',
      title: w.title.found,
      body: <FoundRows {...props} rows={page.found} primary={!parts.length} />,
    });
  if (page.maybe.length)
    parts.push({
      key: 'maybe',
      title: page.next === 'maybe' ? page.title : w.title.maybe,
      body: <Maybe {...props} rows={page.maybe} />,
    });
  const alone = !parts.length;
  // Someone who has one may still want another. A connector that is only looked for has nothing to start.
  const address = start.how === 'address';
  const byAddress = address || start.how === 'button';
  const more =
    !alone && start.action && start.how !== 'manage' && start.how !== 'pick' && (connected || byAddress);
  const tools = connected || family.legacyDevices ? otherActions(family, props) : [];
  if (alone)
    parts.push({
      key: next,
      title: next === 'missing' ? w.title.missing : page.title,
      body: next === 'missing' ? <Missing {...props} /> : <Start {...props} />,
    });
  const [first, ...rest] = parts;
  const looked = d.canScan && start.look;
  return (
    <StepCard
      id={`page-${first?.key}`}
      title={first?.title}
      step={trouble ? 'repair' : connected ? 'done' : steps ? 'find' : 'page'}
      problem={trouble && REPAIRS.has(trouble.source.problem ?? '') ? trouble.source.problem : null}
      steps={steps && !connected}
      // Nothing found yet: what comes first is at the device itself, for one that needs that.
      lit={next === 'missing' || next === 'start' ? ['on', 'module', 'gateway'] : undefined}
      data={{ 'data-connect-next': next }}
    >
      {page.before && steps ? (
        <Note icon={Info} data="before">
          {page.before}
        </Note>
      ) : null}
      {first?.body}
      {rest.map((part) => (
        <Part key={part.key} title={part.title} data={part.key}>
          {part.body}
        </Part>
      ))}
      {byHand && address ? (
        <Part data="by-hand">
          <AddressField focus primary={false} onAddress={(at) => startAt(props, at)} />
        </Part>
      ) : null}
      {!alone && (more || looked || tools.length > 0) ? (
        <div className={cx(s.row, s.links)}>
          {more && !byHand ? (
            <LinkButton
              icon={connected ? Plus : MapPin}
              data-connect-another=""
              onClick={() => (address ? setByHand(true) : start.action && choose(start.action, family.id))}
            >
              {connected ? w.button.another : w.button.notListed}
            </LinkButton>
          ) : null}
          {looked ? <LookAgain {...props} /> : null}
          {tools.map((action) => (
            <LinkButton
              key={action.kind}
              data-connect-tool={action.kind}
              onClick={() => choose(action, family.id)}
            >
              {action.label}
            </LinkButton>
          ))}
        </div>
      ) : null}
    </StepCard>
  );
}

function startAt(
  { page, family, choose }: Pick<NextStepProps, 'page' | 'family' | 'choose'>,
  address: string,
) {
  const action = connectorStartAt(page.start, address);
  if (action) choose(action, family.id, { address });
}

/** What else can be set about it: its sources, what a download may do, a broker's devices. */
function otherActions(family: Family, { enabled }: Pick<Connect, 'enabled'>) {
  return family.actions.filter((a) => SHARED.has(a.kind) && enabled(a));
}
/** The same for every connection of a connector, so said once under them. One in trouble still has it beside it. */
const SHARED: ReadonlySet<string> = new Set(['sources', 'manage', 'push']);
const ROWS_SHOWN = 6;

export function LookAgain({ d, page }: Pick<NextStepProps, 'd' | 'page'>) {
  const w = useConnectWords();
  return (
    <LinkButton
      icon={Radar}
      disabled={d.scanning}
      aria-busy={d.scanning}
      onClick={() => void d.scan(page.family)}
      data-connect-scan=""
    >
      <span role="status">{d.scanning ? w.button.looking : w.button.lookAgain}</span>
    </LinkButton>
  );
}

/** One thing on the card: its logo, its own name, what tells it apart, and its button. */
function Thing({
  logo,
  name,
  detail,
  children,
  end,
  below,
  data,
  suggested,
}: {
  logo: ConnectorPage['logo'];
  name: string;
  detail: string | null;
  children?: ReactNode;
  end?: ReactNode;
  /** Under all of it, such as the names of its devices. */
  below?: ReactNode;
  data: string;
  suggested?: boolean;
}) {
  const { t } = useWebI18n();
  return (
    <li className={cx(s.row, s.box)} data-connect-row={data}>
      <LogoTile logo={logo} size={40} />
      <div className={s.words}>
        {suggested ? <span className={s.tag}>{t('homeSettings.suggested')}</span> : null}
        <h3 className={s.h3}>{name}</h3>
        {detail ? <small>{detail}</small> : null}
        {children}
      </div>
      {end}
      {below ? <div className={s.below}>{below}</div> : null}
    </li>
  );
}
const suggestedFirst = <T extends { key: string }>(rows: T[], suggested: string | null) =>
  suggested ? [...rows.filter((r) => r.key === suggested), ...rows.filter((r) => r.key !== suggested)] : rows;
const labelOf = (row: Pick<ConnectorRow<unknown>, 'name' | 'detail' | 'button'>) =>
  [row.button, row.name, row.detail].filter(Boolean).join(' · ');

function Pending({
  rows,
  page,
  family,
  choose,
  o,
  suggested,
}: NextStepProps & { rows: ConnectorRow<Setup>[] }) {
  const { t } = useWebI18n();
  return (
    <ul className={s.rows}>
      {suggestedFirst(rows, suggested).map((row, i) => (
        <Thing
          key={row.key}
          logo={page.logo}
          name={row.name}
          detail={row.detail}
          data="half"
          suggested={row.key === suggested}
          end={
            <Button
              primary={i === 0}
              label={labelOf(row)}
              data-home-connector-action="resume"
              onClick={() => choose(row.source.action, family.id)}
            >
              {row.button}
            </Button>
          }
        >
          <small>
            <Icon icon={Clock} size={13} className={s.inline} />{' '}
            <time dateTime={row.source.expires}>
              {t('homeSettings.expires', { when: homeSince(row.source.expires, o) })}
            </time>
          </small>
        </Thing>
      ))}
    </ul>
  );
}

function Connected(props: NextStepProps & { rows: ConnectorRow<Connection>[] }) {
  const { rows, page, family, bring, choose, enabled, openDevice } = props;
  const { tag, t } = useWebI18n();
  const [every, expand] = useState(false);
  const w = connectorDirectoryWords(tag);
  const words = useConnectWords();
  // What needs the person first.
  const all = [...rows.filter((r) => r.source.attention), ...rows.filter((r) => !r.source.attention)];
  const list = (
    <ul className={s.rows}>
      {(every ? all : all.slice(0, ROWS_SHOWN)).map((row, i) => {
        const c = row.source;
        const renew = bring.renews.find((r) => r.connection === c.id);
        const own = row.action && enabled(row.action) ? row.action : null;
        const action = own && (c.attention || !SHARED.has(own.kind)) ? own : null;
        // One device of the same name: its page says the rest.
        const [device] = c.deviceIds;
        const single = !action && c.devices === 1 && device ? device : null;
        return (
          <Thing
            key={row.key}
            logo={page.logo}
            name={row.name}
            detail={row.detail}
            data="connected"
            end={
              action ? (
                <Button
                  primary={i === 0 && c.attention && !renew}
                  label={labelOf(row)}
                  data-home-connector-action={action.kind}
                  onClick={() => choose(action, family.id, { saved: c.id })}
                >
                  {action.kind === 'connection' ? words.found.open : row.button}
                </Button>
              ) : single ? (
                <Button label={`${words.found.open} · ${row.name}`} onClick={() => openDevice(single)}>
                  {words.found.open}
                </Button>
              ) : null
            }
            below={
              renew || (c.devices > 0 && !single) ? (
                <>
                  {renew ? (
                    <div className={s.renew} data-connect-renew="">
                      <p className={s.small}>{renew.line}</p>
                      <Button primary={i === 0} disabled={bring.busy} onClick={renew.start}>
                        {renew.text}
                      </Button>
                    </div>
                  ) : null}
                  {c.devices > 0 && !single ? <DeviceLinks row={c} /> : null}
                </>
              ) : null
            }
          >
            <small className={c.attention ? s.warn : s.good}>
              <Icon icon={c.attention ? CircleAlert : CircleCheck} size={14} className={s.inline} />{' '}
              {c.status}
              {c.devices > 0 ? <> · {w.devices(c.devices)}</> : null}
            </small>
          </Thing>
        );
      })}
    </ul>
  );
  return (
    <>
      {list}
      {all.length > ROWS_SHOWN ? (
        <LinkButton aria-expanded={every} onClick={() => expand(!every)}>
          {t(every ? 'homeSettings.fewer' : 'homeSettings.more')}
        </LinkButton>
      ) : null}
    </>
  );
}

function Legacy({ here, count, page }: NextStepProps & { count: number }) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  return (
    <ul className={s.rows}>
      <Thing
        logo={page.logo}
        name={page.name}
        detail={w.devices(count)}
        data="legacy"
        end={
          <Link className={s.button} to={`${here.base}/devices` as never}>
            {w.deviceList}
          </Link>
        }
      />
    </ul>
  );
}

function Known({ bring, page }: NextStepProps) {
  return (
    <ul className={s.rows}>
      {bring.offers.map((offer) =>
        offer.use ? (
          <li
            key={`${offer.whombat.device}-${offer.line}`}
            className={cx(s.box, s.part)}
            data-connect-row="known"
          >
            <div className={s.row}>
              <LogoTile logo={page.logo} size={40} />
              <div className={s.words}>
                <p>{offer.line}</p>
                <small>{offer.detail}</small>
              </div>
            </div>
            <div className={s.actions}>
              <Button primary disabled={bring.busy} onClick={offer.use.start} data-connect-use-known="">
                {offer.use.text}
              </Button>
            </div>
          </li>
        ) : null,
      )}
    </ul>
  );
}

function FoundRows({
  rows,
  page,
  family,
  choose,
  enabled,
  suggested,
  primary,
}: NextStepProps & { rows: ConnectorRow<Found>[]; primary: boolean }) {
  const w = useConnectWords();
  const [all, expand] = useState(false);
  const { t } = useWebI18n();
  const together = rows.filter((r) => r.action?.kind === 'discovery' && r.action.item);
  const bulk = together.length > 1 && together.length === rows.length;
  const first = suggestedFirst(rows, suggested);
  const shown = all ? first : first.slice(0, 5);
  // What every one of them needs first is said once, and not at all where the card says it already.
  const same =
    rows.length > 1 && rows.every((r) => r.note && r.note === rows[0]?.note) ? rows[0]?.note : null;
  return (
    <>
      {same && !page.before ? <Note icon={Info}>{same}</Note> : null}
      {bulk ? (
        <div className={s.actions}>
          <Button
            primary={primary}
            data-connect-add-all=""
            onClick={() => together[0]?.action && choose(together[0].action, family.id, { together: true })}
          >
            {w.found.all(rows.length)}
          </Button>
        </div>
      ) : null}
      <ul className={s.rows}>
        {shown.map((row) => {
          const action = row.action && enabled(row.action) ? row.action : null;
          return (
            <Thing
              key={row.key}
              logo={page.logo}
              name={row.name}
              detail={row.detail}
              data="found"
              suggested={row.key === suggested}
              end={
                action ? (
                  <Button
                    primary={primary && (rows.length === 1 || row.key === suggested)}
                    label={labelOf(row)}
                    data-home-connector-action={action.kind}
                    onClick={() => choose(action, family.id, { found: row.key })}
                  >
                    {bulk ? w.found.one : row.button}
                  </Button>
                ) : null
              }
            >
              {row.note && row.note !== same && !(page.before && row.source.item.needs) ? (
                <small>{row.note}</small>
              ) : null}
            </Thing>
          );
        })}
      </ul>
      {rows.length > 5 ? (
        <LinkButton aria-expanded={all} onClick={() => expand(!all)}>
          {t(all ? 'homeSettings.fewer' : 'homeSettings.more')}
        </LinkButton>
      ) : null}
    </>
  );
}

function Maybe({ rows, page, family, choose, enabled }: NextStepProps & { rows: ConnectorRow<Found>[] }) {
  return (
    <>
      {page.next === 'maybe' && page.text ? <p className={s.soft}>{page.text}</p> : null}
      <ul className={s.rows}>
        {rows.map((row) => {
          const action = row.action && enabled(row.action) ? row.action : null;
          return (
            <Thing
              key={row.key}
              logo={page.logo}
              name={row.name}
              detail={row.detail}
              data="maybe"
              end={
                action ? (
                  <Button
                    label={labelOf(row)}
                    data-home-connector-action={action.kind}
                    onClick={() => choose(action, family.id, { found: row.key })}
                  >
                    {row.button}
                  </Button>
                ) : null
              }
            >
              {row.note ? <small>{row.note}</small> : null}
            </Thing>
          );
        })}
      </ul>
    </>
  );
}

/** Home looked and it isn't here: said once, with what it did see, and then the way on. */
function Missing(props: NextStepProps) {
  const { page, family, d, choose, bring } = props;
  const w = useConnectWords();
  const { tag } = useWebI18n();
  const { start } = page;
  const waits = bring.offers.find((o) => !o.use);
  return (
    <>
      <Note icon={Radar} title={page.title} data="missing">
        {d.scanning ? w.missing.looking : page.text}
      </Note>
      {d.scanFailed || d.discoveryFailed ? (
        <Note icon={CircleAlert} tone="warn" role="alert" data="scan-failed">
          {connectorDirectoryWords(tag).discoveryFailed}
        </Note>
      ) : null}
      {waits ? (
        <Note icon={Info} title={waits.title} data="known-waits">
          {waits.detail}
        </Note>
      ) : null}
      {start.how === 'address' ? <AddressField onAddress={(at) => startAt(props, at)} /> : null}
      {start.how !== 'address' && start.action ? (
        <div className={s.actions}>
          <Button
            primary
            onClick={() => start.action && choose(start.action, family.id)}
            data-home-connector-action={start.action.kind}
          >
            {start.action.label}
          </Button>
        </div>
      ) : null}
      {start.look && d.canScan ? (
        <div>
          <LookAgain {...props} />
        </div>
      ) : null}
    </>
  );
}

/** It never says what it is, so it starts here; or `blocked`, with why. */
function Start(props: NextStepProps) {
  const { page, family, choose } = props;
  const { start, next } = page;
  if (next === 'blocked')
    return (
      <Note icon={LockKeyhole} data="blocked">
        {page.text}
      </Note>
    );
  return (
    <>
      {page.text ? (
        <Note icon={start.how === 'link' ? LockKeyhole : Info} data="start">
          {page.text}
        </Note>
      ) : null}
      {start.how === 'address' ? (
        <AddressField onAddress={(at) => startAt(props, at)} />
      ) : start.action ? (
        <div className={s.actions}>
          <Button
            primary
            onClick={() => start.action && choose(start.action, family.id)}
            data-home-connector-action={start.action.kind}
          >
            {start.action.label}
          </Button>
        </div>
      ) : null}
    </>
  );
}
