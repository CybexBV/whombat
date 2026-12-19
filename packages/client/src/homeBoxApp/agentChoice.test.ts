import { AssistantChoiceOutput, HOME_ASSISTANT_CHOICE_MINOR } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  createHomeAgentChoices,
  type HomeAgentTarget,
  homeAgentCheck,
  homeAgentChoiceOfLink,
  homeAgentChoiceToCarry,
  homeAgentChoiceWhere,
  homeAgentLinkOfChoice,
  homeAgentVerdict,
} from './agentChoice';
import { createFakeAssistantChoiceBox } from './agentChoiceFake';
import { homeAgentDiscovery, resolveHomeAgent } from './agentDiscovery';
import {
  HOME_AGENT_FIRST_RIGHTS,
  type HomeAgentLink,
  type HomeAgentPin,
  memoryHomeAgentLinkStore,
} from './agentLink';
import { createFakeHomeApp } from './fake';
import { LINDEN, OFFICE, STUDIO } from './fakeAgentWhombats';

const AT = '2026-12-19T10:00:00.000Z';
const MARA = 'hp_maraokaforaaaaaa';
const key = { home: LINDEN, person: MARA };
const pin: HomeAgentPin = {
  device: 'dev_office',
  appliance: OFFICE,
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
};
const office: HomeAgentTarget = {
  device: 'dev_office',
  appliance: OFFICE,
  account: 'acc_mara',
  assistant: 'prn_dusty',
};
const chosen = (rights = HOME_AGENT_FIRST_RIGHTS, p = pin): Extract<HomeAgentLink, { kind: 'chosen' }> => ({
  kind: 'chosen',
  pin: p,
  rights,
  at: AT,
});
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the choice between the device’s words and the Home box’s', () => {
  it('sends ids, fitted names and rights, and nothing for a pin no Whombat would give', () => {
    expect(homeAgentChoiceOfLink({ kind: 'unset' })).toEqual({ kind: 'unset' });
    expect(homeAgentChoiceOfLink({ kind: 'off', at: null })).toEqual({ kind: 'off' });
    const long = `  Office\u0007 upstairs\n${'x'.repeat(120)}`;
    const sent = homeAgentChoiceOfLink(
      chosen({ read: false, suggest: true, control: true }, { ...pin, name: long, assistantName: ' \n ' }),
    );
    expect(sent).toMatchObject({
      kind: 'chosen',
      pin: { device: 'dev_office', appliance: OFFICE, assistantName: null },
      rights: { read: false, suggest: false, control: false },
    });
    if (sent?.kind !== 'chosen') throw new Error('not chosen');
    expect(sent.pin.name.startsWith('Office upstairs x')).toBe(true);
    expect(sent.pin.name.length).toBeLessThanOrEqual(80);
    expect(
      homeAgentChoiceOfLink(chosen(HOME_AGENT_FIRST_RIGHTS, { ...pin, appliance: 'peer_office' })),
    ).toBeNull();
    expect(homeAgentLinkOfChoice({ kind: 'chosen', pin, rights: HOME_AGENT_FIRST_RIGHTS, at: AT })).toEqual(
      chosen(),
    );
  });

  it('keeps it on the Home box for an owner or admin from 2.47, else on the device, and knows nothing without a session', () => {
    const open = (role: 'owner' | 'admin' | 'member', minor = HOME_ASSISTANT_CHOICE_MINOR) =>
      ({
        phase: 'open',
        you: { person: MARA, name: 'Mara', role },
        route: 'home_network',
        api: { major: 2, minor },
        reach: null,
      }) as const;
    expect(homeAgentChoiceWhere(open('owner'), MARA)).toBe('home');
    expect(homeAgentChoiceWhere(open('admin'), MARA)).toBe('home');
    expect(homeAgentChoiceWhere(open('member'), MARA)).toBe('device');
    expect(homeAgentChoiceWhere(open('owner', HOME_ASSISTANT_CHOICE_MINOR - 1), MARA)).toBe('device');
    expect(homeAgentChoiceWhere(open('owner'), 'hp_somebodyelseaaaa')).toBeNull();
    expect(homeAgentChoiceWhere({ phase: 'connecting' }, MARA)).toBeNull();
  });

  it('carries a chosen Whombat or off to the Home box the first time, never nothing chosen or skip', () => {
    expect(homeAgentChoiceToCarry(chosen())).toEqual(chosen());
    expect(homeAgentChoiceToCarry({ kind: 'off', at: null })).toEqual({ kind: 'off', at: null });
    expect(homeAgentChoiceToCarry({ kind: 'skipped', at: AT })).toBeNull();
    expect(homeAgentChoiceToCarry({ kind: 'unset' })).toBeNull();
    // A pin the Home box can't keep is carried as switched off, not as nothing chosen.
    expect(homeAgentChoiceToCarry(chosen(HOME_AGENT_FIRST_RIGHTS, { ...pin, account: 'nope' }))).toEqual({
      kind: 'off',
      at: AT,
    });
  });
});

describe('the choice the Home box keeps, on each of the person’s devices', () => {
  it('reads it when the owner’s session opens, and writes it only over the revision seen', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const web = box.device({ person: MARA });
    const choices = createHomeAgentChoices(web.connection);
    expect(choices.view(MARA)).toMatchObject({ where: 'home', record: null });
    await flush();
    expect(choices.view(MARA)).toEqual({
      where: 'home',
      record: { link: { kind: 'unset' }, revision: null },
      fresh: true,
      failed: false,
    });
    const saved = await choices.write(MARA, chosen(), null);
    expect(saved).toMatchObject({ kind: 'saved', record: { link: { kind: 'chosen', pin } } });
    if (saved.kind !== 'saved') throw new Error('not saved');
    expect(saved.record.revision).not.toBeNull();
    // A write over what it saw before is stale, and the view shows what the Home box holds.
    const stale = await choices.write(MARA, { kind: 'off', at: null }, null);
    expect(stale).toMatchObject({ kind: 'stale', record: { revision: saved.record.revision } });
    expect(box.choices.held(MARA).choice.kind).toBe('chosen');
  });

  it('shows a change made on the phone at once on the website, and a check reads it again anyway', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const web = createHomeAgentChoices(box.device({ person: MARA }).connection);
    const phoneDevice = box.device({ person: MARA });
    const phone = createHomeAgentChoices(phoneDevice.connection);
    await flush();
    const picked = await web.write(MARA, chosen(), null);
    await flush();
    const seen = phone.view(MARA);
    expect(seen).toMatchObject({ where: 'home', record: { link: { kind: 'chosen' } } });
    if (seen.where !== 'home' || !seen.record || picked.kind !== 'saved') throw new Error('not read');
    expect(seen.record.revision).toBe(picked.record.revision);
    expect((await phone.write(MARA, { kind: 'off', at: null }, seen.record.revision)).kind).toBe('saved');
    await flush();
    expect(web.view(MARA)).toMatchObject({ record: { link: { kind: 'off' } } });
  });

  it('never reads as the device’s own or as nothing chosen while the Home box’s word is away', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const web = box.device({ person: MARA });
    const choices = createHomeAgentChoices(web.connection);
    await flush();
    await choices.write(MARA, chosen(), null);
    web.close();
    // The last word stays shown, but not as fresh; checks ask again and find no answer.
    expect(choices.view(MARA)).toMatchObject({
      where: 'home',
      fresh: false,
      record: { link: { kind: 'chosen' } },
    });
    const local = memoryHomeAgentLinkStore();
    expect(await homeAgentCheck({ key, local, choices, target: office, need: { topic: 'device' } })).toEqual({
      ok: false,
      why: 'offline',
    });
    // A device that never heard from the Home box knows nothing.
    const fresh = box.device({ person: MARA });
    fresh.close();
    expect(createHomeAgentChoices(fresh.connection).view(MARA)).toEqual({ where: 'unknown' });
    web.open();
    await flush();
    expect(choices.view(MARA)).toMatchObject({ where: 'home', fresh: true });
  });

  it('knows a write whose answer was lost when it reads it back, and keeps no older answer over a newer one', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const web = box.device({ person: MARA });
    const choices = createHomeAgentChoices(web.connection);
    await flush();
    web.dropNext();
    expect((await choices.write(MARA, { kind: 'skipped', at: AT }, null)).kind).toBe('offline');
    expect(box.choices.held(MARA).revision).toBeNull();
    // Written, but the answer was lost: the same write again finds it there and counts as saved, not stale.
    web.loseNext();
    expect((await choices.write(MARA, { kind: 'off', at: null }, null)).kind).toBe('offline');
    expect((await choices.write(MARA, { kind: 'off', at: null }, null)).kind).toBe('saved');
    // A read answered before a later write, and arriving after it, doesn't put the older choice back.
    const off = box.choices.held(MARA).revision;
    const release = web.holdNext();
    const slowRead = choices.read(MARA);
    expect((await choices.write(MARA, chosen(), off)).kind).toBe('saved');
    release();
    expect(await slowRead).toMatchObject({ ok: true, record: { link: { kind: 'off' } } });
    expect(choices.view(MARA)).toMatchObject({ record: { link: { kind: 'chosen' } } });
  });

  it('leaves a member’s choice and an older Home box’s to the device', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const member = createHomeAgentChoices(box.device({ person: MARA, role: 'member' }).connection);
    const older = createHomeAgentChoices(
      box.device({ person: MARA, minor: HOME_ASSISTANT_CHOICE_MINOR - 1 }).connection,
    );
    await flush();
    expect(member.view(MARA)).toEqual({ where: 'device' });
    expect(older.view(MARA)).toEqual({ where: 'device' });
    expect((await member.write(MARA, { kind: 'off', at: null }, null)).kind).toBe('device');
    const local = memoryHomeAgentLinkStore();
    local.put(key, chosen());
    expect(
      await homeAgentCheck({ key, local, choices: older, target: office, need: { topic: 'device' } }),
    ).toMatchObject({ ok: true, where: 'device', manual: false });
  });
});

describe('the check at the moment Home goes on', () => {
  it('never treats an unsaved upgrade from Off or a specific Whombat as manual Ask', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const choices = createHomeAgentChoices(box.device({ person: MARA }).connection);
    const local = memoryHomeAgentLinkStore();
    const check = () => homeAgentCheck({ key, local, choices, target: office, need: { topic: 'device' } });
    local.put(key, { kind: 'off', at: AT });
    expect(await check()).toEqual({ ok: false, why: 'off' });
    local.put(key, chosen());
    expect(await check()).toEqual({ ok: false, why: 'stale' });
    // Once a person explicitly chooses manual on Home, that decision supersedes the old device.
    await choices.write(MARA, { kind: 'unset' }, null);
    expect(await check()).toMatchObject({ ok: true, manual: true, where: 'home' });
  });

  it('reads the Home box again every time, and counts a revocation from another device at once', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const webDevice = box.device({ person: MARA });
    const web = createHomeAgentChoices(webDevice.connection);
    await flush();
    await web.write(MARA, chosen(), null);
    const local = memoryHomeAgentLinkStore();
    const share = await homeAgentCheck({
      key,
      local,
      choices: web,
      target: office,
      need: { topic: 'device' },
    });
    expect(share).toMatchObject({ ok: true, where: 'home', manual: false });
    if (!share.ok) throw new Error('refused');
    const reads = webDevice.calls.filter((c) => c === 'assistant.choice:read').length;
    // The phone switches it off; the website hasn't heard yet (no live message), and the check still sees it.
    box.choices.answer(
      { person: MARA, role: 'owner' },
      { action: 'set', revision: box.choices.held(MARA).revision, choice: { kind: 'off' } },
      HOME_ASSISTANT_CHOICE_MINOR,
    );
    expect(
      await homeAgentCheck({
        key,
        local,
        choices: web,
        target: office,
        need: { apply: 'rule' },
        since: share.revision,
      }),
    ).toEqual({ ok: false, why: 'off' });
    expect(webDevice.calls.filter((c) => c === 'assistant.choice:read').length).toBe(reads + 1);
  });

  it('refuses another Whombat or assistant, a right not given, and a review the choice changed under', () => {
    const rev = 'r1';
    expect(homeAgentVerdict(chosen(), 'home', rev, office, { topic: 'device' })).toMatchObject({ ok: true });
    expect(
      homeAgentVerdict(chosen(), 'home', rev, { ...office, assistant: 'prn_other' }, { extra: true }),
    ).toEqual({
      ok: false,
      why: 'other',
    });
    expect(
      homeAgentVerdict(chosen(), 'home', rev, { ...office, device: 'dev_other' }, { extra: true }),
    ).toEqual({
      ok: false,
      why: 'other',
    });
    expect(homeAgentVerdict(chosen(), 'home', rev, office, { apply: 'control' })).toEqual({
      ok: false,
      why: 'right',
    });
    expect(homeAgentVerdict(chosen(), 'home', 'r2', office, { topic: 'rule' }, rev)).toEqual({
      ok: false,
      why: 'stale',
    });
    expect(homeAgentVerdict({ kind: 'unset' }, 'home', 'none', office, { apply: 'control' })).toMatchObject({
      ok: true,
      manual: true,
    });
  });

  it('on the device, reads its own store at that moment and sees a change since the first check', async () => {
    const local = memoryHomeAgentLinkStore();
    local.put(key, chosen());
    const first = await homeAgentCheck({ key, local, target: office, need: { topic: 'device' } });
    expect(first).toMatchObject({ ok: true, where: 'device' });
    if (!first.ok) throw new Error('refused');
    local.put(key, chosen({ read: true, suggest: false, control: false }));
    expect(
      await homeAgentCheck({ key, local, target: office, need: { topic: 'device' }, since: first.revision }),
    ).toEqual({ ok: false, why: 'stale' });
    expect(await homeAgentCheck({ key, local, target: office, need: { topic: 'rule' } })).toEqual({
      ok: false,
      why: 'right',
    });
  });

  it('knows nothing for another home or another person’s session', async () => {
    const box = createFakeAssistantChoiceBox({ box: LINDEN });
    const choices = createHomeAgentChoices(box.device({ person: 'hp_somebodyelseaaaa' }).connection);
    const local = memoryHomeAgentLinkStore();
    expect(await homeAgentCheck({ key, local, choices, target: office, need: { topic: 'device' } })).toEqual({
      ok: false,
      why: 'unknown',
    });
    expect(
      await homeAgentCheck({
        key: { ...key, home: STUDIO },
        local,
        choices,
        target: office,
        need: { topic: 'device' },
      }),
    ).toEqual({ ok: false, why: 'unknown' });
  });
});

describe('the made-up Home box', () => {
  it('keeps each owner’s and admin’s choice as Home API 2.47 says, and nobody else’s', async () => {
    const owner = createFakeHomeApp();
    const choices = createHomeAgentChoices(owner.connection);
    const person = owner.session.state();
    if (person.state !== 'open') throw new Error('closed');
    await flush();
    expect(choices.view(person.you.person)).toMatchObject({ where: 'home', record: { revision: null } });
    expect((await choices.write(person.you.person, chosen(), null)).kind).toBe('saved');
    expect((await choices.write(person.you.person, { kind: 'off', at: null }, null)).kind).toBe('stale');
    const read = await owner.session.call('assistant.choice', { action: 'read' });
    expect(AssistantChoiceOutput.parse(read)).toMatchObject({ status: 'choice', choice: { kind: 'chosen' } });
    await expect(
      createFakeHomeApp({ as: 'member' }).session.call('assistant.choice', { action: 'read' }),
    ).rejects.toMatchObject({ error: { code: 'not_allowed', need: 'admin' } });
    await expect(
      createFakeHomeApp({ minor: HOME_ASSISTANT_CHOICE_MINOR - 1 }).session.call('assistant.choice', {
        action: 'read',
      }),
    ).rejects.toMatchObject({ error: { code: 'unknown_call' } });
  });
});

describe('a chosen Whombat a phone only knows from its passkey list', () => {
  it('reads as one to connect by its exact PeerId, never as ready', () => {
    const phone = homeAgentDiscovery({
      sources: [],
      passkey: {
        record: { appliances: [OFFICE], credentialId: 'cred', revision: 1 },
        places: [],
      } as unknown as Parameters<typeof homeAgentDiscovery>[0]['passkey'],
    });
    expect(resolveHomeAgent(chosen(), phone)).toMatchObject({
      kind: 'closed',
      candidate: { appliance: OFFICE, device: null },
    });
    const other = homeAgentDiscovery({
      sources: [],
      passkey: {
        record: { appliances: [STUDIO], credentialId: 'cred', revision: 1 },
        places: [],
      } as unknown as Parameters<typeof homeAgentDiscovery>[0]['passkey'],
    });
    expect(resolveHomeAgent(chosen(), other).kind).toBe('missing');
  });
});
