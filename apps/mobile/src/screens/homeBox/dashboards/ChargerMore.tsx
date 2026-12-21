/** The Energy tab's way into the charger's sheet, under the charger's own controls there. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeChargerSpoken, homeChargerWords } from '@whombat/client/home-box-app';
import { useState } from 'react';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { type ChargerOpen, ChargerRow, ChargerSheet } from './ChargerSheet';
import { useChargerPlace } from './chargerParts';

export function ChargerMore({ o, back }: { o: HomeViewOptions; back: string }) {
  const place = useChargerPlace(o, !!useHomeBoxScope()?.role);
  const [opened, setOpened] = useState<ChargerOpen | null>(null);
  if (!homeChargerSpoken(place.version)) return null;
  return (
    <>
      <ChargerRow label={homeChargerWords(o.locale).more} side={16} onPress={() => setOpened({})} />
      <ChargerSheet place={place} opened={opened} back={back} onClose={() => setOpened(null)} />
    </>
  );
}
