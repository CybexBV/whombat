/**
 * One saved connection on the web (Home API 2.60): how it is and why, its address, protection and when its login was
 * set, what it brings, and Test, Change, Change login, Switch off and Remove, each checked with the box first. Above
 * Connectors, what came back from a backup waits here for the owner's yes.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  brokerAccessList,
  type ConnectionRow,
  type ConnectionsSummary,
  type ConnectionsWords,
  connectionChangeProblemText,
  connectionPreviewView,
  connectionProblemText,
  connectionRowView,
  connectionSavedChoice,
  connectionsAttention,
  connectionsWords,
} from '@whombat/client/home-box-app';
import {
  type SetupChangeHook,
  useBrokerTopics,
  useConnection,
  useConnectionTest,
  useSetupChange,
  useSourcesSetup,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { useState } from 'react';
import { CopyButton } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import hs from '../homeBox/Household.module.css';
import { Button, Card, Notice, useHouseholdOptions } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import {
  type ConnectionChoices,
  type ConnectionNext,
  HomeConnectionGuide,
  PreviewLines,
} from './HomeConnectionGuide';
import { AccessNotice, ChangeOutcome } from './HomeConnectionParts';
import s from './HomeConnections.module.css';

interface Props {
  here: HomeBoxHere;
  connection: string;
  choices: ConnectionChoices;
  next: ConnectionNext;
  close: () => void;
}

export function HomeConnection({ here, connection, choices, next, close }: Props) {
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const setup = useSourcesSetup(here, 'connections');
  const read = useConnection(here, connection, setup.ready);
  const [guide, setGuide] = useState<{ kind: 'change' | 'login' | 'identity'; row: ConnectionRow } | null>(
    null,
  );
  if (guide)
    return (
      <HomeConnectionGuide
        here={here}
        family={guide.row.family}
        start={{ kind: guide.kind, connection: guide.row }}
        choices={choices}
        next={next}
        close={() => setGuide(null)}
      />
    );
  if (!read.data)
    return (
      <Card title={w.page.title}>
        <div className={s.body}>
          <AccessNotice access={setup.access} w={w} />
          {read.isError ? (
            <Notice icon={CircleAlert} role="alert" action={<Button onClick={close}>{w.back}</Button>}>
              {w.page.gone}
            </Notice>
          ) : setup.ready ? (
            <p role="status">{w.access.loading}</p>
          ) : null}
        </div>
      </Card>
    );
  return (
    <Saved
      here={here}
      data={read.data}
      w={w}
      o={o}
      ready={setup.ready}
      access={setup.access}
      next={next}
      close={close}
      open={(kind) => read.data && setGuide({ kind, row: read.data.connection })}
    />
  );
}

function Saved({
  here,
  data,
  w,
  o,
  ready,
  access,
  next,
  close,
  open,
}: {
  here: HomeBoxHere;
  data: NonNullable<ReturnType<typeof useConnection>['data']>;
  w: ConnectionsWords;
  o: HomeViewOptions;
  ready: boolean;
  access: ReturnType<typeof useSourcesSetup>['access'];
  next: ConnectionNext;
  close: () => void;
  open: (kind: 'change' | 'login' | 'identity') => void;
}) {
  const { connection: row, items, settings } = data;
  const view = connectionRowView(row, o);
  const tried = useConnectionTest(here, row.connection);
  const change = useSetupChange(here, 'connections.setup', data.revision);
  const [topics, showTopics] = useState(false);
  const removed = change.saved && change.change?.kind === 'remove' && !change.undone;
  const busy = !ready || !!change.busy;
  const tested = tried.state;
  const trouble = tested.is === 'tested' ? tested.problem : null;
  // Test can say so before the page has read the connection again.
  const changed = row.state === 'changed' || trouble === 'changed';
  const push = row.via?.push;
  const facts = [
    [w.page.address, view.address],
    [w.page.protection, view.protection],
    [w.login.title, view.login],
  ].filter((f): f is [string, string] => !!f[1]);
  return (
    <div className={s.stack} data-home-connection={row.family} data-state={row.state}>
      <Card
        title={row.name}
        extra={<span className={cx(hs.tag, view.attention && s.warn)}>{view.state}</span>}
      >
        <div className={s.body}>
          <AccessNotice access={access} w={w} />
          {changed ? (
            <Notice
              icon={CircleAlert}
              tone="warn"
              role="status"
              data="connection-changed"
              action={
                <Button primary disabled={busy} onClick={() => open('identity')}>
                  {w.page.check}
                </Button>
              }
            >
              {w.identity.changed}
            </Notice>
          ) : null}
          {row.takenOver ? <p className={s.hint}>{w.page.takenOver}</p> : null}
          <dl className={s.facts}>
            {facts.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {tested.is === 'busy' ? <p role="status">{w.page.testing}</p> : null}
          {(tested.is === 'tested' && !changed) || tested.is === 'failed' ? (
            <Notice
              icon={tested.is === 'failed' || trouble ? CircleAlert : CircleCheck}
              tone={tested.is === 'failed' || trouble ? 'warn' : 'plain'}
              role="status"
              data="connection-test"
            >
              {tested.is === 'failed'
                ? w.access.failed
                : trouble
                  ? connectionProblemText(trouble, row.family, w)
                  : w.page.tested}
            </Notice>
          ) : null}
          {removed ? null : (
            <div className={s.actions}>
              {push ? (
                <Button primary disabled={!ready} onClick={() => next.devices(push)}>
                  {w.next.devices}
                </Button>
              ) : null}
              {row.state === 'held' ? (
                <Button
                  primary
                  disabled={busy}
                  onClick={() => change.ask({ kind: 'resume', connections: [row.connection] })}
                >
                  {w.held.use}
                </Button>
              ) : null}
              <Button disabled={busy || tested.is === 'busy' || row.state === 'off'} onClick={tried.test}>
                {w.page.test}
              </Button>
              <Button disabled={busy} onClick={() => open('change')}>
                {w.page.settings}
              </Button>
              {row.address && view.loginKind !== 'none' ? (
                <Button disabled={busy} onClick={() => open('login')}>
                  {w.login.change}
                </Button>
              ) : null}
              {row.state === 'held' || row.state === 'setup' ? null : (
                <Button
                  disabled={busy}
                  onClick={() =>
                    change.ask({
                      kind: 'settings',
                      connection: row.connection,
                      settings: { ...settings, on: !settings.on, items: items.map(connectionSavedChoice) },
                    })
                  }
                >
                  {settings.on ? w.page.off : w.page.on}
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => change.ask({ kind: 'remove', connection: row.connection })}
              >
                {w.page.remove}
              </Button>
            </div>
          )}
          <Asked
            change={change}
            w={w}
            o={o}
            lead={change.change?.kind === 'remove' ? w.page.removeLead : null}
          />
          {removed ? <Button onClick={close}>{w.next.done}</Button> : null}
        </div>
      </Card>
      {items.length ? (
        <Card title={items[0]?.kind === 'camera' ? w.page.cameras : w.page.players}>
          <ul className={s.items}>
            {items.map((i) => (
              <li key={i.item} className={s.item}>
                <b>{i.name}</b>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {row.family === 'mqtt' && ready ? (
        <Card
          title={w.page.topics}
          extra={<Button onClick={() => showTopics(!topics)}>{topics ? w.login.hide : w.login.show}</Button>}
        >
          {topics ? <Topics here={here} row={row} w={w} /> : null}
        </Card>
      ) : null}
    </div>
  );
}

/** A change the box has checked: what it does, then Save or Cancel. */
function Asked({
  change,
  w,
  o,
  lead,
}: {
  change: SetupChangeHook<'connections.setup'>;
  w: ConnectionsWords;
  o: HomeViewOptions;
  lead: string | null;
}) {
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  return (
    <>
      {change.busy === 'preview' ? <p role="status">{w.check.busy}</p> : null}
      {change.preview ? (
        <div className={s.body} data-home-connection-preview={change.preview.kind}>
          {lead ? <p>{lead}</p> : null}
          <PreviewLines view={connectionPreviewView(change.preview, w)} w={w} />
          <div className={s.actions}>
            <Button disabled={!!change.busy} onClick={change.clear}>
              {w.cancel}
            </Button>
            <Button primary disabled={!!change.busy} onClick={change.confirm}>
              {change.preview.kind === 'remove'
                ? w.page.remove
                : change.preview.kind === 'resume'
                  ? w.held.use
                  : w.save}
            </Button>
          </div>
        </div>
      ) : null}
      <ChangeOutcome
        change={change}
        problem={problem}
        saved={change.change?.kind === 'remove' ? w.removed : w.changed}
        o={o}
      />
    </>
  );
}

function Topics({ here, row, w }: { here: HomeBoxHere; row: ConnectionRow; w: ConnectionsWords }) {
  const read = useBrokerTopics(here, row.connection, true);
  if (read.isError) return <p role="alert">{w.access.failed}</p>;
  if (!read.data) return <p role="status">{w.access.loading}</p>;
  if (!read.data.length) return <p className={s.hint}>{w.page.noTopics}</p>;
  const text = brokerAccessList(read.data);
  return (
    <div className={s.body}>
      <ul className={s.uses}>
        {read.data.map((t) => (
          <li key={`${t.access}-${t.topic}`}>
            <span className={s.mono}>{t.topic}</span>{' '}
            <span className={s.hint}>· {t.access === 'read' ? w.page.read : w.page.write}</span>
          </li>
        ))}
      </ul>
      <div>
        <CopyButton text={text} copied={w.page.copied} className={hs.button}>
          {w.page.copyAcl}
        </CopyButton>
      </div>
    </div>
  );
}

/** The top of Connectors after a restore, or when an older file on the box didn't read. Nothing otherwise. */
export function HomeConnectionsAttention({
  here,
  summary,
}: {
  here: HomeBoxHere;
  summary: ConnectionsSummary | null;
}) {
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const change = useSetupChange(here, 'connections.setup', summary?.revision);
  const attention = connectionsAttention(summary);
  if (!attention && !change.saved) return null;
  const { held, refused } = attention ?? { held: [], refused: false };
  return (
    <>
      {refused ? (
        <Notice icon={Info} tone="warn" data="connections-older">
          {w.older.refused}
        </Notice>
      ) : null}
      {held.length || change.saved ? (
        <section data-home-connections-held="">
          <Card title={w.held.title}>
            <div className={s.body}>
              <p>{w.held.lead}</p>
              <ul className={s.items}>
                {held.map((row) => (
                  <li key={row.connection} className={s.item}>
                    <div className={s.itemHead}>
                      <span className={s.tick} style={{ cursor: 'default' }}>
                        <span>
                          <b>{row.name}</b>
                          <small>{w.family[row.family]}</small>
                        </span>
                      </span>
                      <Button
                        label={`${w.page.remove} · ${row.name}`}
                        disabled={!!change.busy}
                        onClick={() => change.ask({ kind: 'remove', connection: row.connection })}
                      >
                        {w.page.remove}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
              {held.length && !change.preview ? (
                <div className={s.actions}>
                  <Button
                    primary
                    disabled={!!change.busy}
                    onClick={() => change.ask({ kind: 'resume', connections: held.map((r) => r.connection) })}
                  >
                    {w.held.use}
                  </Button>
                </div>
              ) : null}
              <Asked
                change={change}
                w={w}
                o={o}
                lead={
                  change.change?.kind === 'remove' ? w.page.removeLead : held.map((r) => r.name).join(' · ')
                }
              />
            </div>
          </Card>
        </section>
      ) : null}
    </>
  );
}
