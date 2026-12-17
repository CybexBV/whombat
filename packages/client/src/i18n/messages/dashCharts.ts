import { clientTree, treeCatalogs } from '../tree';

/**
 * The dashboard's chart widgets (Home API 2.38, docs/design/dashboard-widgets.md in whombat-home): Compare readings,
 * Energy use by week or month and a reading's gauge. The home's own names (rooms, devices, values, widget titles) are
 * the person's data and never words of these tables. Plain English and informal-“je” Dutch for web and phone.
 */
export const DASH_CHARTS_WORDS = treeCatalogs(
  'dashCharts',
  {
    ranges: { day: 'Day', week: 'Week', month: 'Month', year: 'Year' },
    rangeGroup: 'Period',
    compare: {
      title: 'Compare readings',
      today: 'today',
      label: '{names}, {period}',
      noReading: 'No reading',
      nothing: 'Nothing recorded in this period yet.',
      loading: 'Reading the history…',
      gone: {
        one: '1 reading is no longer available.',
        other: '{count} readings are no longer available.',
      },
      otherUnit: {
        one: '1 reading is in another unit and isn’t shown.',
        other: '{count} readings are in another unit and aren’t shown.',
      },
      noneLeft: 'The readings for this chart are no longer available. Edit the dashboard to choose others.',
      latest: 'Latest {value}',
    },
    usage: {
      title: 'Energy use',
      gridImport: 'Grid import',
      cost: 'Est. net cost',
      earned: 'Est. net earnings',
      perDay: 'Grid import per day',
      caption: '{span} · {what}',
      bar: '{when} · {amount}',
      noBar: '{when} · No reading',
      label: 'Grid import per day, {span}',
      nothing: 'Nothing measured in this period yet.',
      loading: 'Reading energy use…',
      noMeter: 'Energy use appears here once Home reads an electricity meter, such as a P1 smart meter.',
    },
    gauge: {
      title: 'Gauge',
      range: '{min} to {max}',
      label: '{name}: {value}, on a range of {range}',
      above: 'Above the range',
      below: 'Below the range',
      noReading: 'No reading yet',
      notNumber: 'This reading isn’t a number, so it can’t show on a gauge.',
      gone: 'This reading is no longer available. Edit the dashboard to choose another.',
    },
    notCurrent: 'Not current',
    lastRead: 'Last read {when}',
  },
  {
    ranges: { day: 'Dag', week: 'Week', month: 'Maand', year: 'Jaar' },
    rangeGroup: 'Periode',
    compare: {
      title: 'Metingen vergelijken',
      today: 'vandaag',
      label: '{names}, {period}',
      noReading: 'Geen meting',
      nothing: 'In deze periode is nog niets gemeten.',
      loading: 'Geschiedenis lezen…',
      gone: {
        one: '1 meting is niet meer beschikbaar.',
        other: '{count} metingen zijn niet meer beschikbaar.',
      },
      otherUnit: {
        one: '1 meting heeft een andere eenheid en staat er niet in.',
        other: '{count} metingen hebben een andere eenheid en staan er niet in.',
      },
      noneLeft:
        'De metingen van deze grafiek zijn niet meer beschikbaar. Bewerk het dashboard om andere te kiezen.',
      latest: 'Laatst {value}',
    },
    usage: {
      title: 'Energieverbruik',
      gridImport: 'Van het net',
      cost: 'Geschatte nettokosten',
      earned: 'Geschatte nettowinst',
      perDay: 'Van het net per dag',
      caption: '{span} · {what}',
      bar: '{when} · {amount}',
      noBar: '{when} · Geen meting',
      label: 'Van het net per dag, {span}',
      nothing: 'In deze periode is nog niets gemeten.',
      loading: 'Energieverbruik lezen…',
      noMeter: 'Je energieverbruik staat hier zodra Thuis een stroommeter leest, zoals een slimme P1-meter.',
    },
    gauge: {
      title: 'Meter',
      range: '{min} tot {max}',
      label: '{name}: {value}, op een bereik van {range}',
      above: 'Boven het bereik',
      below: 'Onder het bereik',
      noReading: 'Nog geen meting',
      notNumber: 'Deze meting is geen getal en kan dus niet op een meter.',
      gone: 'Deze meting is niet meer beschikbaar. Bewerk het dashboard om een andere te kiezen.',
    },
    notCurrent: 'Niet actueel',
    lastRead: 'Laatst gemeten {when}',
  },
);

export function dashChartsWords(locale?: string | null) {
  return clientTree(locale, DASH_CHARTS_WORDS);
}
