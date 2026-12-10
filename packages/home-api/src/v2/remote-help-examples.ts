/**
 * Examples of Home API 2.7's remote help, in the made-up home (Linden Lane): Mara, the owner, lets Whombat support look
 * and fix for a day, confirmed with her passkey; support connects, reads the box's status and logs, restarts a part and
 * uses a command line for three minutes. `examples.ts` puts these with the rest.
 */

const MARA = { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' } as const;
/** The Home box's PeerId (`HOME_BOX.key`), which the passkey's challenge names. */
const HOME_BOX_PEER_ID = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

const ON_AT = '2026-12-12T14:32:00+01:00';
const VISIT_AT = '2026-12-12T14:40:00+01:00';
const VISIT = '7f3a91c2e4b5d608';
const WHO = 'Whombat support';

/** The begin's nonce and the challenge it gives for Look and fix, for a day, on this Home box. */
export const REMOTE_HELP_TOUCH = {
  nonce: '0000019b2b1c5e00f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788',
  endpoint: HOME_BOX_PEER_ID,
  level: 'fix',
  duration: 'day',
  /** `passkeyRemoteHelpChallengeBase64url` of the four above; Whombat's tests compute it again. */
  challenge: 'M3mwALAJYfuuLi6morJmvQEfJ3zV55EoHbrx5aWlsDo',
} as const;

const assertion = {
  id: 'AbCdEf012345',
  rawId: 'AbCdEf012345',
  type: 'public-key',
  response: {
    clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
    authenticatorData: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
    signature: 'MEUCIQ',
    userHandle: 'MDEyMzQ1Njc4OWFiY2RlZg',
  },
  clientExtensionResults: {},
} as const;

const grant = {
  level: 'fix',
  since: ON_AT,
  until: '2026-12-13T14:32:00+01:00',
  grantedBy: MARA,
  helpCode: 'KQ72MX',
} as const;

/** Remote help's states: off, off with the own Link off, on, on with support connected, and a box without it. */
export const REMOTE_HELP_STATES = {
  off: {
    available: true,
    foreverAllowed: false,
    helpCodeRequired: true,
    grant: null,
    connected: [],
    link: true,
  },
  linkOff: {
    available: true,
    foreverAllowed: false,
    helpCodeRequired: true,
    grant: null,
    connected: [],
    link: false,
  },
  on: {
    available: true,
    foreverAllowed: false,
    helpCodeRequired: true,
    grant,
    connected: [],
    link: true,
  },
  connected: {
    available: true,
    foreverAllowed: false,
    helpCodeRequired: true,
    grant,
    connected: [{ visitId: VISIT, who: WHO, since: VISIT_AT }],
    link: true,
  },
  unavailable: {
    available: false,
    foreverAllowed: false,
    helpCodeRequired: true,
    grant: null,
    connected: [],
    link: true,
  },
} as const;

/** What support's command line showed, as the Home box keeps it. */
const TRANSCRIPT =
  '$ systemctl status whombat-home-box\n● whombat-home-box.service - Whombat Home\n     Active: active (running)\n$ exit\n';
const TRANSCRIPT_BYTES = 117;

/** The visit: connected, read the status and the box's logs, restarted it, used a command line, left. */
export const REMOTE_HELP_VISIT = {
  id: VISIT,
  who: WHO,
  level: 'fix',
  startedAt: VISIT_AT,
  endedAt: '2026-12-12T14:52:00+01:00',
  steps: [
    { at: VISIT_AT, kind: 'connected' },
    { at: '2026-12-12T14:40:10+01:00', kind: 'look', command: 'status' },
    {
      at: '2026-12-12T14:41:00+01:00',
      kind: 'look',
      command: 'logs',
      units: ['whombat-home-box.service'],
    },
    { at: '2026-12-12T14:44:00+01:00', kind: 'shell', seconds: 180 },
    { at: '2026-12-12T14:47:00+01:00', kind: 'restart', units: ['whombat-home-box.service'] },
    { at: '2026-12-12T14:52:00+01:00', kind: 'left' },
  ],
  truncated: false,
  transcriptBytes: TRANSCRIPT_BYTES,
} as const;

/** One input and one answer for each of remote help's calls. */
export const REMOTE_HELP_CALL_EXAMPLES = {
  remoteHelp: { input: {}, output: REMOTE_HELP_STATES.connected },
  'remoteHelp.confirmBegin': {
    input: { level: 'fix', duration: 'day', rpId: 'app.whombat.com' },
    output: {
      nonce: REMOTE_HELP_TOUCH.nonce,
      options: {
        challenge: REMOTE_HELP_TOUCH.challenge,
        rpId: 'app.whombat.com',
        allowCredentials: [{ id: 'AbCdEf012345', type: 'public-key', transports: ['internal', 'hybrid'] }],
        userVerification: 'required',
        timeout: 120_000,
      },
    },
  },
  'remoteHelp.start': {
    input: { level: 'fix', duration: 'day', passkey: assertion },
    output: REMOTE_HELP_STATES.on,
  },
  'remoteHelp.stop': { input: {}, output: REMOTE_HELP_STATES.off },
  'remoteHelp.visits': { input: { limit: 10 }, output: { visits: [REMOTE_HELP_VISIT] } },
  'remoteHelp.transcript': {
    input: { visitId: VISIT },
    output: { text: TRANSCRIPT, from: 0, next: null, size: TRANSCRIPT_BYTES },
  },
} as const;

/** Mara without a passkey on this Home box under that RP ID: she confirms in a dialog. */
export const REMOTE_HELP_NO_PASSKEY = { nonce: null, options: null } as const;

/** The Home box tells its owners that remote help changed. */
export const REMOTE_HELP_LIVE = {
  changed: { kind: 'changed', what: ['remote_help'] },
} as const;

/** Turning it on while the own Link is off; a command line of a visit without one. */
export const REMOTE_HELP_ERRORS = {
  linkOff: { code: 'remote_help', problem: 'link_off' },
  noTranscript: { code: 'not_found', what: 'visit' },
} as const;

/** Inputs of remote help's calls a Home box refuses with `invalid_input`. */
export const REMOTE_HELP_REFUSED = [
  { call: 'remoteHelp.start', input: { level: 'root', duration: 'day' }, why: 'Look or Look and fix' },
  {
    call: 'remoteHelp.start',
    input: { level: 'look', duration: 'month' },
    why: 'an hour, a day, a week or forever',
  },
  {
    call: 'remoteHelp.confirmBegin',
    input: { level: 'look', duration: 'day', rpId: 'example.com' },
    why: 'a passkey of an RP the Home box takes',
  },
  {
    call: 'remoteHelp.visits',
    input: { limit: 11 },
    why: 'ten visits at most, so the answer fits one frame',
  },
  { call: 'remoteHelp.transcript', input: { visitId: '../x' }, why: 'a visit id is safe in a path' },
  { call: 'remoteHelp.transcript', input: { visitId: VISIT, from: -1 }, why: 'a byte from the start' },
] as const;
