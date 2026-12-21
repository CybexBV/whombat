/** The home picker in Settings includes alerts waiting in other homes, just like their rows in the sheet. */
import { unifiedWords } from '@whombat/client/unified';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { LinkRow } from '../managed/ui';
import { useElsewhere } from '../push/elsewhereStore';
import { ArrowLeftRight } from '../ui/icons';
import { HomesSheet } from './HomesSheet';

export function HomeNameButton({
  box,
  name,
  body,
  first,
}: {
  box: string;
  name: string;
  body: string;
  first: boolean;
}) {
  const { rawLocale } = useI18n();
  const [open, setOpen] = useState(false);
  const waiting = useElsewhere(null, box).homes;
  const count = waiting ? unifiedWords(rawLocale).switcher.waiting(waiting) : null;
  return (
    <>
      <LinkRow
        first={first}
        icon={ArrowLeftRight}
        title={name}
        body={body}
        meta={count}
        label={count ? `${name}, ${count}` : name}
        onPress={() => setOpen(true)}
      />
      <HomesSheet visible={open} onClose={() => setOpen(false)} home={box} />
    </>
  );
}
