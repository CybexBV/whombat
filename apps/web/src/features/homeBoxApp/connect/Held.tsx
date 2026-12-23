/**
 * What came back from a backup and waits for the owner's yes, above the list of connectors; and a change the box has
 * checked, which says what it does before anyone saves it.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectionFamily,
  type ConnectionsWords,
  connectionChangeProblemText,
  connectionFamilyOf,
  connectionPreviewView,
  connectionsAttention,
  connectionsWords,
  connectorLogo,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  type SetupChangeHook,
  useSetupChange,
} from '@whombat/client/home-box-app/react';
import { Info } from 'lucide-react';
import { useHouseholdOptions } from '../../homeBox/householdParts';
import type { HomeBoxHere } from '../context';
import { ChangeOutcome } from '../HomeConnectionParts';
import s from './Connect.module.css';
import { PreviewLines } from './ConnectionSetup';
import { Busy, Button, Note } from './frame';
import { LogoTile } from './LogoTile';

/** A change the box has checked: what it does, then Save or Cancel. */
export function AskedChange({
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
      {change.busy === 'preview' ? <Busy>{w.check.busy}</Busy> : null}
      {change.preview ? (
        <div className={s.part} data-home-connection-preview={change.preview.kind}>
          {lead ? <p>{lead}</p> : null}
          <PreviewLines view={connectionPreviewView(change.preview, w)} w={w} />
          <div className={s.actions}>
            <Button primary disabled={!!change.busy} onClick={change.confirm}>
              {change.preview.kind === 'remove'
                ? w.page.remove
                : change.preview.kind === 'resume'
                  ? w.held.use
                  : w.save}
            </Button>
            <Button disabled={!!change.busy} onClick={change.clear}>
              {w.cancel}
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

/** The top of Connectors after a restore, or when an older file on the box didn't read. Nothing otherwise. */
export function HeldConnections({ here, d }: { here: HomeBoxHere; d: ConnectorDirectory }) {
  const summary = d.connections ?? null;
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const change = useSetupChange(here, 'connections.setup', summary?.revision);
  const attention = connectionsAttention(summary);
  if (!attention && !change.saved) return null;
  const { held, refused } = attention ?? { held: [], refused: false };
  return (
    <>
      {refused ? (
        <section className={s.card}>
          <Note icon={Info} tone="warn" data="connections-older">
            {w.older.refused}
          </Note>
        </section>
      ) : null}
      {held.length || change.saved ? (
        <section className={s.card} data-home-connections-held="">
          <h2 className={s.h2}>{w.held.title}</h2>
          <p className={s.soft}>{w.held.lead}</p>
          {held.length ? (
            <ul className={s.lines}>
              {held.map((row) => (
                <li key={row.connection} className={s.row}>
                  <Logo d={d} family={row.family} />
                  <div className={s.words}>
                    <h3 className={s.h3}>{row.name}</h3>
                    <small>{w.family[row.family]}</small>
                  </div>
                  <Button
                    label={`${w.page.remove} · ${row.name}`}
                    disabled={!!change.busy}
                    onClick={() => change.ask({ kind: 'remove', connection: row.connection })}
                  >
                    {w.page.remove}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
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
          <AskedChange
            change={change}
            w={w}
            o={o}
            lead={change.change?.kind === 'remove' ? w.page.removeLead : held.map((r) => r.name).join(' · ')}
          />
        </section>
      ) : null}
    </>
  );
}

function Logo({ d, family }: { d: ConnectorDirectory; family: ConnectionFamily }) {
  const known = d.families.find((f) => connectionFamilyOf(f.id) === family);
  return known ? <LogoTile logo={connectorLogo(known)} size={40} /> : null;
}
