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
  ENERGY_PROVIDER_REFUSED,
  FROM_1X,
  JOIN_REFUSALS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  answerHello,
  askerRefusal,
  ENERGY_CONTRACT_VERSIONS_MAX,
  ENERGY_PROVIDER_PAGE_SIZE,
  ENERGY_PROVIDER_PLANS_MAX,
  ENERGY_TAX_PERIODS_MAX,
  EnergyContractOutput,
  EnergyContractSetInput,
  EnergyPriceDay,
  EnergyPriceInterval,
  EnergyPricesOutput,
  EnergyProviderCatalogue,
  EnergyProviderPlan,
  EnergyProviderSelection,
  EnergyProviderSetInput,
  EnergyProvidersInput,
  EnergyProvidersOutput,
  energyPriceHighlights,
  energyPricesAnswer,
  energyPricesForMinor,
  energyProviderCharges,
  energyProviderForDay,
  energyProviderManualWriteAllowed,
  energyProviderPage,
  energyProviderSelectionMatches,
  energyProvidersAnswer,
  energyProviderTaxForDay,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_BOX_PORTS,
  HOME_CALLS,
  HOME_ENERGY_PRICES_MINOR,
  HOME_ENERGY_PROVIDERS_MINOR,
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
    expect(HOME_API).toEqual({ major: 2, minor: 60 });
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
      { exportPerKwh: null },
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
    const conditional = EnergyPricesOutput.parse({
      ...page,
      days: days.map((day) => ({ ...day, conditionalExport: true })),
    });
    const market = EnergyPricesOutput.parse(energyPricesForMinor(conditional, 48));
    expect(market.cheapest).toEqual([]);
    expect(market.days.map((d) => d.intervals.length)).toEqual([100, 96]);
    const versions = Array.from({ length: ENERGY_CONTRACT_VERSIONS_MAX }, (_, i) => ({
      effectiveFrom: `${2026 + i}-01-01`,
      contract: { ...set.version.contract, supplier: 'é'.repeat(80) },
    }));
    const history = EnergyContractOutput.parse({ enabled: true, useForControl: false, versions });
    for (const output of [page, conditional, market, history]) {
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
  });
});

describe('Home API conditional export', () => {
  const prices = CALL_EXAMPLES['energy.prices'].output;
  const [today, tomorrow] = prices.days;
  const first = EnergyPriceInterval.parse(prices.current);
  const unknown = { ...first, exportPerKwh: null };

  it('only lets a flagged contract day have known import without export or different credits in an hour', () => {
    const quarter = { ...today, settlement: 'quarter', intervals: [unknown] };
    const variable = [{ ...first, exportPerKwh: 0 }, ...today.intervals.slice(1)];
    for (const day of [
      quarter,
      { ...today, intervals: variable },
      { ...today, intervals: today.intervals.map((p) => ({ ...p, exportPerKwh: null })) },
    ]) {
      expect(EnergyPriceDay.safeParse(day).success).toBe(false);
      expect(EnergyPriceDay.safeParse({ ...day, conditionalExport: true }).success).toBe(true);
    }

    const unpriced = { ...unknown, importPerKwh: null };
    const hour = { ...today, conditionalExport: true };
    expect(EnergyPriceDay.safeParse({ ...hour, intervals: [unpriced] }).success).toBe(true);
    for (const patch of [
      { conditionalExport: false },
      { settlement: null, intervals: [unpriced] },
      { intervals: [unknown] },
      { intervals: [{ ...first, importPerKwh: null }] },
      { intervals: [{ ...unknown, importPerKwh: 0 }, ...today.intervals.slice(1)] },
      { supplier: 'Linden Power' },
      { exportedKwhBeforeStart: 10 },
      { intervals: [{ ...first, batteryKwh: 1 }, ...today.intervals.slice(1)] },
    ])
      expect(EnergyPriceDay.safeParse({ ...hour, ...patch }).success).toBe(false);
  });

  it('checks both summaries against their own quarters and still finds the cheapest import window', () => {
    const intervals = today.intervals.map((p, i) => (i < 2 ? { ...p, exportPerKwh: null } : p));
    const day = { ...today, conditionalExport: true, intervals };
    const output = homeAnswerOutput('energy.prices', {
      ...prices,
      days: [day, tomorrow],
      current: unknown,
      next: intervals[1],
    });
    expect(output.cheapest).toEqual(prices.cheapest);
    for (const patch of [
      { current: first },
      { next: prices.next },
      { cheapest: [] },
      { days: [today, { ...tomorrow, conditionalExport: true }], next: prices.next },
    ])
      expect(EnergyPricesOutput.safeParse({ ...output, ...patch }).success).toBe(false);

    const market = (p: EnergyPriceInterval) => ({ ...p, importPerKwh: null, exportPerKwh: null });
    const projected = energyPricesForMinor(output, 48);
    expect(projected).toEqual({
      ...prices,
      days: [{ ...today, settlement: null, intervals: today.intervals.map(market) }, tomorrow],
      current: market(first),
      next: market(EnergyPriceInterval.parse(prices.next)),
      cheapest: [],
    });
    expect(answerForMinor('energy.prices', output, HOME_ENERGY_PROVIDERS_MINOR - 1)).toEqual(projected);
    expect(answerForMinor('energy.prices', output, HOME_ENERGY_PROVIDERS_MINOR)).toEqual(output);
    expect(output.days[0]).toEqual(day);
    expect(answerForMinor('energy.prices', homeAnswerOutput('energy.prices', prices), 48)).toEqual(prices);
  });

  it('keeps tomorrow’s manual rates when a cheapest window crosses midnight into that day', () => {
    const asOf = '2026-10-25T22:45:00Z';
    const at = (i: number) => new Date(Date.parse(asOf) + i * 900_000).toISOString();
    const days = [
      EnergyPriceDay.parse({
        ...today,
        settlement: 'quarter',
        conditionalExport: true,
        intervals: [{ ...unknown, start: at(0), end: at(1), importPerKwh: -1 }],
      }),
      EnergyPriceDay.parse({
        ...tomorrow,
        status: 'partial',
        intervals: today.intervals.map((p, i) => ({ ...p, start: at(i + 1), end: at(i + 2) })),
      }),
    ];
    const page = EnergyPricesOutput.parse({ ...prices, asOf, days, ...energyPriceHighlights(asOf, days) });
    expect(page.cheapest[0]?.start).toBe(at(0));
    const old = EnergyPricesOutput.parse(answerForMinor('energy.prices', page, 48));
    expect(old.days[1]).toEqual(days[1]);
    expect(old.current).toMatchObject({ importPerKwh: null, exportPerKwh: null });
    expect(old.next).toEqual(page.next);
    expect(old.cheapest).toMatchObject([{ hours: 1, start: at(1), end: at(5) }]);
  });
});

describe('Home API 2.50 Dutch supplier terms', () => {
  const page = CALL_EXAMPLES['energy.providers'].output;
  const set = CALL_EXAMPLES['energy.provider.set'].input;
  const { selection } = set;
  const { plan, tax, revision, effectiveFrom } = selection;
  const [, nextTax] = page.taxes;
  const manual = {
    ...plan,
    exportRule: 'manual',
    exportMarketFactor: null,
    exportMarkup: null,
    exportFee: null,
    exportVat: null,
  } as const;

  it('keeps household choices in the owner or admin session and gates both calls on the agreed minor', () => {
    expect(HOME_ENERGY_PROVIDERS_MINOR).toBe(50);
    for (const call of ['energy.providers', 'energy.provider.set'] as const) {
      const { input, output } = CALL_EXAMPLES[call];
      expect(HOME_CALLS[call]).toMatchObject({
        since: 50,
        need: 'admin',
        screens: false,
        agents: false,
        answeredBy: 'home_box',
        changes: call === 'energy.provider.set' ? 'home_records' : 'nothing',
      });
      for (const [client, box] of [
        [49, 50],
        [50, 49],
      ] as const) {
        expect(readCall('home_box', call, input, client, box)).toEqual({
          ok: false,
          error: { code: 'unknown_call', call },
        });
      }
      expect(readCall('whombat', call, input, 50, 50).ok).toBe(false);
      expect(readCall('home_box', call, input, 50, 50)).toEqual({ ok: true, call, input });
      for (const role of ['owner', 'admin'] as const)
        expect(askerRefusal(call, { who: 'person', role }, input)).toBeNull();
      expect(askerRefusal(call, { who: 'person', role: 'member' }, input)).not.toBeNull();
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).not.toBeNull();
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input)).not.toBeNull();
      expect(homeAnswerOutput(call, JSON.parse(JSON.stringify(output)))).toEqual(output);
    }
    for (const { call, input, why } of ENERGY_PROVIDER_REFUSED)
      expect(readCall('home_box', call, input, 50, 50), why).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    for (const patch of [{ confirmed: false }, { enabled: true }, { useForControl: true }])
      expect(EnergyProviderSetInput.safeParse({ ...set, ...patch }).success).toBe(false);
  });

  it('allows incomplete listings but rejects unsafe or ambiguous public data', () => {
    const catalogue = { plans: [plan, { ...manual, id: 'unverified', importFee: null }], taxes: page.taxes };
    expect(EnergyProviderCatalogue.parse(catalogue)).toEqual(catalogue);
    for (const patch of [
      { id: '-x' },
      { id: 'a'.repeat(49) },
      { supplier: '  ' },
      { plan: 'p'.repeat(61) },
      { source: 'http://linden.example' },
      { source: 'https://user:pass@linden.example/' },
      { source: 'javascript:alert()' },
      { source: `https://linden.example/${'é'.repeat(400)}` },
      { checked: '2026-02-29' },
      { until: '2026-09-30' },
      { settlement: 'day' },
      { importFee: Infinity },
      { exportMarketFactor: 11 },
      { exportFee: -1 },
      { exportMarkup: null },
      { exportVat: null },
      { exportRule: 'script' },
      { exportRule: 'zonneplan' },
      { meter: 'private' },
    ])
      expect(EnergyProviderPlan.safeParse({ ...plan, ...patch }).success).toBe(false);
    for (const patch of [
      { plans: [plan, { ...plan, from: '2027-01-01' }] },
      { selection },
      { taxes: [] },
      { taxes: [nextTax, tax] },
      { taxes: [tax, { ...nextTax, from: tax.until }] },
      { taxes: [{ ...tax, until: null }, nextTax] },
      { taxes: [{ ...tax, throughKwh: 0 }] },
      { taxes: [{ ...tax, energyTaxPerKwh: -0.01 }] },
      { taxes: [{ ...tax, vatPercent: 101 }] },
    ])
      expect(EnergyProviderCatalogue.safeParse({ ...catalogue, ...patch }).success).toBe(false);
  });

  it('binds confirmation to every published field, accepts separate edits and never guesses missing rates', () => {
    const catalogue = EnergyProviderCatalogue.parse({ plans: [plan], taxes: page.taxes });
    expect(energyProviderSelectionMatches(selection, catalogue, revision)).toBe(true);
    expect(energyProviderSelectionMatches(selection, catalogue, revision + 1)).toBe(false);
    for (const patch of [
      { plan: { ...plan, importVatIncluded: false } },
      { plan: { ...plan, importFee: 0 } },
      { tax: { ...tax, energyTaxPerKwh: 0 } },
      { tax: { ...tax, source: plan.source } },
    ])
      expect(energyProviderSelectionMatches({ ...selection, ...patch }, catalogue, revision)).toBe(false);
    for (const patch of [
      { effectiveFrom: '2026-09-30' },
      { settlement: 'choose' },
      { plan: { ...plan, settlement: 'quarter' } },
      { autoTax: undefined },
      { autoTax: true, overrides: { vatPercent: 0 } },
      { overrides: { exportFeePerKwh: -1 } },
      { overrides: { supplier: 'someone else' } },
      { plan: manual },
      { plan: { ...manual, importFee: null } },
      { account: 'private' },
    ])
      expect(EnergyProviderSelection.safeParse({ ...selection, ...patch }).success).toBe(false);

    expect(energyProviderCharges(selection, effectiveFrom, [])).toMatchObject({
      importFee: plan.importFee,
      importVatIncluded: true,
      exportFeePerKwh: 0.005,
      exportVat: plan.exportVat,
    });
    const overrides = {
      importMarkupPerKwh: 0,
      exportMarketFactor: 0,
      exportMarkupPerKwh: 0.03,
      exportFeePerKwh: 0,
      exportVat: 'none',
      energyTaxPerKwh: 0.01,
      vatPercent: 0,
    };
    const withoutFee = { ...manual, importFee: null };
    expect(
      EnergyProviderSelection.safeParse({
        ...selection,
        plan: withoutFee,
        overrides: { ...overrides, importMarkupPerKwh: undefined },
      }).success,
    ).toBe(false);
    const supplied = EnergyProviderSelection.parse({ ...selection, plan: withoutFee, overrides });
    expect(energyProviderCharges(supplied, effectiveFrom, [])).toMatchObject({
      importFee: 0,
      importVatIncluded: false,
    });
    const complete = EnergyProviderSelection.parse({ ...selection, plan: manual, overrides });
    expect(energyProviderCharges(complete, effectiveFrom, [])).toEqual({
      settlement: 'hour',
      importFee: 0,
      importVatIncluded: false,
      throughKwh: tax.throughKwh,
      energyTaxPerKwh: 0.01,
      vatPercent: 0,
      exportRule: 'linear',
      exportMarketFactor: 0,
      exportMarkupPerKwh: 0.03,
      exportFeePerKwh: 0,
      exportVat: 'none',
    });
  });

  it('keeps the approved tax until its inclusive end, then needs consent and independently valid terms', () => {
    const auto = { ...selection, autoTax: true };
    const day = nextTax.from;
    expect(energyProviderTaxForDay(auto, '2026-12-20', page.taxes)).toBeNull();
    expect(energyProviderTaxForDay(auto, tax.until, [{ ...tax, vatPercent: 9 }])).toEqual(tax);
    expect(energyProviderTaxForDay(selection, day, page.taxes)).toBeNull();
    expect(energyProviderTaxForDay(auto, day, [])).toBeNull();
    expect(energyProviderTaxForDay(auto, day, page.taxes)).toEqual(nextTax);
    expect(energyProviderCharges(auto, day, page.taxes)).toMatchObject({
      energyTaxPerKwh: nextTax.energyTaxPerKwh,
      importFee: plan.importFee,
      exportFeePerKwh: 0.005,
    });
    const ends = { ...auto, plan: { ...plan, until: tax.until } };
    expect(energyProviderCharges(ends, day, page.taxes)).toBeNull();
    expect(EnergyProvidersOutput.safeParse({ ...page, day, appliedTax: null }).success).toBe(true);
    expect(EnergyProvidersOutput.safeParse({ ...page, day, appliedTax: nextTax }).success).toBe(false);
    expect(
      EnergyProvidersOutput.safeParse({ ...page, day, selection: auto, appliedTax: nextTax }).success,
    ).toBe(true);
  });

  it('closes an open-ended tax when a later publication names its end, without reviving it in gaps', () => {
    const open = { ...selection, tax: { ...tax, until: null } };
    const auto = { ...open, autoTax: true };
    expect(energyProviderTaxForDay(open, tax.until, [])).toEqual(open.tax);
    expect(energyProviderTaxForDay(open, nextTax.from, page.taxes)).toBeNull();
    expect(energyProviderTaxForDay(auto, nextTax.from, [tax])).toBeNull();
    expect(energyProviderTaxForDay(auto, nextTax.from, page.taxes)).toEqual(nextTax);
    expect(energyProviderTaxForDay(auto, '2028-01-01', [nextTax])).toBeNull();
  });

  it('recognises a successor that was already in force when the open-ended tax was selected', () => {
    const open = { ...selection, tax: { ...tax, until: null } };
    const auto = { ...open, autoTax: true };
    const closed = { ...tax, until: '2026-11-30' };
    const successor = { ...tax, from: '2026-12-01', energyTaxPerKwh: 0.08 };
    for (const from of [successor.from, effectiveFrom]) {
      const current = { ...successor, from };
      expect(energyProviderTaxForDay(open, effectiveFrom, [current])).toBeNull();
      expect(energyProviderTaxForDay(auto, effectiveFrom, [current])).toEqual(current);
      expect(energyProviderTaxForDay(auto, effectiveFrom, [closed, current])).toEqual(current);
      expect(energyProviderTaxForDay(auto, nextTax.from, [current])).toBeNull();
    }
    expect(energyProviderTaxForDay(auto, effectiveFrom, [closed])).toBeNull();
    expect(energyProviderTaxForDay(auto, effectiveFrom, [{ ...successor, until: '2026-12-20' }])).toBeNull();
  });

  it('keeps the conditional rule distinct and requires local history, even when explicitly unknown', () => {
    const special = { ...manual, id: 'zonneplan', supplier: 'Zonneplan', exportRule: 'zonneplan' };
    const zonneplan = { solar: true, battery: false, exportedKwhBeforeStart: 7499.5 };
    const chosen = { ...selection, plan: special, overrides: {}, zonneplan };
    const saved = EnergyProviderSelection.parse(chosen);
    expect(energyProviderCharges(saved, effectiveFrom, [])).toMatchObject({
      exportRule: 'zonneplan',
      zonneplan,
    });
    expect(EnergyProviderSelection.safeParse({ ...selection, zonneplan }).success).toBe(false);
    for (const exportedKwhBeforeStart of [null, 0, 7501])
      expect(
        EnergyProviderSelection.safeParse({ ...chosen, zonneplan: { ...zonneplan, exportedKwhBeforeStart } })
          .success,
      ).toBe(true);
    for (const patch of [
      { plan: { ...special, importFee: -0.01 } },
      { overrides: { importMarkupPerKwh: -0.01 } },
      { zonneplan: undefined },
      { zonneplan: { ...zonneplan, exportedKwhBeforeStart: -1 } },
      { zonneplan: { ...zonneplan, battery: undefined } },
      { overrides: { exportFeePerKwh: 0 } },
      { effectiveFrom: nextTax.from, tax: nextTax },
    ])
      expect(EnergyProviderSelection.safeParse({ ...chosen, ...patch }).success).toBe(false);
  });

  it('accepts a finite, positive export limit only as an optional private Zonneplan input', () => {
    const special = { ...manual, id: 'zonneplan', supplier: 'Zonneplan', exportRule: 'zonneplan' };
    const zonneplan = { solar: true, battery: false, exportedKwhBeforeStart: null };
    const chosen = { ...selection, plan: special, overrides: {}, zonneplan };
    expect(EnergyProviderSelection.parse(chosen).zonneplan).not.toHaveProperty('maxExportKw');
    for (const maxExportKw of [0.001, 11.25, 1_000]) {
      const inputs = { ...zonneplan, maxExportKw };
      const saved = EnergyProviderSetInput.parse({ ...set, selection: { ...chosen, zonneplan: inputs } });
      expect(saved.selection.zonneplan).toEqual(inputs);
      expect(energyProviderCharges(saved.selection, effectiveFrom, [])).toMatchObject({ zonneplan: inputs });
    }
    for (const maxExportKw of [null, '4', -1, 0, 1_000.01, Number.NaN, Number.POSITIVE_INFINITY])
      expect(
        EnergyProviderSelection.safeParse({ ...chosen, zonneplan: { ...zonneplan, maxExportKw } }).success,
      ).toBe(false);
    expect(EnergyProviderPlan.safeParse({ ...special, maxExportKw: 4 }).success).toBe(false);
    expect(EnergyProviderSelection.safeParse({ ...chosen, maxExportKw: 4 }).success).toBe(false);
  });

  it('protects the shared timeline from unaware clients while allowing switch changes and manual contracts', () => {
    const old = CALL_EXAMPLES['energy.contract.set'].input;
    const versions = [
      old.version,
      { effectiveFrom, contract: null },
      { effectiveFrom: nextTax.from, contract: null },
    ];
    const settings = { enabled: true, useForControl: false, versions };
    expect(homeAnswerOutput('energy.contract', settings)).toEqual(settings);
    expect(EnergyContractOutput.safeParse({ ...settings, selection }).success).toBe(false);
    expect(EnergyContractSetInput.safeParse({ ...old, selection }).success).toBe(false);
    expect(energyProviderForDay(old.version.effectiveFrom, versions, [selection])).toBeNull();
    expect(energyProviderForDay(tax.until, versions, [selection])).toEqual(selection);
    expect(energyProviderForDay(nextTax.from, versions, [selection])).toBeNull();
    const off = { enabled: false, useForControl: false };
    expect(energyProviderManualWriteAllowed(48, off, versions, [selection])).toBe(true);
    expect(energyProviderManualWriteAllowed(48, old, versions, [selection])).toBe(true);
    for (const day of [effectiveFrom, tax.until]) {
      const edit = { ...old, version: { ...old.version, effectiveFrom: day } };
      expect(energyProviderManualWriteAllowed(49, edit, versions, [selection])).toBe(false);
      expect(energyProviderManualWriteAllowed(50, edit, versions, [selection])).toBe(true);
    }
  });

  it('keeps saved terms readable when there is no catalogue and rejects inconsistent status', () => {
    const missing = { ...page, plans: [], taxes: [], fetchedAt: null, revision: null };
    expect(EnergyProvidersOutput.parse(missing)).toEqual(missing);
    const taxOnly = {
      ...missing,
      day: '2027-01-01',
      selection: { ...selection, autoTax: true },
      taxes: page.taxes,
      appliedTax: page.taxes[1],
    };
    expect(EnergyProvidersOutput.parse(taxOnly)).toEqual(taxOnly);
    expect(EnergyProvidersOutput.safeParse({ ...taxOnly, appliedTax: null }).success).toBe(false);
    const bundled = { ...page, status: 'disabled', revision: 0, fetchedAt: null };
    expect(EnergyProvidersOutput.parse(bundled)).toEqual(bundled);
    for (const patch of [
      { status: 'ready' },
      { fetchedAt: page.fetchedAt },
      { revision },
      { plans: [plan] },
      { appliedTax: null },
      { selection: null },
      { day: '2026-12-20' },
    ])
      expect(EnergyProvidersOutput.safeParse({ ...missing, ...patch }).success).toBe(false);
  });

  it('keeps the original source date and credit on a confirmed calculator offer', () => {
    const offer = {
      ...plan,
      feeSource: 'https://github.com/zhinees/energieprijzen-nl',
      feeLicense: 'https://creativecommons.org/licenses/by/4.0/',
      offerDate: '2026-09-29',
    };
    const catalogue = EnergyProviderCatalogue.parse({ plans: [offer], taxes: [tax] });
    const saved = EnergyProviderSelection.parse({ ...selection, plan: offer });
    expect(energyProviderSelectionMatches(saved, catalogue, revision)).toBe(true);
    expect(energyProviderSelectionMatches(selection, catalogue, revision)).toBe(false);
    expect(energyProviderSelectionMatches(saved, { plans: [plan], taxes: [tax] }, revision)).toBe(false);
    for (const patch of [{ feeLicense: undefined }, { offerDate: '2027-01-01' }, { importFee: null }])
      expect(
        EnergyProviderCatalogue.safeParse({ ...catalogue, plans: [{ ...offer, ...patch }] }).success,
      ).toBe(false);
  });

  it('pages a full catalogue within the byte limit and never mixes revisions', () => {
    const source = 'https://source.example/'.padEnd(512, 'x');
    const plans = Array.from({ length: ENERGY_PROVIDER_PLANS_MAX }, (_, i) => ({
      ...plan,
      id: String(i).padStart(48, 'x'),
      supplier: '電'.repeat(60),
      plan: '€'.repeat(60),
      source,
    }));
    const taxes = Array.from({ length: ENERGY_TAX_PERIODS_MAX }, (_, i) => ({
      ...tax,
      from: `${2026 + i}-01-01`,
      until: `${2026 + i}-12-31`,
      source,
    }));
    const catalogue = EnergyProviderCatalogue.parse({ plans, taxes });
    expect(catalogue.plans.length).toBeGreaterThanOrEqual(80);
    expect(EnergyProvidersOutput.safeParse({ ...page, plans, taxes }).success).toBe(false);
    const ids: string[] = [];
    let after: EnergyProvidersInput['after'];
    do {
      const input = EnergyProvidersInput.parse({ day: page.day, after });
      const part = energyProviderPage(catalogue, revision, after);
      const output = EnergyProvidersOutput.parse({ ...page, ...part });
      expect(energyProvidersAnswer(input, output)).toBe(true);
      expect(energyProvidersAnswer({ ...input, day: nextTax.from }, output)).toBe(false);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
      ids.push(...output.plans.map((p) => p.id));
      after = output.next ?? undefined;
      if (after) {
        expect(energyProvidersAnswer({ after }, output)).toBe(false);
        expect(energyProviderPage(catalogue, revision + 1, after)).toBeNull();
      }
    } while (after);
    expect(ids).toEqual(plans.map((p) => p.id));
    expect(
      energyProviderPage({ plans: [plan], taxes }, revision, { revision, offset: ENERGY_PROVIDER_PAGE_SIZE }),
    ).toBeNull();
    expect(EnergyProvidersInput.safeParse({ after: { revision, offset: 1 } }).success).toBe(false);
  });
});
