import { describe, expect, it } from 'vitest';
import { LINK_EXAMPLES as LINK_1, PAIR_EXAMPLES as PAIR_1 } from '../src/examples.js';
import {
  HOME_API as HOME_API_1,
  HOME_LINK_PROLOGUE,
  HOME_PAIR_PROLOGUE,
  HomeAnswer as HomeAnswer1,
  HomeBoxTxt as HomeBoxTxt1,
  homeApiAgreement,
  LinkFrame as LinkFrame1,
  PairFrame as PairFrame1,
} from '../src/index.js';
import {
  APP_EXAMPLES,
  CALL_EXAMPLES,
  CLAIM_RUN,
  ENERGY_PRICE_HISTORY_EXAMPLE,
  ENERGY_PRICE_REFUSED,
  FROM_1X,
  JOIN_REFUSALS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  answerHello,
  askerRefusal,
  ENERGY_CONTRACT_VERSIONS_MAX,
  EnergyContractOutput,
  EnergyContractSetInput,
  EnergyPriceDay,
  EnergyPriceInterval,
  EnergyPricesOutput,
  energyPriceHighlights,
  energyPricesAnswer,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_BOX_PORTS,
  HOME_CALLS,
  HOME_ENERGY_PRICES_MINOR,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_PROLOGUE as HOME_LINK_PROLOGUE_2,
  HOME_MESSAGE_MAX_BYTES,
  HOME_RELAY_PREFACE_MAX,
  HomeAnswer,
  HomeBoxTxt,
  homeAnswerOutput,
  homeJsonBytes,
  homeRelayPreface,
  JoinFrame,
  LinkFrame,
  readAppReady,
  readCall,
  readHomeRelayPreface,
  readReady,
} from '../src/v2/index.js';

describe('Home API 2 and 1.x refuse each other cleanly', () => {
  it('is a new major', () => {
    expect(HOME_API).toEqual({ major: 2, minor: 48 });
    expect(HOME_API_1.major).toBe(1);
    expect(homeApiAgreement(HOME_API_1, HOME_API)).toEqual({ ok: false, whoMustUpdate: 'whombat' });
    expect(homeApiAgreement(HOME_API, HOME_API_1)).toEqual({ ok: false, whoMustUpdate: 'home_box' });
  });

  it('keeps the link’s and the letters’ prologues, so the refusal comes in a frame, not a failed handshake', () => {
    expect(HOME_LINK_PROLOGUE_2).toBe(HOME_LINK_PROLOGUE);
    expect(HOME_LETTERS_PROLOGUE).toBe(HOME_PAIR_PROLOGUE);
    expect(HOME_APP_PROLOGUE).not.toBe(HOME_LINK_PROLOGUE);
  });

  it('announces a 2.x Home box in a way a 1.x Whombat still finds, so it hears the version when it tries', () => {
    const txt = { api: '2.0', state: 'waiting', box: 'nhzrp4zb', claimed: 'yes' };
    expect(HomeBoxTxt.parse(txt)).toEqual(txt);
    expect(HomeBoxTxt1.safeParse(txt).success).toBe(true);
    expect(HomeBoxTxt.safeParse({ ...txt, state: 'paired' }).success).toBe(false);
  });

  it('a 2.x Home box refuses a 1.x Whombat’s hello in a frame 1.x reads', () => {
    const answer = answerHello(FROM_1X.hello, HOME_API);
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(LinkFrame.parse(answer.refused)).toEqual(answer.refused);
    expect(LinkFrame1.parse(answer.refused)).toEqual({
      t: 'refused',
      reason: 'unsupported_version',
      api: HOME_API,
      whoMustUpdate: 'whombat',
    });
  });

  it('a 1.x Home box’s refusal of a 2.x hello reads in 2.x and says the Home box must update', () => {
    const hello = { t: 'hello', api: HOME_API, whombat: { version: '3.270.0' } } as const;
    expect(LinkFrame.safeParse(hello).success).toBe(true);
    // A 1.x Home box reads 2.x's hello (its shape is 1.x's) …
    expect(LinkFrame1.safeParse(hello).success).toBe(true);
    const agreement = homeApiAgreement(hello.api, HOME_API_1);
    expect(agreement).toEqual({ ok: false, whoMustUpdate: 'home_box' });
    // … and refuses it with 1.x's frame, which 2.x reads.
    const refused = {
      t: 'refused',
      reason: 'unsupported_version',
      api: HOME_API_1,
      whoMustUpdate: 'home_box',
    };
    expect(LinkFrame1.safeParse(refused).success).toBe(true);
    expect(LinkFrame.parse(refused)).toEqual(refused);
    // 2.x's own answer to a 2.x hello goes on.
    expect(answerHello(hello, HOME_API)).toEqual({ ok: true, minor: HOME_API.minor });
  });

  it('a 1.x Whombat reads a 2.x Home box’s first letters frame and stops: Whombat must update', () => {
    const ready = CLAIM_RUN.frames[0]?.frame;
    const asOneX = PairFrame1.parse(ready);
    expect(asOneX.t).toBe('pair_ready');
    if (asOneX.t !== 'pair_ready') return;
    expect(homeApiAgreement(HOME_API_1, asOneX.api)).toEqual({ ok: false, whoMustUpdate: 'whombat' });
  });

  it('a 2.x Home box refuses a 1.x pairing start in 1.x’s own words', () => {
    const start = PAIR_1.find((f) => f.t === 'pair_start');
    expect(JoinFrame.safeParse(start).success).toBe(false);
    const refusal = JOIN_REFUSALS.find((f) => f.t === 'pair_refused' && f.reason === 'unsupported_version');
    expect(PairFrame1.parse(refusal)).toEqual(refusal);
    expect(JoinFrame.parse(refusal)).toEqual(refusal);
  });

  it('a 2.x joiner reads a 1.x Home box’s first letters frame and stops: the Home box must update', () => {
    const ready1 = PAIR_1.find((f) => f.t === 'pair_ready');
    expect(readReady(ready1, HOME_API)).toEqual({ ok: false, whoMustUpdate: 'home_box' });
    expect(readReady(CLAIM_RUN.frames[0]?.frame, HOME_API)).toEqual({
      ok: true,
      claimed: false,
      pairId: CLAIM_RUN.pairId,
    });
    expect(readReady({ ...CLAIM_RUN.frames[0]?.frame, api: { major: 3, minor: 0 } }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'whombat',
    });
  });

  it('a 2.x Whombat answers a 1.x app in words the 1.x app reads', () => {
    const answer = HomeAnswer.parse({
      ok: false,
      api: HOME_API,
      error: { code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: 'whombat' },
    });
    expect(HomeAnswer1.parse(answer)).toEqual(answer);
  });

  it('an app reads the Home box’s version first and stops at another major', () => {
    const ready = APP_EXAMPLES[0];
    expect(readAppReady(ready, HOME_API)).toMatchObject({ ok: true });
    expect(readAppReady({ ...ready, api: { major: 3, minor: 0 } }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'whombat',
    });
    expect(readAppReady({ ...ready, api: HOME_API_1 }, HOME_API)).toEqual({
      ok: false,
      whoMustUpdate: 'home_box',
    });
  });

  it('never lets a Whombat speak for a person on a 2.x link', () => {
    expect(LinkFrame1.safeParse(FROM_1X.personAsk).success).toBe(true);
    expect(LinkFrame.safeParse(FROM_1X.personAsk).success).toBe(false);
    expect(LINK_1.some((f) => f.t === 'ask')).toBe(true);
  });

  it('keeps the letters on 1.x’s port, so a 1.x Whombat that pairs hears the version, and gives each channel its own', () => {
    expect(HOME_BOX_PORTS.letters).toBe(4790);
    expect(new Set(Object.values(HOME_BOX_PORTS)).size).toBe(3);
  });

  it('names the channel in one short first line through the relay, and refuses any other', () => {
    for (const channel of ['letters', 'link', 'app'] as const) {
      const line = homeRelayPreface(channel);
      expect(line.length).toBeLessThanOrEqual(HOME_RELAY_PREFACE_MAX);
      expect(readHomeRelayPreface(line)).toBe(channel);
    }
    expect(readHomeRelayPreface('whombat-home/1 link\n')).toBeNull();
    expect(readHomeRelayPreface('whombat-home/2 shell\n')).toBeNull();
    expect(readHomeRelayPreface('whombat-home/2 app')).toBeNull();
  });
});

describe('Home API 2.48 electricity prices', () => {
  const prices = CALL_EXAMPLES['energy.prices'].output;
  const [today, tomorrow] = prices.days;
  const set = CALL_EXAMPLES['energy.contract.set'].input;

  it('only adds calls on the Home box when both sides know them', () => {
    expect(HOME_ENERGY_PRICES_MINOR).toBe(48);
    for (const call of ['energy.prices', 'energy.contract', 'energy.contract.set'] as const) {
      const { input, output } = CALL_EXAMPLES[call];
      const need = call === 'energy.prices' ? 'member' : 'admin';
      expect(HOME_CALLS[call]).toMatchObject({
        since: 48,
        need,
        agents: false,
        screens: false,
        changes: call === 'energy.contract.set' ? 'home_records' : 'nothing',
      });
      for (const [client, box] of [
        [47, 48],
        [48, 47],
      ] as const) {
        expect(readCall('home_box', call, input, client, box)).toEqual({
          ok: false,
          error: { code: 'unknown_call', call },
        });
      }
      expect(readCall('whombat', call, input, 48, 48).ok).toBe(false);
      expect(readCall('home_box', call, input, 48, 48)).toEqual({ ok: true, call, input });
      for (const role of ['owner', 'admin'] as const) {
        expect(askerRefusal(call, { who: 'person', role }, input)).toBeNull();
      }
      expect(askerRefusal(call, { who: 'person', role: 'member' }, input)).toEqual(
        need === 'member' ? null : { code: 'not_allowed', need },
      );
      expect(homeAnswerOutput(call, JSON.parse(JSON.stringify(output)))).toEqual(output);
    }
    for (const call of ['energy.tariff', 'energy.tariff.set'] as const) {
      const { input, output } = CALL_EXAMPLES[call];
      expect(readCall('home_box', call, input, 8, 48).ok).toBe(true);
      expect(answerForMinor(call, homeAnswerOutput(call, output), 8)).toEqual(output);
    }
  });

  it('keeps the switches independent, with ordered contract changes and an explicit end date', () => {
    for (const { call, input, why } of ENERGY_PRICE_REFUSED) {
      expect(readCall('home_box', call, input, 48, 48), why).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    }
    const off = { enabled: false, useForControl: false };
    const end = { effectiveFrom: '2027-01-01', contract: null };
    expect(EnergyContractSetInput.parse(off)).toEqual(off);
    expect(EnergyContractSetInput.parse({ ...set, useForControl: true }).useForControl).toBe(true);
    expect(EnergyContractSetInput.safeParse({ enabled: true }).success).toBe(false);
    expect(EnergyContractSetInput.safeParse({ ...set, version: end }).success).toBe(true);
    expect(EnergyContractOutput.safeParse({ ...off, versions: [set.version, end] }).success).toBe(true);
    for (const versions of [
      [end, set.version],
      [end, end],
    ]) {
      expect(EnergyContractOutput.safeParse({ ...off, versions }).success).toBe(false);
    }
    for (const patch of [
      { supplier: ' ' },
      { settlement: 'day' },
      { vatPercent: 101 },
      { exportFeePerKwh: -1 },
      { exportVat: undefined },
    ]) {
      const version = { ...set.version, contract: { ...set.version.contract, ...patch } };
      expect(EnergyContractSetInput.safeParse({ ...set, version }).success).toBe(false);
    }
  });

  it('separates a historical day, missing data and an unpublished tomorrow on the Amsterdam clock', () => {
    const history = ENERGY_PRICE_HISTORY_EXAMPLE;
    const old = homeAnswerOutput('energy.prices', history.output);
    expect(energyPricesAnswer(history.input, old)).toBe(true);
    expect(energyPricesAnswer({}, old)).toBe(false);
    expect(energyPricesAnswer({}, EnergyPricesOutput.parse(prices))).toBe(true);
    const missing = { ...today, status: 'missing', fetchedAt: null, intervals: [] };
    const page = { ...prices, days: [missing, tomorrow], current: null, next: null, cheapest: [] };
    expect(EnergyPricesOutput.safeParse(page).success).toBe(true);
    for (const patch of [
      { zone: 'DE' },
      { timeZone: 'UTC' },
      { unit: 'EUR/MWh' },
      { source: { ...prices.source, license: '' } },
      { asOf: '2026-10-24T21:59:59Z' },
      { days: [tomorrow, missing] },
      { days: [{ ...tomorrow, day: today.day, expected: 100 }] },
      { current: prices.current },
      { next: prices.next },
      { cheapest: prices.cheapest },
    ])
      expect(EnergyPricesOutput.safeParse({ ...page, ...patch }).success).toBe(false);
    expect(EnergyPriceDay.safeParse({ ...history.output.days[0], expected: 96 }).success).toBe(false);
    expect(EnergyPriceDay.safeParse({ ...today, expected: 96 }).success).toBe(false);
  });

  it('requires ordered UTC quarters and all four market prices before an hour can settle', () => {
    const first = EnergyPriceInterval.parse(prices.current);
    for (const patch of [
      { start: '2026-10-25T02:00:00+02:00' },
      { end: '2026-10-25T00:30:00Z' },
      { start: '2026-10-25T00:01:00Z', end: '2026-10-25T00:16:00Z' },
      { importPerKwh: null },
      { marketPerKwh: Number.NaN },
    ])
      expect(EnergyPriceInterval.safeParse({ ...first, ...patch }).success).toBe(false);
    const partial = { ...today, intervals: [first] };
    expect(EnergyPriceDay.safeParse(partial).success).toBe(false);
    const unpriced = { ...first, importPerKwh: null, exportPerKwh: null };
    expect(EnergyPriceDay.safeParse({ ...today, intervals: [unpriced] }).success).toBe(true);
    expect(EnergyPriceDay.safeParse({ ...partial, settlement: 'quarter' }).success).toBe(true);
    expect(EnergyPriceDay.safeParse({ ...partial, settlement: null }).success).toBe(false);
    for (const patch of [
      { intervals: [unpriced, unpriced] },
      { intervals: [...today.intervals].reverse() },
      { intervals: [{ ...first, exportPerKwh: 0 }, ...today.intervals.slice(1)] },
      { status: 'complete' },
      { day: '2026-10-26', expected: 96 },
    ])
      expect(EnergyPriceDay.safeParse({ ...today, ...patch }).success).toBe(false);
  });

  it('skips started quarters, gaps and missing contract prices and never jumps to a later next price', () => {
    const asOf = '2026-10-25T00:01:00Z';
    const at = (i: number) => new Date(Date.parse(prices.asOf) + i * 900_000).toISOString();
    const intervals = Array.from({ length: 22 }, (_, i) => ({
      start: at(i),
      end: at(i + 1),
      marketPerKwh: 0.1,
      importPerKwh: i < 6 ? -1 : -0.1,
      exportPerKwh: 0,
    })).filter((_, i) => i !== 1 && i !== 5);
    const day = EnergyPriceDay.parse({ ...today, settlement: 'quarter', intervals });
    const highlights = energyPriceHighlights(asOf, [day]);
    expect(highlights.current).toEqual(intervals[0]);
    expect(highlights.next).toBeNull();
    expect(highlights.cheapest.map((w) => [w.hours, w.start, w.end])).toEqual([
      [1, at(6), at(10)],
      [2, at(6), at(14)],
      [4, at(6), at(22)],
    ]);
    const market = intervals.map((p) => ({ ...p, importPerKwh: null, exportPerKwh: null }));
    expect(energyPriceHighlights(asOf, [{ ...day, settlement: null, intervals: market }]).cheapest).toEqual(
      [],
    );
    expect(EnergyPricesOutput.safeParse({ ...prices, asOf, days: [day], ...highlights }).success).toBe(true);
  });

  it('fits a complete 25-hour day and tomorrow, and a full contract history, in one answer each', () => {
    const at = (i: number) => new Date(Date.parse('2026-10-24T22:00:00Z') + i * 900_000).toISOString();
    const days = [today, tomorrow].map((day, d) =>
      EnergyPriceDay.parse({
        ...day,
        status: 'complete',
        settlement: 'quarter',
        intervals: Array.from({ length: day.expected }, (_, i) => ({
          start: at(d * 100 + i),
          end: at(d * 100 + i + 1),
          marketPerKwh: -0.12345678901234566,
          importPerKwh: -0.012345678901234567,
          exportPerKwh: -0.12945678901234567,
        })),
      }),
    );
    const page = EnergyPricesOutput.parse({ ...prices, days, ...energyPriceHighlights(prices.asOf, days) });
    const versions = Array.from({ length: ENERGY_CONTRACT_VERSIONS_MAX }, (_, i) => ({
      effectiveFrom: `${2026 + i}-01-01`,
      contract: { ...set.version.contract, supplier: 'é'.repeat(80) },
    }));
    const history = EnergyContractOutput.parse({ enabled: true, useForControl: false, versions });
    for (const output of [page, history]) {
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
  });
});
