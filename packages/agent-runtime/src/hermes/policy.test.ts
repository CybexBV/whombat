import { DispatchContext, FINANCE_TURN_REFUSED } from '@whombat/core/contracts';
import { KEY_CATALOG, type KeyId } from '@whombat/core/keys';
import { describe, expect, it } from 'vitest';
import { networkFor, toolKeyAccess } from '../persona/access';
import { turnPrompt } from '../persona/prompt';
import { base } from '../testing/contexts';
import {
  FINANCE_MEMORY_REFUSED,
  FINANCE_SESSIONS_REFUSED,
  HERMES_POLICY_FILE,
  type HermesPolicy,
  HIDDEN_CHANNELS_SESSIONS_REFUSED,
  hermesPolicy,
  hermesPolicyJson,
  keyOffText,
  MEMBER_SESSIONS_REFUSED,
  WEB_EXTRACT_REFUSED,
} from './policy';

const key = (id: KeyId) => ({ id, label: KEY_CATALOG[id].label });

function turn(
  keys: { can?: KeyId[]; ask?: KeyId[]; cannot?: KeyId[] },
  over: { commands?: boolean; feedback?: boolean } = {},
) {
  const b = base();
  return DispatchContext.parse({
    ...b,
    dispatch: { ...b.dispatch, ...(over.feedback ? { trigger: 'feedback' } : {}) },
    agent: {
      ...b.agent,
      keys: {
        can: (keys.can ?? []).map(key),
        ask: (keys.ask ?? []).map(key),
        cannot: (keys.cannot ?? []).map(key),
      },
    },
    ...(over.commands === false
      ? {}
      : { outside: false, commands: { productionServers: [], homeNetworks: [], lan: true } }),
  });
}

/** Whether a name matches one of the plugin's tool patterns. */
const matches = (patterns: readonly string[], name: string) =>
  patterns.some((p) =>
    new RegExp(`^${p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(name),
  );

/** What the plugin decides for one call (its first-match rule, without the path rules' file system). */
function decide(policy: HermesPolicy, tool: string, path?: string) {
  const glob = (p: string) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  for (const rule of policy.rules) {
    if (!rule.tools.some((p) => glob(p).test(tool))) continue;
    if (rule.paths) {
      const inside = (root: string) => path && (path === root || path.startsWith(`${root}/`));
      if (!rule.paths.some(inside)) continue;
    }
    return rule;
  }
  return { action: policy.default };
}

describe('Home questions on either engine', () => {
  it('offers the initial hand-off only in a private Chat, without a prior Home snapshot', () => {
    const b = turn({});
    const root = { ...b.trigger, text: 'Help me met het aansluiten van Hue beneden.' };
    const prompt = (room: 'chat' | 'feedback') =>
      turnPrompt(
        DispatchContext.parse({
          ...b,
          conversation: { ...b.conversation, kind: 'dm', link: { type: 'dm', room } },
          dispatch: { ...b.dispatch, trigger: 'dm', threadRootId: root.id },
          thread: { root, replies: [] },
        }),
      );
    expect(prompt('chat')).toContain('homeConnector');
    expect(prompt('chat')).toContain('Open in Home');
    expect(prompt('feedback')).not.toContain('homeConnector');
  });
  it('can only offer the reviewed connector step, never network access or setup for an unverified model', () => {
    const b = turn({ can: ['web.browse', 'browser.use'] });
    for (const evidence of ['verified', 'unverified']) {
      const root = {
        ...b.trigger,
        card: {
          kind: 'pill',
          text: 'Whombat Home',
          tone: 'neutral',
          homeQuestion: 'device',
          homeConnectorRequest: {
            intent: 'start',
            family: 'Philips Hue',
            evidence,
            requires: ['bridge'],
            allowed: true,
          },
        },
      };
      const ctx = DispatchContext.parse({
        ...b,
        conversation: { ...b.conversation, kind: 'dm' },
        dispatch: { ...b.dispatch, trigger: 'retry', threadRootId: root.id },
        thread: { root, replies: [] },
      });
      const policy = hermesPolicy(ctx);
      expect(decide(policy, 'terminal').action).toBe('block');
      expect(decide(policy, 'mcp__whombat__connection_call').action).toBe('block');
      expect(decide(policy, 'mcp__whombat__post_card').action).toBe(
        evidence === 'verified' ? 'allow' : 'block',
      );
      expect(turnPrompt(ctx)).toContain('Philips Hue');
      expect(turnPrompt(ctx).includes('homeConnector')).toBe(evidence === 'verified');
    }
  });
  it('blocks every tool including post_card and reply_in_thread on a connector help thread', () => {
    const b = turn({ can: ['web.browse', 'browser.use'] });
    const root = {
      ...b.trigger,
      card: {
        kind: 'pill',
        text: 'Whombat Home',
        tone: 'neutral',
        homeQuestion: 'device',
        homeConnectorRequest: {
          intent: 'help',
          family: 'UniFi Protect',
          evidence: 'family',
          requires: [],
          allowed: false,
          help: {
            step: 'sign_in',
            guide: ['Open Integrations in Protect.'],
            found: 'none',
            problem: 'login_refused',
          },
        },
      },
    };
    for (const trigger of ['dm', 'retry', 'expand'] as const) {
      const ctx = DispatchContext.parse({
        ...b,
        conversation: { ...b.conversation, kind: 'dm' },
        dispatch: { ...b.dispatch, trigger, threadRootId: root.id },
        thread: { root, replies: [] },
      });
      const policy = hermesPolicy(ctx, { pod: { browser: true, vault: [] } });
      expect(policy.default).toBe('block');
      expect(policy.review).toBe(false);
      for (const tool of [
        'mcp__whombat__post_card',
        'mcp__whombat__reply_in_thread',
        'mcp__whombat__connection_call',
        'mcp__vault_unifi__read',
        'terminal',
        'execute_code',
        'memory',
        'session_search',
        'skills_list',
        'web_search',
        'browser_navigate',
        'delegate_task',
      ]) {
        expect(decide(policy, tool).action).toBe('block');
      }
    }
  });
  it('keeps built-in tools off even on a retry and allows only a requested suggestion', () => {
    const b = turn({ can: ['web.browse', 'browser.use'] });
    for (const homeQuestion of ['energy', 'device', 'control', 'rule']) {
      const root = {
        ...b.trigger,
        card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeQuestion },
      };
      const ctx = DispatchContext.parse({
        ...b,
        conversation: { ...b.conversation, kind: 'dm' },
        dispatch: { ...b.dispatch, trigger: 'retry', threadRootId: root.id },
        thread: { root, replies: [] },
      });
      const policy = hermesPolicy(ctx, { pod: { browser: true, vault: [] } });
      expect(policy.review).toBe(false);
      for (const tool of [
        'terminal',
        'execute_code',
        'memory',
        'session_search',
        'web_search',
        'browser_navigate',
        'delegate_task',
      ]) {
        expect(decide(policy, tool).action).toBe('block');
      }
      const post = 'mcp__whombat__post_card';
      expect(decide(policy, post).action).toBe(
        homeQuestion === 'control' || homeQuestion === 'rule' ? 'allow' : 'block',
      );
      expect(decide(hermesPolicy(ctx, { replyOnly: true }), post).action).toBe('block');
    }
  });
});

describe('a look’s turn (Whombat look-research.md)', () => {
  it('hands nothing to a helper, which would run after the turn without Whombat’s tools', () => {
    const b = turn({});
    for (const trigger of ['look', 'look_fix'] as const) {
      const look = DispatchContext.parse({ ...b, dispatch: { ...b.dispatch, trigger } });
      for (const tool of ['delegate_task', 'Agent', 'Task'])
        expect(decide(hermesPolicy(look), tool)).toMatchObject({ action: 'block' });
      expect(decide(hermesPolicy(look), 'memory')).toMatchObject({ action: 'allow' });
    }
    expect(decide(hermesPolicy(b), 'delegate_task')).toMatchObject({ action: 'allow' });
  });
});

describe('the turn’s tool policy from the agent’s keys (HE-44)', () => {
  it('recovers an answer without letting the session redo work or change anything', () => {
    const policy = hermesPolicy(turn({ can: ['web.browse', 'browser.use'] }), { replyOnly: true });
    for (const tool of [
      'terminal',
      'execute_code',
      'memory',
      'web_search',
      'browser_navigate',
      'mcp__editor_whombat_12345678__connection_call',
      'mcp__vault_test__write',
    ])
      expect(decide(policy, tool).action).toBe('block');
    expect(policy.default).toBe('block');
  });
  it('looks back after a person’s turn, never after one nobody is talking in, where memory can still be saved', () => {
    const ctx = turn({});
    const by = (trigger: DispatchContext['dispatch']['trigger']) =>
      hermesPolicy({ ...ctx, dispatch: { ...ctx.dispatch, trigger } });
    for (const trigger of ['dm', 'mention', 't3_thread', 'notify'] as const)
      expect(by(trigger).review, trigger).toBeUndefined();
    for (const trigger of ['schedule', 'automation'] as const) {
      expect(by(trigger).review, trigger).toBe(false);
      expect(decide(by(trigger), 'memory')?.action, trigger).toBe(decide(by('dm'), 'memory')?.action);
    }
  });

  it('Allowed runs, Ask asks a person with the key, Off blocks naming the key', () => {
    const policy = hermesPolicy(turn({ can: ['web.browse'], ask: ['browser.use'] }));
    for (const tool of ['web_search', 'WebFetch', 'WebSearch'])
      expect(decide(policy, tool)).toMatchObject({ action: 'allow' });
    // Search only (web-search.md): pages are read with the browser or curl.
    expect(decide(policy, 'web_extract')).toMatchObject({ action: 'block', message: WEB_EXTRACT_REFUSED });
    for (const tool of ['browser_navigate', 'browser_click', 'browser_vault'])
      expect(decide(policy, tool)).toMatchObject({ action: 'approve', key: 'browser.use' });
    const off = hermesPolicy(turn({ cannot: ['web.browse', 'browser.use'] }));
    expect(decide(off, 'WebFetch')).toMatchObject({ action: 'block', message: keyOffText('web.browse') });
    expect(decide(off, 'web_extract')).toMatchObject({ action: 'block', message: keyOffText('web.browse') });
    expect(keyOffText('web.browse')).toContain('Browse the web');
    expect(decide(off, 'browser_snapshot')).toMatchObject({ action: 'block' });
    // No key at all is Off.
    expect(decide(hermesPolicy(turn({})), 'web_search')).toMatchObject({ action: 'block' });
  });

  it('a browser key at Allowed covers the web as well, as the keys engine says', () => {
    const policy = hermesPolicy(turn({ can: ['browser.use'] }));
    expect(decide(policy, 'web_search')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'browser_navigate')).toMatchObject({ action: 'allow' });
    // Keeping a website signed in is the browser's too: with its key in a person's pod, not without the pod's browser.
    expect(decide(policy, 'browser_keep_site')).toMatchObject({ action: 'allow' });
    expect(
      decide(
        hermesPolicy(turn({ can: ['browser.use'] }), { pod: { browser: true, vault: [] } }),
        'browser_keep_site',
      ),
    ).toMatchObject({ action: 'allow' });
    expect(
      decide(
        hermesPolicy(turn({ can: ['browser.use'] }), { pod: { browser: false, vault: [] } }),
        'browser_keep_site',
      ),
    ).toMatchObject({ action: 'block' });
  });

  it('never Hermes’s browser_exec, whose Python runs beside the sign-ins, whatever the key (HE-S300)', () => {
    for (const ctx of [turn({ can: ['browser.use'] }), turn({ ask: ['browser.use'] })]) {
      expect(decide(hermesPolicy(ctx), 'browser_exec')).toMatchObject({ action: 'block' });
      expect(decide(hermesPolicy(ctx, { pod: { browser: true, vault: [] } }), 'browser_exec')).toMatchObject({
        action: 'block',
      });
    }
  });

  it('Ask only in a person’s turn with commands, never while assessing a report', () => {
    const elsewhere = turn({ ask: ['web.browse'] }, { commands: false });
    expect(toolKeyAccess(elsewhere, 'web.browse')).toBe('deny');
    expect(networkFor(elsewhere)).toBe(false);
    expect(decide(hermesPolicy(elsewhere), 'web_search')).toMatchObject({ action: 'block' });
    const person = turn({ ask: ['web.browse'] });
    expect(toolKeyAccess(person, 'web.browse')).toBe('ask');
    expect(networkFor(person)).toBe(true);
    const report = turn({ can: ['web.browse', 'browser.use'] }, { feedback: true });
    expect(decide(hermesPolicy(report), 'WebSearch')).toMatchObject({ action: 'block' });
    expect(decide(hermesPolicy(report), 'browser_navigate')).toMatchObject({ action: 'block' });
    expect(networkFor(report)).toBe(false);
  });

  it('Whombat’s tools, commands, files and the person’s own things run; anything else is blocked', () => {
    const policy = hermesPolicy(turn({ cannot: ['web.browse'] }));
    for (const tool of [
      'mcp__whombat__post_message',
      'mcp__editor_whombat_3f2a9c__vault_save',
      'mcp__vault_abcdefgh__HassTurnOn',
      'terminal',
      'execute_code',
      'Bash',
      'Read',
      'Edit',
      'memory',
      'session_search',
      'skill_manage',
      'delegate_task',
      'Agent',
    ])
      expect(decide(policy, tool), tool).toMatchObject({ action: 'allow' });
    for (const tool of ['cronjob_manage', 'kanban_create', 'send_message', 'computer_use', 'ha_call_service'])
      expect(decide(policy, tool), tool).toMatchObject({ action: 'block' });
  });

  it('keeps Claude Code’s file tools out of the profile and the CLI’s sign-in home, but lets learned skills be read', () => {
    const policy = hermesPolicy(turn({}), { privateDirs: ['$CLAUDE_CONFIG_DIR'] });
    expect(decide(policy, 'Read', '$HERMES_HOME/memories/MEMORY.md')).toMatchObject({ action: 'block' });
    expect(decide(policy, 'Write', `$HERMES_HOME/${HERMES_POLICY_FILE}`)).toMatchObject({ action: 'block' });
    expect(decide(policy, 'Read', '$CLAUDE_CONFIG_DIR/.credentials.json')).toMatchObject({ action: 'block' });
    expect(decide(policy, 'Read', '$HERMES_HOME/skills/deploy/SKILL.md')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'Edit', '$HERMES_HOME/skills/deploy/SKILL.md')).toMatchObject({ action: 'block' });
    expect(decide(policy, 'Read', '/work/app/README.md')).toMatchObject({ action: 'allow' });
  });

  it('keeps Hermes’s own file tools out of its home but its skills, and out of Whombat’s bookkeeping there (OP-07)', () => {
    const policy = hermesPolicy(turn({}), { privateDirs: ['$CLAUDE_CONFIG_DIR'] });
    for (const tool of ['read_file', 'write_file', 'patch', 'search_files']) {
      expect(decide(policy, tool, '$HERMES_HOME/auth.json'), tool).toMatchObject({ action: 'block' });
      expect(decide(policy, tool, '$HERMES_HOME/memories/MEMORY.md'), tool).toMatchObject({
        action: 'block',
      });
      expect(decide(policy, tool, '$CLAUDE_CONFIG_DIR/.credentials.json'), tool).toMatchObject({
        action: 'block',
      });
      expect(decide(policy, tool, '$HERMES_HOME/skills/.whombat/skills.json'), tool).toMatchObject({
        action: 'block',
      });
      expect(decide(policy, tool, '$HERMES_HOME/skills/ops/deploy/SKILL.md'), tool).toMatchObject({
        action: 'allow',
      });
      expect(decide(policy, tool, '/work/app/README.md'), tool).toMatchObject({ action: 'allow' });
    }
  });

  it('an assessment that may look at the reported website gets the browser’s looking tools only (FB-28)', () => {
    const report = turn({ can: ['browser.use'] }, { feedback: true });
    const looking = hermesPolicy(report, { assessorBrowser: { logins: false } });
    for (const tool of ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_vault'])
      expect(decide(looking, tool), tool).toMatchObject({ action: 'allow' });
    for (const tool of [
      'browser_press',
      'browser_cdp',
      'browser_console',
      'browser_dialog',
      'browser_type',
      'browser_keep_site',
    ])
      expect(decide(looking, tool), tool).toMatchObject({ action: 'block' });
    // With a login of that website it types its username itself.
    const withLogin = hermesPolicy(report, { assessorBrowser: { logins: true } });
    expect(decide(withLogin, 'browser_type')).toMatchObject({ action: 'allow' });
    expect(decide(withLogin, 'browser_press')).toMatchObject({ action: 'block' });
    // Without a look, nothing of the browser; never the web.
    expect(decide(hermesPolicy(report), 'browser_navigate')).toMatchObject({ action: 'block' });
    expect(decide(looking, 'web_search')).toMatchObject({ action: 'block' });
  });

  it('is the plugin’s JSON', () => {
    const json = JSON.parse(hermesPolicyJson(hermesPolicy(turn({ ask: ['web.browse'] }))));
    expect(json.default).toBe('block');
    expect(json.rules.every((r: { tools: unknown[] }) => r.tools.length > 0)).toBe(true);
    expect(json.rules.find((r: { key?: string }) => r.key === 'web.browse')).toMatchObject({
      action: 'approve',
    });
  });
});

describe('a turn a member who may only ask started (Whombat members-channels.md)', () => {
  const asked = (capped: boolean) => {
    const b = turn({});
    return DispatchContext.parse({ ...b, askedBy: { id: 'prn_noor', name: 'Noor', access: 'ask', capped } });
  };

  it('keeps the owner’s memory and skills as they are, with no review after the answer', () => {
    const policy = hermesPolicy(asked(true));
    expect(policy.review).toBe(false);
    for (const tool of ['memory', 'skill_manage'])
      expect(decide(policy, tool)).toMatchObject({ action: 'block' });
    expect(decide(policy, 'write_file', '$HERMES_HOME/skills/notes/SKILL.md')).toMatchObject({
      action: 'block',
    });
  });

  it('changes no file or process, runs no code or helper of its own, and leaves the Vault’s servers alone; reading stays', () => {
    const policy = hermesPolicy(asked(true));
    for (const tool of [
      'write_file',
      'patch',
      'Write',
      'Edit',
      'MultiEdit',
      'NotebookEdit',
      'execute_code',
      'process_manage',
      'delegate_task',
      'Agent',
      'Task',
      'mcp__vault_github__create_issue',
      'mcp__editor_vault_github_0123abcd__create_issue',
    ])
      expect(decide(policy, tool, '/work/repo/file.ts'), tool).toMatchObject({ action: 'block' });
    for (const tool of [
      'read_file',
      'search_files',
      'Read',
      'Grep',
      'Glob',
      'terminal',
      'mcp__whombat__search',
    ])
      expect(decide(policy, tool, '/work/repo/file.ts'), tool).toMatchObject({ action: 'allow' });
  });

  it('has no browser, even in a pod whose browser is there for the owner', () => {
    const b = turn({ can: ['browser.use'] });
    const browsing = (capped: boolean) =>
      hermesPolicy(
        DispatchContext.parse({ ...b, askedBy: { id: 'prn_noor', name: 'Noor', access: 'ask', capped } }),
        { pod: { browser: true, vault: [] } },
      );
    for (const tool of ['browser_navigate', 'browser_snapshot', 'browser_keep_site'])
      expect(decide(browsing(true), tool), tool).toMatchObject({ action: 'block' });
    expect(decide(browsing(false), 'browser_navigate')).toMatchObject({ action: 'allow' });
  });

  it('recovers a missing answer without the review after it, in every turn', () => {
    expect(hermesPolicy(asked(true), { replyOnly: true }).review).toBe(false);
    expect(hermesPolicy(asked(false), { replyOnly: true }).review).toBe(false);
    expect(hermesPolicy(asked(false)).review).not.toBe(false);
  });

  it('blocks the Vault’s servers in a pod too, before their own rules', () => {
    const policy = hermesPolicy(asked(true), {
      pod: { browser: true, vault: [{ name: 'vault_github', tools: ['create_issue'] }] },
    });
    expect(decide(policy, 'mcp__editor_vault_github_0123abcd__create_issue')).toMatchObject({
      action: 'block',
    });
  });

  it('leaves an uncapped member’s turn as the owner’s', () => {
    const policy = hermesPolicy(asked(false));
    expect(policy.review).not.toBe(false);
    expect(decide(policy, 'memory')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'write_file', '/work/repo/file.ts')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'mcp__vault_github__create_issue')).toMatchObject({ action: 'allow' });
  });
});

describe('a turn a member asked for (Whombat members-channels.md)', () => {
  const asked = (over: { channelsHidden?: boolean; capped?: boolean; access?: 'ask' | 'work' | null }) =>
    DispatchContext.parse({
      ...turn({}),
      askedBy: { id: 'prn_noor', name: 'Noor', access: over.access ?? 'work', capped: false, ...over },
    });

  it('doesn’t search past sessions, capped or not; the conversation’s own tools stay', () => {
    for (const capped of [false, true]) {
      const policy = hermesPolicy(asked({ channelsHidden: true, capped }));
      expect(decide(policy, 'session_search')).toMatchObject({
        action: 'block',
        message: HIDDEN_CHANNELS_SESSIONS_REFUSED,
      });
      expect(decide(policy, 'mcp__whombat__read_conversation')).toMatchObject({ action: 'allow' });
      expect(decide(policy, 'skills_list')).toMatchObject({ action: 'allow' });
    }
  });

  it('doesn’t search past sessions for an admin or a member who sees every channel either', () => {
    // The owner's sessions hold approval cards read in full: any member's turn, or a capped one that can't tell who
    // asked (the server sends it as 'ask'), leaves them alone.
    for (const over of [{ channelsHidden: false }, {}, { access: 'ask' as const, capped: true }]) {
      expect(decide(hermesPolicy(asked(over)), 'session_search')).toMatchObject({
        action: 'block',
        message: MEMBER_SESSIONS_REFUSED,
      });
    }
  });

  it('keeps it in the owner’s turns, capped by what they carry on too', () => {
    expect(decide(hermesPolicy(turn({})), 'session_search')).toMatchObject({ action: 'allow' });
    expect(decide(hermesPolicy(asked({ access: null, capped: true })), 'session_search')).toMatchObject({
      action: 'allow',
    });
  });
});

describe('a turn the server keeps out of past sessions (Whombat finance.md)', () => {
  const shared = (over: Record<string, unknown> = {}) =>
    DispatchContext.parse({ ...turn({}), pastSessions: false, ...over });

  it('doesn’t search past sessions, and says why; the rest of the owner’s tools stay', () => {
    const policy = hermesPolicy(shared());
    expect(decide(policy, 'session_search')).toMatchObject({
      action: 'block',
      message: FINANCE_SESSIONS_REFUSED,
    });
    expect(policy.review).not.toBe(false);
    for (const tool of ['memory', 'skills_list', 'mcp__whombat__read_conversation', 'terminal'])
      expect(decide(policy, tool)).toMatchObject({ action: 'allow' });
  });

  it('a member’s turn keeps its own reason', () => {
    const asked = shared({ askedBy: { id: 'prn_noor', name: 'Noor', access: 'work', capped: false } });
    expect(decide(hermesPolicy(asked), 'session_search')).toMatchObject({
      action: 'block',
      message: MEMBER_SESSIONS_REFUSED,
    });
  });

  it('searches as before when the server allows it (a box that never had Finance)', () => {
    expect(decide(hermesPolicy(shared({ pastSessions: true })), 'session_search')).toMatchObject({
      action: 'allow',
    });
  });
});

describe('Finance’s results stay out of memory and skills (Whombat finance.md)', () => {
  it('names every Finance tool as private, as Claude Code and Hermes name it, in every turn that may run tools', () => {
    for (const policy of [hermesPolicy(turn({})), hermesPolicy(turn({}), { replyOnly: true })]) {
      expect(policy.privateTools?.message).toBe(FINANCE_MEMORY_REFUSED);
      const tools = policy.privateTools?.tools ?? [];
      expect(matches(tools, 'mcp__whombat__finance_overview')).toBe(true);
      expect(matches(tools, 'mcp__editor_whombat_abcdef01__finance_post')).toBe(true);
      expect(matches(tools, 'mcp__whombat__read_conversation')).toBe(false);
      expect(matches(tools, 'memory')).toBe(false);
    }
  });

  it('names the mark Whombat’s bridge leaves when an answer showed the books, in every turn that may run tools', () => {
    const mark = '/profiles/mara/whombat-finance/dsp_1';
    const books = DispatchContext.parse({ ...turn({}), financeTurn: true, memoryWrites: false });
    for (const policy of [
      hermesPolicy(turn({}), { financeMark: mark }),
      hermesPolicy(turn({}), { replyOnly: true, financeMark: mark }),
      hermesPolicy(books, { financeMark: mark }),
    ])
      expect(policy.privateTools?.seen).toBe(mark);
    expect(hermesPolicy(turn({})).privateTools?.seen).toBeUndefined();
  });

  it('a recovery after a conversation read showed the books has no review, though the bridge’s mark ended with the run', () => {
    // The owner's ordinary turn: nothing from the server says Finance, and the mark the first run left is gone.
    const recovery = hermesPolicy(turn({}), {
      replyOnly: true,
      financeMark: '/profiles/mara/whombat-finance/dsp_1',
    });
    expect(recovery.review).toBe(false);
    expect(recovery.rules).toEqual([expect.objectContaining({ tools: ['*'], action: 'block' })]);
  });

  it('a turn whose session already holds Finance’s results writes nothing to memory or skills and has no review', () => {
    const books = DispatchContext.parse({ ...turn({}), memoryWrites: false });
    const policy = hermesPolicy(books);
    expect(policy.review).toBe(false);
    for (const tool of ['memory', 'skill_manage'])
      expect(decide(policy, tool)).toMatchObject({ action: 'block', message: FINANCE_MEMORY_REFUSED });
    for (const tool of ['skills_list', 'skill_view', 'session_search', 'mcp__whombat__finance_overview'])
      expect(decide(policy, tool)).toMatchObject({ action: 'allow' });
    expect(hermesPolicy(books, { replyOnly: true }).review).toBe(false);
  });

  it('writes no skill file either, while a turn without Finance in view still may', () => {
    const skill = '$HERMES_HOME/skills/notes/SKILL.md';
    const closed = hermesPolicy(DispatchContext.parse({ ...turn({}), memoryWrites: false }));
    for (const tool of ['write_file', 'patch'])
      expect(decide(closed, tool, skill)).toMatchObject({ action: 'block', message: FINANCE_MEMORY_REFUSED });
    expect(decide(closed, 'read_file', skill)).toMatchObject({ action: 'allow' });
    for (const tool of ['write_file', 'patch'])
      expect(decide(hermesPolicy(turn({})), tool, skill)).toMatchObject({ action: 'allow' });
  });

  it('never counts the search of past sessions as private: where Finance was, no turn searches them at all', () => {
    // The owner's own Chat on a box that had Finance, with and without a Finance answer in view: the server sends
    // `pastSessions: false` in both, since what the search finds reaches it too late to mark the reply.
    for (const over of [{ pastSessions: false }, { pastSessions: false, memoryWrites: false }]) {
      const policy = hermesPolicy(DispatchContext.parse({ ...turn({}), ...over }));
      expect(decide(policy, 'session_search')).toMatchObject({
        action: 'block',
        message: FINANCE_SESSIONS_REFUSED,
      });
      expect(matches(policy.privateTools?.tools ?? [], 'session_search')).toBe(false);
      expect(matches(policy.privateTools?.tools ?? [], 'mcp__whombat__finance_overview')).toBe(true);
    }
  });

  it('any other turn keeps memory and its review', () => {
    const policy = hermesPolicy(turn({}));
    expect(policy.review).not.toBe(false);
    expect(decide(policy, 'memory')).toMatchObject({ action: 'allow' });
  });
});

describe('a turn with the owner’s books open runs Finance’s short list (Whombat finance.md)', () => {
  /** Everything that could carry the books out: commands, writes, browser, web, pictures, helpers, to-dos, the Vault. */
  const OUT = [
    'terminal',
    'execute_code',
    'process_manage',
    'Bash',
    'write_file',
    'patch',
    'Edit',
    'MultiEdit',
    'Write',
    'NotebookEdit',
    'todo_list',
    'TodoWrite',
    'delegate_task',
    'Agent',
    'Task',
    'browser_navigate',
    'web_search',
    'web_extract',
    'x_search',
    'WebFetch',
    'WebSearch',
    'vision_analyze',
    'memory',
    'skill_manage',
    'session_search',
    'mcp__vault_bank__read',
    'mcp__whombat__mail_send',
    'mcp__editor_whombat_abcdef01__set_status',
  ];

  it('from its start, when the server says so: Finance’s tools, its replies and local reads only', () => {
    const books = DispatchContext.parse({
      ...turn({ can: ['web.browse', 'browser.use'] }),
      financeTurn: true,
      memoryWrites: false,
    });
    const policy = hermesPolicy(books);
    expect(policy.review).toBe(false);
    for (const tool of OUT)
      expect(decide(policy, tool), tool).toMatchObject({ action: 'block', message: FINANCE_TURN_REFUSED });
    for (const tool of [
      'mcp__whombat__finance_overview',
      'mcp__editor_whombat_abcdef01__finance_post',
      'mcp__whombat__post_message',
      'mcp__whombat__read_conversation',
      'read_file',
      'search_files',
      'Read',
      'Grep',
      'clarify',
    ])
      expect(decide(policy, tool, '/work/books.txt'), tool).toMatchObject({ action: 'allow' });
    // The profile stays out of reach.
    expect(decide(policy, 'read_file', '$HERMES_HOME/sessions/x.json')).toMatchObject({ action: 'block' });
  });

  it('from its first Finance call on otherwise: the same list, kept per call by the plugin and Digger', () => {
    for (const policy of [hermesPolicy(turn({})), hermesPolicy(turn({}), { replyOnly: true })]) {
      const list = policy.privateTools?.allow ?? [];
      expect(policy.privateTools?.refused).toBe(FINANCE_TURN_REFUSED);
      for (const tool of OUT) expect(matches(list, tool), tool).toBe(false);
      for (const tool of [
        'mcp__whombat__finance_post',
        'mcp__whombat__reply_in_thread',
        'read_file',
        'clarify',
      ])
        expect(matches(list, tool), tool).toBe(true);
    }
    // Before that call the turn runs as ever.
    expect(decide(hermesPolicy(turn({})), 'terminal')).toMatchObject({ action: 'allow' });
  });
});

describe('turns started by outside input (outsider isolation)', () => {
  it('keeps Feedback assessments read-only to Whombat tools and optional assessor browser only, with no review', () => {
    const report = turn({ can: ['web.browse', 'browser.use'] }, { feedback: true });
    const policy = hermesPolicy(report);
    expect(policy.review).toBe(false);
    expect(decide(policy, 'mcp__whombat__submit_assessment')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'mcp__editor_whombat_abcdef01__feedback_similar_reports')).toMatchObject({
      action: 'allow',
    });
    for (const tool of [
      'memory',
      'session_search',
      'skills_list',
      'skill_view',
      'skill_manage',
      'terminal',
      'read_file',
      'write_file',
      'Bash',
      'Read',
      'Write',
      'delegate_task',
      'mcp__vault_github__create_issue',
      'mcp__editor_vault_github_0123abcd__create_issue',
      'browser_navigate',
      'browser_exec',
      'web_search',
    ]) {
      expect(decide(policy, tool, '/work/repo/README.md'), tool).toMatchObject({ action: 'block' });
    }
    const looking = hermesPolicy(report, { assessorBrowser: { logins: false } });
    expect(looking.review).toBe(false);
    expect(decide(looking, 'browser_navigate')).toMatchObject({ action: 'allow' });
    expect(decide(looking, 'browser_exec')).toMatchObject({ action: 'block' });
    expect(decide(looking, 'memory')).toMatchObject({ action: 'block' });
    expect(decide(looking, 'terminal')).toMatchObject({ action: 'block' });
  });

  it('blocks personal memory, sessions, skills, Vault, owner browser and owner profile paths on non-assessment outside turns', () => {
    const b = turn({ can: ['browser.use'] });
    const outsideCtx = DispatchContext.parse({
      ...b,
      outside: true,
      dispatch: { ...b.dispatch, trigger: 'automation' },
    });
    const policy = hermesPolicy(outsideCtx, { privateDirs: ['/var/lib/whombat/hermes'] });
    expect(policy.review).toBe(false);
    for (const tool of [
      'memory',
      'session_search',
      'skills_list',
      'skill_view',
      'skill_manage',
      'mcp__vault_github__create_issue',
      'mcp__editor_vault_github_0123abcd__create_issue',
      'browser_navigate',
      'browser_keep_site',
      'browser_exec',
    ]) {
      expect(decide(policy, tool), tool).toMatchObject({ action: 'block' });
    }
    // No skill exemption and no access to either $HERMES_HOME or owner profile path.
    for (const tool of ['read_file', 'write_file', 'Read', 'Edit']) {
      expect(decide(policy, tool, '$HERMES_HOME/skills/deploy/SKILL.md'), tool).toMatchObject({
        action: 'block',
      });
      expect(decide(policy, tool, '/var/lib/whombat/hermes/memories/MEMORY.md'), tool).toMatchObject({
        action: 'block',
      });
      expect(decide(policy, tool, '/var/lib/whombat/hermes/digger/sessions/s1.json'), tool).toMatchObject({
        action: 'block',
      });
    }
    // Whombat tools and working in the outsider task checkout stay allowed.
    expect(decide(policy, 'mcp__whombat__post_message')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'terminal')).toMatchObject({ action: 'allow' });
    expect(decide(policy, 'read_file', '/work/repo/README.md')).toMatchObject({ action: 'allow' });
    expect(hermesPolicy(outsideCtx, { replyOnly: true }).review).toBe(false);
  });
});
