/** Route wrapper for mobile Guided Passkey Setup / Migration, wired to live hook + native direct-door enroll. */
import type { ApplianceRegistry, ControlSession } from '@whombat/client/managed';
import type { EndpointKey, ManagedEnvironment } from '../env';
import { MobileDirectEnroll } from '../MobileDirectEnroll';
import { PasskeyMigrationScreen } from './PasskeyMigrationScreen';
import { useMobilePasskeyMigration } from './useMobilePasskeyMigration';

export function MobileMigrationRoute({
  env,
  cloud,
  orgId,
  keyPair,
  registry,
  joinedRegistry,
  onDone,
  onExit,
  onEnrolledChanged,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  orgId: string;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  joinedRegistry: ApplianceRegistry;
  onDone: () => void;
  onExit: () => void;
  onEnrolledChanged: () => void;
}) {
  const controller = useMobilePasskeyMigration({
    env,
    cloud,
    orgId,
    keyPair,
    registry,
    joinedRegistry,
    onDone,
    onExit,
    onEnrolledChanged,
  });
  return (
    <PasskeyMigrationScreen
      controller={controller}
      renderInlineEnroll={(intent, close, onEnrolled) => (
        <MobileDirectEnroll
          env={env}
          orgId={orgId}
          keyPair={keyPair}
          registry={registry}
          intent={intent}
          onEnrolled={onEnrolled}
          onBack={close}
        />
      )}
    />
  );
}
