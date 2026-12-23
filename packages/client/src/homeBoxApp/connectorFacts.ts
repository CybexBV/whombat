/**
 * A page for a connector without a story of its own: a new download, or one built for this home. What it reads and can
 * change is said in a few plain groups (“Reads temperatures, power and the filter.”), from the keys Home knows. A key
 * Home has no words for is left out, never printed.
 *
 *   connectorFacts(family, 'en').line       // “Reads temperatures, power and the filter.”
 */
import type { ConnectorFamily } from '@whombat/home-api/v2';
import { homeList } from '../homeBox/views';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';
import { capabilityGroups, type CapabilityGroup as Group } from './connectorCapabilities';
import type { ConnectorIcon, StoryGet } from './connectorStories';
import { fillWords } from './words';

/** Too general to say when something better is there. */
const VAGUE: ReadonlySet<Group> = new Set(['state', 'signal', 'switches']);
const SHOWN = 4;

const ICONS: Partial<Record<Group, ConnectorIcon>> = {
  lights: 'Lightbulb',
  switches: 'Power',
  covers: 'Blinds',
  temperature: 'Thermometer',
  heating: 'Thermometer',
  hotWater: 'Droplets',
  air: 'Fan',
  filter: 'Funnel',
  power: 'Zap',
  energy: 'Zap',
  solar: 'Sun',
  battery: 'BatteryCharging',
  safety: 'ShieldCheck',
  buttons: 'CircleDot',
  cameras: 'Cctv',
  sound: 'Volume2',
  playback: 'Music',
};

export interface ConnectorFacts {
  line: string;
  short: string;
  gets: StoryGet[];
}

export function connectorFacts(
  family: Pick<ConnectorFamily, 'reads' | 'controls'> | null,
  name: string,
  locale?: string | null,
): ConnectorFacts {
  const w = clientTree(locale, HOME_CONNECTOR_PAGE_WORDS);
  const things = (keys: readonly string[] | null | undefined) => {
    const all = capabilityGroups(keys);
    const clear = all.filter((group) => !VAGUE.has(group));
    return (clear.length ? clear : all).slice(0, SHOWN);
  };
  const said = (groups: Group[]) =>
    homeList(
      groups.map((group) => w.group[group]),
      locale,
    );
  const reads = things(family?.reads);
  const controls = things(family?.controls);
  const readsText = reads.length ? fillWords(w.facts.reads, { things: said(reads) }) : null;
  const controlsText = controls.length ? fillWords(w.facts.controls, { things: said(controls) }) : null;
  const gets: StoryGet[] = [];
  if (readsText)
    gets.push({
      icon: ICONS[reads[0] as Group] ?? 'Gauge',
      title: w.facts.readsTitle,
      text: readsText,
      example: null,
    });
  if (controlsText)
    gets.push({
      icon: 'SlidersHorizontal',
      title: w.facts.controlsTitle,
      text: `${controlsText} ${w.facts.asks}`,
      example: null,
    });
  const line = readsText ?? controlsText ?? fillWords(w.facts.line, { name });
  return {
    line,
    short: line,
    gets: gets.length ? gets : [{ icon: 'Cpu', title: w.title.gets, text: w.facts.nothing, example: null }],
  };
}
