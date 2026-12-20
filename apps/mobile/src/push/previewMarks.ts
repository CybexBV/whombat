import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { whombatIdentity } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import { Platform } from 'react-native';
import { type PushMark, WhombatLive } from '../../modules/whombat-live';
import type { SecureBox } from '../data/secureBox';
import { COMMUNITY_ORG } from '../managed/community';
import { IS_HOME } from '../product';
import { mixColor } from '../ui/HomeMark';
import { whombatAccentColor, whombatAccentText } from '../ui/WhombatMark';
import { whombatIdentities } from '../ui/whombatIdentity';
import { pushNamesOf } from './elsewhere';
import { pushAddress } from './elsewhereStore';
import { senderScope } from './visit';

type Source = {
  endpoint: string;
  records: () => readonly KnownAppliance[];
  theme: NativeTheme;
};

/** A joined Whombat registers through Link. Use the same per-person, per-phone sender as a tap. */
export async function previewMarks(
  { endpoint, records, theme }: Source,
  address: string | null,
  box: Pick<SecureBox, 'load'>,
) {
  const marks: Record<string, PushMark> = {};
  const enrolled = records().filter((r) => r.enrolled);
  if (!address || enrolled.length < 2) return { names: {}, marks };
  const senders = await Promise.all(
    enrolled.map(async (record) => {
      let device = record.device;
      if (record.orgId === COMMUNITY_ORG && record.accountId) {
        const scope = senderScope(record.peerId, record.accountId);
        const saved = await box.load<{ endpoint: string; device: string }>(scope, 'device').catch(() => null);
        if (saved?.endpoint === endpoint && saved.device) device = saved.device;
      }
      return { device, name: record.name, record };
    }),
  );
  const names = pushNamesOf(address, senders);
  for (const { device, record } of senders) {
    const code = pushFromCode(address, device);
    const name = names[code];
    if (!name) continue;
    const { icon, letter, accent } = whombatIdentity(
      name,
      burrowAccentOf(record),
      whombatIdentities.get(record.peerId),
    );
    marks[code] = {
      icon,
      letter,
      ink: whombatAccentText(accent, theme),
      fill: mixColor(whombatAccentColor(accent, theme), theme.colors.sf, 0.16),
    };
  }
  return { names, marks };
}

let stop: (() => void) | undefined;

/** The top row unmounts on Manage, where people change a mark or forget a box. Keep listening
 * to those local choices until the next list or a wipe. Never issue a directory read for one. */
export function syncPreviewMarks(source: Source, storage?: Pick<SecureBox, 'load' | 'onWipe'>) {
  if (Platform.OS !== 'android' || IS_HOME) return;
  stop?.();
  // Subscribe before the first asynchronous read. A sign-out must also cancel that first read.
  const box =
    storage ?? (require('../data/secureBoxNative') as typeof import('../data/secureBoxNative')).deviceBox();
  let generation = 0;
  const refresh = async () => {
    const current = ++generation;
    const { names, marks } = await previewMarks(source, pushAddress.get(), box);
    if (current === generation) WhombatLive.setPushNames(names, marks);
  };
  const changed = () => void refresh().catch(() => {});
  const offChoice = whombatIdentities.subscribe(changed);
  const offAddress = pushAddress.subscribe(changed);
  const offWipe = box.onWipe(dispose);
  function dispose() {
    generation++;
    offWipe();
    offAddress();
    offChoice();
    if (stop === dispose) stop = undefined;
  }
  stop = dispose;
  changed();
}
