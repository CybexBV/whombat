/** The Energy tab's way into the charger's modal, under the charger's own controls there. */
import { homeChargerSpoken, homeChargerWords } from '@whombat/client/home-box-app';
import type { HomeChargerPlace } from '@whombat/client/home-box-app/react';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { type ChargerOpen, HomeChargerModal } from './ChargerModal';
import { useChargerPlace } from './chargerParts';
import s from './HomeCharger.module.css';

export function ChargerMore({ o }: { o: HomeChargerPlace['o'] }) {
  const here = useHomeBoxHere();
  const place = useChargerPlace(here, o, !!here?.role);
  const [opened, setOpened] = useState<ChargerOpen | null>(null);
  if (!homeChargerSpoken(here?.version ?? null)) return null;
  return (
    <>
      <button
        type="button"
        className={s.moreRow}
        aria-haspopup="dialog"
        data-home-charger-more=""
        onClick={() => setOpened({})}
      >
        {homeChargerWords(o.locale).more}
        <Icon icon={ChevronRight} size={18} />
      </button>
      <HomeChargerModal place={place} opened={opened} onClose={() => setOpened(null)} />
    </>
  );
}
