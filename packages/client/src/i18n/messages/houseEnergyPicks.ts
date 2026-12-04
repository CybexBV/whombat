import { treeCatalogs } from '../tree';

/**
 * House settings → Energy meters (`../../house-history/energy-picks.ts`): picking which meters count for grid in/out,
 * solar, battery in/out, and per-device use, plus resetting back to suggestions.
 */
export const HOUSE_ENERGY_PICKS_WORDS = treeCatalogs(
  'houseEnergyPicks',
  {
    section: 'Energy',
    title: 'Energy meters',
    row: {
      none: 'No meters picked yet',
      owner: { one: '{count} meter · Your picks', other: '{count} meters · Your picks' },
      ha_seed: { one: '{count} meter · From Home Assistant', other: '{count} meters · From Home Assistant' },
      suggested: { one: '{count} meter · Suggested', other: '{count} meters · Suggested' },
      change: 'Change',
    },
    source: {
      owner: {
        title: 'Your picks',
        hint: 'Whombat uses these meters even when devices move or Home Assistant is paused.',
      },
      ha_seed: {
        title: 'Started from Home Assistant',
        hint: 'Whombat keeps these picks when devices move or Home Assistant is paused.',
      },
      suggested: {
        title: 'Suggested by Whombat',
        hint: 'Picked from your meters’ names. Save your own choices to keep them fixed.',
      },
    },
    rolesLabel: 'Energy roles',
    roles: {
      grid_in: { label: 'Grid in', hint: 'Electricity imported from the grid.' },
      grid_out: { label: 'Grid out', hint: 'Electricity sent back to the grid.' },
      solar: { label: 'Solar', hint: 'Electricity produced by solar panels.' },
      battery_in: { label: 'Battery charged', hint: 'Electricity stored in your battery.' },
      battery_out: { label: 'Battery used', hint: 'Electricity drawn from your battery.' },
      device: {
        label: 'Devices',
        hint: 'Individual appliances, heat pumps, chargers and smart plugs.',
      },
    },
    filter: { all: 'All', picked: 'Picked' },
    search: 'Find a meter',
    noMatch: 'Nothing matches “{query}”.',
    nonePicked: 'No meters picked yet.',
    empty: 'No energy meters found in your house yet.',
    more: 'Show more',
    paused: 'Paused',
    suggestedTag: 'Suggested',
    usedFor: 'In {role}',
    toggleLabel: 'Use {name} for {role}',
    save: 'Save',
    saved: 'Energy meters saved.',
    reset: 'Reset to suggestions',
    resetDone: 'Reset to suggestions.',
    resetDoneHa: 'Reset to Home Assistant’s energy setup.',
    invalidTarget: 'One of those meters isn’t available any more. Reload and try again.',
  },
  {
    section: 'Energie',
    title: 'Energiemeters',
    row: {
      none: 'Nog geen meters gekozen',
      owner: { one: '{count} meter · Jouw keuzes', other: '{count} meters · Jouw keuzes' },
      ha_seed: { one: '{count} meter · Uit Home Assistant', other: '{count} meters · Uit Home Assistant' },
      suggested: { one: '{count} meter · Voorgesteld', other: '{count} meters · Voorgesteld' },
      change: 'Wijzigen',
    },
    source: {
      owner: {
        title: 'Jouw keuzes',
        hint: 'Whombat gebruikt deze meters ook als apparaten overgaan of Home Assistant op pauze staat.',
      },
      ha_seed: {
        title: 'Overgenomen uit Home Assistant',
        hint: 'Whombat bewaart deze keuzes als apparaten overgaan of Home Assistant op pauze staat.',
      },
      suggested: {
        title: 'Voorgesteld door Whombat',
        hint: 'Gekozen op basis van de namen van je meters. Sla je eigen keuzes op om ze vast te zetten.',
      },
    },
    rolesLabel: 'Energierollen',
    roles: {
      grid_in: { label: 'Net in', hint: 'Stroom die je van het net afneemt.' },
      grid_out: { label: 'Net uit', hint: 'Stroom die je teruglevert aan het net.' },
      solar: { label: 'Zon', hint: 'Stroom opgewekt door zonnepanelen.' },
      battery_in: { label: 'Batterij laden', hint: 'Stroom die je batterij in gaat.' },
      battery_out: { label: 'Batterij ontladen', hint: 'Stroom die uit je batterij komt.' },
      device: {
        label: 'Apparaten',
        hint: 'Losse apparaten, warmtepompen, laadpalen en slimme stekkers.',
      },
    },
    filter: { all: 'Alle', picked: 'Gekozen' },
    search: 'Zoek een meter',
    noMatch: 'Niets komt overeen met “{query}”.',
    nonePicked: 'Nog geen meters gekozen.',
    empty: 'Nog geen energiemeters gevonden in je huis.',
    more: 'Meer tonen',
    paused: 'Gepauzeerd',
    suggestedTag: 'Voorgesteld',
    usedFor: 'Bij {role}',
    toggleLabel: 'Gebruik {name} voor {role}',
    save: 'Opslaan',
    saved: 'Energiemeters opgeslagen.',
    reset: 'Zet terug op voorstellen',
    resetDone: 'Teruggezet op voorstellen.',
    resetDoneHa: 'Teruggezet op de energie-instelling van Home Assistant.',
    invalidTarget: 'Een van die meters is niet meer beschikbaar. Laad opnieuw en probeer het nog eens.',
  },
);
