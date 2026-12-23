/**
 * One saved connection (Home API 2.60), in its connector's card: how it is and why, its address, protection and when its
 * login was set, what it brings, and Test, Change, Change login, Switch off and Remove, each checked with the box first.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  brokerAccessList,
  type ConnectionRow,
  type ConnectionsWords,
  connectionProblemText,
  connectionRowView,
  connectionSavedChoice,
  connectionsWords,
} from '@whombat/client/home-box-app';
import {
  useBrokerTopics,
  useConnection,
  useConnectionTest,
  useSetupChange,
  useSourcesSetup,
} from '@whombat/client/home-box-app/react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CopyButton } from '../../../components/CopyButton';
import { cx } from '../../../components/cx';
import { useHouseholdOptions } from '../../homeBox/householdParts';
import type { HomeBoxHere } from '../context';
import { AccessNotice } from '../HomeConnectionParts';
import c from '../HomeConnections.module.css';
import s from './Connect.module.css';
import { type ConnectionChoices, ConnectionSetup } from './ConnectionSetup';
import { Busy, Button, Note, Part, StepCard } from './frame';
import { AskedChange } from './Held';
import type { ConnectPlace } from './place';

interface Props {
  here: HomeBoxHere;
  place: ConnectPlace;
  connection: string;
  choices: ConnectionChoices;
  /** Choosing the devices a broker or an ESPHome device brings. */
  devices: () => void;
  addBroker: () => void;
  /** One of its changes, which goes back to this page. */
  change: 'change' | 'login' | 'identity' | null;
}

export function SavedConnection(props: Props) {
  const { here, place, connection, change } = props;
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const setup = useSourcesSetup(here, 'connections');
  const read = useConnection(here, connection, setup.ready);
  // The row as it was when the person began: what the box says meanwhile must not start the change again.
  const [begun, begin] = useState<ConnectionRow | null>(null);
  const row = begun ?? read.data?.connection ?? null;
  useEffect(() => begin(change ? row : null), [change, row]);
  const close = () => place.up();
  if (change && row)
    return (
      <ConnectionSetup
        key={change}
        here={here}
        place={place}
        family={row.family}
        start={{ kind: change, connection: row }}
        choices={props.choices}
        addBroker={props.addBroker}
        close={close}
      />
    );
  if (!read.data)
    return (
      <StepCard id="saved" title={w.page.title} step="page" steps={false}>
        <AccessNotice access={setup.access} w={w} />
        {read.isError ? (
          <Note icon={CircleAlert} role="alert">
            {w.page.gone}
          </Note>
        ) : setup.ready ? (
          <Busy>{w.access.loading}</Busy>
        ) : null}
        {read.isError ? (
          <div className={s.actions}>
            <Button onClick={close}>{w.back}</Button>
          </div>
        ) : null}
      </StepCard>
    );
  return (
    <Saved
      here={here}
      data={read.data}
      w={w}
      o={o}
      ready={setup.ready}
      access={setup.access}
      devices={props.devices}
      close={close}
      open={(kind) => place.go({ connector: place.at.connector as string, way: kind }, { saved: connection })}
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
  devices,
  close,
  open,
}: {
  here: HomeBoxHere;
  data: NonNullable<ReturnType<typeof useConnection>['data']>;
  w: ConnectionsWords;
  o: HomeViewOptions;
  ready: boolean;
  access: ReturnType<typeof useSourcesSetup>['access'];
  devices: () => void;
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
    <StepCard
      id="saved"
      title={row.name}
      step={view.attention ? 'repair' : 'done'}
      problem={trouble}
      address={row.address}
      steps={false}
      data={{ 'data-home-connection': row.family, 'data-state': row.state }}
    >
      <Note
        icon={view.attention ? CircleAlert : CircleCheck}
        tone={view.attention ? 'warn' : 'ok'}
        data="state"
      >
        {view.state}
      </Note>
      <AccessNotice access={access} w={w} />
      {changed ? (
        <div className={cx(s.part, s.box)} data-household-notice="connection-changed" role="status">
          <p>{w.identity.changed}</p>
          <div className={s.actions}>
            <Button primary disabled={busy} onClick={() => open('identity')}>
              {w.page.check}
            </Button>
          </div>
        </div>
      ) : null}
      {row.takenOver ? <p className={cx(s.small, s.mut)}>{w.page.takenOver}</p> : null}
      <dl className={s.facts}>
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {items.length ? (
        <Part title={items[0]?.kind === 'camera' ? w.page.cameras : w.page.players}>
          <ul className={s.names}>
            {items.map((i) => (
              <li key={i.item}>{i.name}</li>
            ))}
          </ul>
        </Part>
      ) : null}
      {tested.is === 'busy' ? <Busy>{w.page.testing}</Busy> : null}
      {(tested.is === 'tested' && !changed) || tested.is === 'failed' ? (
        <Note
          icon={tested.is === 'failed' || trouble ? CircleAlert : CircleCheck}
          tone={tested.is === 'failed' || trouble ? 'warn' : 'ok'}
          role="status"
          data="connection-test"
        >
          {tested.is === 'failed'
            ? w.access.failed
            : trouble
              ? connectionProblemText(trouble, row.family, w)
              : w.page.tested}
        </Note>
      ) : null}
      {removed || change.preview ? null : (
        <div className={s.actions}>
          {push ? (
            <Button primary disabled={!ready} onClick={devices}>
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
          {row.address && view.loginKind !== 'none' ? (
            <Button primary={row.state === 'auth'} disabled={busy} onClick={() => open('login')}>
              {w.login.change}
            </Button>
          ) : null}
          <Button disabled={busy || tested.is === 'busy' || row.state === 'off'} onClick={tried.test}>
            {w.page.test}
          </Button>
          <Button disabled={busy} onClick={() => open('change')}>
            {w.page.settings}
          </Button>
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
          <Button disabled={busy} onClick={() => change.ask({ kind: 'remove', connection: row.connection })}>
            {w.page.remove}
          </Button>
        </div>
      )}
      <AskedChange
        change={change}
        w={w}
        o={o}
        lead={change.change?.kind === 'remove' ? w.page.removeLead : null}
      />
      {removed ? (
        <div className={s.actions}>
          <Button primary onClick={close}>
            {w.next.done}
          </Button>
        </div>
      ) : null}
      {row.family === 'mqtt' && ready ? (
        <Part>
          <button
            type="button"
            className={s.link}
            aria-expanded={topics}
            onClick={() => showTopics(!topics)}
            data-connect-topics=""
          >
            {w.page.topics}
          </button>
          {topics ? <Topics here={here} row={row} w={w} /> : null}
        </Part>
      ) : null}
    </StepCard>
  );
}

function Topics({ here, row, w }: { here: HomeBoxHere; row: ConnectionRow; w: ConnectionsWords }) {
  const read = useBrokerTopics(here, row.connection, true);
  if (read.isError) return <p role="alert">{w.access.failed}</p>;
  if (!read.data) return <p role="status">{w.access.loading}</p>;
  if (!read.data.length) return <p className={s.mut}>{w.page.noTopics}</p>;
  const text = brokerAccessList(read.data);
  return (
    <div className={s.part}>
      <ul className={c.uses}>
        {read.data.map((t) => (
          <li key={`${t.access}-${t.topic}`}>
            <span className={c.mono}>{t.topic}</span>{' '}
            <span className={s.mut}>· {t.access === 'read' ? w.page.read : w.page.write}</span>
          </li>
        ))}
      </ul>
      <div>
        <CopyButton text={text} copied={w.page.copied} className={s.button}>
          {w.page.copyAcl}
        </CopyButton>
      </div>
    </div>
  );
}
