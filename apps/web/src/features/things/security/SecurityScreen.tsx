/** Security in the Servers place (`/security`): its row picked in the list beside it on a wide window. */
import { SECURITY_PATH } from '@whombat/client';
import { PageInPlace } from '../places/ThingPlace';
import { SecurityPage } from './SecurityPage';

export function SecurityScreen({ burrow }: { burrow: string }) {
  return (
    <PageInPlace burrow={burrow} place="servers" selected={SECURITY_PATH}>
      <SecurityPage burrow={burrow} />
    </PageInPlace>
  );
}
