/**
 * Examples of Home API 2.47 (`assistant-host.ts`): Ivo, the owner, looks at the assistant on the Home box and
 * approves steps of its life at home. The revisions, codes and every time are invented, and no host was asked.
 * `examples.ts` puts these with the rest.
 */

const REPORTED = '2026-12-19T10:00:00+01:00';
const ENDS = '2026-12-19T10:07:00+01:00';

export const ASSISTANT_HOST_REFS = {
  available: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
  running: '9a8b7c6d5e4f30211203f4e5d6c7b8a9',
  changed: 'c4d5e6f708192a3b4c5d6e7f8091a2b3',
  code: '482915',
} as const;

const DOWNLOADS = { ownLink: true, direct: false } as const;

const available = {
  status: 'host',
  revision: ASSISTANT_HOST_REFS.available,
  state: 'available',
  reasons: [],
  failure: null,
  internet: true,
  downloads: DOWNLOADS,
  offers: ['install'],
  pending: null,
  reported: REPORTED,
} as const;

const install = {
  action: 'authorize',
  purpose: 'install',
  revision: ASSISTANT_HOST_REFS.available,
  disclosure: 1,
  internet: true,
} as const;
const stop = { action: 'authorize', purpose: 'stop', revision: ASSISTANT_HOST_REFS.running } as const;

/** Every kind of answer of `assistant.host`, with the input that asks it. */
export const ASSISTANT_HOST_EXAMPLES = {
  /** The hardware can run it and it isn't installed: Ivo may approve installing it. */
  available: { input: { action: 'status' }, output: available },
  /** Too little memory and storage: nothing to approve. */
  unsupported: {
    input: { action: 'status' },
    output: {
      ...available,
      revision: ASSISTANT_HOST_REFS.changed,
      state: 'unsupported',
      reasons: ['memory', 'storage'],
      internet: false,
      offers: [],
    },
  },
  /** No report from the host yet, or one that can't be read. */
  unknown: {
    input: { action: 'status' },
    output: {
      ...available,
      revision: null,
      state: 'unknown',
      internet: false,
      offers: [],
      reported: null,
    },
  },
  /** Running, with Ivo's approval to stop it waiting at the box: its step and end, never its code. */
  running: {
    input: { action: 'status' },
    output: {
      ...available,
      revision: ASSISTANT_HOST_REFS.running,
      state: 'running',
      offers: ['stop', 'disable'],
      pending: { purpose: 'stop', expires: ENDS },
    },
  },
  /** The download failed: Ivo may retry or clear the failed setup. */
  failed: {
    input: { action: 'status' },
    output: {
      ...available,
      revision: ASSISTANT_HOST_REFS.changed,
      state: 'failed',
      failure: 'download',
      offers: ['install', 'discard'],
    },
  },
  /** Ivo approved installing it, internet use as shown: the code to type at the box. */
  install: {
    input: install,
    output: {
      status: 'authorized',
      purpose: 'install',
      code: ASSISTANT_HOST_REFS.code,
      expires: ENDS,
      attempts: 5,
      revision: ASSISTANT_HOST_REFS.available,
    },
  },
  stop: {
    input: stop,
    output: {
      status: 'authorized',
      purpose: 'stop',
      code: '073361',
      expires: ENDS,
      attempts: 5,
      revision: ASSISTANT_HOST_REFS.running,
    },
  },
  /** Through the box's own Link or a Whombat: nothing is read and no code is made. */
  route: { input: install, output: { status: 'refused', why: 'route', revision: null } },
  unknown_report: { input: install, output: { status: 'refused', why: 'unknown', revision: null } },
  /** The host reported since Ivo looked. */
  stale: {
    input: install,
    output: { status: 'refused', why: 'stale', revision: ASSISTANT_HOST_REFS.changed },
  },
  /** Starting what is running. */
  notOffered: {
    input: { action: 'authorize', purpose: 'start', revision: ASSISTANT_HOST_REFS.running },
    output: { status: 'refused', why: 'not_offered', revision: ASSISTANT_HOST_REFS.running },
  },
  /** The app showed no internet use, but the assistant here uses it. */
  disclosure: {
    input: { ...install, internet: false },
    output: { status: 'refused', why: 'disclosure', revision: ASSISTANT_HOST_REFS.available },
  },
  tooOften: {
    input: stop,
    output: { status: 'refused', why: 'too_often', revision: ASSISTANT_HOST_REFS.running },
  },
} as const;

export const ASSISTANT_HOST_CALL_EXAMPLES = {
  'assistant.host': ASSISTANT_HOST_EXAMPLES.available,
} as const;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const ASSISTANT_HOST_REFUSED = [
  { call: 'assistant.host', input: {}, why: 'an action' },
  {
    call: 'assistant.host',
    input: { action: 'status', revision: ASSISTANT_HOST_REFS.available },
    why: 'status takes nothing',
  },
  {
    call: 'assistant.host',
    input: { action: 'approve', code: ASSISTANT_HOST_REFS.code },
    why: 'a code is typed at the box',
  },
  { call: 'assistant.host', input: { ...stop, code: ASSISTANT_HOST_REFS.code }, why: 'no code comes in' },
  {
    call: 'assistant.host',
    input: { action: 'authorize', purpose: 'stop' },
    why: 'an approval names the revision seen',
  },
  {
    call: 'assistant.host',
    input: { ...stop, purpose: 'uninstall' },
    why: 'no step removes an installed Whombat',
  },
  {
    call: 'assistant.host',
    input: { ...stop, revision: ASSISTANT_HOST_REFS.running.toUpperCase() },
    why: 'the revision exactly',
  },
  { call: 'assistant.host', input: { ...stop, internet: true }, why: 'only an install says internet use' },
  {
    call: 'assistant.host',
    input: {
      action: 'authorize',
      purpose: 'install',
      revision: ASSISTANT_HOST_REFS.available,
      internet: true,
    },
    why: 'an install names the disclosure shown',
  },
  { call: 'assistant.host', input: { ...install, disclosure: 2 }, why: 'a disclosure this contract has' },
  {
    call: 'assistant.host',
    input: {
      action: 'authorize',
      purpose: 'install',
      revision: ASSISTANT_HOST_REFS.available,
      disclosure: 1,
    },
    why: 'and the internet use it said',
  },
  { call: 'assistant.host', input: { ...install, claim: 'ABCDEF' }, why: 'no claim secret comes in' },
] as const satisfies readonly { call: 'assistant.host'; input: unknown; why: string }[];
