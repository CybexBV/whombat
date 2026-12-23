/** A one-time view for private Chat. Build the text from known quantities. Device names, free-form readings,
 * addresses, configuration, source records and the person's identity belong only in the local picker and review. */
import { canonicalJson, type HomeTopic, sha256Hex } from '@whombat/core';
import { controlValueFits, type DevicePage, type Reading, type Value } from '@whombat/home-api';
import type { EnergyPeriodView, HomeRole } from '@whombat/home-api/v2';
import { formatHomeKind, formatHomeMaker, formatHomeReading } from '../homeBox/format';
import { homeEditorChoices } from '../homeBox/ruleForm';
import { homeRulesMayChange } from '../homeBox/rules';
import type { HomeAppSession } from '../homeBox/v2/session';
import { clientTree } from '../i18n/catalog';
import { HOME_QUESTION_WORDS } from '../i18n/messages/homeQuestion';
import type { HomeConnection } from './connection';
import type { ConnectorQuestionStart, ConnectorSnapshot } from './connectorQuestion';
import {
  type EnergyPeriod,
  homeEnergyAmount,
  homeEnergyCost,
  homeEnergyStep,
  homeEnergyWords,
} from './energy';
import { helpQuestionMayGo } from './helpQuestion';
import {
  homeDeviceDecisions,
  homeDeviceDiagnostics,
  homeDeviceHistory,
  homeDeviceTargets,
  homeEnergySetupLines,
  homeEnergyShares,
  homeEnergyTariff,
  readHomeEnergySetup,
} from './homeEvidence';
import { fillWords } from './words';

export const homeQuestionWords = (locale?: string | null) => clientTree(locale, HOME_QUESTION_WORDS);
export type HomeAskStart =
  | ConnectorQuestionStart
  | { kind: 'energy'; period: EnergyPeriod; day: string }
  | { kind: 'device'; device: string }
  | { kind: 'rule' };
/** What the form helps with: a topic on the wire, or a routine, which goes as an automation question. */
export type HomeAskTopic = HomeTopic | 'routine' | 'connector' | 'connectorSetup';
export interface HomeAskOption {
  id: string;
  name: string;
}
export function checkHomeQuestion(ok: unknown): asserts ok {
  if (!ok) throw new Error('Home question unavailable');
}
export function homeMayAsk(role: HomeRole | null | undefined) {
  return homeRulesMayChange(role);
}

/** Refuse common pasted secrets and identifiers. The preview always includes the person's own words in full. */
export function safeHomeQuestion(text: string): boolean {
  const original = text.normalize('NFKC').trim();
  // Screen a copy. Short appliance faults and clock ranges can look like codes or network addresses.
  const s = original
    .replace(/\b(?:error code|fout ?code|storingscode) +(?=[a-z]?\d{1,3}\b)/gi, ' ')
    .replace(/(?:^|\s)(?:on\/off|aan\/uit)(?=$|\s|[.,?!](?:$|\s))/gi, ' ')
    .replace(/(?:^|\s)(?:[01]?\d|2[0-3]):[0-5]\d[-–](?:[01]?\d|2[0-3]):[0-5]\d(?=$|\s|[.,?!](?:$|\s))/g, ' ')
    .replace(
      /(?:^|\s)[A-Z]?[a-z]{12,}(?:systeem|installatie|verwarming|verbruik|temperatuur|voorziening)(?=$|\s|[.,?!](?:$|\s))/g,
      ' ',
    );
  return (
    original.length > 0 &&
    original.length <= 400 &&
    !/[\p{C}@#=/\\<>_`{}[\]$]/u.test(s) &&
    !/\b(?:password|passwd|passphrase|passcode|secret|token|key|api[ -]?key|sk-|pat-|bearer|authorization|cookie|pin|ssid|mac|serial|wachtwoord|sleutel|geheim|pincode|serienummer|code)\b/iu.test(
      s,
    ) &&
    !/(?:[a-z0-9-]+\.)+[a-z]{2,}\b|\d+\.\d+\.\d+|::|(?:[\da-f]{2}[:-]){3}|\d{5}|[\w-]{24}|(?=\w*[a-z])(?=\w*\d)\w{10}/i.test(
      s,
    )
  );
}

/** Setup often involves a four-digit PIN, a grouped pairing code or an uploaded project. */
export function safeConnectorQuestion(question: string): boolean {
  const text = question.normalize('NFKC');
  return (
    safeHomeQuestion(question) &&
    !/(?:\p{N}[\s\p{Pd}]*){4}|\b(?:pairing[ -]?code|setup[ -]?code|koppelcode|toegangscode|passkey|login|knxproj|knxkeys|zip)\b/iu.test(
      text,
    )
  );
}

export function homeIdentity(session: HomeAppSession) {
  const s = session.state();
  checkHomeQuestion(
    s.state === 'open' && (s.route === 'home_network' || s.route === 'own_link') && homeMayAsk(s.you.role),
  );
  return {
    box: session.box,
    person: s.you.person,
    personName: s.you.name,
    role: s.you.role,
    way: s.way,
    home: s.home?.name ?? null,
  };
}
export type HomeIdentity = ReturnType<typeof homeIdentity>;
export function sameHome(connection: HomeConnection, who: HomeIdentity) {
  const session = connection.session();
  checkHomeQuestion(
    connection.box === who.box && session && canonicalJson(homeIdentity(session)) === canonicalJson(who),
  );
  return session;
}
export async function currentHome(connection: HomeConnection, who: HomeIdentity) {
  const session = sameHome(connection, who);
  const me = await session.call('me', {});
  checkHomeQuestion(
    me.person === who.person &&
      me.name === who.personName &&
      me.role === who.role &&
      me.ways.some((w) => w.way === who.way && w.thisOne && (w.kind === 'phone' || w.kind === 'browser')) &&
      sameHome(connection, who) === session,
  );
  return session;
}

export async function homeAskDevices(session: HomeAppSession) {
  const list: HomeAskOption[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  do {
    const page = await session.call('devices', { limit: 200, ...(after ? { after } : {}) });
    for (const d of page.rows)
      list.push({ id: d.id, name: [d.roomName, d.name].filter(Boolean).join(' · ') });
    after = page.next ?? undefined;
    if (after) {
      checkHomeQuestion(!seen.has(after) && page.rows.length && list.length <= page.total);
      seen.add(after);
    }
  } while (after);
  return list;
}

function readValue(reading: Reading | null, locale?: string | null) {
  if (reading?.kind === 'number') return `${reading.value} ${reading.unit}`;
  if (reading?.kind === 'on' || reading?.kind === 'open') return formatHomeReading(reading, locale);
  return null;
}
function energyLines(view: EnergyPeriodView, cost: boolean, locale?: string | null) {
  const w = homeEnergyWords(locale);
  const totals = view.totals;
  const lines: string[] = [];
  for (const key of ['gridImport', 'gridExport', 'solar', 'batteryIn', 'batteryOut', 'car', 'gas'] as const) {
    const value = totals[key];
    if (value !== null)
      lines.push(`${w.series[key]} ${homeEnergyAmount(value, key === 'gas' ? 'm³' : 'kWh', locale)}`);
  }
  if (cost && totals.cost !== null) lines.push(`${w.totals.cost} ${homeEnergyCost(totals.cost, locale)}`);
  return [
    view.from === view.to ? view.from : `${view.from} – ${view.to}`,
    lines.join(' · ') || homeQuestionWords(locale).noTotals,
  ].join('\n');
}

export function homeTarget(page: DevicePage, value: Value, locale?: string | null) {
  const d = page.device;
  const r = value.range;
  const reading = value.reading;
  if (
    d.maker === 'connector' ||
    !value.writable ||
    !r ||
    !reading ||
    r.kind !== reading.kind ||
    (r.kind !== 'number' && r.kind !== 'open' && r.kind !== 'on') ||
    (r.kind === 'number' && (reading.kind !== 'number' || reading.unit !== r.unit))
  )
    return null;
  const choices = homeEditorChoices([{ ...d, values: page.values }]);
  const choice = choices.value(value.id);
  if (!choice?.writable || choice.device !== d.id || !value.id.startsWith(`${d.id}.`)) return null;
  const w = homeQuestionWords(locale);
  const allowed =
    r.kind === 'number'
      ? `${r.min} – ${r.max} ${r.unit} · ${fillWords(w.step, { amount: String(r.step) })}`
      : [true, false]
          .map((flag) =>
            formatHomeReading(
              r.kind === 'on' ? { kind: 'on', on: flag } : { kind: 'open', open: flag },
              locale,
            ),
          )
          .join(' / ');
  const now = readValue(reading, locale);
  // Home checks for devices that operate a door, even a relay sharing its address.
  // Bind the result at review and confirmation without sending it or any addresses to Chat.
  const assistantRule = page.assistantRule === true;
  const device = {
    assistantRule,
    name: d.name,
    room: d.room,
    roomName: d.roomName,
    kind: d.kind,
    maker: d.maker,
    source: page.source,
    where: d.where,
  };
  // Compare the local binding on every review, including a replacement behind the same display name.
  const signature = sha256Hex(canonicalJson({ ...device, value }));
  // A routine binds to the control and its limits, not to a reading that changes while the person is at home.
  const binding = sha256Hex(
    canonicalJson({
      ...device,
      value: { id: value.id, name: value.name, range: r, writable: value.writable },
    }),
  );
  return {
    id: value.id,
    name: value.name,
    assistantRule,
    word: choice.word,
    device: d.id,
    deviceName: d.name,
    kind: d.kind,
    room: d.roomName,
    range: r,
    signature,
    binding,
    allowed,
    now,
    details: `${w.current} · ${now}\n${w.limit} · ${allowed}`,
  };
}
export type HomeTarget = NonNullable<ReturnType<typeof homeTarget>>;

// A valve's position is its opening. A blind's "closed" percentage runs the other way.
// On a heating device a "closed" channel doesn't establish the direction, so omit it.
// Never infer a safe value from a reading that can change before an automation runs.
function ruleLimit({ kind, range, word, assistantRule }: HomeTarget): 'any' | 'omit' | 0 | false {
  if (!assistantRule) return 'omit';
  if ((kind === 'valve' || kind === 'climate') && /^closed(-|$)/.test(word)) return 'omit';
  if (range.kind === 'open') return false;
  if (
    kind === 'climate' &&
    range.kind === 'number' &&
    range.unit === '°C' &&
    (word === 'heating-setpoint' || word === 'heating-target')
  )
    return 'any';
  if (
    kind === 'valve' ||
    /^(valve|heating)(-|$)/.test(word) ||
    (kind === 'climate' && /^position(-|$)/.test(word))
  ) {
    if (range.kind === 'on') return false;
    return controlValueFits(range, 0) ? 0 : 'omit';
  }
  return 'any';
}

export function homeRuleCanSet(target: HomeTarget) {
  return ruleLimit(target) !== 'omit';
}

export function homeRuleWouldOpen(target: HomeTarget, value: boolean | number) {
  const limit = ruleLimit(target);
  return limit !== 'any' && value !== limit;
}

/** One limit for the person's preview, the facts shared with Chat and the review. */
export function homeRuleAllowed(target: HomeTarget, locale?: string | null) {
  const limit = ruleLimit(target);
  if (limit === 'omit') return null;
  if (limit === 'any') return target.allowed;
  const reading =
    target.range.kind === 'number'
      ? `${limit} ${target.range.unit}`
      : formatHomeReading(
          target.range.kind === 'on' ? { kind: 'on', on: false } : { kind: 'open', open: false },
          locale,
        );
  return `${reading} (${homeQuestionWords(locale).routine.closedOnly})`;
}

export function homeRuleDetails(target: HomeTarget, locale?: string | null) {
  const allowed = homeRuleAllowed(target, locale);
  if (allowed === null) return null;
  const w = homeQuestionWords(locale);
  return `${w.current} · ${target.now}\n${w.limit} · ${allowed}`;
}

export interface HomeSnapshot {
  title: string;
  info: string;
  extra: string;
  targets: HomeTarget[];
  /** The targets are a routine's list, `c1` first: the question may name none of them in particular. */
  routine?: boolean;
  connector?: ConnectorSnapshot;
  /** Reads it once more right before it goes, where that isn't the connector question's own read (help on a page). */
  again?: (session: HomeAppSession) => Promise<HomeSnapshot>;
}
export async function homeSnapshot(
  session: HomeAppSession,
  input: { period: EnergyPeriod; day?: string } | { device: string },
  locale?: string | null,
  clock: () => number = Date.now,
): Promise<HomeSnapshot> {
  const w = homeQuestionWords(locale);
  const state = session.state();
  // The energy setup is an owner's and admin's to read.
  const may = state.state === 'open' && homeRulesMayChange(state.you.role);
  if ('period' in input) {
    const now = (await session.call('energy', input)).period;
    checkHomeQuestion(
      now && now.period === input.period && (!input.day || (now.from <= input.day && input.day <= now.to)),
    );
    const day = homeEnergyStep(now.period, now.day, -1);
    const before = (await session.call('energy', { period: now.period, day })).period;
    checkHomeQuestion(
      before &&
        before.period === now.period &&
        before.from <= day &&
        before.to >= day &&
        before.to < now.from,
    );
    // Advice rests on how the home uses its own sun, the tariff and how the energy setup is doing.
    const shares = homeEnergyShares(now.totals, locale);
    const [tariff, setup] = await Promise.all([
      homeEnergyTariff(session, locale),
      may ? readHomeEnergySetup(session) : null,
    ]);
    const totals = (cost: boolean) =>
      [
        w.totals,
        energyLines(now, cost, locale),
        energyLines(before, cost, locale),
        ...shares,
        ...homeEnergySetupLines(setup, cost, locale),
        ...(cost ? tariff : []),
      ].join('\n');
    return { title: w.totals, info: totals(false), extra: totals(true), targets: [] };
  }
  const page = await session.call('device', input);
  const d = page.device;
  checkHomeQuestion(d.id === input.device);
  const health = page.health ?? d.health;
  const header = [
    formatHomeKind(d.kind, locale),
    formatHomeMaker(d.maker, locale),
    health ? w.status[health.state] : null,
    health?.battery != null ? fillWords(w.battery, { amount: String(health.battery) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const values = page.values
    .map((v) => readValue(v.reading, locale))
    .filter(Boolean)
    .slice(0, 12);
  const at = clock();
  const status = [header, ...homeDeviceDiagnostics(page, at, locale)].join('\n');
  // The record of the last day and night only when the person shares readings: what changed, what Home decided.
  const [history, decisions, targets, setup] = await Promise.all([
    homeDeviceHistory(session, page, at, locale),
    homeDeviceDecisions(session, page, at, locale),
    homeDeviceTargets(session, page, at, locale),
    d.kind === 'charger' && may ? readHomeEnergySetup(session) : null,
  ]);
  const evidence = [...history, ...decisions, ...targets, ...homeEnergySetupLines(setup, true, locale)];
  return {
    title: [d.roomName, d.name].filter(Boolean).join(' · '),
    info: status,
    extra: [status, ...(values.length ? [`${w.values} · ${values.join(' · ')}`] : []), ...evidence].join(
      '\n',
    ),
    targets: page.values.flatMap((v) => homeTarget(page, v, locale) ?? []),
  };
}

export function homeQuestionText(
  topic: HomeTopic,
  question: string,
  snapshot: HomeSnapshot,
  extra: boolean,
  target?: HomeTarget,
  locale?: string | null,
) {
  // Help on a connector's page is about keys, logins and ports, so what counts there is what a question holds.
  const help = snapshot.connector?.request.intent === 'help';
  if (help ? !helpQuestionMayGo(question) : !safeHomeQuestion(question)) return null;
  if (snapshot.connector) {
    if (topic !== 'device' || target || snapshot.routine || !(help || safeConnectorQuestion(question)))
      return null;
    return [question.trim(), extra ? snapshot.extra : snapshot.info].join('\n\n');
  }
  const w = homeQuestionWords(locale);
  if (snapshot.routine) {
    // A routine goes as an automation question about the whole list; no single control is picked.
    if (topic !== 'rule' || target || !snapshot.targets.length) return null;
    return [question.trim(), w.topics.routine, extra ? snapshot.extra : snapshot.info].join('\n\n');
  }
  if (topic === 'rule' || topic === 'control') {
    if (!target || !snapshot.targets.includes(target)) return null;
    const details = topic === 'rule' ? homeRuleDetails(target, locale) : target.details;
    if (!details) return null;
    return [question.trim(), w.topics[topic], `${snapshot.info}\n${details}`].join('\n\n');
  }
  return [question.trim(), w.advice, extra ? snapshot.extra : snapshot.info].join('\n\n');
}
