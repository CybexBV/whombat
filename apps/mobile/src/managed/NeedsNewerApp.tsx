/**
 * A security view this app can't read (AP-266): devices, passkeys — “This needs a newer version of the app.” and the way
 * to get one (the app downloads and installs it itself, AP-813; this app's Mobile app page on the iPhone, AP-537), or,
 * while no newer build is out, that it is on its way (AP-701). Never a list with something left out. It asks the
 * Whombat's control unless given the `control` to ask (the Home app, which has no Whombat around it).
 */

import { View } from 'react-native';
import { mobileTranslator, useI18n } from '../i18n';
import { QuietText } from '../ui/primitives';
import type { AppUpdateSource } from './appUpdate';
import { useManaged } from './context';
import { managedCopy } from './copy';
import { UpdateAppButton } from './UpdateAppButton';
import { useAppUpdate } from './useAppUpdate';

export function NeedsNewerApp({
  inline,
  control,
}: {
  inline?: boolean;
  /** What to ask for a newer build; the Whombat's control when not given. */
  control?: AppUpdateSource | null;
}) {
  const { rawLocale } = useI18n();
  const needsNewerAppTextHere = mobileTranslator(rawLocale).t('managed2.needsNewerApp');
  const managedCopyHere = managedCopy(rawLocale);

  const managed = useManaged();
  const newer = useAppUpdate(control === undefined ? managed?.updates : control) !== null;
  return (
    <View
      style={
        inline
          ? { padding: 16, gap: 12 }
          : { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 16 }
      }
    >
      <QuietText style={{ paddingVertical: 0 }}>
        {`${needsNewerAppTextHere} ${newer ? managedCopyHere.update.phoneTooOld : managedCopyHere.update.soon}`}
      </QuietText>
      {newer ? (
        <UpdateAppButton variant="secondary" withNote {...(control !== undefined && { control })} />
      ) : null}
    </View>
  );
}
