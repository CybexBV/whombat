/**
 * Examples of Home API 2.44's Inbox read (`app-inbox.ts`), from the design's made-up home: Mara Okafor owns Linden
 * Lane, and her Whombat's Inbox reads what needs her there with a key made for this one read.
 */

/** One read: the Home box's key, the key the app made for it, and the nonce of the Home box's `app_ready`. */
export const INBOX_READ = {
  homeBoxPeerId: '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL',
  appPeerId: '12D3KooWGN4WM4wAv9L2mqUQkjPneZCB1QAd6ZGWvq9yD63RnunA',
  nonce: 'EBESExQVFhcYGRobHB0eHw',
} as const;

/**
 * The read's frames: the Home box's `app_ready`, the app's `app_inbox_start`, the person's touch in `app_inbox`, then the
 * Home box's one answer.
 */
export const APP_INBOX_EXAMPLES = {
  ready: {
    t: 'app_ready',
    api: { major: 2, minor: 44 },
    nonce: INBOX_READ.nonce,
    homeBox: { kind: 'homebox', name: 'Linden Lane', version: '0.2.0' },
  },
  start: { t: 'app_inbox_start', api: { major: 2, minor: 44 } },
  inbox: {
    t: 'app_inbox',
    passkey: {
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
    },
  },
  /** One person waits for Mara's yes and last night's backup didn't happen; every device answers, control is on. */
  summary: {
    t: 'app_inbox_summary',
    home: 'Linden Lane',
    joins: 1,
    backupLate: true,
    devices: 0,
    paused: false,
  },
  refused: [
    { t: 'app_refused', reason: 'passkey' },
    {
      t: 'app_refused',
      reason: 'unsupported_version',
      api: { major: 2, minor: 44 },
      whoMustUpdate: 'whombat',
    },
  ],
} as const;
