/** Signed setup, action permissions and reviewed removal in one person's sealed Home session. */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import {
  type ActionPermission,
  type ConnectorActionRow,
  ConnectorId,
  ConnectorRow,
  ConnectorSetup,
  ConnectorsInstallInput,
  ConnectorsRemoveOutput,
  ConnectorsSetupStepInput,
  DiscoveredDevice,
  HOME_CONNECTORS_MINOR,
  type HomeRole,
} from '@whombat/home-api/v2';
import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import {
  type ConnectorManage,
  type ConnectorManageAction,
  type ConnectorManageHome,
  type ConnectorManagePanel,
  connectorManageWords,
} from './connectorManage';
import {
  installedConnector,
  type RemovalReview,
  readRemovalImpact,
  removalBlock,
  sameConnector,
  sameInstallation,
} from './connectorManageImpact';
import {
  discoveryStillMatches,
  nextSetup,
  readyToInstall,
  type SetupPrompt,
  setupFields,
  validAnswers,
} from './connectorManageInstall';
import { homeHasConnectorRepair } from './connectorRepair';
import { useHomeConnectionState } from './reactBase';
import { fillWords } from './words';

type Words = ReturnType<typeof connectorManageWords>;
type Page = ConnectorManagePanel;
type Step = Extract<Page, { kind: 'step' }>;
/** What a setup is for: a device Home found, or one at an address the person typed. */
type Origin = { item: DiscoveredDevice } | { item: null; name: string; again: () => void };
const nameOf = (origin: Origin) => (origin.item ? origin.item.name : origin.name);

// Home's catalogue expires its setup after 30 minutes. A button can run out much sooner.
const SETUP_MS = 30 * 60_000;
const WAIT_MS = 1000;
let sequence = 0;
const nextKey = () => String(++sequence);

export function invalidateConnectors(qc: QueryClient) {
  for (const call of [
    'connectors',
    'connectors.directory',
    'connectors.repair',
    'discovery',
    'devices',
    'device',
    'devices.impact',
    'overview',
    'room',
    'rules',
    'rule',
    'scenes',
    'targets',
  ])
    void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

function choices(a: ConnectorActionRow): ActionPermission[] {
  const values: ActionPermission[] = ['off', 'ask'];
  if (a.permission === 'allowed' || (a.permission === 'ask' && a.allowedOffered && a.confirmedUses >= 3))
    values.push('allowed');
  return values;
}

function permissionHint(row: ConnectorRow, a: ConnectorActionRow, role: HomeRole, w: Words) {
  if (a.permission === 'off' && row.origin === 'this_home' && role === 'admin') return w.reviewOwner;
  if (a.permission !== 'ask') return null;
  if (choices(a).includes('allowed')) return w.offered;
  return a.confirmedUses < 3 ? fillWords(w.uses, { uses: String(a.confirmedUses) }) : w.notOffered;
}

function detailOf(error: unknown, fallback: string, w: Words) {
  const e = homeAppError(error);
  if (e?.code === 'not_allowed') return e.need === 'owner' ? w.owner : w.denied;
  if (e?.code === 'removed') return w.denied;
  if (e?.code === 'not_found') {
    if (e.what === 'setup') return w.ended;
    return e.what === 'discovered' ? w.missing : w.changed;
  }
  if (e?.code === 'connector') {
    switch (e.problem) {
      case 'link_off':
        return w.linkOff;
      case 'no_room':
        return w.noRoomLeft;
      case 'ended':
        return w.ended;
      case 'not_learnable':
        return w.missing;
      case 'allowed_not_offered':
        return w.notOffered;
      case 'built_in':
        return w.builtIn;
      default:
        return w.unavailable;
    }
  }
  return fallback;
}

function createForm(
  box: string | undefined,
  connection: HomeConnection | null,
  role: HomeRole | null,
  open: HomeConnectionState,
  qc: QueryClient,
  w: Words,
) {
  const session = connection?.session();
  const start = session?.state();
  const enabled =
    !!session &&
    session.box === box &&
    connection?.box === box &&
    start?.state === 'open' &&
    open.phase === 'open' &&
    start.you.person === open.you.person &&
    start.route === open.route &&
    (role === 'admin' || role === 'owner') &&
    start.you.role === role &&
    open.you.role === role &&
    open.api.major === 2 &&
    start.api.major === 2 &&
    open.api.minor === start.api.minor &&
    open.api.minor >= HOME_CONNECTORS_MINOR;

  let active = false;
  let panel: Page | null = null;
  let prompt: SetupPrompt | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();

  function current(key: string | null) {
    if (
      !active ||
      !enabled ||
      !session ||
      start?.state !== 'open' ||
      (panel?.key ?? null) !== key ||
      connection?.session() !== session ||
      connection.state() !== open
    )
      return false;
    const now = session.state();
    return (
      now.state === 'open' &&
      now.you.person === start.you.person &&
      now.you.role === role &&
      now.way === start.way &&
      now.route === start.route &&
      now.api.major === 2 &&
      now.api.minor === start.api.minor
    );
  }

  function publish(next: Page | null) {
    clearTimeout(timer);
    prompt = null;
    panel = next;
    for (const notify of listeners) notify();
  }

  function failed(detail: string, restart?: Origin, settings = false) {
    const key = nextKey();
    publish({
      key,
      kind: 'error',
      title: restart ? w.stopped : detail,
      detail: restart ? detail : '',
      settings,
      again: restart
        ? () => {
            if (!current(key)) return;
            if (restart.item) return offer(restart.item);
            publish(null);
            restart.again();
          }
        : null,
    });
  }

  /** The busy panel consumes the initiating button synchronously. Guard every page and the final write again.
   * Never cache a mutation, its input, a setup token or a thrown error (which could contain a submitted value). */
  async function run(
    from: string | null,
    title: string,
    work: (home: HomeAppApi) => Promise<() => void>,
    fallback = w.unavailable,
  ) {
    if (!current(from) || !session) return;
    const key = nextKey();
    const seen = revision;
    let sent = false;
    let anotherStep = false;
    publish({ key, kind: 'busy', title });
    const home: HomeAppApi = {
      async call(name, input) {
        if (!current(key) || revision !== seen || sent) throw new Error('stale');
        if (name === 'connectors.setup.step') prompt = null;
        if (
          name === 'connectors.install' ||
          name === 'connectors.setup.step' ||
          name === 'connectors.permission.set' ||
          name === 'connectors.remove'
        )
          sent = true;
        return session.call(name, input);
      },
    };
    try {
      const finish = await work(home);
      if (!current(key)) return;
      if (!sent && revision !== seen) return failed(w.changed);
      finish();
      anotherStep = prompt !== null;
    } catch (error) {
      if (!current(key)) return;
      const e = homeAppError(error);
      const settings = role === 'owner' && e?.code === 'connector' && e.problem === 'link_off';
      failed(
        detailOf(error, sent ? w.lost : revision !== seen ? w.changed : fallback, w),
        undefined,
        settings,
      );
    } finally {
      if (sent && !anotherStep) invalidateConnectors(qc);
    }
  }

  function offer(item: DiscoveredDevice, error: string | null = null) {
    const key = nextKey();
    publish({
      key,
      kind: 'install',
      title: fillWords(w.install, { device: item.name }),
      error,
      name: item.name,
      model: item.model,
      address: item.via === 'usb' ? null : item.address,
      async submit(placement = {}) {
        if (!current(key)) return;
        const input = ConnectorsInstallInput.safeParse({ ...placement, discovery: item.id });
        if (!input.success) return offer(item, w.badInput);
        return run(key, w.checking, async (home) => {
          if (!(await discoveryStillMatches(home, item))) return () => failed(w.changed);
          const expires = Date.now() + SETUP_MS;
          const answer = await home.call('connectors.install', input.data);
          return () => receive({ item }, null, answer, expires);
        });
      },
    });
  }

  function receive(origin: Origin, previous: SetupPrompt | null, raw: ConnectorSetup, expires: number) {
    const answer = ConnectorSetup.parse(raw);
    if (!nextSetup(previous, answer)) return failed(w.lost);
    if (answer.state === 'failed') return failed(w.setupProblem[answer.problem], origin);
    if (answer.state === 'done') {
      publish({
        key: nextKey(),
        kind: 'added',
        title: fillWords(w.added, { device: answer.added[0]?.name ?? nameOf(origin) }),
        devices: answer.added.map(({ id, name }) => ({ id, name })),
      });
      return;
    }
    const until =
      answer.step.kind === 'press_button'
        ? Math.min(expires, Date.now() + answer.step.waitSeconds * 1000)
        : expires;
    showStep(origin, answer, expires, until);
  }

  function showStep(
    origin: Origin,
    setup: SetupPrompt,
    expires: number,
    until: number,
    error: string | null = null,
  ) {
    const key = nextKey();
    const { step, index, of } = setup;
    const timeOut = () => failed(step.kind === 'press_button' ? w.setupProblem.timed_out : w.ended, origin);
    const expired = () => {
      if (Date.now() < until) return false;
      timeOut();
      return true;
    };
    if (expired()) return;

    async function answer(answers: Record<string, string> = {}) {
      if (!current(key) || expired()) return;
      const input = ConnectorsSetupStepInput.safeParse({ setup: setup.setup, answers });
      if (!input.success || !validAnswers(setup, input.data.answers))
        return showStep(origin, setup, expires, until, w.badInput);
      return run(key, w.sending, async (home) => {
        // Home holds the original target for this setup. Do not send credentials to an obsolete endpoint.
        // Keep listening for a newer prompt until we actually send the answer.
        prompt = setup;
        if (origin.item && !(await discoveryStillMatches(home, origin.item))) return () => failed(w.changed);
        if (Date.now() >= until) return timeOut;
        const result = await home.call('connectors.setup.step', input.data);
        return () => receive(origin, setup, result, expires);
      });
    }

    const remaining = () =>
      step.kind === 'press_button' ? w.remaining(Math.ceil((until - Date.now()) / 1000)) : null;
    const page: Step = {
      key,
      kind: 'step',
      title: w.step[step.kind],
      connector: setup.connector.title,
      step: step.kind,
      index,
      of,
      error,
      progress: fillWords(w.progress, { index: String(index), total: String(of) }),
      detail:
        step.kind === 'confirm'
          ? step.text
          : step.kind === 'press_button'
            ? step.where
            : step.kind === 'wait'
              ? step.label
              : null,
      remaining: remaining(),
      fields: setupFields(setup, w),
      primary:
        step.kind === 'wait'
          ? null
          : step.kind === 'press_button'
            ? w.pressed
            : step.kind === 'confirm'
              ? w.confirm
              : index === of
                ? w.add
                : w.next,
      submit: step.kind === 'wait' ? null : answer,
    };
    publish(page);
    prompt = setup;

    function tick() {
      if (!current(key) || expired()) return;
      if (step.kind === 'wait') return void answer();
      panel = { ...page, remaining: remaining() };
      for (const notify of listeners) notify();
      schedule();
    }
    function schedule() {
      const interval = step.kind === 'wait' || step.kind === 'press_button' ? WAIT_MS : SETUP_MS;
      timer = setTimeout(tick, Math.min(interval, until - Date.now()));
    }
    schedule();
  }

  async function load(id: string, from: string | null) {
    if (!current(from)) return;
    if (!ConnectorId.safeParse(id).success || /^c-push-[0-9a-f]{30}$/.test(id)) return failed(w.unavailable);
    return run(from, w.checking, async (home) => {
      const row = await installedConnector(home, id);
      return () => (row ? installed(row) : failed(w.unavailable));
    });
  }

  function installed(row: ConnectorRow, notice: string | null = null) {
    if (!enabled || open.phase !== 'open' || !role) return;
    const key = nextKey();
    const block = removalBlock(open.api.minor, open.route);
    const learning =
      row.origin === 'this_home' &&
      homeHasConnectorRepair(open.api) &&
      (open.route === 'home_network' || open.route === 'own_link');
    const actions = row.actions.map(
      (a): ConnectorManageAction => ({
        action: a.action,
        label: a.label,
        note: w.actionNote[a.permission],
        hint: permissionHint(row, a, role, w),
        confirmedUses: a.confirmedUses,
        choices: choices(a).map((permission) => ({
          permission,
          label: w.permission[permission],
          selected: a.permission === permission,
          async run() {
            if (a.permission === permission) return;
            return run(key, w.saving, async (home) => {
              const fresh = await installedConnector(home, row.id);
              if (!sameInstallation(row, fresh)) return () => failed(w.changed);
              const changed = ConnectorRow.parse(
                await home.call('connectors.permission.set', {
                  connector: row.id,
                  action: a.action,
                  permission,
                }),
              );
              const updated = changed.actions.find((next) => next.action === a.action);
              if (updated?.permission !== permission || !sameConnector(row, changed))
                return () => failed(w.lost);
              return () => installed(changed, w.saved);
            });
          },
        })),
      }),
    );
    publish({
      key,
      kind: 'installed',
      title: row.title,
      version: row.version,
      notice,
      actions,
      learning,
      maintenance: learning ? w.versions : row.origin === 'catalog' ? w.updates : null,
      refresh: () => load(row.id, key),
      removalBlocked: block ? w[block] : null,
      reviewRemoval: block ? null : () => removal(key, row),
    });
  }

  async function removal(from: string, row: ConnectorRow, reviewed?: RemovalReview) {
    if (open.phase !== 'open' || removalBlock(open.api.minor, open.route)) return;
    return run(
      from,
      reviewed ? w.removing : w.checking,
      async (home) => {
        const fresh = await readRemovalImpact(home, row, open.api.minor, open.route);
        // The removal call accepts only an id. Read back the exact installation last, immediately before sending.
        if (!sameInstallation(row, await installedConnector(home, row.id))) return () => failed(w.changed);
        if (!reviewed) {
          const key = nextKey();
          return () =>
            publish({
              key,
              kind: 'remove',
              title: fillWords(w.removeTitle, { connector: row.title }),
              impact: fresh.impact,
              back: () => load(row.id, key),
              confirm: () => removal(key, row, fresh),
            });
        }
        if (reviewed.snapshot !== fresh.snapshot) return () => failed(w.changed);
        const result = ConnectorsRemoveOutput.parse(
          await home.call('connectors.remove', { connector: row.id }),
        );
        return () =>
          publish({
            key: nextKey(),
            kind: 'removed',
            title: fillWords(w.removed, { connector: row.title }),
            notice: result.devices === row.devices ? null : w.removedChanged,
          });
      },
      w.incomplete,
    );
  }

  return {
    enabled,
    snapshot: () => panel,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    attach() {
      if (!enabled) return;
      active = true;
      const off = connection?.onLive((event) => {
        if (!active) return;
        if (
          event.type === 'read_again' ||
          (event.message.kind === 'changed' && event.message.what.includes('you'))
        ) {
          revision++;
          publish(null);
          return;
        }
        const message = event.message;
        if (message.kind === 'connector_setup' && prompt?.setup === message.setup.setup) {
          // A prompt that changed outside this form can no longer be answered safely by its id alone.
          if (JSON.stringify(message.setup) !== JSON.stringify(prompt)) failed(w.changed);
        }
        if (
          message.kind === 'changed' &&
          message.what.some((part) =>
            ['connectors', 'devices', 'rules', 'scenes', 'rooms', 'targets'].includes(part),
          )
        ) {
          revision++;
          if (panel?.kind === 'remove') failed(w.changed);
        }
        if (message.kind === 'changed' && panel?.kind === 'busy' && message.what.includes('discovery'))
          revision++;
      });
      return () => {
        active = false;
        clearTimeout(timer);
        off?.();
      };
    },
    install(item: DiscoveredDevice) {
      if (!current(null)) return;
      const found = DiscoveredDevice.safeParse(item);
      if (!found.success || !readyToInstall(found.data)) return failed(w.missing);
      offer(found.data);
    },
    manage: (connector: string) => load(connector, null),
    resume(setup: ConnectorSetup, name: string, again: () => void) {
      if (current(null)) receive({ item: null, name, again }, null, setup, Date.now() + SETUP_MS);
    },
    close: (key: string) => {
      if (current(key)) publish(null);
    },
  };
}

/** Mount once inside the Home box's query client. Nothing is read or changed on mount. */
export function useConnectorManage(
  here: ConnectorManageHome | null,
  locale?: string | null,
): ConnectorManage | null {
  const box = here?.box;
  const connection = here?.connection ?? null;
  const role = here?.role ?? null;
  const open = useHomeConnectionState(connection);
  const qc = useQueryClient();
  const words = connectorManageWords(locale);
  const form = useMemo(
    () => createForm(box, connection, role, open, qc, words),
    [box, connection, role, open, qc, words],
  );
  useLayoutEffect(() => form.attach(), [form]);
  const panel = useSyncExternalStore(form.subscribe, form.snapshot, form.snapshot);
  return form.enabled
    ? {
        words,
        panel,
        busy: panel?.kind === 'busy',
        install: form.install,
        manage: form.manage,
        resume: form.resume,
        close: () => {
          if (panel) form.close(panel.key);
        },
      }
    : null;
}
