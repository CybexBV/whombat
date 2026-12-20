/** A tap belongs to one enrolment. Selecting it must not change the box to go back to. */
import { type ApplianceRegistry, type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import type { SecureBox } from '../data/secureBox';
import type { PushTap } from '../navigation/pushTapUrl';
import { pickApplianceForPushTap } from './elsewhere';
import { tapAddress } from './legacyTaps';

/** A joined Whombat is pinned by PeerId. Link labels its notifications with a different id. */
export function senderScope(box: string, account: string): string {
  return JSON.stringify(['push-sender', box, account]);
}

interface JoinedSender {
  endpoint: string;
  device: string;
  /** A cold tap can arrive offline, while the push service cannot give the phone its token. */
  code: string;
}

export async function notificationSender(input: {
  tap: PushTap;
  endpoint: string;
  cloud: Pick<ApplianceRegistry, 'list'> | null;
  joined: Pick<ApplianceRegistry, 'list'>;
  box: Pick<SecureBox, 'load'>;
  address: () => Promise<string | null>;
  refresh: () => Promise<string | null>;
}): Promise<KnownAppliance | null> {
  const { tap, endpoint, cloud, joined, box } = input;
  // A device can be enrolled by a different person while the phone fetches its token.
  const memberRecords = joined.list();
  const candidates = [...(cloud?.list() ?? []), ...memberRecords];
  const list = () => candidates;
  const ids = new Map<string, JoinedSender>();
  if (tap.from) {
    await Promise.all(
      memberRecords.map(async (record) => {
        if (!record.enrolled || !record.accountId) return;
        const scope = senderScope(record.peerId, record.accountId);
        const saved = await box.load<JoinedSender>(scope, 'device').catch(() => null);
        if (saved?.endpoint === endpoint && saved.device) ids.set(scope, saved);
      }),
    );
  }
  const address = tap.from ? await tapAddress(input.address) : null;
  const sender = (record: KnownAppliance, token: string | null) => {
    const saved = ids.get(senderScope(record.peerId, record.accountId ?? ''));
    // Never use an old code after a different address has been supplied.
    if (!token) return address ? null : (saved?.code ?? null);
    return pushFromCode(token, saved?.device ?? record.device);
  };
  const target = await pickApplianceForPushTap({ list }, tap.from, async () => address, sender);
  if (target || !tap.from || !address) return target;
  // A token can change while the process sleeps. Only a positive match after refresh may switch boxes.
  return pickApplianceForPushTap({ list }, tap.from, () => tapAddress(input.refresh), sender);
}

export interface PushVisit {
  target: KnownAppliance;
  tap: PushTap;
  /** Closing this route would switch Whombats and discard the sender's outbox. */
  switchBackKey?: string;
  /** A retry asks the same box for the same item. */
  attempt: number;
  phase: 'pending' | 'offline' | 'missing' | 'opened';
  show(phase: PushVisit['phase']): void;
  retry(): void;
  close(): void;
  back(): void;
}

export function sameEnrolment(target: KnownAppliance, record: KnownAppliance | undefined): boolean {
  return (
    !!record?.enrolled &&
    record.orgId === target.orgId &&
    record.device === target.device &&
    record.peerId === target.peerId &&
    (!target.accountId || target.accountId === record.accountId)
  );
}
