import { interpolate } from '@whombat/core/i18n';
import { HOSTED_APP_RP_ID, type PasskeySummary } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { ONE_PASSKEY_WORDS } from '../i18n/messages/onePasskey';
import { OperationError, sessionOps } from '../session/managed-ops';
import type { ApplianceSession, ConnectionState } from '../session/types';
import { bindYourKey } from './bind-your-key';
import { type ControlApi, ControlError, type Passkey } from './control';
import { armBackupKey, verifyPasskeyBackups } from './kit-passkey';
import { touchBeforeAdding } from './passkey-change';
import {
  operationReason,
  PasskeyCancelled,
  PasskeyError,
  type PasskeyPlatform,
  type PasskeySetupStep,
  passkeyRegister,
} from './passkeys';
import {
  type PersonalPasskeyListStore,
  personalPasskeyNoneHere,
  publishPersonalPasskeyList,
  setUpPersonalPasskeyHere,
} from './personal-passkeys';
import type { ManagedWhombats } from './switcher';

/** One passkey's words, in a locale (English when none is given). */
export function onePasskeyText(locale?: string | null) {
  const {
    steps: _steps,
    why: _why,
    backupsUnlocked: _u,
    backupsChecked: _c,
    progress: _progress,
    thisWhombat: _this,
    ...w
  } = clientTree(locale, ONE_PASSKEY_WORDS);
  return {
    ...w,
    removed: (names: string[]) =>
      interpolate(w.removed, { names: names.map((name) => `“${name}”`).join(', ') }),
  };
}

/** Visible before every provider request, shared by the web and phone. */
export function passkeySetupWords(step: PasskeySetupStep, locale?: string | null): string {
  const w = clientTree(locale, ONE_PASSKEY_WORDS).steps;
  switch (step) {
    case 'confirm':
      return w.confirm;
    case 'create':
      return w.create;
    case 'unlock':
      return w.unlock;
    case 'link':
      return w.link;
    case 'link-and-verify':
      return w.linkAndVerify;
    case 'verify':
      return w.verify;
  }
}

export interface OnePasskeyResult {
  credentialId: string;
  checked: string[];
  backupsChecked: string[];
  pending: { name: string; reason: 'offline' | 'setup' | 'backups' | 'failed' }[];
  retired: string[];
  kept: string[];
}

type Control = Pick<
  ControlApi,
  | 'session'
  | 'appliances'
  | 'passkeys'
  | 'putPasskeyOwner'
  | 'passkeyRegisterOptions'
  | 'passkeyRegisterVerify'
  | 'kitEnvelopes'
  | 'retirePasskey'
> &
  Partial<Pick<ControlApi, 'yourKey' | 'setYourKey' | 'personalPasskeyPut'>>;

interface Input {
  session: ApplianceSession;
  platform: PasskeyPlatform;
  control: Control;
  appliance: string;
  me: string | null;
  name: string;
  /** This device's Noise endpoint PeerId; lets setup create/link a unified `app.whombat.com` personal passkey. */
  endpoint?: string | null;
  /** Local personal passkey list cache so linking reuses the cached signed list without an extra Control round-trip. */
  listStore?: Pick<PersonalPasskeyListStore, 'get' | 'put'> | null;
  whombats?: Pick<ManagedWhombats, 'known' | 'connect'>;
  /** A bounded connection wait; tests inject a short deadline. */
  connectTimeoutMs?: number;
  onProgress?: (note: string) => void;
  /** The language of the progress notes (English when none is given). */
  locale?: string | null;
}

/** Wait for an enrolled, pinned application session, without leaving an offline Whombat reconnecting forever. */
async function opened(session: ApplianceSession, appliance: string, timeoutMs: number): Promise<string> {
  const account = (state: ConnectionState) => {
    if (state.status === 'open' && state.info.appliance.id === appliance && state.info.channel === 'app')
      return state.info.account?.id ?? null;
    return null;
  };
  const now = account(session.state());
  if (now) return now;
  return new Promise((resolve, reject) => {
    let settled = false;
    let off = () => {};
    const timer = setTimeout(() => finish(), timeoutMs);
    const finish = (id?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      if (id) resolve(id);
      else reject(new PasskeyError('unreachable'));
    };
    const check = (state: ConnectionState) => {
      const id = account(state);
      if (id) finish(id);
      else if (state.status === 'closed' || state.status === 'reconnecting') finish();
    };
    off = session.onState(check);
    if (settled) off();
    check(session.state());
    if (!settled) session.connect();
  });
}

interface Checked {
  session: ApplianceSession;
  me: string;
  passkeys: PasskeySummary[];
}

/**
 * One explicit action links the same credential on every reachable Whombat this device already trusts. Each link
 * uses its own session-bound assertion; recovery is proved for that exact credential before old access is removed.
 * Cloud-only identities never create pins or authorize links. Unchecked access and all old recovery envelopes stay.
 */
export async function setUpOnePasskey(input: Input): Promise<OnePasskeyResult> {
  if (!input.control.putPasskeyOwner || !input.me) throw new PasskeyError('unsupported');
  const cloud = await input.control.session();
  if (!cloud) throw new PasskeyError('invalid');
  const [orgAppliances, cloudPasskeys, yourKeyHint] = await Promise.all([
    Promise.all(cloud.orgs.map((org) => input.control.appliances(org.orgId))),
    input.control.passkeys().catch(() => [] as Passkey[]),
    input.control.yourKey?.().catch(() => null) ?? Promise.resolve(null),
  ]);
  const hasLegacyShared = cloudPasskeys.some((p) => Boolean(p.owner));
  const directory = orgAppliances.flat().filter((a) => a.state !== 'retired');
  const seen = new Set<string>();
  const targets = directory.filter((a) => {
    if (seen.has(a.contentPeerId)) return false;
    seen.add(a.contentPeerId);
    return true;
  });
  // The currently open pinned session is authoritative even while its directory report is catching up.
  const current = targets.find((a) => a.contentPeerId === input.appliance);
  if (!current)
    targets.unshift({
      device: '',
      orgId: null,
      contentPeerId: input.appliance,
      name: 'This Whombat',
      state: 'claimed',
      lastSeenAt: null,
      revocationsPending: 0,
    });
  else targets.sort((a, b) => Number(b === current) - Number(a === current));
  const checked = new Map<string, Checked>();
  const temporary: ApplianceSession[] = [];
  let usingUnified = false;
  let latestList = input.listStore?.get() ?? null;
  const result: OnePasskeyResult = {
    credentialId: '',
    checked: [],
    backupsChecked: [],
    pending: [],
    retired: [],
    kept: [],
  };
  try {
    for (const target of targets) {
      const progress = (step: PasskeySetupStep) =>
        input.onProgress?.(
          interpolate(clientTree(input.locale, ONE_PASSKEY_WORDS).progress, {
            name: target.name ?? clientTree(input.locale, ONE_PASSKEY_WORDS).thisWhombat,
            index: targets.indexOf(target) + 1,
            total: targets.length,
            step: passkeySetupWords(step, input.locale),
          }),
        );
      const here = target.contentPeerId === input.appliance;
      let session: ApplianceSession | null = here ? input.session : null;
      const known = input.whombats?.known(target.device);
      // A directory update cannot silently switch the identity this device trusts.
      if (!here && known?.enrolled && known.peerId === target.contentPeerId) {
        session = input.whombats?.connect?.(target.device) ?? null;
        if (session) temporary.push(session);
      }
      if (!session) {
        result.pending.push({ name: target.name ?? 'Another Whombat', reason: 'setup' });
        continue;
      }
      try {
        const me = here
          ? input.me
          : await opened(session, target.contentPeerId, input.connectTimeoutMs ?? 8_000);
        const list = await sessionOps.passkeysList(session);
        const preferredId = result.credentialId || yourKeyHint?.credentialId || null;
        const unifiedCandidates = list.passkeys.filter(
          (p) =>
            p.accountId === me &&
            p.rpId === HOSTED_APP_RP_ID &&
            Boolean(p.ownerHandle) &&
            (!result.credentialId || p.id === result.credentialId),
        );
        const existingUnified =
          (preferredId ? unifiedCandidates.find((p) => p.id === preferredId) : undefined) ??
          unifiedCandidates[0];

        const ensureUnifiedBackups = async (credentialId: string) => {
          const status = await sessionOps.backupStatus(session);
          if (!status.status && status.summary.bringBack?.state !== 'none')
            throw new PasskeyError('unreachable');
          if (status.status?.destination.configured && status.status.destination.kind !== 'local') {
            const verifiedHere =
              status.summary.bringBack?.setup === 'verified' &&
              Boolean(status.summary.bringBack.verifiedCredentialIds?.includes(credentialId));
            if (verifiedHere) {
              result.backupsChecked.push(target.contentPeerId);
              return;
            }
            const armed = await armBackupKey({
              session,
              platform: input.platform,
              appliance: target.contentPeerId,
              me,
              credentialId,
              onPrompt: progress,
            });
            if (armed.kind !== 'armed') throw new PasskeyError('unsupported');
            const nowVerified =
              armed.bringBack.setup === 'verified' &&
              (!armed.bringBack.verifiedCredentialIds ||
                armed.bringBack.verifiedCredentialIds.includes(credentialId));
            if (nowVerified) {
              result.backupsChecked.push(target.contentPeerId);
            } else {
              result.pending.push({ name: target.name ?? 'Another Whombat', reason: 'backups' });
            }
          }
        };

        const runUnifiedPersonal = async (endpoint: string, opts?: { forceNew?: boolean }) => {
          const cachedList = opts?.forceNew ? null : (latestList ?? input.listStore?.get() ?? null);
          const hintId = opts?.forceNew ? null : result.credentialId || yourKeyHint?.credentialId || null;
          const tryWay = (way: 'link' | 'make', useHint: boolean) =>
            setUpPersonalPasskeyHere({
              session,
              platform: input.platform,
              appliance: target.contentPeerId,
              endpoint,
              name: input.name,
              armBackups: true,
              rpId: HOSTED_APP_RP_ID,
              list: useHint ? cachedList : null,
              credentialId: useHint ? hintId : null,
              ...(useHint && yourKeyHint ? { excludeCredentialIds: [yourKeyHint.credentialId] } : {}),
              bindAccountId: cloud.account.accountId,
              way,
              onPrompt: (step) => progress(step === 'create' || step === 'confirm' ? step : 'link'),
            });
          let done: Awaited<ReturnType<typeof setUpPersonalPasskeyHere>>;
          if (hintId || cachedList) {
            try {
              done = await tryWay('link', true);
            } catch (linkErr) {
              // Stale account hint or cached list (e.g. passkey removed or only on another device): try creating a
              // fresh key without clearing `yourKey` up front — if creation is cancelled, the existing hint stays
              // intact; if creation succeeds, `bindYourKey` atomically replaces it on Control.
              if (
                !(linkErr instanceof PasskeyCancelled) &&
                personalPasskeyNoneHere(linkErr) &&
                !result.credentialId &&
                (yourKeyHint || cachedList)
              ) {
                done = await tryWay('make', false);
              } else {
                throw linkErr;
              }
            }
          } else {
            done = await tryWay('make', false);
          }
          usingUnified = true;
          latestList = done.list;
          input.listStore?.put(done.list, [{ appliance: target.contentPeerId, kind: 'linked' }]);
          if (input.control.personalPasskeyPut) {
            await publishPersonalPasskeyList(
              { personalPasskeyPut: input.control.personalPasskeyPut },
              done.list,
            );
          }
          if (done.yourKeyBind) await bindYourKey(input.control, done.yourKeyBind);
          result.credentialId = done.passkey.id;
          await ensureUnifiedBackups(done.passkey.id);
        };

        if (existingUnified) {
          // Unified `app.whombat.com` personal passkey already lives on this Whombat: arm/verify backups directly
          // without ever touching retired Control account passkey registration.
          try {
            await ensureUnifiedBackups(existingUnified.id);
            usingUnified = true;
            result.credentialId = existingUnified.id;
          } catch (armErr) {
            // Deleted or other-device passkey still registered on the box (mobile returns `none`): try creating a
            // fresh key without clearing `yourKey` up front so a cancelled creation never wipes the existing hint;
            // `bindYourKey` atomically replaces `yourKey` once creation succeeds.
            if (
              input.endpoint &&
              !(armErr instanceof PasskeyCancelled) &&
              personalPasskeyNoneHere(armErr) &&
              !result.credentialId
            ) {
              await runUnifiedPersonal(input.endpoint, { forceNew: true });
            } else {
              throw armErr;
            }
          }
        } else if (input.endpoint && (!hasLegacyShared || yourKeyHint !== null || usingUnified)) {
          await runUnifiedPersonal(input.endpoint);
        } else {
          let added: Awaited<ReturnType<typeof passkeyRegister>> | null = null;
          try {
            if (input.endpoint)
              await touchBeforeAdding({
                session,
                platform: input.platform,
                appliance: target.contentPeerId,
                endpoint: input.endpoint,
                linking: result.credentialId || (cloudPasskeys.find((p) => p.owner)?.id ?? null),
                onPrompt: () => progress('confirm'),
              });
            added = await passkeyRegister({
              ...input,
              session,
              appliance: target.contentPeerId,
              verifyBackups: true,
              onPrompt: progress,
              ...(result.credentialId && { credentialId: result.credentialId }),
            });
          } catch (regErr) {
            if (
              input.endpoint &&
              regErr instanceof ControlError &&
              regErr.reason === 'passkey_register_retired'
            ) {
              await runUnifiedPersonal(input.endpoint);
            } else {
              throw regErr;
            }
          }
          if (added) {
            result.credentialId = added.id;
            if (!added.ownerHandle || added.backups !== 'armed') throw new PasskeyError('unsupported');
            const status = await sessionOps.backupStatus(session);
            if (!status.status && status.summary.bringBack?.state !== 'none')
              throw new PasskeyError('unreachable');
            if (status.status?.destination.configured && status.status.destination.kind !== 'local') {
              if (!added.backupsVerified)
                await verifyPasskeyBackups(
                  { ...input, session, appliance: target.contentPeerId, onPrompt: progress },
                  added.id,
                );
              result.backupsChecked.push(target.contentPeerId);
            }
          }
        }
        checked.set(target.contentPeerId, { session, me, passkeys: list.passkeys });
        result.checked.push(target.contentPeerId);
      } catch (error) {
        // A dismissed ceremony must never proceed to retiring credentials.
        if (error instanceof PasskeyCancelled) throw error;
        if (here && !result.credentialId) throw error;
        result.pending.push({
          name: target.name ?? 'Another Whombat',
          reason:
            error instanceof OperationError && operationReason(error) === 'backup_passkey_saving'
              ? 'backups'
              : error instanceof PasskeyError && error.code === 'unreachable'
                ? 'offline'
                : 'failed',
        });
      }
    }
    if (!result.credentialId) throw new PasskeyError('failed');
    // Re-read after linking: concurrent changes and recovery writes must be considered before retiring anything.
    // Only retire legacy Control passkeys when `result.credentialId` itself is a Control passkey; unified personal
    // passkey cleanup is guarded and confirmed in `/migrate`.
    const [passkeys, envelopes] = await Promise.all([input.control.passkeys(), input.control.kitEnvelopes()]);
    const replacementInControl = passkeys.some((p) => p.id === result.credentialId);
    for (const old of passkeys) {
      if (old.id === result.credentialId) continue;
      const peers = old.owner?.appliances ?? (old.appliance ? [old.appliance] : []);
      if (
        !replacementInControl ||
        !input.control.retirePasskey ||
        !checked.has(input.appliance) ||
        peers.some((peer) => !checked.has(peer)) ||
        envelopes.some((kit) => kit.credentialId === old.id)
      ) {
        result.kept.push(old.name);
        continue;
      }
      try {
        for (const box of checked.values()) {
          const local = box.passkeys.find((p) => p.id === old.id);
          if (local?.accountId === box.me) await sessionOps.passkeyRemove(box.session, old.id);
        }
        // A recovery write or a link on another device can race our snapshot. Control rechecks under its account
        // lock; never use ordinary deletion here, which deliberately revokes and deletes recovery material too.
        await input.control.retirePasskey(old.id, {
          replacementId: result.credentialId,
          expectedRevision: old.owner?.revision ?? null,
          checkedAppliances: result.checked,
        });
        result.retired.push(old.name);
        // Advisory only: a password manager may still require the person to delete its old vault item.
        await input.platform.forget?.(old.id).catch(() => {});
      } catch {
        result.kept.push(old.name);
      }
    }
    return result;
  } finally {
    for (const session of temporary) session.close();
  }
}

export function onePasskeyWords(result: OnePasskeyResult, locale?: string | null): string {
  const w = clientTree(locale, ONE_PASSKEY_WORDS);
  const text = onePasskeyText(locale);
  const pending = result.pending.map(
    ({ name, reason }) =>
      `${name} (${
        reason === 'setup'
          ? w.why.setup
          : reason === 'backups'
            ? w.why.backups
            : reason === 'offline'
              ? w.why.offline
              : w.why.other
      })`,
  );
  return [
    pending.length ? `${text.pending} ${pending.join(', ')}.` : text.ready,
    result.backupsChecked.length > 0 ? (pending.length ? w.backupsUnlocked : w.backupsChecked) : '',
    result.kept.length ? text.kept : result.retired.length ? text.removed(result.retired) : '',
  ]
    .filter(Boolean)
    .join(' ');
}
