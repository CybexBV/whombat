/** Gates, garage doors and locks outside a room on the phone: a dashboard's, and on Home the ones to take a look at. */
import { accessNeedsLook, homeAccessWords } from '@whombat/client/home-box-app';
import { useHomeAccess } from '@whombat/client/home-box-app/react';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { DoorClosed } from '../../../ui/icons';
import { HomeCard, HomeCardHead } from '../parts';
import { AccessRows } from './AccessRow';
import { useAccessPlace } from './accessParts';

/** Each opens its own page over the page they are on. */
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

/** Only a door left open or in trouble, with its buttons; nothing while all is well. */
export function AccessLookHere({ back }: { back: string }) {
  const place = useAccessPlace();
  const points = useHomeAccess(place).data?.points;
  const devices = points ? accessNeedsLook(points) : [];
  if (!devices.length) return null;
  return (
    <HomeCard>
      <HomeCardHead icon={DoorClosed} title={homeAccessWords(place.o.locale).look} />
      <DoorsHere devices={devices} back={back} />
    </HomeCard>
  );
}
