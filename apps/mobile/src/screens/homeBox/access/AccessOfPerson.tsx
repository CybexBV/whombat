/** On the owner's People page on the phone: the doors this person may open. They are decided in Settings → Security. */
import { homeAccessWords } from '@whombat/client/home-box-app';
import { useAccessOfPerson } from '@whombat/client/home-box-app/react';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { useAccessPlace } from './accessParts';

export function AccessOfPerson({ person }: { person: string }) {
  const theme = useTheme();
  const place = useAccessPlace();
  const lines = useAccessOfPerson(place, person);
  if (!lines.length) return null;
  return (
    <Text
      size={13.5}
      lh={1.45}
      color={theme.colors.mut}
      testID={`access-of-${person}`}
      style={{ paddingHorizontal: 16, paddingBottom: 14 }}
    >
      {`${homeAccessWords(place.o.locale).mayOpen} · ${lines.join(', ')}`}
    </Text>
  );
}
