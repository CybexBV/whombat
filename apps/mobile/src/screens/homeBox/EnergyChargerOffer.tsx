/**
 * Under “Home doesn't steer this charger” in the charger's sheet (Home API 2.56): the owner's way to let it, or that
 * Home only gives advice about this kind for now. Nobody else is offered what they can't do.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HomeCharger, homeEnergySetupWords } from '@whombat/client/home-box-app';
import { useEnergyChargerOffer } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { Button } from '../../ui/primitives';
import { EnergySmall, useEnergySetupPlace } from './energySetupParts';

export function EnergyChargerOffer({
  charger,
  o,
  onSetUp,
}: {
  charger: HomeCharger;
  o: HomeViewOptions;
  /** Opens the setup at this unit once the sheet is down. */
  onSetUp: (unit: string) => void;
}) {
  const offer = useEnergyChargerOffer(useEnergySetupPlace(o), {
    device: charger.device,
    blocked: charger.control.blocked,
  });
  if (!offer) return null;
  const w = homeEnergySetupWords(o.locale);
  const advice = offer.kind === 'advice';
  return (
    <View style={{ gap: 10, marginTop: 10 }} testID={`energy-offer-${offer.kind}`}>
      <EnergySmall>{advice ? w.charger.rehearsal : w.charger.setUpSub}</EnergySmall>
      <Button
        variant="secondary"
        wrap
        label={advice ? w.open : w.charger.setUp}
        onPress={() => onSetUp(offer.unit)}
      />
    </View>
  );
}
