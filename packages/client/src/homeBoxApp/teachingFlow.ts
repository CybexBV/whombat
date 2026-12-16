import {
  BUILD_STEPS,
  type Build,
  type BuilderSignin,
  type BuilderSigninMethod,
  BuilderSigninSubmitInput,
  type BuilderStatus,
  type ConnectorRow,
  type ConnectorSetup,
  type ConnectorsList,
  type ConnectorsRepairOutput,
  type DiscoveredDevice,
  type RetainedVersion,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { HOME_TEACHING_WORDS } from '../i18n/messages/homeTeaching';
import type { HomeAppApi } from './api';
import { actionChanges, findConnectorDevice, referenceName } from './connectorRepair';
import { homeBrandLabel } from './discovery';
import type { HomeTeaching, TeachingAction, TeachingPanel, TeachingRow } from './teaching';
import { fillWords } from './words';

type Target = Pick<DiscoveredDevice, 'id' | 'name'> & Partial<Pick<DiscoveredDevice, 'address' | 'brand'>>;
/** The found device a repair reads again; absent until Home was asked, null when Home can't see it. */
type Found = { discovery: string } & Partial<Pick<DiscoveredDevice, 'address' | 'brand'>>;
type Screen =
  | 'settings'
  | 'ask'
  | 'signin'
  | 'build'
  | 'setup'
  | 'connector'
  | 'repair'
  | 'permissions'
  | 'restore'
  | 'repaired'
  | null;
type Signed = Extract<ConnectorsRepairOutput, { status: 'applied' | 'restored' }>;

/** The screens about one connector built on this Home box (Home API 2.21). */
const CONNECTOR_SCREENS: ReadonlySet<Screen> = new Set([
  'connector',
  'repair',
  'permissions',
  'restore',
  'repaired',
]);

/** What the flow reads besides the builder's status: the connectors built here and one connector's versions. */
export interface TeachingReads {
  connectors?: ConnectorsList;
  versions?: ConnectorsRepairOutput;
  /** Reading the versions failed. */
  failed?: boolean;
}

function claudePage(url: string | null) {
  if (!url) return;
  try {
    const page = new URL(url);
    if (
      page.protocol === 'https:' &&
      !page.username &&
      !page.password &&
      !page.port &&
      ['claude.ai', 'www.claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(page.hostname)
    )
      return page.href;
  } catch {
    /* Don't offer an invalid link. */
  }
}

/** Short-lived interaction state for one authenticated person on one Home box.
 * Codes, keys and device answers go straight from the form to the sealed session, never through a mutation cache.
 */
export class TeachingFlow {
  private screen: Screen = null;
  private target: Target | null = null;
  private signin: BuilderSignin | null = null;
  private setup: ConnectorSetup | null = null;
  private build: Build | null = null;
  private busy = false;
  private error?: string;
  private attached = false;
  /** The connector whose versions are open, and what the owner saw of it before applying or restoring. */
  private connector: string | null = null;
  private found: Found | null | undefined;
  private seen: string | null = null;
  private restoreTo: string | null = null;
  private outcome: Signed | null = null;
  private readonly w;

  constructor(
    private readonly api: HomeAppApi,
    private readonly role: 'owner' | 'admin',
    private readonly locale: string | null | undefined,
    private readonly redraw: () => void,
    private readonly invalidate: (call: string) => Promise<void>,
    /** The Home box repairs and rolls back connectors built on it (2.21). */
    private readonly repairs = false,
  ) {
    this.w = clientTree(locale, HOME_TEACHING_WORDS);
  }

  attach() {
    this.attached = true;
    return () => {
      this.attached = false;
    };
  }

  private show(screen: Screen) {
    this.screen = screen;
    this.error = undefined;
    this.redraw();
  }

  private close = () => {
    this.target = null;
    this.setup = null;
    this.signin = null;
    this.build = null;
    this.connector = null;
    this.found = undefined;
    this.seen = null;
    this.restoreTo = null;
    this.outcome = null;
    this.show(null);
  };

  /** One step back on a connector's screens: to its versions, and from there to Learning devices. */
  private back = () => {
    const screen = this.screen;
    this.seen = null;
    this.restoreTo = null;
    this.outcome = null;
    if (screen === 'permissions') this.show('build');
    else if (screen === 'connector') {
      this.connector = null;
      this.show('settings');
    } else if (this.connector && (CONNECTOR_SCREENS.has(screen) || screen === 'build'))
      this.show('connector');
    else this.close();
  };

  private get onConnector() {
    return (
      this.repairs &&
      !!this.connector &&
      (CONNECTOR_SCREENS.has(this.screen) || (this.screen === 'build' && !!this.build?.repairs))
    );
  }

  /** What the open screen needs read from the Home box: the connectors built here, or one connector's versions. */
  get wants(): { connectors: boolean; versions: string | null } {
    return {
      connectors: this.repairs && this.screen === 'settings',
      versions: this.onConnector ? this.connector : null,
    };
  }

  private openBuild(build: Build) {
    this.build = build;
    if (build.repairs) this.connector = build.repairs;
    this.show('build');
  }

  private openConnector(id: string) {
    this.connector = id;
    this.found = undefined;
    this.outcome = null;
    this.show('connector');
  }

  private explain(error: unknown) {
    const w = this.w;
    if (error instanceof HomeBoxV2Error) {
      const e = error.error;
      if (e.code === 'not_allowed') return w.denied;
      if (e.code === 'invalid_input') return w.badInput;
      if (e.code === 'not_found') return w.ended;
      if (e.code === 'connector') {
        switch (e.problem) {
          case 'learning_off':
          case 'signed_out':
          case 'build_running':
          case 'low_memory':
            return w.cannot[e.problem];
          case 'no_room':
            return w.problem.no_room;
          default:
            return w.ended;
        }
      }
    }
    return w.unavailable;
  }

  private async run(task: () => Promise<void>) {
    if (this.busy || !this.attached) return;
    this.busy = true;
    this.error = undefined;
    this.redraw();
    try {
      await task();
    } catch (error) {
      this.error = this.explain(error);
    } finally {
      if (this.attached) {
        await this.invalidate('builder.status');
        this.busy = false;
        this.redraw();
      }
    }
  }

  get checking() {
    return !this.error && this.screen === 'signin' && this.signin?.state === 'checking'
      ? this.signin.signin
      : null;
  }

  private signed(result: BuilderSignin) {
    this.signin = result;
    if (result.state === 'signed_in' || result.state === 'cancelled') {
      this.signin = null;
      this.screen = this.target ? 'ask' : 'settings';
    }
  }

  checkSignin(id: string) {
    if (this.role !== 'owner') return;
    return this.run(async () => {
      this.screen = 'signin';
      this.signed(await this.api.call('builder.signin.status', { signin: id }));
    });
  }

  private settings(status: BuilderStatus): NonNullable<TeachingPanel['settings']> {
    const { w } = this;
    const { ai, learning } = status;
    const settings: NonNullable<TeachingPanel['settings']> = {
      title: w.settings,
      learning: w.learning,
      on: learning,
      hint: w.controls,
      ai: w.ai,
      account:
        ai.state === 'signed_in'
          ? [
              fillWords(w.signedIn, { method: w.method[ai.method] }),
              this.role === 'owner' ? ai.account : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : ai.state === 'expired'
            ? w.expired
            : ai.state === 'signing_in'
              ? w.signingIn
              : w.signedOut,
    };
    if (this.role !== 'owner') return settings;
    settings.toggle = () =>
      this.run(async () => {
        await this.api.call('builder.learning.set', { on: !learning });
      });
    if (ai.state === 'signed_in')
      settings.action = {
        label: w.signOut,
        run: () =>
          this.run(async () => {
            await this.api.call('builder.signout', {});
          }),
      };
    else if (ai.state === 'signing_in')
      settings.action = { label: w.resume, run: () => this.checkSignin(ai.signin) };
    else
      settings.action = {
        label: w.signIn,
        disabled: !learning,
        run: () => {
          if (!learning) return;
          this.signin = null;
          this.show('signin');
        },
      };
    return settings;
  }

  private login(): TeachingPanel {
    const { w, signin } = this;
    const choose = (method: BuilderSigninMethod) =>
      this.run(async () => {
        this.signed(await this.api.call('builder.signin.start', { method }));
      });
    const panel: TeachingPanel = { key: 'signin', kind: 'signin', title: w.signIn };
    if (!signin || signin.state === 'failed') {
      panel.detail = w.choose;
      if (signin?.problem) panel.error = w.signinProblem[signin.problem];
      panel.primary = { label: w.method.subscription, run: () => choose('subscription') };
      panel.secondary = [{ label: w.method.api_key, run: () => choose('api_key') }];
      return panel;
    }
    const id = signin.signin;
    const key = signin.method === 'api_key';
    panel.key = id;
    panel.secondary = [
      {
        label: w.cancel,
        run: () =>
          this.run(async () => {
            this.signed(await this.api.call('builder.signin.cancel', { signin: id }));
          }),
      },
    ];
    if (signin.state === 'checking')
      return {
        ...panel,
        detail: w.checking,
        ...(this.error ? { primary: { label: w.retry, run: () => this.checkSignin(id) } } : {}),
      };
    const url = claudePage(signin.url);
    if (!key && !url) return { ...panel, error: w.signinProblem.unreachable };
    if (!key && url) panel.link = { label: w.open, url };
    panel.detail = key ? w.key : w.how;
    panel.notice = fillWords(w.until, {
      time: new Date(signin.until).toLocaleTimeString(this.locale ?? 'en-GB', {
        hour: '2-digit',
        minute: '2-digit',
      }),
    });
    panel.fields = [{ key: 'credential', label: key ? w.method.api_key : w.code, secret: true }];
    panel.primary = {
      label: w.submit,
      run: ({ credential }) =>
        this.run(async () => {
          const answer = BuilderSigninSubmitInput.safeParse({
            signin: id,
            ...(key ? { apiKey: credential } : { code: credential }),
          });
          if (!answer.success) {
            this.error = key ? w.signinProblem.wrong_key : w.signinProblem.wrong_code;
            return;
          }
          this.signed(await this.api.call('builder.signin.submit', answer.data));
        }),
    };
    return panel;
  }

  private question(target: Target, status: BuilderStatus): TeachingPanel {
    const { w } = this;
    const missing = !status.learning || status.ai.state !== 'signed_in';
    const blocked = missing || status.cannot !== null;
    const panel: TeachingPanel = {
      key: target.id,
      kind: 'ask',
      title: fillWords(w.question, { device: target.name }),
      subtitle: [homeBrandLabel(target.brand), target.address].filter(Boolean).join(' · '),
      detail: w.detail,
      notice: w.consent,
      primary: {
        label: w.teach,
        disabled: blocked,
        run: ({ reference }) => {
          if (blocked) return;
          const name = this.reference(reference);
          if (name === undefined) return;
          return this.run(async () => {
            this.build = await this.api.call('connectors.build.start', {
              discovery: target.id,
              understood: true,
              ...(name ? { reference: name } : {}),
            });
            this.screen = 'build';
          });
        },
      },
      secondary: [{ label: w.cancel, run: this.close }],
    };
    if (this.ownsRepairs) panel.fields = [this.referenceField()];
    if (missing) {
      panel.settings = this.settings(status);
      if (this.role === 'admin') panel.error = w.first;
    } else if (status.cannot) panel.error = w.cannot[status.cannot];
    return panel;
  }

  /** Naming the Home Assistant integration a build reads, and repairing, are the owner's alone, from 2.21. */
  private get ownsRepairs() {
    return this.repairs && this.role === 'owner';
  }

  private referenceField(): NonNullable<TeachingPanel['fields']>[number] {
    const { reference } = this.w;
    return {
      key: 'reference',
      label: reference.label,
      secret: false,
      optional: true,
      hint: reference.hint,
      maxLength: 63,
    };
  }

  /** The owner's typed integration name, null for none; undefined (and said why) when it isn't only a name. */
  private reference(typed: string | undefined) {
    if (!this.ownsRepairs) return null;
    const name = referenceName(typed);
    if (name === undefined) {
      this.error = this.w.reference.bad;
      this.redraw();
    }
    return name;
  }

  private progress(index: number, total: number) {
    return fillWords(this.w.progress, { index: String(index), total: String(total) });
  }

  private buildTitle(b: Build) {
    const { w } = this;
    if (b.state === 'cancelled') return w.cancelled;
    if (b.repairs) return fillWords(w.repair.title[b.state], { device: b.name });
    return fillWords(w[b.state], { device: b.name });
  }

  private result(b: Build, status: BuilderStatus, reads: TeachingReads): TeachingPanel {
    const { w } = this;
    const title = this.buildTitle(b);
    const key = b.build;
    if (b.state === 'cancelled' || b.state === 'failed') {
      const panel: TeachingPanel = {
        key,
        kind: 'failed',
        title,
        detail: b.problem ? w.problem[b.problem] : w.nothing,
      };
      const repairs = b.repairs;
      if (!b.problem || ['cannot_read', 'took_too_long', 'ai_unavailable'].includes(b.problem))
        if (!repairs)
          panel.primary = {
            label: w.retry,
            run: () => {
              this.target = { id: b.discovery, name: b.name };
              this.show('ask');
            },
          };
        else if (this.ownsRepairs)
          panel.primary = {
            label: w.retry,
            run: () => {
              this.connector = repairs;
              this.found = { discovery: b.discovery };
              this.show('repair');
            },
          };
      return panel;
    }
    const index = BUILD_STEPS.indexOf(b.step);
    const steps = {
      label: this.progress(index + 1, BUILD_STEPS.length),
      current: index,
      items: BUILD_STEPS.map((step) => w.steps[step]),
    };
    if (b.state === 'running') {
      const stop = status.build?.build === b.build && status.canCancel === true;
      return {
        key,
        kind: 'running',
        title,
        steps,
        detail: w.timing,
        notice: [b.repairs ? w.repair.beside : '', w.facts, stop ? '' : w.other].filter(Boolean).join(' '),
        secondary: stop
          ? [
              {
                label: w.cancelBuild,
                run: () =>
                  this.run(async () => {
                    this.build = await this.api.call('connectors.build.cancel', { build: key });
                  }),
              },
            ]
          : [],
      };
    }
    const result = b.result;
    if (!result) return { key, kind: 'failed', title: w.unavailable };
    // A fix for an installed connector is never started like a new device: it is reviewed, then applied by the owner.
    if (b.repairs) return this.review(b, result, steps, reads);
    const groups: NonNullable<TeachingPanel['groups']> = [
      {
        title: w.values,
        rows: result.values.map((v) => ({ label: v.name, value: formatHomeReading(v.reading, this.locale) })),
      },
    ];
    if (result.leftOut.length)
      groups.push({ title: w.leftOut, rows: result.leftOut.map((label) => ({ label, value: '' })) });
    if (result.actions.length)
      groups.push({
        title: w.actions,
        rows: result.actions.map((a) => ({ label: a.label, value: w.askMe })),
      });
    return {
      key: `ready-${key}`,
      kind: 'ready',
      title,
      steps,
      groups,
      notice: w.safe,
      detail: [
        w.read(result.values.length, { minutes: result.minutes }),
        result.matchesCurrent === null ? '' : result.matchesCurrent ? w.match : w.different,
      ]
        .join(' ')
        .trim(),
      fields: [{ key: 'name', label: w.name, secret: false, initial: b.name }],
      room: { label: w.room, none: w.noRoom },
      primary: {
        label: w.enable,
        run: ({ name, room }) =>
          this.run(async () => {
            const setup = await this.api.call('connectors.enable', {
              build: key,
              ...(name?.trim() ? { name: name.trim() } : {}),
              room: room || null,
            });
            await this.receiveSetup(setup);
          }),
      },
      secondary: [{ label: w.notNow, run: this.close }],
    };
  }

  /* Repairing a connector built here and putting a version back (Home API 2.21) ------------------------------------ */

  private date(at: string, time = false) {
    return new Date(at).toLocaleString(this.locale ?? 'en-GB', {
      day: 'numeric',
      month: 'short',
      ...(time ? { hour: '2-digit', minute: '2-digit' } : {}),
    });
  }

  /** The connector the open screen is about, as the Home box last said; null before it answered. */
  private versionsOf(reads: TeachingReads) {
    const v = reads.versions;
    return v?.status === 'versions' && v.connector.id === this.connector ? v : null;
  }

  /** What each action of a connector may do now, as the Home box keeps it. */
  private sends(c: ConnectorRow): NonNullable<TeachingPanel['groups']>[number] {
    const { repair } = this.w;
    return {
      title: repair.sends,
      ...(c.actions.length ? {} : { note: repair.nothingSent }),
      rows: c.actions.map((a) => ({ label: a.label, value: repair.permission[a.permission] })),
    };
  }

  private connectorRow(c: ConnectorRow): TeachingRow {
    const { repair } = this.w;
    return {
      label: c.title,
      value: fillWords(repair.version, { version: c.version }),
      note: c.problem ? repair.issue[c.problem] : repair.state[c.state],
      ...(c.problem || c.state !== 'reading' ? { tone: 'warn' as const } : {}),
      open: () => this.openConnector(c.id),
    };
  }

  private versionRow(c: ConnectorRow, r: RetainedVersion): TeachingRow {
    const { repair } = this.w;
    const row: TeachingRow = {
      label: fillWords(repair.version, { version: r.version }),
      value: r.knownGood ? repair.knownGood : repair.notGood,
      note: [
        `${this.date(r.from)} – ${this.date(r.until)}`,
        repair.confirmed(r.confirmed),
        repair.replacedBy[r.replacedBy],
      ].join(' · '),
    };
    if (this.ownsRepairs && r.knownGood && c.origin === 'this_home')
      row.action = {
        label: repair.putBack,
        spoken: fillWords(repair.putBackLabel, { version: r.version }),
        run: () => {
          this.seen = c.version;
          this.restoreTo = r.version;
          this.show('restore');
        },
      };
    return row;
  }

  /** A connector's page: what it runs and may send, the versions Home keeps, and its repair. */
  private connectorPanel(status: BuilderStatus, reads: TeachingReads): TeachingPanel {
    const { w } = this;
    const { repair } = w;
    const key = `connector-${this.connector}`;
    if (reads.versions?.status === 'refused')
      return { key, kind: 'connector', title: repair.list, error: repair.refused[reads.versions.why] };
    const v = this.versionsOf(reads);
    if (!v)
      return {
        key,
        kind: 'connector',
        title: repair.list,
        detail: reads.failed ? w.unavailable : w.loading,
        ...(reads.failed
          ? { primary: { label: w.retry, run: () => this.invalidate('connectors.repair') } }
          : {}),
      };
    const c = v.connector;
    const panel: TeachingPanel = {
      key,
      kind: 'connector',
      title: c.title,
      subtitle: [fillWords(repair.version, { version: c.version }), c.problem ? '' : repair.state[c.state]]
        .filter(Boolean)
        .join(' · '),
      groups: [
        this.sends(c),
        {
          title: repair.earlier,
          ...(v.retained.length ? {} : { note: repair.none }),
          rows: v.retained.map((r) => this.versionRow(c, r)),
        },
      ],
    };
    if (c.problem) panel.detail = repair.problem[c.problem];
    if (!this.ownsRepairs) {
      panel.notice = repair.ownerOnly;
      return panel;
    }
    if (c.origin !== 'this_home') {
      panel.notice = repair.refused.not_this_home;
      return panel;
    }
    const fix = v.repair;
    if (fix && (fix.state === 'running' || fix.state === 'ready')) {
      const b = status.build;
      if (b?.build === fix.build)
        panel.primary = {
          label: fix.state === 'ready' ? repair.checkFix : this.buildTitle(b),
          run: () => this.openBuild(b),
        };
      else panel.notice = fillWords(repair.title[fix.state], { device: c.title });
      return panel;
    }
    panel.primary = {
      label: repair.repair,
      run: () =>
        this.run(async () => {
          const item = await findConnectorDevice(this.api, c.id);
          this.found = item ? { discovery: item.id, address: item.address, brand: item.brand } : null;
          this.screen = 'repair';
        }),
    };
    return panel;
  }

  /** The question before a repair: the same consent as teaching, and the owner's choice of integration. */
  private repairPanel(status: BuilderStatus, reads: TeachingReads): TeachingPanel {
    const { w } = this;
    const c = this.versionsOf(reads)?.connector;
    const found = this.found;
    const missing = !status.learning || status.ai.state !== 'signed_in';
    const blocked = !this.ownsRepairs || missing || status.cannot !== null || !found || !c;
    const panel: TeachingPanel = {
      key: `repair-${this.connector}`,
      kind: 'repair',
      title: c ? fillWords(w.repair.question, { device: c.title }) : w.repair.repair,
      detail: w.repair.detail,
      notice: w.consent,
      fields: this.ownsRepairs ? [this.referenceField()] : [],
      primary: {
        label: w.repair.start,
        disabled: blocked,
        run: ({ reference }) => {
          if (blocked) return;
          const name = this.reference(reference);
          if (name === undefined) return;
          return this.run(async () => {
            this.build = await this.api.call('connectors.build.start', {
              discovery: found.discovery,
              understood: true,
              repair: c.id,
              ...(name ? { reference: name } : {}),
            });
            this.screen = 'build';
            await this.invalidate('connectors.repair');
          });
        },
      },
      secondary: [{ label: w.cancel, run: this.back }],
    };
    const where = [homeBrandLabel(found?.brand), found?.address].filter(Boolean).join(' · ');
    if (where) panel.subtitle = where;
    if (missing) panel.settings = this.settings(status);
    else if (status.cannot) panel.error = w.cannot[status.cannot];
    else if (found === null) panel.error = w.repair.notFound;
    return panel;
  }

  /** A ready fix: what it read beside the running version. What it may send is checked on its own screen next. */
  private review(
    b: Build,
    result: NonNullable<Build['result']>,
    steps: TeachingPanel['steps'],
    reads: TeachingReads,
  ): TeachingPanel {
    const { w } = this;
    const c = this.versionsOf(reads)?.connector;
    const groups: NonNullable<TeachingPanel['groups']> = [
      {
        title: w.repair.values,
        rows: result.values.map((v) => ({ label: v.name, value: formatHomeReading(v.reading, this.locale) })),
      },
    ];
    if (result.leftOut.length)
      groups.push({ title: w.leftOut, rows: result.leftOut.map((label) => ({ label, value: '' })) });
    const panel: TeachingPanel = {
      key: `review-${b.build}`,
      kind: 'review',
      title: this.buildTitle(b),
      steps,
      groups,
      detail: [
        w.repair.read(result.values.length, { minutes: result.minutes }),
        result.matchesCurrent === null ? '' : result.matchesCurrent ? w.match : w.different,
      ]
        .join(' ')
        .trim(),
      notice: this.ownsRepairs ? w.repair.beside : [w.repair.beside, w.repair.readOnly].join(' '),
      secondary: [{ label: w.notNow, run: this.back }],
    };
    if (this.ownsRepairs)
      panel.primary = {
        label: w.repair.next,
        disabled: !c,
        run: () => {
          if (!c) return;
          this.seen = c.version;
          this.show('permissions');
          void this.invalidate('connectors.repair');
        },
      };
    return panel;
  }

  /** What the fix may send, on its own: new actions start Off, missing ones go, the rest keep their setting. */
  private permissionsPanel(b: Build, reads: TeachingReads): TeachingPanel {
    const { w } = this;
    const { repair } = w;
    const result = b.result;
    const key = `permissions-${b.build}`;
    const title = fillWords(repair.sendsTitle, { device: b.name });
    if (!b.repairs || b.state !== 'ready' || !result) return { key, kind: 'failed', title: w.ended };
    const v = this.versionsOf(reads);
    if (!v) return { key, kind: 'permissions', title, detail: reads.failed ? w.unavailable : w.loading };
    const c = v.connector;
    const { kept, added, dropped } = actionChanges(c.actions, result.actions);
    const groups: NonNullable<TeachingPanel['groups']> = [];
    if (added.length)
      groups.push({
        title: repair.added,
        rows: added.map((a) => ({ label: a.label, value: repair.permission.off, tone: 'new' as const })),
      });
    if (dropped.length)
      groups.push({
        title: repair.dropped,
        rows: dropped.map((a) => ({
          label: a.label,
          value: repair.permission[a.permission],
          tone: 'gone' as const,
        })),
      });
    if (kept.length)
      groups.push({
        title: repair.keeps,
        rows: kept.map((a) => ({ label: a.label, value: repair.permission[a.permission] })),
      });
    const seen = this.seen;
    const stale = !seen || c.version !== seen || (v.repair !== null && v.repair.build !== b.build);
    const panel: TeachingPanel = {
      key,
      kind: 'permissions',
      title,
      subtitle: fillWords(repair.version, { version: c.version }),
      detail: added.length || dropped.length ? repair.changes : repair.same,
      groups,
      understand: repair.understand,
      primary: {
        label: repair.apply,
        disabled: stale || !this.ownsRepairs,
        run: ({ understood }) => {
          if (understood !== 'yes' || stale || !this.ownsRepairs) return;
          return this.run(async () => {
            await this.receiveRepair(
              await this.api.call('connectors.repair', {
                action: 'apply',
                connector: c.id,
                version: seen,
                build: b.build,
                understood: true,
              }),
            );
          });
        },
      },
      secondary: [{ label: w.cancel, run: this.back }],
    };
    if (stale) panel.error = repair.changed;
    return panel;
  }

  /** Putting back a version that worked: its code signed again under a number above the one running. */
  private restorePanel(reads: TeachingReads): TeachingPanel {
    const { w } = this;
    const { repair } = w;
    const v = this.versionsOf(reads);
    const to = this.restoreTo;
    const seen = this.seen;
    const key = `restore-${this.connector}-${to}`;
    if (!to || !seen) return { key, kind: 'failed', title: w.ended };
    if (!v)
      return {
        key,
        kind: 'restore',
        title: fillWords(repair.restoreQuestion, { version: to }),
        detail: reads.failed ? w.unavailable : w.loading,
      };
    const c = v.connector;
    const kept = v.retained.find((r) => r.version === to);
    const stale = c.version !== seen || !kept?.knownGood;
    const panel: TeachingPanel = {
      key,
      kind: 'restore',
      title: fillWords(repair.restoreQuestion, { version: to }),
      subtitle: c.title,
      detail: fillWords(repair.restoreDetail, { to, version: seen }),
      notice: repair.restoreSends,
      understand: fillWords(repair.restoreUnderstand, { version: to }),
      primary: {
        label: fillWords(repair.restore, { version: to }),
        disabled: stale || !this.ownsRepairs,
        run: ({ understood }) => {
          if (understood !== 'yes' || stale || !this.ownsRepairs) return;
          return this.run(async () => {
            await this.receiveRepair(
              await this.api.call('connectors.repair', {
                action: 'restore',
                connector: c.id,
                version: seen,
                to,
                understood: true,
              }),
            );
          });
        },
      },
      secondary: [{ label: w.cancel, run: this.back }],
    };
    if (stale) panel.error = repair.changed;
    return panel;
  }

  /** Only what the Home box answered is shown: its new version, the one it kept, and when it signed. */
  private async receiveRepair(out: ConnectorsRepairOutput) {
    this.seen = null;
    this.restoreTo = null;
    if (out.status === 'applied' || out.status === 'restored') {
      this.outcome = out;
      if (out.status === 'applied') this.build = null;
      this.screen = 'repaired';
    } else if (out.status === 'refused') {
      this.error = this.w.repair.refused[out.why];
      this.screen = 'connector';
    }
    await Promise.all(
      ['connectors', 'connectors.repair', 'devices', 'overview', 'room'].map((call) => this.invalidate(call)),
    );
  }

  private repairedPanel(o: Signed): TeachingPanel {
    const { w } = this;
    const { repair } = w;
    const c = o.connector;
    return {
      key: `repaired-${c.id}-${c.version}`,
      kind: 'repaired',
      title:
        o.status === 'restored' && o.from
          ? fillWords(repair.restored, { device: c.title, from: o.from })
          : fillWords(repair.applied, { device: c.title }),
      detail: fillWords(o.status === 'restored' ? repair.restoredDetail : repair.appliedDetail, {
        version: c.version,
        replaced: o.replaced,
      }),
      groups: [this.sends(c)],
      notice: fillWords(repair.signed, { time: this.date(o.signedAt, true) }),
      primary: { label: w.done, run: this.back },
    };
  }

  private async receiveSetup(setup: ConnectorSetup) {
    this.setup = setup;
    this.screen = 'setup';
    if (setup.state === 'done') {
      this.build = null;
      await Promise.all(
        ['overview', 'room', 'devices', 'discovery', 'connectors'].map((call) => this.invalidate(call)),
      );
    }
  }

  get waiting() {
    const setup = this.setup;
    return this.screen === 'setup' &&
      !this.busy &&
      !this.error &&
      setup?.state === 'step' &&
      setup.step.kind === 'wait'
      ? setup
      : null;
  }

  advanceWait(setup: ConnectorSetup) {
    if (this.waiting !== setup) return;
    return this.run(async () => {
      await this.receiveSetup(
        await this.api.call('connectors.setup.step', { setup: setup.setup, answers: {} }),
      );
    });
  }

  private setupPanel(setup: ConnectorSetup): TeachingPanel {
    const { w } = this;
    const device = setup.connector.title;
    const key = setup.setup;
    if (setup.state === 'done')
      return {
        key,
        kind: 'done',
        title: fillWords(w.added, { device: setup.added[0]?.name ?? device }),
        detail: w.safe,
        primary: { label: w.done, run: this.close },
      };
    const title = fillWords(w.setup, { device });
    if (setup.state === 'failed')
      return {
        key,
        kind: 'failed',
        title,
        error: w.setupProblem[setup.problem],
        primary: { label: w.retry, run: () => this.show('build') },
      };
    const { step, index, of } = setup;
    const panel: TeachingPanel = {
      key: `${key}-${index}`,
      kind: 'setup',
      title,
      subtitle: this.progress(index, of),
    };
    switch (step.kind) {
      case 'fields':
        panel.fields = step.fields.map(({ key, label, secret }) => ({ key, label, secret }));
        break;
      case 'confirm':
        panel.detail = step.text;
        break;
      case 'press_button':
        panel.detail = step.where;
        break;
      case 'code_on_device':
        panel.fields = [
          {
            key: 'code',
            label: fillWords(w.deviceCode, { digits: String(step.digits) }),
            secret: true,
            digits: step.digits,
          },
        ];
        break;
      case 'wait':
        panel.detail = step.label;
        if (!this.error) return panel;
        break;
    }
    panel.primary = {
      label: step.kind === 'press_button' ? w.pressed : w.next,
      run: (answers) =>
        this.run(async () => {
          if (
            step.kind === 'code_on_device' &&
            (!/^\d+$/.test(answers.code ?? '') || answers.code?.length !== step.digits)
          ) {
            this.error = w.badInput;
            return;
          }
          await this.receiveSetup(await this.api.call('connectors.setup.step', { setup: key, answers }));
        }),
    };
    return panel;
  }

  view(status: BuilderStatus | undefined, failed = false, reads: TeachingReads = {}): HomeTeaching {
    const { w, screen } = this;
    const recent = status?.build;
    const current: TeachingAction | null =
      recent && recent.state !== 'cancelled'
        ? { label: this.buildTitle(recent), run: () => this.openBuild(recent) }
        : null;
    let panel: TeachingPanel | null = null;
    if (screen) {
      if (screen === 'setup' && this.setup) panel = this.setupPanel(this.setup);
      else if (screen === 'signin' && this.role === 'owner') panel = this.login();
      else if (screen === 'repaired' && this.outcome) panel = this.repairedPanel(this.outcome);
      else if (!status)
        panel = {
          key: 'loading',
          kind: 'settings',
          title: w.settings,
          detail: failed ? w.unavailable : w.loading,
          ...(failed ? { primary: { label: w.retry, run: () => this.invalidate('builder.status') } } : {}),
        };
      else if (screen === 'ask' && this.target) panel = this.question(this.target, status);
      else if (screen === 'build' && this.build) {
        // A different person can finish, enable or replace this build while its screen is open.
        const updated = recent?.build === this.build.build ? recent : null;
        panel =
          updated || this.busy || failed
            ? this.result(updated ?? this.build, status, reads)
            : { key: this.build.build, kind: 'failed', title: w.ended };
      } else if (this.repairs && this.connector && screen === 'connector')
        panel = this.connectorPanel(status, reads);
      else if (this.repairs && this.connector && screen === 'repair') panel = this.repairPanel(status, reads);
      else if (this.repairs && this.build && screen === 'permissions')
        panel = this.permissionsPanel(recent?.build === this.build.build ? recent : this.build, reads);
      else if (this.repairs && this.connector && screen === 'restore') panel = this.restorePanel(reads);
      else {
        panel = {
          key: 'settings',
          kind: 'settings',
          title: w.settings,
          subtitle: w.hint,
          settings: this.settings(status),
          detail: [w.online, w.facts].join(' '),
          ...(status.client ? { notice: `Claude Code ${status.client}` } : {}),
        };
        const built = this.repairs
          ? (reads.connectors?.connectors.filter((c) => c.origin === 'this_home') ?? [])
          : [];
        if (built.length)
          panel.groups = [{ title: w.repair.list, rows: built.map((c) => this.connectorRow(c)) }];
      }
      if (this.error) panel.error = this.error;
      else if (failed && status) {
        panel.error = w.unavailable;
        if (panel.primary) panel.primary.disabled = true;
        panel.secondary = [{ label: w.retry, run: () => this.invalidate('builder.status') }];
      }
    }
    return {
      teach: w.teach,
      hint: w.hint,
      busy: this.busy,
      settings: { label: w.settings, run: () => this.show('settings') },
      current,
      close: { label: w.back, run: this.onConnector ? this.back : this.close },
      exit: { label: w.back, run: this.close },
      panel,
      ask: (item) => {
        if (item.support !== 'can_learn' || (item.state !== 'new' && item.state !== 'needs_step')) return;
        this.target = item;
        if (
          recent &&
          recent.discovery === item.id &&
          (recent.state === 'running' || recent.state === 'ready')
        )
          this.openBuild(recent);
        else this.show('ask');
      },
    };
  }
}
