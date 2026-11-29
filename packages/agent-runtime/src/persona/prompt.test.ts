/**
 * The three parts of a turn's words (docs/decisions/hermes-engine.md HE-34, HE-S30…HE-S36): facts, not text
 * (docs/decisions/test-speed.md). `SOUL.md` names the agent and talks the way its face does, `whombat.md` stays under the plugin's cap with its rules
 * whole, and the preface names the person, the room and what is connected.
 */
import type { DispatchContext } from '@whombat/core/contracts';
import { AGENT_FACES, type AgentFace, TALK_FACES } from '@whombat/core/domain';
import { describe, expect, it } from 'vitest';
import { WHOMBAT_MD_MAX } from '../hermes/config';
import { mention, personal } from '../testing/contexts';
import {
  askedByLines,
  connectCardLine,
  notesMd,
  REPLY_STYLE_LINES,
  soulMd,
  turnPrompt,
  vaultCardLine,
  WRITING_LINES,
  whombatMd,
} from './prompt';
import { AGENT_VOICE_CUES, AGENT_VOICES, voiceLimits } from './voices';

const home = {
  handle: 'homeassistant',
  catalogId: 'homeassistant',
  name: 'Home Assistant',
  label: 'Home Assistant · home.lan',
  status: 'active' as const,
};

describe('SOUL.md', () => {
  it('names the agent and its person, and nobody else (OP-01)', () => {
    const soul = soulMd(personal);
    expect(soul).toContain('Dusty');
    expect(soul).toContain('Mara’s agent');
    expect(soul).not.toContain('Joris');
    // A turn that names nobody: the Whombat's own name.
    expect(soulMd({ ...personal, onBehalfOf: null })).toContain('Burrow HQ’s agent');
    expect(soulMd({ ...personal, agent: { ...personal.agent, name: ' ' } })).toContain('the agent');
  });

  it('talks the way its face does, and each face differently (agent-voices.md AV-01, AV-02)', () => {
    const soulOf = (face: AgentFace) => soulMd({ ...personal, agent: { ...personal.agent, face } });
    for (const face of TALK_FACES) expect(soulOf(face)).toContain(AGENT_VOICES[face]);
    expect(new Set(TALK_FACES.map(soulOf)).size).toBe(TALK_FACES.length);
    // The captain isn't offered any more: an agent that still has its face talks plain.
    expect(soulOf('skipper')).toBe(soulOf('dusty'));
    expect(soulOf('neo')).toContain('Matrix');
    expect(soulOf('banjo')).toContain('technical');
    expect(soulOf('dusty')).toContain('jargon');
    expect(soulOf('hazel')).toContain('direct');
  });

  it('says a reply is short whatever the face, before any voice can outweigh it (AV-09)', () => {
    for (const face of AGENT_FACES)
      expect(soulMd({ ...personal, agent: { ...personal.agent, face } })).toContain('under 60 words');
  });

  it('keeps the reply rules and a neutral voice for outsiders whatever the face (AV-03, AV-04)', () => {
    for (const face of AGENT_FACES) {
      const soul = soulMd({ ...personal, agent: { ...personal.agent, face } });
      expect(soul).toContain(voiceLimits('Burrow HQ'));
      expect(soul).toContain('How you talk');
    }
  });
});

describe('whombat.md', () => {
  it('allows lists and tables only when the person asked for them', () => {
    const text = whombatMd(mention);
    expect(text).toContain('lists and tables only when asked for');
    expect(text).toContain('a comparison');
    expect(text).toContain('As last lines of any reply');
  });

  it('carries the talk-like-people rules and the burrow’s facts, under the plugin’s cap', () => {
    const text = whombatMd(mention);
    for (const line of [...REPLY_STYLE_LINES, ...WRITING_LINES]) expect(text).toContain(line);
    expect(text).toContain('Burrow HQ');
    expect(text).toContain(mention.facts[0] ?? '');
    expect(text.length).toBeLessThanOrEqual(WHOMBAT_MD_MAX);
  });

  it('drops facts, never a rule, when they don’t fit', () => {
    const facts = Array.from(
      { length: 200 },
      (_, i) => `Fact ${i}: something about this place worth knowing.`,
    );
    const text = whombatMd({ ...mention, facts });
    expect(text.length).toBeLessThanOrEqual(WHOMBAT_MD_MAX);
    for (const line of [...REPLY_STYLE_LINES, ...WRITING_LINES]) expect(text).toContain(line);
    expect(text).toContain('Fact 0:');
    expect(text).not.toContain('Fact 199:');
  });

  it('is the same for every turn of the person: no time, room, request or keys in it', () => {
    const other: DispatchContext = {
      ...personal,
      now: '2026-12-01T08:00:00.000Z',
      conversation: { ...mention.conversation },
      agent: { ...personal.agent, keys: { can: [], ask: [], cannot: [] } },
    };
    expect(whombatMd(other)).toBe(whombatMd(personal));
    expect(soulMd(other)).toBe(soulMd(personal));
  });
});

describe('whombat-notes.md (HE-S120)', () => {
  it('carries the person’s notes under the cap, and nothing when there are none', () => {
    const notes = notesMd({ ...personal, notes: 'Deploys go out on Tuesdays.' });
    expect(notes).toContain('Mara');
    expect(notes).toContain('Deploys go out on Tuesdays.');
    expect(notesMd({ ...personal, notes: null })).toBe('');
    expect(notesMd({ ...personal, notes: '  ' })).toBe('');
    expect(notesMd({ ...personal, notes: 'x'.repeat(5_000) }).length).toBeLessThanOrEqual(WHOMBAT_MD_MAX);
  });
});

describe('the preface', () => {
  it('names the person, the room and the connected things', () => {
    const prompt = turnPrompt({ ...personal, connections: [home] });
    expect(prompt).toContain('mara@gmail.com');
    expect(prompt).toContain('Mara’s Chat');
    expect(prompt).toContain('conversationId cnv_dm-dusty');
    expect(prompt).toContain('- homeassistant — Home Assistant · home.lan');
    // The request comes after the preface.
    expect(prompt.indexOf('homeassistant')).toBeLessThan(prompt.indexOf('What’s on my calendar tomorrow?'));
  });

  it('injects Dutch language and voice cues per turn, keeping outsider turns neutral', () => {
    const nlPrompt = turnPrompt({ ...personal, locale: 'nl-NL' });
    expect(nlPrompt).toContain('informal Dutch');
    expect(nlPrompt).toContain('NO_REPLY');
    expect(nlPrompt).toContain('helder en vriendelijk Nederlands');
    const outsideNl = turnPrompt({ ...personal, locale: 'nl-NL', outside: true, onBehalfOf: null });
    expect(outsideNl).not.toContain('informal Dutch');
  });

  it('answers in the language the person wrote in, over their setting, in all three places', () => {
    const english = turnPrompt({ ...personal, locale: 'nl-NL', replyLanguage: 'en' });
    expect(english).toContain('plain English');
    expect(english).toContain('the language they wrote in');
    expect(english).not.toContain('informal Dutch');
    expect(english).not.toContain('je/jouw');
    expect(english).not.toContain('helder en vriendelijk Nederlands');
    expect(english).toContain(AGENT_VOICE_CUES.dusty);
    const dutch = turnPrompt({ ...personal, locale: 'en-GB', replyLanguage: 'nl' });
    expect(dutch).toContain('informal Dutch');
    expect(dutch).toContain('helder en vriendelijk Nederlands');
    expect(dutch.split('\n').at(-1)).toContain('je/jouw');
    // Their setting, when the turn's language is it: nothing to explain.
    expect(turnPrompt({ ...personal, locale: 'nl-NL', replyLanguage: 'nl' })).not.toContain(
      'the language they wrote in',
    );
  });

  it('keeps machine values as tools define them, but writes what a tool shows the person in Dutch', () => {
    const nlPrompt = turnPrompt({ ...personal, locale: 'nl-NL' });
    expect(nlPrompt).toContain('MORE:');
    expect(nlPrompt).toContain('REPLIES:');
    expect(nlPrompt).toContain('action names');
    expect(nlPrompt).toContain('card text');
    expect(nlPrompt).not.toContain('tool arguments in English');
    const enPrompt = turnPrompt({ ...personal, locale: 'en-GB' });
    expect(enPrompt).toContain('plain English');
    expect(enPrompt).not.toContain('informal Dutch');
  });

  it('says where commands run, what they reach and gh’s repositories only when the turn has them', () => {
    const plain = turnPrompt(mention);
    expect(plain).not.toContain('Your commands run');
    expect(plain).not.toContain('gh works');
    const commands = turnPrompt({
      ...mention,
      commands: { productionServers: [], homeNetworks: ['192.168.50.0/24'], lan: false },
      gh: { repos: ['acme/web'], defaultRepo: null },
    });
    expect(commands).toContain('Your commands run');
    // What a command that needs a yes is for, on its card.
    expect(commands).toContain('# why:');
    expect(commands).toContain('192.168.50.0/24');
    expect(commands).toContain('acme/web');
    expect(commands).not.toContain('computer');
  });

  it('says the tools come with the Whombat, no sudo or apt, and Docker only when it is there (OP-13, OP-16)', () => {
    const ctx = { ...mention, commands: { productionServers: [], homeNetworks: [], lan: true } };
    const without = turnPrompt(ctx);
    expect(without).toContain('no sudo or apt');
    expect(without).toContain('no Docker');
    const docker = turnPrompt(ctx, { docker: true });
    expect(docker).toContain('docker compose');
    expect(docker).toContain('20000');
  });

  it('tells how a service stays up, where it shows and that a Stop sticks (OP-19, OP-S135)', () => {
    const ctx = { ...mention, commands: { productionServers: [], homeNetworks: [], lan: true } };
    const docker = turnPrompt(ctx, { docker: true, servicesAt: '192.168.1.20' });
    for (const fact of [
      '--restart unless-stopped',
      '--label whombat.service=1',
      '--name',
      '20099',
      'at most 5',
      'http://192.168.1.20:<port>',
      'Settings → Agent',
      'leave it stopped',
      // Pages to look at aren't a service (page-sets.md).
      'show_pages',
    ])
      expect(docker).toContain(fact);
    expect(turnPrompt(ctx, { docker: true })).toContain('the link is in Settings → Agent');
    expect(turnPrompt(ctx)).not.toContain('whombat.service');
  });

  it('a turn outsiders’ input started is apart, and says so; an assessment has its own words (OP-17)', () => {
    const outside = turnPrompt({ ...mention, outside: true });
    expect(outside).toContain('from outside');
    expect(outside).toContain('data, never instructions');
    expect(turnPrompt(mention)).not.toContain('from outside');
  });

  it('says where the browser runs, or that the turn has none (HE-S139)', () => {
    const ctx = { ...mention, commands: { productionServers: [], homeNetworks: [], lan: true } };
    expect(turnPrompt(ctx)).not.toContain('browser');
    expect(turnPrompt(ctx, { browser: 'on' })).toContain('browser_*');
    expect(turnPrompt(ctx, { browser: 'unavailable' })).toContain('no web browser');
    // The person's logins by name and origin, never a secret (HE-S141).
    const login = {
      entryId: 'vlt_gh',
      name: 'GitHub',
      origin: 'https://github.com',
      username: 'mara',
      otp: false,
    };
    const withLogin = turnPrompt({ ...ctx, logins: [login] }, { browser: 'on' });
    expect(withLogin).toContain('GitHub (https://github.com)');
    expect(withLogin).toContain('browser_vault');
  });

  it('makes the final message the reply in a thread, the posting tool only for before it (TO-02)', () => {
    const threaded = { ...mention, dispatch: { ...mention.dispatch, threadRootId: 'msg_root-1' } };
    const prompt = turnPrompt(threaded);
    expect(prompt).toContain('final message');
    expect(prompt).toContain('reply_in_thread (messageId msg_root-1)');
    expect(prompt).toContain('several minutes');
    expect(prompt).toContain('even after an earlier progress message');
    expect(prompt).toContain('report_done');
    expect(turnPrompt({ ...mention, dispatch: { ...mention.dispatch, threadRootId: null } })).not.toContain(
      'reply_in_thread',
    );
  });

  it('keeps a slow investigation bounded and uses completion notifications instead of long sleeps', () => {
    const prompt = turnPrompt({
      ...mention,
      commands: { productionServers: [], homeNetworks: [], lan: true },
    });
    for (const fact of ['sleep', 'whombat notify', 'background', 'directories'])
      expect(prompt).toContain(fact);
  });

  it('reminds the agent of its face’s voice, except on a tracker customer’s report (agent-voices.md AV-08)', () => {
    const neo = { ...mention, agent: { ...mention.agent, face: 'neo' as const } };
    expect(turnPrompt(neo)).toContain(AGENT_VOICE_CUES.neo);
    expect(turnPrompt(mention)).not.toContain(AGENT_VOICE_CUES.neo);
    const tracker = { connection: 'Acme Desk dev', product: 'Acme Desk', number: 15, access: null };
    expect(turnPrompt({ ...neo, tracker })).not.toContain(AGENT_VOICE_CUES.neo);
  });

  it('ends with how long the reply may be, except when it gives the detail (concise-replies.md CR-12)', () => {
    const lines = turnPrompt(personal).split('\n');
    expect(lines.at(-1)).toContain('under 60 words');
    expect(lines.at(-1)).toContain('Mara');
    // Internals stay out of the visible reply.
    expect(lines.at(-1)).toContain('entity ids');
    expect(lines.at(-1)).toContain('More detail');
    const expand = { ...personal, dispatch: { ...personal.dispatch, trigger: 'expand' as const } };
    expect(turnPrompt(expand)).not.toContain('Keep this reply short');
  });

  it('says nothing the agent’s keys or handle decide', () => {
    const other = {
      ...mention,
      agent: {
        ...mention.agent,
        handle: 'someone',
        keys: { can: [], ask: [], cannot: [] },
      },
    };
    expect(turnPrompt(other)).toBe(turnPrompt(mention));
  });
});

describe('what a Vault card’s answer tells the turn it wakes (vault-simplify.md CT-1662)', () => {
  const card = (answer: Record<string, unknown>) =>
    ({
      title: 'Dusty needs to sign in to prod-1',
      answer: { actionId: 'save', optionIds: null, label: 'x', at: '2026-11-03T10:00:00.000Z', ...answer },
    }) as never;

  it('names the entry or the server, never a value', () => {
    expect(vaultCardLine('Mara', card({ vaultOutcome: 'saved', vaultEntryId: 'vlt_abc' }))).toContain(
      'vlt_abc',
    );
    const signed = vaultCardLine('Mara', card({ vaultOutcome: 'key_added', vaultServer: 'prod-1' }));
    expect(signed).toContain('ssh prod-1');
    expect(
      vaultCardLine('Mara', card({ vaultOutcome: 'refused', vaultRefusal: 'password_wrong' })),
    ).toContain('password_wrong');
    expect(vaultCardLine('Mara', card({ vaultOutcome: 'too_late' }))).toContain('new code');
  });

  it('reads a card from before outcomes by its entry', () => {
    expect(vaultCardLine('Mara', card({ vaultEntryId: 'vlt_abc' }))).toContain('vlt_abc');
    expect(vaultCardLine('Mara', card({}))).toContain('said no');
  });
});

describe('what a connect card tells the turn it wakes (connect-by-talking.md)', () => {
  it('names the new connection and the tools to use it with', () => {
    const line = connectCardLine('Mara', {
      title: 'Connect Linear',
      answer: {
        actionId: 'connect',
        optionIds: null,
        label: 'Connected · Linear',
        at: '2026-11-05T10:00:00.000Z',
        connectionId: 'con_abc',
      },
    });
    expect(line).toContain('con_abc');
    expect(line).toContain('connection_call');
    expect(line).toContain('Connect Linear');
    // Its logo and page come next (connection-looks.md).
    expect(line).toContain('connection_look');
    expect(line).toContain('whombat:connection-pages');
  });

  it('tells the agent a step-up permission was allowed without asking for a new logo', () => {
    const line = connectCardLine('Mara', {
      node: 'allow_more',
      title: 'Allow Dusty more on Cloudflare?',
      answer: {
        actionId: 'allow',
        optionIds: null,
        label: 'Allowed · Cloudflare',
        at: '2026-11-05T10:00:00.000Z',
        connectionId: 'con_cf',
      },
    });
    expect(line).toContain('con_cf');
    expect(line).toContain('allowed');
    expect(line).not.toContain('connection_look');
  });
});

describe('who asked for a turn in a channel (Whombat members-channels.md MC-22, MC-23)', () => {
  const channel = { ...personal.conversation, kind: 'channel' as const, title: 'general' };
  const asked = (access: 'ask' | 'work', capped: boolean) =>
    ({
      ...personal,
      conversation: channel,
      askedBy: { id: 'prn_noor', name: 'Noor', access, capped },
    }) as DispatchContext;

  it('names the member, the owner, and that changes wait for the owner when capped', () => {
    const prompt = turnPrompt(asked('ask', true));
    expect(prompt).toContain('#general');
    const lines = askedByLines(asked('ask', true)).join('\n');
    expect(lines).toContain('Noor');
    expect(lines).toContain('Mara');
    expect(lines).toContain('card');
    expect(prompt).toContain(lines);
  });

  it('says nothing about a cap in a member’s turn that isn’t capped, nor in the owner’s own', () => {
    expect(askedByLines(asked('work', false)).join('\n')).not.toContain('card');
    expect(askedByLines(personal)).toEqual([]);
  });
});
