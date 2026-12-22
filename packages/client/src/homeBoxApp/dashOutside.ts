/**
 * Which of the home's readings a dashboard's date line may call “outside”: never an indoor thermostat. The rooms the
 * home marks as outside come first, then what says so by its own name, the order in which the Home box chooses the
 * outside temperature of its overview. Without either the line has no temperature.
 */
import type { DashPickValue } from './dashboardEdit';

/** Says outside in English or Dutch, with what Dutch glues to it: “Buitentemperatuur”, but not “Tuinhuis”. */
const SAYS_OUTSIDE =
  /(?<!\p{L})(?:outside|outdoors?|garden|weather|(?:buiten|tuin|weer)(?:temperatuur|temp|thermometer|sensor|voeler|meter|lucht|klimaat|station)?)(?!\p{L})/iu;

/** The same for a device in a room indoors, where a weather station's own display is not outside. */
const SURELY_OUTSIDE =
  /(?<!\p{L})(?:outside|outdoors?|buiten(?:temperatuur|temp|thermometer|sensor|voeler|meter|lucht)?)(?!\p{L})/iu;

/** Says outside with more than a garden, which may be a building's: “Garden shed”. */
const MORE_THAN_GARDEN =
  /(?<!\p{L})(?:outside|outdoors?|weather|(?:buiten|weer)(?:temperatuur|temp|thermometer|sensor|voeler|meter|lucht|klimaat|station)?)(?!\p{L})/iu;

/** An indoor or technical space, which a home may well mark as outside. Dutch glues words before it too. */
const INDOOR_SPACE =
  /(?<!\p{L})(?:indoors?|inside|technical|tech|plant\s+room|utility|storage|garage|stables?|shed|barn|workshop|boiler|mechanical|pump|laundry|cellar|basement|attic|greenhouse|conservatory|(?:pool|garden|summer)\s*house|garden\s+(?:room|office)|cabin|studio|office|server|binnen|technische?|bijgebouw|bijkeuken|serre|kas|\p{L}*(?:schuur|stal|stallen|berging|opslag|loods|kelder|zolder|kast|kamer|verblijf|kantoor|werkplaats|techniek|(?:techniek|stook|pomp|was|machine|installatie)ruimte)(?:tje|je)?|\p{L}+huis(?:je)?)(?!\p{L})/iu;

/** A temperature that isn't the air's. */
const NOT_THE_AIR =
  /dew|feels|apparent|chill|heat-index|set-to|target|^m(?:in|ax)-|floor|water|soil|battery|cpu|device|internal|pcb/;

const unitOf = (v: DashPickValue) => (v.reading?.kind === 'number' ? v.reading.unit : null);

/** The value's own name, without its device's before it. */
const ownName = (v: DashPickValue) =>
  v.name.startsWith(`${v.deviceName} · `) ? v.name.slice(v.deviceName.length + 3) : v.name;

/** How sure it is that a temperature is the one outside, 0 the surest; null when it isn't. */
function outsideRank(v: DashPickValue, marked: ReadonlySet<string> | null): number | null {
  const word = v.value.startsWith(`${v.device}.`) ? v.value.slice(v.device.length + 1) : v.value;
  if (unitOf(v) !== '°C' || v.writable || NOT_THE_AIR.test(word)) return null;
  const sensor = v.deviceKind === 'sensor';
  const says = (words: RegExp) => words.test(ownName(v)) || (sensor && words.test(v.deviceName));
  // “Garden shed” names a building, wherever it stands. One that says outside itself means it.
  if (says(INDOOR_SPACE) && !says(MORE_THAN_GARDEN)) return null;
  // Before the rooms are read, a room's own name stands in for the home's mark.
  const out = !v.room || (marked ? marked.has(v.room) : SAYS_OUTSIDE.test(v.roomName ?? ''));
  if (!out) return says(SURELY_OUTSIDE) ? 3 : null;
  if (says(SAYS_OUTSIDE)) return v.room ? 0 : 3;
  if (!v.room || !sensor || INDOOR_SPACE.test(v.roomName ?? '')) return null;
  return SAYS_OUTSIDE.test(v.roomName ?? '') ? 1 : 2;
}

/**
 * What a date line may show of these values: the temperatures that are outside, the surest first, then the wind.
 * `marked` are the rooms the home marks as outside; without it their names decide.
 */
export function dashGreetingValues(
  values: readonly DashPickValue[],
  marked?: readonly string[],
): DashPickValue[] {
  const rooms = marked ? new Set(marked) : null;
  const outside = values.flatMap((v) => {
    const rank = outsideRank(v, rooms);
    return rank === null ? [] : [{ v, rank }];
  });
  return [
    ...outside.sort((a, b) => a.rank - b.rank).map((x) => x.v),
    ...values.filter((v) => unitOf(v) === 'm/s'),
  ];
}

/** The one temperature and the one wind a date line has of these values. */
export function dashGreetingPicks(values: readonly DashPickValue[], marked?: readonly string[]) {
  const fit = dashGreetingValues(values, marked);
  return {
    temperature: fit.find((v) => unitOf(v) === '°C'),
    wind: fit.find((v) => unitOf(v) === 'm/s'),
  };
}

/** The rooms the home marks as outside; undefined while its overview isn't read. */
export function dashOutsideRooms(
  overview: { floors: readonly { rooms: readonly { id: string; outside: boolean }[] }[] } | null | undefined,
): string[] | undefined {
  return overview?.floors.flatMap((f) => f.rooms.filter((r) => r.outside).map((r) => r.id));
}
