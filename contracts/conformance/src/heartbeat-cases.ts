/** Schema conformance cases of remote help's heartbeat and the updates it carries (4.19, CT-1805). */
import { type Case, cases } from './cases.ts';

const supportOff = { state: 'off', untilS: null, connected: 0, helpCode: false, hostKey: null };
const rhHostKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINW5nEYpnLC/ggxoMZMtKIrMTB3zH3cpPnngDIgx6CrR';

export const HEARTBEAT_CASES: Case[] = [
  ...cases('SupportHeartbeatRequest', { support: supportOff }, [
    [
      'on at fix',
      {
        support: { state: 'fix', untilS: 3_600, connected: 1, helpCode: true, hostKey: rhHostKey },
      },
      true,
    ],
    ['no support', {}, false],
    ['a whole status report', { support: supportOff, uptimeS: 10 }, false],
    [
      'with its updates',
      {
        support: supportOff,
        updates: {
          channel: 'development',
          release: 'whombat-20261130.9',
          newest: 'whombat-20261130.9',
          checkedAt: 1_795_000_000,
        },
      },
      true,
    ],
    [
      'updates before the first read',
      {
        support: supportOff,
        updates: { channel: 'production', release: 'whombat-20261129.17', newest: null, checkedAt: null },
      },
      true,
    ],
    [
      'updates on an unknown channel',
      {
        support: supportOff,
        updates: { channel: 'nightly', release: 'whombat-20261130.9', newest: null, checkedAt: null },
      },
      false,
    ],
    [
      'updates without the release',
      { support: supportOff, updates: { channel: 'production', newest: null, checkedAt: null } },
      false,
    ],
  ]),
  ...cases('SupportHeartbeatResponse', { ok: true, nextS: 300 }, [
    ['too often', { ok: true, nextS: 30 }, false],
    ['an hour', { ok: true, nextS: 3_600 }, true],
    ['check updates now', { ok: true, nextS: 900, checkUpdates: true }, true],
  ]),
];
