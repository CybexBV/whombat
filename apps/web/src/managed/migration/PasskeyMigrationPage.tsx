import type { ApplianceRegistry, ControlSession } from '@whombat/client/managed';
import type { ManagedEnvironment } from '../connect';
import { HostedDirectEnroll } from '../HostedDirectEnroll';
import type { EndpointKey } from '../keys';
import { PasskeyMigrationWizard } from './PasskeyMigrationWizard';
import { usePasskeyMigration } from './usePasskeyMigration';

/**
 * `/migrate` route container: wires live Whombat / Home Box / Control orchestration into the visual wizard
 * and renders inline screen-letters / recovery-kit enrollment right in place when needed.
 */
export function PasskeyMigrationPage({
  env,
  cloud,
  keyPair,
  registry,
  onNavigate,
  onEnrolledChanged,
}: {
  env: ManagedEnvironment;
  cloud: ControlSession;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  onNavigate: (to: string) => void;
  onEnrolledChanged?: () => void;
}) {
  const controller = usePasskeyMigration({
    env,
    cloud,
    keyPair,
    registry,
    onNavigate,
    ...(onEnrolledChanged && { onEnrolledChanged }),
  });

  if (controller.inlineEnroll) {
    return (
      <HostedDirectEnroll
        env={env}
        keyPair={keyPair}
        registry={registry}
        intent={controller.inlineEnroll}
        onEnrolled={controller.onInlineEnrolled}
        onBack={controller.closeInlineEnroll}
      />
    );
  }

  return <PasskeyMigrationWizard controller={controller} />;
}
