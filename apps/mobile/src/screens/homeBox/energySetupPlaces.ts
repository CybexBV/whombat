/** What every part of the energy setup screen gets, and where on the screen its places are. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { EnergyPlace, EnergySetup, EnergySetupView } from '@whombat/client/home-box-app';
import type { HomeEnergySetupPlace, HomeEnergySetupState } from '@whombat/client/home-box-app/react';
import type { View } from 'react-native';

/** The views someone can be sent to: a field, else its unit, else the part's heading. */
export class EnergyAnchors {
  private readonly views = new Map<string, View>();

  at = (key: string) => (view: View | null) => {
    if (view) this.views.set(key, view);
    else this.views.delete(key);
  };

  find({ part, unit, field }: EnergyPlace): View | undefined {
    return (
      (field ? this.views.get(`${unit ?? 'limits'}:${field}`) : undefined) ??
      (unit ? this.views.get(`${part}:${unit}`) : undefined) ??
      this.views.get(part)
    );
  }
}

export interface EnergyPartProps {
  place: HomeEnergySetupPlace;
  state: HomeEnergySetupState;
  setup: EnergySetup;
  view: EnergySetupView;
  o: HomeViewOptions;
  go: (to: EnergyPlace) => void;
  anchors: EnergyAnchors;
}
