/** Sign-in and security's phones and computers and passkeys: a box's, read with its state (`ManagedTabs`). */
import { useAppServices } from '../../app/providers';
import { useApplianceStatus } from './applianceStatus';
import { ManagedDevices } from './ManagedTabs';

/** Your phones and computers and your passkeys: a box's, read with its state. */
export function Devices({ member }: { member: boolean }) {
  const { managed } = useAppServices();
  // A member's devices without the box's status (theirs to see is only their own list).
  const appliance = useApplianceStatus(!member);
  if (!managed) return null;
  return <ManagedDevices status={appliance.status} onChanged={appliance.reload} member={member} />;
}
