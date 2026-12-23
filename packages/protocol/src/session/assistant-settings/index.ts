/**
 * The assistant's settings map (docs/decisions/assistant-settings.md): every operation of the session allowlist with
 * what the assistant may do with it and where a person finds it. Typecheck requires an entry per op (an op added
 * without one fails `pnpm check`), and `assistant-settings.test.ts` holds the rules: a read is never changed, a
 * destructive change always asks, a secret never goes through the assistant, the people-only places stay people's.
 */
import type { OperationName } from '../operations.js';
import { BOX_SETTINGS } from './box.js';
import { FINANCE_SETTINGS } from './finance.js';
import { PEOPLE_SETTINGS } from './people.js';
import { type AssistantAccess, type AssistantSetting, accessForInput } from './types.js';
import { WORK_SETTINGS } from './work.js';

export * from './pages.js';
export * from './skill.js';
export * from './types.js';

export const ASSISTANT_SETTINGS = {
  ...PEOPLE_SETTINGS,
  ...BOX_SETTINGS,
  ...WORK_SETTINGS,
  ...FINANCE_SETTINGS,
} as const satisfies Record<OperationName, AssistantSetting>;

const TABLE: Readonly<Record<string, AssistantSetting>> = ASSISTANT_SETTINGS;

/** The op's entry; an op the map doesn't know (a newer runtime's) is not a setting. */
export function assistantSetting(op: string): AssistantSetting {
  return Object.hasOwn(TABLE, op) ? (TABLE[op] as AssistantSetting) : { access: 'none' };
}

/** What the assistant may do with this op and this input: guarded parts the input sets raise it (`guarded`). */
export function assistantAccessFor(op: string, input: unknown): AssistantAccess {
  return accessForInput(assistantSetting(op), input);
}

/**
 * Ops a person can find in Settings (every access but `none`). `never` ones are in it: the assistant says where they
 * are and the person does them.
 */
export function settingsOps(): string[] {
  return Object.keys(TABLE)
    .filter((op) => TABLE[op]?.access !== 'none')
    .sort();
}

/**
 * Ops that stay the person's whatever their entry says (the test holds every entry to it): deciding the assistant's own
 * approvals and a device connection's proposal (the card is the decision), passkeys, recovery and enrolling a device,
 * inviting someone (the invitation's link is shown once), turning remote help on, typing a Vault secret and trusting a
 * server's key, bringing a Whombat back, agreeing to a licence, unlocking a screen and confirming a Bluetooth code.
 */
export const PEOPLE_ONLY_OPS: readonly (string | RegExp)[] = [
  'approvals.decide',
  'approvals.undo',
  'deviceSkills.decide',
  'deviceSkills.decline',
  /^enroll\./,
  'passkey.register',
  'passkey.link',
  'passkey.remove',
  /^passkey\.confirm/,
  'passkeys.policy',
  /^personalPasskey\./,
  /^boxPasskey\./,
  /^recovery\./,
  /^push\./,
  // Which devices get the person's pushes is theirs: a device they stop is one they hold.
  'devices.remove',
  'members.invite',
  'remoteHelp.start',
  'remoteHelp.confirmBegin',
  'remoteHelp.transcript',
  'vault.create',
  'vault.setSecret',
  'vault.setTotp',
  'vault.replaceSshKey',
  'vault.trustSshHostKey',
  // A first check turns an entry's tools on, or trusts a server's key on first contact.
  'vault.check',
  'vault.checkSshServer',
  // Whether updates wait for the owner, and their yes to one (ask-before-updating.md).
  'appliance.update.ask',
  'appliance.update.install',
  'backups.restore',
  'backup.restore',
  'backup.adopt',
  'backup.finishRestore',
  'backup.recoveryMaterial',
  /^backup\.passkeyKey\./,
  'voice.setDutchVoice',
  'desk.answerUnlock',
  'host.bluetooth.confirm',
];

/**
 * Ops whose handler needs one of the person's enrolled devices (`requireEnrolled`): the assistant's principal has none,
 * so they would always refuse it. Each stays `none` or `never` (the test holds it), and the assistant says where it is.
 */
export const DEVICE_ONLY_OPS: readonly string[] = [
  'backup.findKits',
  'desk.screen.add',
  'endpoints.list',
  'endpoints.rename',
  'endpoints.revoke',
  'host.mail.remove',
  'host.mail.set',
  'host.mail.test',
  'members.list',
  'members.remove',
  'members.setAccess',
  'members.setChannels',
  'members.setRole',
  'members.withdrawInvite',
  'ownAddress.status',
  'passkeys.list',
  'remoteHelp.get',
  'remoteHelp.stop',
  'remoteHelp.visits',
];

export function peopleOnlyOp(op: string): boolean {
  return PEOPLE_ONLY_OPS.some((p) => (typeof p === 'string' ? p === op : p.test(op)));
}
