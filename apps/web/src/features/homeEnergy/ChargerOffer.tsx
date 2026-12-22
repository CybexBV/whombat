/**
 * Under “Home doesn't steer this charger” (Home API 2.56): the owner's way to let it, or that Home only gives advice
 * about this kind for now. Nobody else is offered what they can't do.
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeCharger, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { useEnergyChargerOffer } from '@whombat/client/home-box-app/react';
import { cx } from '../../components/cx';
import h from '../homeBox/HomeSection.module.css';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { useEnergySetupPlace } from './energySetupParts';
import s from './HomeEnergySetup.module.css';

export function ChargerOffer({ charger, o }: { charger: HomeCharger; o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  const place = useEnergySetupPlace(here, o);
  const offer = useEnergyChargerOffer(place, {
    device: charger.device,
    blocked: charger.control.blocked,
  });
  if (!here || !offer) return null;
  const w = homeEnergySetupWords(o.locale);
  const advice = offer.kind === 'advice';
  return (
    <div className={s.offer} data-home-energy-offer={offer.kind}>
      <p>{advice ? w.charger.rehearsal : w.charger.setUpSub}</p>
      <Link
        to={`${here.base}/energy/setup` as never}
        search={{ unit: offer.unit } as never}
        className={cx(h.btn, s.offerLink)}
      >
        {advice ? w.open : w.charger.setUp}
      </Link>
    </div>
  );
}
