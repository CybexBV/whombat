/**
 * Full-page terminal session states for a managed Whombat (`ApplianceRoot`'s `Gate`), plus the app-update and
 * set-up-again buttons shared with its connection strip.
 */
import type { ConnectionState } from '@whombat/client/session';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { Screen } from '../ui/headers';
import { Button, Loading } from '../ui/primitives';
import { managedCopy } from './copy';
import { GateScreen, IdentityStopScreen } from './screens';
import { UpdateAppButton } from './UpdateAppButton';
import { VersionGate } from './VersionGate';

export interface ApplianceGateProps {
  state: ConnectionState;
  onSwitch: () => void;
  onSignOut: () => void;
  onSetUpAgain: (then: 'pair' | 'recover') => Promise<void>;
  onForget: () => void;
  hasOthers: boolean;
}

export function ApplianceGate({
  state,
  onSwitch,
  onSignOut,
  onSetUpAgain,
  onForget,
  hasOthers,
}: ApplianceGateProps) {
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  if (state.status !== 'closed') return null;
  const back = (
    <Button label={managedCopyHere.connection.back} variant="secondary" size="lg" onPress={onSwitch} />
  );
  switch (state.reason) {
    case 'client_too_old':
      return <VersionGate who="client" back={back} />;
    case 'client_below_floor':
      // Below the appliance's security floor (CT-53): only a newer build of this app helps, from the store (AP-261).
      return (
        <GateScreen
          title={managedCopyHere.connection.belowFloorTitle}
          text={managedCopyHere.connection.belowFloor}
          actions={
            <>
              <StoreButton />
              {back}
            </>
          }
        />
      );
    case 'appliance_too_old':
      return <VersionGate who="appliance" back={back} />;
    case 'identity_mismatch':
      // What answered isn't the identity this phone pinned: the hard stop, never a new pin (AP-64).
      return <IdentityStopScreen stop="changed" onBack={onSwitch} onForget={onForget} />;
    case 'revoked':
      // A revoked key stays revoked (MA-04 §6): being let in again needs a new key (AP-39), as on the web.
      return (
        <GateScreen
          title={managedCopyHere.connection.revokedTitle}
          text={
            hasOthers
              ? `${managedCopyHere.connection.revoked} ${managedCopyHere.connection.revokedOthers}`
              : managedCopyHere.connection.revoked
          }
          actions={
            <>
              <SetUpAgain onSetUpAgain={onSetUpAgain} />
              <Button
                label={managedCopyHere.recover.entry}
                variant="secondary"
                size="lg"
                onPress={() => void onSetUpAgain('recover')}
              />
              {back}
            </>
          }
        />
      );
    case 'ticket_denied':
      return (
        <GateScreen
          title={managedCopyHere.connection.signedOutTitle}
          text={managedCopyHere.connection.signedOut}
          actions={<Button label={managedCopyHere.connection.signIn} size="lg" onPress={onSignOut} />}
        />
      );
    default:
      // `not_enrolled` goes to pairing at once, a retired or departed Whombat to the list (AP-696); `closed` is this
      // app's own doing.
      return (
        <Screen>
          <Loading />
        </Screen>
      );
  }
}

/** “Update the app” (AP-261): the app updates itself where it can (AP-813), else the Mobile app page (AP-537). */
export function StoreButton({ variant = 'primary' }: { variant?: 'primary' | 'quiet' }) {
  return variant === 'primary' ? <UpdateAppButton size="lg" withNote /> : <UpdateAppButton variant="quiet" />;
}

function SetUpAgain({ onSetUpAgain }: { onSetUpAgain: (then: 'pair') => Promise<void> }) {
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  const [busy, setBusy] = useState(false);
  return (
    <Button
      label={busy ? managedCopyHere.connection.settingUp : managedCopyHere.connection.setUpAgain}
      size="lg"
      busy={busy}
      onPress={() => {
        setBusy(true);
        onSetUpAgain('pair').catch(() => setBusy(false));
      }}
    />
  );
}
