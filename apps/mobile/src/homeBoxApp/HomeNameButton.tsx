/**
 * A home's name at the top of its pages in Whombat Home (docs/decisions/multi-box.md, product-apps.md): the house, the
 * home's name, what waits on the person's other homes and a chevron, opening the sheet of homes (`HomesSheet`). While
 * the home's session is open the phone remembers it as last seen, so the sheet can say when that was. Whombats have
 * their own app: nothing they sent counts here.
 */
import { nameButtonLabel } from '@whombat/client/unified';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { useElsewhere } from '../push/elsewhereStore';
import { useTheme } from '../theme/theme';
import { NAME_BUTTON_TARGET, NAME_BUTTON_TARGET_STYLE, NameFace, useCompactName } from '../ui/nameButtonFace';
import { Touchable } from '../ui/Touchable';
import { HomesSheet } from './HomesSheet';
import { useHomeBoxScope } from './here';
import { HomeMark } from './parts';
import { noteHomeSeen } from './SwitchRows';

export function HomeNameButton({ box, name }: { box: string; name: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const compact = useCompactName();
  const [open, setOpen] = useState(false);
  const elsewhere = useElsewhere(null, box);
  const phase = useHomeBoxScope()?.state.phase ?? null;
  useEffect(() => {
    if (phase !== 'open') return;
    noteHomeSeen(box);
    return () => noteHomeSeen(box);
  }, [phase, box]);
  // Seen from the home, what the person's other homes sent.
  const waiting = elsewhere.homes;
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="fade"
        ringRadius={NAME_BUTTON_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={nameButtonLabel({ name, count: waiting, boxes: true, locale: rawLocale })}
        accessibilityState={{ expanded: open }}
        testID="home-name-button"
        style={NAME_BUTTON_TARGET_STYLE}
      >
        <NameFace
          mark={<HomeMark size={26} ring={theme.colors.sf2} />}
          name={name}
          compact={compact}
          waiting={waiting}
        />
      </Touchable>
      <HomesSheet visible={open} onClose={() => setOpen(false)} home={box} />
    </>
  );
}
