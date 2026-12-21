import { Link } from '@tanstack/react-router';
import {
  ApiError,
  ASKS_WORD,
  connectionPermission,
  keptSitesText,
  keptSiteUntil,
  type PermissionRow,
  type PermissionServer,
  permissionsText,
  permissionWords,
  serverPermission,
  settingsAssistantWords,
} from '@whombat/client';
import { useHostsChange, useHostsFleet, useHostsStatus } from '@whombat/client/hosts/react';
import { useCatalogConnections, useKeptSites, useStopKeptSite, useVault } from '@whombat/client/react';
import { catalogEntry, thingHref } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { type HostAsksFirst, hostAsksFirstWords } from '@whombat/core/domain';
import { Globe, HardDrive, KeyRound, Plug, ShieldCheck } from 'lucide-react';
import { useId, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { useToast } from '../../../components/Toast';
import { useWebI18n } from '../../../i18n/provider';
import { useLocaleWords } from '../../../i18n/words';
import { AppLink } from '../../files/AppLink';
import { useBurrowViewer } from '../../runs/useBurrowViewer';
import { AgentsNetworkSection } from '../../settings/AgentsNetworkSection';
import settings from '../../settings/SettingsScreen.module.css';
import { ConfirmDialog, useChangeRunner } from '../../things/parts';
import { agentVaultEntries } from '../../vault/AgentVault';
import type { SettingsTabProps } from './AgentTab';
import { assistStyles as a, Group, LinkRow, Option, Options } from './AssistParts';
import { KeysSection } from './KeysSection';
import styles from './Permissions.module.css';

/**
 * Settings → **Permissions** (settings-groups.md): every permission on one page, by thing, in one vocabulary — Just
 * watch · Ask me first · Go ahead. Each server with its choice (Change opens the choices under it, asking before Go
 * ahead), each connection at the level it was connected with, what it can sign in to from the Vault, the websites it
 * stays signed in to, the local network switch and the keys, row by row; last, Everything it did, with Undo.
 */
export function PermissionsTab({
  burrow,
  profile,
  onDirtyChange,
  showKey,
}: SettingsTabProps & { showKey?: string | undefined }) {
  const name = profile.agent.name;
  const { tag } = useWebI18n();
  const t = permissionsText(name, tag);
  const W = settingsAssistantWords(name, tag);
  return (
    <div className={a.stack}>
      <p className={a.note}>{t.intro}</p>
      <ServersSection burrow={burrow} agent={name} />
      <ConnectionsSection burrow={burrow} agent={name} />
      <SignInSection burrow={burrow} agent={name} />
      <KeptSitesSection burrow={burrow} agent={name} />
      <div className={a.spaced}>
        <AgentsNetworkSection burrow={burrow} />
      </div>
      <div className={a.spaced}>
        <KeysSection burrow={burrow} profile={profile} onDirtyChange={onDirtyChange} showKey={showKey} />
      </div>
      <Group label={W.may.activity} data="did">
        <LinkRow icon={ShieldCheck} title={t.didTitle} line={t.didLine} to="/done" data="did" />
      </Group>
    </div>
  );
}

/** A row's word in plain text (a thing whose level isn't changed here): words, not a chip. */
function WordTag({ row }: { row: PermissionRow }) {
  const PERMISSION_WORDS = useLocaleWords(permissionWords);
  return (
    <span className={styles.word} data-word={row.word}>
      {PERMISSION_WORDS[row.word]}
    </span>
  );
}

/** SERVERS: each with Ask me first · Go ahead; a server Whombat only watches says so. */
function ServersSection({ burrow, agent }: { burrow: string; agent: string }) {
  const { tag: uiLocale } = useWebI18n();
  const t = permissionsText(agent, uiLocale);
  const status = useHostsStatus({ params: { burrow } }, { retry: false });
  const present = status.data?.present === true;
  const fleet = useHostsFleet(present ? { params: { burrow }, query: {} } : null, { retry: 1 });
  // A Whombat without the hosts service has no servers to list.
  if (status.data && !present) return null;
  const servers = fleet.data?.servers ?? [];
  return (
    <Group label={t.servers} data="servers">
      <div data-permissions="servers">
        {!fleet.data ? (
          <p className={settings.empty}>{status.error || fleet.error ? t.serversNone : '…'}</p>
        ) : servers.length === 0 ? (
          <p className={settings.empty}>{t.serversNone}</p>
        ) : (
          servers.map((s) => <ServerRow key={s.id} burrow={burrow} server={s} agent={agent} />)
        )}
      </div>
    </Group>
  );
}

function ServerRow({ burrow, server, agent }: { burrow: string; server: PermissionServer; agent: string }) {
  const PERMISSION_WORDS = useLocaleWords(permissionWords);
  const HOST_ASKS_FIRST_WORDS = useLocaleWords(hostAsksFirstWords);
  const { tag: uiLocale } = useWebI18n();
  const W = HOST_ASKS_FIRST_WORDS;
  const t = permissionsText(agent, uiLocale);
  const words = settingsAssistantWords(agent, uiLocale);
  const row = serverPermission(server, agent, uiLocale);
  const update = useHostsChange(api.hosts.updateServer);
  const { run, busy } = useChangeRunner();
  const [choosing, setChoosing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const save = (asksFirst: HostAsksFirst, inline = false) =>
    run(
      () => update.mutateAsync({ params: { burrow, serverId: server.id }, body: { asksFirst } }),
      W.changed(server.name, asksFirst),
      { inline },
    );
  const value: HostAsksFirst = row.word === 'ask' ? 'risky' : 'never';
  return (
    <div className={a.stack} data-server={server.id}>
      <div className={a.row}>
        <Icon icon={HardDrive} size={20} className={a.icon} />
        <span className={a.rowText}>
          <AppLink href={thingHref('server', server.id)} className={styles.thing}>
            {server.name}
          </AppLink>
          <span className={a.rowLine} id={`${ids}-hint`}>
            {row.word === 'watch' ? row.line : `${PERMISSION_WORDS[row.word]} · ${row.line}`}
          </span>
        </span>
        {row.word === 'watch' ? (
          <WordTag row={row} />
        ) : (
          <button
            type="button"
            className={a.btn}
            aria-expanded={choosing}
            aria-controls={`${ids}-choices`}
            aria-label={words.may.changeLabel(server.name)}
            onClick={() => setChoosing((was) => !was)}
          >
            {words.may.change}
          </button>
        )}
      </div>
      {choosing && row.word !== 'watch' ? (
        <div id={`${ids}-choices`} className={a.rowMore}>
          <Options label={t.serverLabel(server.name)}>
            {(['risky', 'never'] as const).map((v) => (
              <Option
                key={v}
                name={`${ids}-asks`}
                value={v}
                checked={v === value}
                disabled={busy}
                describedBy={`${ids}-hint`}
                label={PERMISSION_WORDS[ASKS_WORD[v]]}
                onPick={() => {
                  if (v === value) return;
                  if (v === 'never') setConfirming(true);
                  else void save(v).then(() => setChoosing(false));
                }}
              />
            ))}
          </Options>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title={W.confirmTitle(server.name)}
        body={W.confirmBody(server.name)}
        confirm={W.confirm}
        busy={busy}
        error={error}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        onConfirm={() =>
          void (async () => {
            const out = await save('never', true);
            if (out.ok) {
              setConfirming(false);
              setChoosing(false);
            } else if (out.error) setError(out.message);
            else setConfirming(false);
          })()
        }
      />
    </div>
  );
}

/** CONNECTIONS: each at the level it was connected with (Look only is Just watch, Manage is Go ahead). */
function ConnectionsSection({ burrow, agent }: { burrow: string; agent: string }) {
  const { tag: uiLocale } = useWebI18n();
  const t = permissionsText(agent, uiLocale);
  const list = useCatalogConnections({ params: { burrow } }, { retry: false });
  if (list.error && !list.data) return null;
  const connections = list.data?.connections ?? [];
  return (
    <div className={a.stack}>
      <Group label={t.connections} data="connections">
        <div data-permissions="connections">
          {!list.data ? (
            <p className={settings.empty}>…</p>
          ) : connections.length === 0 ? (
            <p className={settings.empty}>{t.connectionsNone}</p>
          ) : (
            connections.map((c) => {
              const name = c.label || catalogEntry(c.catalogId)?.name || c.catalogId;
              const row = connectionPermission({ id: c.id, name, access: c.access }, agent, uiLocale);
              return (
                <div key={c.id} className={a.row} data-connection={c.id}>
                  <Icon icon={Plug} size={20} className={a.icon} />
                  <span className={a.rowText}>
                    <AppLink
                      href={thingHref(c.catalogId === 'device' ? 'device' : 'connection', c.id)}
                      className={styles.thing}
                    >
                      {name}
                    </AppLink>
                    <span className={a.rowLine}>{row.line}</span>
                  </span>
                  <WordTag row={row} />
                </div>
              );
            })
          )}
        </div>
      </Group>
      {connections.length > 0 ? <p className={a.note}>{t.connectionsHow}</p> : null}
    </div>
  );
}

/**
 * KEPT SIGNED IN (Whombat kept-sites.md): the websites the assistant asked to stay signed in to between chats, soonest
 * to go first, each with until when and Stop (at once, like removing an always-allowed command: it takes something
 * away). Shown only while there is one.
 */
function KeptSitesSection({ burrow, agent }: { burrow: string; agent: string }) {
  const t = keptSitesText(agent);
  const toast = useToast();
  const viewer = useBurrowViewer(burrow);
  const { data } = useKeptSites({ params: { burrow } });
  const stop = useStopKeptSite(burrow);
  const [problem, setProblem] = useState<string | null>(null);
  const sites = data?.sites ?? [];
  if (sites.length === 0) return null;
  const now = Date.now();
  return (
    <div className={a.stack}>
      <Group label={t.title} data="kept-sites">
        <div data-permissions="kept-sites">
          {sites.map((s) => (
            <div key={s.id} className={a.row} data-kept-site={s.site}>
              <Icon icon={Globe} size={20} className={a.icon} />
              <span className={a.rowText}>
                {s.site}
                <span className={a.rowLine}>{keptSiteUntil(s.expiresAt, now, viewer.timeZone)}</span>
              </span>
              <button
                type="button"
                className={a.btn}
                disabled={stop.isPending}
                aria-label={t.stopLabel(s.site)}
                onClick={async () => {
                  setProblem(null);
                  try {
                    await stop.mutateAsync(s.id);
                    toast.show(t.stopped(s.site));
                  } catch (e) {
                    setProblem(e instanceof ApiError && e.message ? e.message : t.failed);
                  }
                }}
              >
                {t.stop}
              </button>
            </div>
          ))}
        </div>
      </Group>
      {problem ? (
        <p className={a.error} role="alert">
          {problem}
        </p>
      ) : null}
      <p className={a.note}>{t.note}</p>
    </div>
  );
}

/** WHAT {ASSISTANT} CAN SIGN IN TO: how many Vault sign-ins it may use, and the way to them. */
function SignInSection({ burrow, agent }: { burrow: string; agent: string }) {
  const { tag: uiLocale } = useWebI18n();
  const t = permissionsText(agent, uiLocale);
  const { data } = useVault({ params: { burrow } });
  if (!data) return null;
  const mine = agentVaultEntries(data.entries);
  return (
    <Group label={t.signIn} data="sign-in">
      <div className={a.row}>
        <Icon icon={KeyRound} size={20} className={a.icon} />
        <span className={a.rowText}>
          {t.signInLine(mine.length)}
          {mine.length > 0 ? <span className={a.rowLine}>{mine.map((e) => e.name).join(' · ')}</span> : null}
        </span>
        <Link to="/vault" className={a.btn}>
          {t.signInButton}
        </Link>
      </div>
    </Group>
  );
}
