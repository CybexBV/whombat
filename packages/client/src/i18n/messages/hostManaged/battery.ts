import { treeCatalogs } from '../../tree';

/** BATTERY in Settings → Device and network → Voice and devices (`host/battery.ts`). */
export const BATTERY_WORDS = treeCatalogs(
  'hostManaged.battery',
  {
    section: 'BATTERY',
    title: 'Stop charging at',
    level: '{n} %',
    hint: {
      low: 'Kindest to the battery. It lasts a little shorter in a power cut.',
      recommended: 'Recommended: the battery lasts for years and still covers a power cut.',
      full: 'Always charged to full. A battery kept full all day wears out sooner.',
      level: 'While plugged in, the battery stops charging at {n} %.',
    },
    careTitle: 'Battery care',
    careOn: 'While plugged in, the computer stops charging early, at a level it picks.',
    careOff: 'The battery charges to full. A battery kept full all day wears out sooner.',
    noneTitle: 'Charging',
    none: 'This computer doesn’t let Whombat stop its battery charging early.',
    above:
      'It’s at {percent} % now and may stay there while plugged in. It comes down only while Whombat runs on its battery, and then charges only up to {n} %.',
    holds: 'This computer stops charging at {n} %.',
    notHeld:
      'This computer isn’t holding this level right now, so it charges to full. Whombat tries again every hour.',
    failed: 'That didn’t work. Try again.',
  },
  {
    section: 'ACCU',
    title: 'Stop met laden bij',
    level: '{n} %',
    hint: {
      low: 'Het best voor de accu. Bij een stroomstoring houdt hij het iets korter vol.',
      recommended: 'Aanbevolen: de accu gaat jaren mee en vangt nog steeds een stroomstoring op.',
      full: 'Altijd helemaal vol. Een accu die de hele dag vol is, slijt sneller.',
      level: 'Aan de stroom stopt de accu met laden bij {n} %.',
    },
    careTitle: 'Accuzorg',
    careOn: 'Aan de stroom stopt de computer eerder met laden, bij een niveau dat hij zelf kiest.',
    careOff: 'De accu laadt helemaal vol. Een accu die de hele dag vol is, slijt sneller.',
    noneTitle: 'Laden',
    none: 'Deze computer laat Whombat het laden van de accu niet eerder stoppen.',
    above:
      'Hij staat nu op {percent} % en kan daar blijven zolang hij aan de stroom zit. Hij zakt alleen terwijl Whombat op de accu draait, en laadt daarna alleen tot {n} %.',
    holds: 'Deze computer stopt met laden bij {n} %.',
    notHeld:
      'Deze computer houdt dit niveau nu niet vast en laadt dus helemaal vol. Whombat probeert het elk uur opnieuw.',
    failed: 'Dat werkte niet. Probeer het opnieuw.',
  },
);
