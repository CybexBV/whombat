/**
 * “Update the app” where an update is needed (AP-261, AP-266, AP-701): with a newer APK published and the native
 * updater in this build, the app downloads and installs it itself (AP-813), the button showing the progress, then
 * “Allow installs” or “Install” or “Try again”; `withNote` says why under it. Otherwise (the iPhone, nothing newer
 * published, a build without the updater) it opens the hosted UI's Mobile app page for this app (AP-537): Whombat's,
 * or Whombat Home's (`?app=home`). It asks the Whombat's control unless given the `control` to ask (the Home app, which
 * has no Whombat around it).
 */

import type { AppProduct } from '@whombat/protocol/session';
import { Linking, View } from 'react-native';
import { useI18n } from '../i18n';
import { PRODUCT } from '../product';
import { Button, QuietText } from '../ui/primitives';
import { installView } from './appInstall';
import type { AppUpdateSource } from './appUpdate';
import { UPDATE_URL } from './config';
import { useManaged } from './context';
import { managedCopy } from './copy';
import { useAppInstall } from './useAppInstall';
import { useAppUpdate } from './useAppUpdate';

/** Where `app`'s newer build comes from when the app can't install one itself: the hosted UI's Mobile app page. */
export function updatePageFor(app: AppProduct): string {
  return app === 'home' ? `${UPDATE_URL}?app=home` : UPDATE_URL;
}

export function UpdateAppButton({
  variant = 'primary',
  size,
  withNote,
  control,
}: {
  variant?: 'primary' | 'secondary' | 'quiet';
  size?: 'lg';
  withNote?: boolean;
  /** What to ask for a newer build; the Whombat's control when not given. */
  control?: AppUpdateSource | null;
}) {
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  const managed = useManaged();
  const update = useAppUpdate(control === undefined ? managed?.updates : control);
  const install = useAppInstall();
  const view =
    update && install ? installView(install.state, update, managedCopyHere.update.label, rawLocale) : null;
  const button = (
    <Button
      label={view?.label ?? managedCopyHere.update.label}
      variant={variant}
      {...(size ? { size } : {})}
      busy={view?.busy}
      onPress={() =>
        update && install
          ? void install.start(update)
          : void Linking.openURL(updatePageFor(PRODUCT)).catch(() => {})
      }
    />
  );
  if (!withNote || !view?.note) return button;
  return (
    <View style={{ gap: 8 }}>
      {button}
      <QuietText style={{ paddingVertical: 0 }}>{view.note}</QuietText>
    </View>
  );
}
