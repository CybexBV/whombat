/**
 * Examples of Home API 2.47 (`assistant-choice.ts`): Mara, the owner, picks her Office Whombat for Linden Lane on the
 * website, lets it set things, and later switches it off on her phone. The ids, revisions and times are invented.
 * `examples.ts` puts these with the rest.
 */

const PICKED = '2026-12-19T10:00:00+01:00';
const ALLOWED = '2026-12-19T10:05:00+01:00';
const OFF = '2026-12-19T18:30:00+01:00';

export const ASSISTANT_CHOICE_REFS = {
  picked: '5d0c6a1e9b8f47213c2e4a6b8d0f1e3a',
  control: '7b9d1f3a5c7e90214365a7b9cbdef012',
  off: 'e1f2a3b4c5d60718293a4b5c6d7e8f90',
  manual: '0a1b2c3d4e5f60718293a4b5c6d7e8f9',
} as const;

const pin = {
  device: 'dev_office',
  appliance: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
} as const;
const firstRights = { read: true, suggest: true, control: false } as const;
const allRights = { read: true, suggest: true, control: true } as const;

/** Every kind of answer of `assistant.choice`, with the input that asks it. */
export const ASSISTANT_CHOICE_EXAMPLES = {
  /** Nothing written yet: Ask lets Mara pick each time. */
  nothing: {
    input: { action: 'read' },
    output: { status: 'choice', revision: null, choice: { kind: 'unset' } },
  },
  /** On the website she picks Office: it may read and suggest. */
  pick: {
    input: { action: 'set', revision: null, choice: { kind: 'chosen', pin, rights: firstRights } },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.picked,
      choice: { kind: 'chosen', pin, rights: firstRights, at: PICKED },
    },
  },
  /** Her phone reads the same choice. */
  read: {
    input: { action: 'read' },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.picked,
      choice: { kind: 'chosen', pin, rights: firstRights, at: PICKED },
    },
  },
  /** She lets it suggest settings too. */
  control: {
    input: {
      action: 'set',
      revision: ASSISTANT_CHOICE_REFS.picked,
      choice: { kind: 'chosen', pin, rights: allRights },
    },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.control,
      choice: { kind: 'chosen', pin, rights: allRights, at: ALLOWED },
    },
  },
  /** On her phone she switches the assistant off for this home. */
  off: {
    input: { action: 'set', revision: ASSISTANT_CHOICE_REFS.control, choice: { kind: 'off' } },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.off,
      choice: { kind: 'off', at: OFF },
    },
  },
  /** A tab that still showed the first pick tries to skip: nothing is written, and it reads that it is off. */
  stale: {
    input: { action: 'set', revision: ASSISTANT_CHOICE_REFS.picked, choice: { kind: 'skipped' } },
    output: {
      status: 'stale',
      revision: ASSISTANT_CHOICE_REFS.off,
      choice: { kind: 'off', at: OFF },
    },
  },
  /** What the Home box couldn't read back reads as off until she chooses again. */
  unreadable: {
    input: { action: 'read' },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.off,
      choice: { kind: 'off', at: null },
    },
  },
  /** Back to picking each time. */
  manual: {
    input: { action: 'set', revision: ASSISTANT_CHOICE_REFS.off, choice: { kind: 'unset' } },
    output: {
      status: 'choice',
      revision: ASSISTANT_CHOICE_REFS.manual,
      choice: { kind: 'unset' },
    },
  },
} as const;

export const ASSISTANT_CHOICE_CALL_EXAMPLES = {
  'assistant.choice': ASSISTANT_CHOICE_EXAMPLES.read,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const ASSISTANT_CHOICE_REFUSED = [
  { call: 'assistant.choice', input: {}, why: 'an action' },
  {
    call: 'assistant.choice',
    input: { action: 'read', person: 'hp_teolindqvistaaaa' },
    why: 'only your own',
  },
  {
    call: 'assistant.choice',
    input: { action: 'set', choice: { kind: 'off' } },
    why: 'a write names the revision read',
  },
  {
    call: 'assistant.choice',
    input: { action: 'set', revision: 'ABC', choice: { kind: 'off' } },
    why: 'a revision as the Home box made it',
  },
  {
    call: 'assistant.choice',
    input: { action: 'set', revision: null, choice: { kind: 'off', at: OFF } },
    why: 'the Home box says when',
  },
  {
    call: 'assistant.choice',
    input: {
      action: 'set',
      revision: null,
      choice: { kind: 'chosen', pin, rights: { read: false, suggest: false, control: true } },
    },
    why: 'each right needs the one before it',
  },
  {
    call: 'assistant.choice',
    input: {
      action: 'set',
      revision: null,
      choice: { kind: 'chosen', pin: { ...pin, token: 'secret' }, rights: firstRights },
    },
    why: 'ids and names only',
  },
  {
    call: 'assistant.choice',
    input: {
      action: 'set',
      revision: null,
      choice: { kind: 'chosen', pin: { ...pin, appliance: 'peer_office' }, rights: firstRights },
    },
    why: 'a Whombat by its PeerId',
  },
  {
    call: 'assistant.choice',
    input: {
      action: 'set',
      revision: null,
      choice: { kind: 'chosen', pin: { ...pin, name: ' Office\n' }, rights: firstRights },
    },
    why: 'a name on one line, trimmed',
  },
] as const satisfies readonly { call: 'assistant.choice'; input: unknown; why: string }[];
