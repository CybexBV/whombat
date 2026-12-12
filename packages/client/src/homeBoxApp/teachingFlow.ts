import {
  BUILD_STEPS,
  type Build,
  type BuilderSignin,
  type BuilderSigninMethod,
  BuilderSigninSubmitInput,
  type BuilderStatus,
  type ConnectorSetup,
  type DiscoveredDevice,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { HOME_TEACHING_WORDS } from '../i18n/messages/homeTeaching';
import type { HomeAppApi } from './api';
import { homeBrandLabel } from './discovery';
import type { HomeTeaching, TeachingAction, TeachingPanel } from './teaching';
import { fillWords } from './words';

type Target = Pick<DiscoveredDevice, 'id' | 'name'> & Partial<Pick<DiscoveredDevice, 'address' | 'brand'>>;
type Screen = 'settings' | 'ask' | 'signin' | 'build' | 'setup' | null;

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
  private readonly w;

  constructor(
    private readonly api: HomeAppApi,
    private readonly role: 'owner' | 'admin',
    private readonly locale: string | null | undefined,
    private readonly redraw: () => void,
    private readonly invalidate: (call: string) => Promise<void>,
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
    this.show(null);
  };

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
        run: () => {
          if (blocked) return;
          return this.run(async () => {
            this.build = await this.api.call('connectors.build.start', {
              discovery: target.id,
              understood: true,
            });
            this.screen = 'build';
          });
        },
      },
      secondary: [{ label: w.cancel, run: this.close }],
    };
    if (missing) {
      panel.settings = this.settings(status);
      if (this.role === 'admin') panel.error = w.first;
    } else if (status.cannot) panel.error = w.cannot[status.cannot];
    return panel;
  }

  private progress(index: number, total: number) {
    return fillWords(this.w.progress, { index: String(index), total: String(total) });
  }

  private buildTitle(b: Build) {
    const { w } = this;
    if (b.state === 'cancelled') return w.cancelled;
    return fillWords(w[b.state], { device: b.name });
  }

  private result(b: Build, status: BuilderStatus): TeachingPanel {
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
      if (!b.problem || ['cannot_read', 'took_too_long', 'ai_unavailable'].includes(b.problem))
        panel.primary = {
          label: w.retry,
          run: () => {
            this.target = { id: b.discovery, name: b.name };
            this.show('ask');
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
        notice: stop ? w.facts : [w.facts, w.other].join(' '),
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

  view(status: BuilderStatus | undefined, failed = false): HomeTeaching {
    const { w, screen } = this;
    const recent = status?.build;
    const current: TeachingAction | null =
      recent && recent.state !== 'cancelled'
        ? {
            label: this.buildTitle(recent),
            run: () => {
              this.build = recent;
              this.show('build');
            },
          }
        : null;
    let panel: TeachingPanel | null = null;
    if (screen) {
      if (screen === 'setup' && this.setup) panel = this.setupPanel(this.setup);
      else if (screen === 'signin' && this.role === 'owner') panel = this.login();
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
            ? this.result(updated ?? this.build, status)
            : { key: this.build.build, kind: 'failed', title: w.ended };
      } else
        panel = {
          key: 'settings',
          kind: 'settings',
          title: w.settings,
          subtitle: w.hint,
          settings: this.settings(status),
          detail: [w.online, w.facts].join(' '),
          ...(status.client ? { notice: `Claude Code ${status.client}` } : {}),
        };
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
      close: { label: w.back, run: this.close },
      panel,
      ask: (item) => {
        if (item.support !== 'can_learn' || (item.state !== 'new' && item.state !== 'needs_step')) return;
        this.target = item;
        if (
          recent &&
          recent.discovery === item.id &&
          (recent.state === 'running' || recent.state === 'ready')
        ) {
          this.build = recent;
          this.show('build');
        } else this.show('ask');
      },
    };
  }
}
