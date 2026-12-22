/** A dashboard's gates, garage doors and locks: each opens its own page over the dashboard. */
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { AccessRows } from './AccessRow';

export function DoorsHere({ devices, back }: { devices: readonly string[] | null; back: string }) {
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  return (
    <AccessRows
      devices={devices}
      side={16}
      onOpen={(device) =>
        navigation.navigate('HomeDevice', { device, back, ...(scope ? { homeBox: scope.box } : {}) })
      }
    />
  );
}
