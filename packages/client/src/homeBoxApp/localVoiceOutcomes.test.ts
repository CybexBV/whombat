/** Check what a resident would see and exactly what Home would review, independently of the parser. */
import { You } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { voiceWords } from './localVoiceCommon';
import { lamp, setup } from './localVoiceFixture';

describe.each(['en', 'nl'])('Household dialogue in %s', (locale) => {
  const say = (en: string, nl: string) => (locale === 'en' ? en : nl);
  const words = voiceWords(locale);

  it.each([
    ['Which of the lights are still on?', 'Welke lampen staan er nog aan?', 'first'],
    ['Are any lights still on?', 'Staan er nog lampen aan?', 'first'],
    ['Where are the lights still on?', 'Waar brandt er nog licht?', 'first'],
    ['Are there any lights on in the kitchen?', 'Branden er nog lampen in de keuken?', 'first'],
    ['What lights are off now?', 'Welke lampjes staan nu uit?', 'reading'],
    ['Which lights are off in the lounge?', 'Welke lichten zijn uit in de huiskamer?', 'reading'],
    ['Is the reading light still off?', 'Staat de lees lamp nog uit?', 'reading'],
    ['What’s the status of the reading lamp?', 'Hoe staat het met de leeslamp?', 'reading'],
    ['Are the lights on in the living room?', 'Zijn de lampen aan in de woon kamer?', 'reading'],
    ['Is the roller blind open?', 'Is het rol gordijn al open?', 'blind'],
    ['Are the kitchen shades closed?', 'Zijn de keukengordijnen dicht?', 'blind'],
    ['How warm is the kitchen?', 'Hoe warm is de keuken?', 'climate'],
    ['What’s the current temperature downstairs?', 'Hoeveel graden is het beneden?', 'climate'],
    [
      'Can you tell me how cold it is in the kitchen?',
      'Kun je me vertellen hoe koud het is in de keuken?',
      'climate',
    ],
    ['Temperature in the kitchen?', 'Temperatuur in de keuken?', 'climate'],
    ['What is the thermostat set to?', 'Wat is de stand van de thermostaat?', 'climate'],
  ] as const)('reads just the measurement for %s / %s', async (en, nl, which) => {
    const s = setup(locale);
    if (s.reading.state.basis !== 'measured') throw Error();
    s.reading.state.reading = { kind: 'on', on: false };
    const reply = await s.dialogue.ask(say(en, nl));
    expect(reply.kind, reply.text).toBe('answer');
    expect(reply.lines).toHaveLength(1);
    expect(reply.lines[0]).toContain(s[which].name);
    const values = { first: /On|Aan/i, reading: /Off|Uit/i, climate: /21[,.]5 °C/, blind: /25/ };
    expect(reply.lines[0]).toMatch(values[which]);
    expect(reply.confirm).toBeNull();
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });

  it.each([
    [
      'Would you please switch the kitchen light on for me?',
      'Wil je de keukenlamp even aanzetten?',
      'first',
      'power',
      true,
    ],
    [
      'Uh, please turn the kitchen light off.',
      'Ehm, doe even het licht in de keuken uit.',
      'first',
      'power',
      false,
    ],
    [
      'Hey Home, switch off the reading light!',
      'Hé computer, zet de lees lamp uit!',
      'reading',
      'power',
      false,
    ],
    [
      'Could you turn on the living-room lamp?',
      'Zou je de lamp in de woonkamer willen aandoen?',
      'reading',
      'power',
      true,
    ],
    [
      'Turn the livingroom lights off please',
      'Kun je de woonkamerverlichting uit schakelen?',
      'reading',
      'power',
      false,
    ],
    ['Light in the lounge on', 'Lampje in de huiskamer aan', 'reading', 'power', true],
    [
      'Switch the reading lamp off for a quarter of an hour',
      'Doe de leeslamp uit voor een kwartiertje',
      'reading',
      'power',
      false,
      900,
    ],
    [
      'Turn on the light in the kitchen for an hour and a half',
      'Zet het keukenlicht aan voor anderhalf uur',
      'first',
      'power',
      true,
      5400,
    ],
    [
      'Dim the kitchen light to thirty-five per cent',
      'Kun je het keukenlicht dimmen tot vijf en dertig procent?',
      'first',
      'brightness',
      35,
    ],
    [
      'Set the kitchen light to 75 %',
      'Stel de keukenverlichting in op vijfenzeventig procent',
      'first',
      'brightness',
      75,
    ],
    [
      'Set the heating to 20 point five degrees',
      'Kun je de verwarming op 20 komma vijf graden zetten?',
      'climate',
      'setpoint',
      20.5,
    ],
    [
      'Set the thermostat to twenty two degrees Celsius',
      'Zet de thermo staat op twee en twintig graden Celsius',
      'climate',
      'setpoint',
      22,
    ],
    [
      'Make it nineteen degrees in the kitchen',
      'Maak het negentien graden in de keuken',
      'climate',
      'setpoint',
      19,
    ],
    ['Make the kitchen two degrees cooler', 'Maak de keuken twee graden koeler', 'climate', 'setpoint', 19.5],
    ['A little warmer downstairs', 'Een graad warmer beneden', 'climate', 'setpoint', 22.5],
    [
      'Please raise the kitchen roller blind',
      'Kun je het rolgordijn in de keuken openen?',
      'blind',
      'position',
      0,
    ],
    ['Lower the kitchen shade please', 'Wil je het keukengordijn even sluiten?', 'blind', 'position', 100],
    ['Shut the kitchen blinds', 'Gordijnen in de keuken dicht', 'blind', 'position', 100],
    [
      'Set the roller blind to sixty percent open',
      'Zet de zonwering op zestig procent open',
      'blind',
      'position',
      40,
    ],
    ['Stop the kitchen shade', 'Stop het rolluik in de keuken', 'blind', 'stop', 'stop'],
  ] as const)('checks the exact change for %s / %s', async (...[en, nl, target, action, value, seconds]) => {
    const s = setup(locale);
    const reply = await s.dialogue.ask(say(en, nl));
    expect(reply.kind, reply.text).toBe('preview');
    expect(reply.confirm).toBe(words.confirm);
    expect(reply.lines[0]).toContain(s[target].name);
    expect(s.asked.map((r) => [r.target, r.choice])).toEqual([
      [s[target].target, { kind: 'set', intent: { action, value }, ...(seconds ? { seconds } : {}) }],
    ]);
    expect(s.writes()).toEqual([]);
  });

  it.each([
    ['Is the reading lamp on?', 'Brandt de leeslamp?', 'En waarom?', 'And why?', 'reading'],
    ['Are the kitchen curtains open?', 'Zijn de gordijnen in de keuken open?', 'Waarom?', 'Why?', 'blind'],
  ] as const)(
    'switches language when asking for evidence after %s / %s',
    async (en, nl, followNl, followEn, which) => {
      const s = setup(locale);
      expect((await s.dialogue.ask(say(en, nl))).kind).toBe('answer');
      const why = await s.dialogue.ask(say(followNl, followEn));
      expect(why.lines[0]).toContain(s[which].name);
      expect(why.lines).toContain(words.noDecision);
      expect(s.asked).toEqual([]);
      expect(s.writes()).toEqual([]);
    },
  );

  it.each([
    ['The one in the living room', 'Die in de woonkamer'],
    ['No, I meant the reading lamp', 'Nee ik bedoelde de leeslamp'],
    ['Option two', 'Nummer twee'],
    ['The last one please', 'De laatste graag'],
    ['In the lounge?', 'In de huiskamer?'],
  ])('narrows the original choice with %s / %s', async (en, nl) => {
    const s = setup(locale);
    const pick = await s.dialogue.ask(
      say('Turn the lamp off for 10 minutes', 'Doe de lamp uit voor tien minuten'),
    );
    expect(pick.kind).toBe('clarify');
    expect(pick.choices).toHaveLength(2);
    expect(s.asked).toEqual([]);
    const p = await s.dialogue.ask(say(en, nl));
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0]).toMatchObject({
      target: s.reading.target,
      choice: { seconds: 600, intent: { action: 'power', value: false } },
    });
    expect(s.writes()).toEqual([]);
  });

  it('distinguishes a subset of the answer from asking about another room', async () => {
    const s = setup(locale);
    const extra = lamp('f', 'Wall lamp', 'kitchen', 'kitchen-wall');
    if (extra.state.basis !== 'measured') throw Error();
    extra.state.reading = { kind: 'on', on: false };
    s.page.targets.push(extra);
    const list = await s.dialogue.ask(say('Which lights are still on?', 'Welke lampen branden er nog?'));
    expect(list.lines).toHaveLength(2);
    const p = await s.dialogue.ask(
      say('Turn off just the ones in the kitchen', 'Zet alleen die in de keuken uit'),
    );
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target]);
    const q = await s.dialogue.ask(say('How warm is it there?', 'Hoe warm is het daar?'));
    expect(q.lines[0]).toContain(s.climate.name);
    const blind = await s.dialogue.ask(say('Close the blind in that room', 'Sluit het gordijn daar'));
    expect(blind.kind, blind.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target, s.blind.target]);
    expect(s.writes()).toEqual([]);
  });

  it('keeps only the lights from the answer when the room follows the verb', async () => {
    const s = setup(locale);
    const extra = lamp('f', 'Wall lamp', 'kitchen', 'kitchen-wall');
    s.page.targets.push(extra);
    const list = await s.dialogue.ask(say('Which lights are on?', 'Welke lampen staan aan?'));
    expect(list.lines).toHaveLength(3);
    s.page.targets.push(lamp('g', 'Shelf', 'kitchen', 'kitchen-shelf'));
    const change = await s.dialogue.ask(say('Turn them off in the kitchen', 'Zet ze uit in de keuken'));
    expect(change.kind, change.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target, extra.target]);
    expect(s.writes()).toEqual([]);
  });

  it('asks which room when two real rooms share a translation, and recognises their common floor', async () => {
    const s = setup(locale);
    s.options.after = (name, value) =>
      name === 'overview'
        ? {
            floors: [
              {
                id: 'ground',
                name: 'Begane grond',
                rooms: [
                  { id: 'kitchen', name: 'Office', floor: 'ground' },
                  { id: 'living-room', name: 'Study', floor: 'ground' },
                ],
              },
            ],
          }
        : value;
    const pick = await s.dialogue.ask(
      say('Turn off all the office lights', 'Zet alle lampen in de werkkamer uit'),
    );
    expect(pick.kind).toBe('clarify');
    expect(pick.choices).toHaveLength(2);
    expect(s.asked).toEqual([]);
    s.dialogue.reset();
    const floor = await s.dialogue.ask(
      say('Turn off all the lights downstairs', 'Zet alle lampen beneden uit'),
    );
    expect(floor.kind, floor.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target, s.reading.target]);
    expect(s.writes()).toEqual([]);
  });

  it('uses the room for a different question but drops it if the earlier device disappears', async () => {
    const s = setup(locale);
    await s.dialogue.ask(say('How warm is the kitchen?', 'Hoe warm is het in de keuken?'));
    const q = await s.dialogue.ask(say('And the roller blind?', 'En het rolgordijn?'));
    expect(q.kind, q.text).toBe('answer');
    expect(q.lines[0]).toContain(s.blind.name);
    s.page.targets = s.page.targets.filter((t) => t !== s.blind);
    const stale = await s.dialogue.ask(say('Turn off the light there', 'Doe daar het licht uit'));
    expect(stale.kind).toBe('problem');
    expect(stale.choices).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });

  it('preserves a timer when only the level changes', async () => {
    const s = setup(locale);
    await s.dialogue.ask(
      say('Dim the kitchen lamp to 20% for an hour', 'Dim de keukenlamp tot 20% voor een uur'),
    );
    const p = await s.dialogue.ask(say('Make that 45 percent', 'Maak er 45 procent van'));
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked[1]?.choice).toEqual({
      kind: 'set',
      intent: { action: 'brightness', value: 45 },
      seconds: 3600,
    });
    expect(s.writes()).toEqual([]);
  });

  it('keeps the room, setting and duration across languages, and only sends the last review', async () => {
    const s = setup(locale);
    const p = await s.dialogue.ask(
      say('Dim the kitchen light to 50% for 15 minutes', 'Dim de keukenlamp tot 50% voor een kwartier'),
    );
    expect(p.kind, p.text).toBe('preview');
    const next = await s.dialogue.ask(say('Nee, ik bedoelde veertig procent', 'Actually forty per cent'));
    expect(next.kind, next.text).toBe('preview');
    const final = await s.dialogue.ask(say('Actually, twenty minutes', 'Liever twintig minuten'));
    expect(final.kind, final.text).toBe('preview');
    expect(s.asked.map((r) => [r.target, r.choice])).toEqual(
      [
        [50, 900],
        [40, 900],
        [40, 1200],
      ].map(([value, seconds]) => [
        s.first.target,
        { kind: 'set', intent: { action: 'brightness', value }, seconds },
      ]),
    );
    expect(s.writes()).toEqual([]);
    expect((await s.dialogue.confirm(final)).kind).toBe('done');
    expect((await s.dialogue.confirm(next)).kind).toBe('problem');
    expect(s.sent).toEqual([{ request: s.asked.at(-1)?.request, review: 'review-3', confirmed: true }]);
  });

  it('changes rooms by name without widening a measurement to all devices', async () => {
    const s = setup(locale);
    const answer = await s.dialogue.ask(say('Is the reading lamp on?', 'Brandt de leeslamp?'));
    expect(answer.lines[0]).toContain(s.reading.name);
    const q = await s.dialogue.ask(say('And what about the kitchen?', 'En hoe zit het met de keuken?'));
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0]).toContain(s.first.name);
    const first = await s.dialogue.ask(say('Turn it off', 'Zet hem maar uit'));
    expect(first.kind).toBe('preview');
    const other = await s.dialogue.ask(say('Do the same in the lounge', 'Doe dat ook in de woonkamer'));
    expect(other.kind, other.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target, s.reading.target]);
    expect((await s.dialogue.confirm(first)).kind).toBe('problem');
    expect(s.writes()).toEqual([]);
  });
});

describe.each(['en', 'nl'])('Choosing a household name in %s', (locale) => {
  const say = (en: string, nl: string) => (locale === 'en' ? en : nl);
  const off = (name: string) => say(`Switch off ${name}`, `Zet ${name} uit`);
  const words = voiceWords(locale);

  it.each([
    ['Lumière', 'Lumiere'],
    ['Maanlicht', 'Maan licht'],
    ['South-west', 'South west'],
    ['Patio lamp', 'Patiolamp'],
    ['Staande lamp', 'floor lamp'],
    ['Table lamp', 'tafel lamp'],
  ])('recognises %s as %s only in the current household', async (name, heard) => {
    const s = setup(locale);
    s.first.name = name;
    const review = await s.dialogue.ask(off(heard));
    expect(review.kind, review.text).toBe('preview');
    expect(review.lines[0]).toContain(name);
    expect(s.asked[0]?.target).toBe(s.first.target);
    const other = setup(locale);
    expect((await other.dialogue.ask(off(heard))).kind).toBe('problem');
    expect(other.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });

  it.each([
    ['Oranje', 'Oranhe'],
    ['Wisteria', 'Wistera'],
    ['Marigold', 'Mariggold'],
    ['Sterrenhemel', 'Sterrenheml'],
    ['Seashell', 'Seashelll in kitchen'],
    ['Morgenrood', 'Morgnerood in de keuken'],
    ['Wandlamp', 'wall lamp in the kithcen'],
    ['Small lamp', 'lamp in de kuuken'],
  ])('asks before using %s for the uncertain name “%s”', async (name, heard) => {
    const s = setup(locale);
    s.first.name = name;
    const hint = await s.dialogue.ask(off(heard));
    expect(hint.kind, hint.text).toBe('clarify');
    expect(hint.confirm).toBeNull();
    expect(hint.text).toBe(words.suggest);
    expect(hint.choices).toHaveLength(1);
    expect(hint.choices[0]).toContain(name);
    expect(s.asked).toEqual([]);
    const p = await s.dialogue.choose(hint, 0);
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.first.target]);
    expect(s.writes()).toEqual([]);
    expect((await s.dialogue.confirm(p)).kind).toBe('done');
    expect(s.writes()).toEqual(['targets.choose']);
  });

  it('disambiguates equally close names by room, even if the list order changes', async () => {
    const s = setup(locale);
    s.first.name = 'Marina';
    s.reading.name = 'Marisa';
    const choose = await s.dialogue.ask(off('Marita'));
    expect(choose.choices.map((label) => label.split(' · ')[0])).toEqual(['Marina', 'Marisa']);
    expect(s.asked).toEqual([]);
    s.page.targets.reverse();
    const p = await s.dialogue.ask(say('The one in the lounge', 'Die in de woonkamer'));
    expect(p.kind, p.text).toBe('preview');
    expect(s.asked.map((r) => r.target)).toEqual([s.reading.target]);
    expect(s.writes()).toEqual([]);
  });

  it.each(['room', 'button', 'ordinal'])(
    'corrects a %s choice to the other of two, retaining the timer',
    async (method) => {
      const s = setup(locale);
      const pick = await s.dialogue.ask(
        say('Switch the light off for ten minutes', 'Zet de lamp uit voor tien minuten'),
      );
      expect(pick.choices).toHaveLength(2);
      const first =
        method === 'button'
          ? await s.dialogue.choose(pick, 0)
          : await s.dialogue.ask(method === 'room' ? say('Kitchen', 'Keuken') : say('First', 'De eerste'));
      expect(first.kind, first.text).toBe('preview');
      s.page.targets.reverse();
      const change = await s.dialogue.ask(say('No, the other one', 'Nee, ik bedoelde die andere'));
      expect(change.kind, change.text).toBe('preview');
      expect(s.asked.map((r) => r.target)).toEqual([s.first.target, s.reading.target]);
      expect(s.asked[1]?.choice).toEqual({
        kind: 'set',
        intent: { action: 'power', value: false },
        seconds: 600,
      });
      expect(s.writes()).toEqual([]);
      expect((await s.dialogue.confirm(change)).kind).toBe('done');
      expect(s.sent).toEqual([{ request: s.asked[1]?.request, review: 'review-2', confirmed: true }]);
    },
  );

  it.each(['unselected', 'three', 'renamed', 'replaced'])(
    'rejects “the other one” for a %s choice',
    async (reason) => {
      const s = setup(locale);
      if (reason === 'three') s.page.targets.push(lamp('f', 'Wall lamp', 'kitchen', 'wall'));
      const pick = await s.dialogue.ask(say('Switch the light off', 'Zet de lamp uit'));
      if (reason !== 'unselected') await s.dialogue.choose(pick, 0);
      if (reason === 'renamed') s.first.name = 'New name';
      if (reason === 'replaced') s.page.targets[1] = lamp('g', s.reading.name, 'living-room', 'other');
      const before = s.asked.length;
      const change = await s.dialogue.ask(say('The other one', 'De andere'));
      expect(change.kind).toBe('problem');
      expect(s.asked).toHaveLength(before);
      expect(s.writes()).toEqual([]);
    },
  );

  it('keeps the original question pending until the person selects an exact name', async () => {
    const s = setup(locale);
    s.first.name = 'Sunflower';
    const choose = await s.dialogue.ask(say('Why is Sunfloer still on?', 'Waarom staat Sunfloer nog aan?'));
    expect(choose.kind).toBe('clarify');
    expect(choose.lines).toEqual([]);
    const answer = await s.dialogue.ask(say('I meant Sunflower', 'Ik bedoelde Sunflower'));
    expect(answer.kind, answer.text).toBe('answer');
    expect(answer.lines[0]).toContain(s.first.name);
    expect(answer.lines).toContain(words.noDecision);
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });

  it.each([
    ['Yes', 'Ja'],
    ['Turn it off', 'Zet hem uit'],
    ['Do it', 'Doe maar'],
    ['Not that one', 'Die niet'],
    ['The third one', 'De derde'],
    ['Cancel', 'Laat maar'],
  ])('never resolves a spelling suggestion by “%s” / “%s”', async (en, nl) => {
    const s = setup(locale);
    s.first.name = 'Moonbeam';
    const hint = await s.dialogue.ask(off('Monbeam'));
    expect(hint.choices).toHaveLength(1);
    expect((await s.dialogue.ask(say(en, nl))).confirm).toBeNull();
    expect((await s.dialogue.choose(hint, 0)).kind).toBe('problem');
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });

  it('does not disclose private near matches in choices or evidence', async () => {
    const s = setup(locale);
    s.first.name = 'Marina';
    s.reading.name = 'Marisa';
    s.reading.state = { basis: 'unknown', why: 'private' };
    for (const c of s.reading.capabilities) c.permission = 'off';
    const result = await s.dialogue.ask(off('Marita'));
    expect(result.kind).toBe('clarify');
    expect(result.choices).toHaveLength(1);
    expect(result.choices[0]).toContain('Marina');
    expect(JSON.stringify(result)).not.toContain('Marisa');
    expect(s.writes()).toEqual([]);
  });

  it.each(['removed', 'renamed', 'role', 'expired', 'closed', 'reset'])(
    'drops the choice when %s',
    async (reason) => {
      const s = setup(locale);
      s.first.name = 'Starlight';
      const pick = await s.dialogue.ask(off('Starlihgt'));
      expect(pick.kind).toBe('clarify');
      if (reason === 'removed') s.page.targets[0] = lamp('f', 'Starlight', 'kitchen', 'other');
      if (reason === 'renamed') s.first.name = 'Daylight';
      if (reason === 'role')
        s.options.after = (name, r) => (name === 'me' ? { ...You.parse(r), role: 'member' } : r);
      if (reason === 'expired') s.advance(120000);
      if (reason === 'closed') s.options.open = false;
      if (reason === 'reset') s.dialogue.reset();
      const result = await s.dialogue.choose(pick, 0);
      expect(result.kind).toBe('problem');
      expect(JSON.stringify(result)).not.toContain('Starlight');
      expect(s.asked).toEqual([]);
      expect(s.writes()).toEqual([]);
    },
  );

  it.each([
    ['Turn off the reading lamp in the kitchen', 'Zet de leeslamp in de keuken uit'],
    ['Turn off the kitchen light in the bedroom', 'Doe het keukenlicht in de slaapkamer uit'],
    ['Turn on the lamp in the wrong room', 'Zet de lamp in de verkeerde kamer aan'],
    ['Turn on Star 7', 'Schakel Star 7 in'],
    ['Turn off Star 1', 'Zet Star 1 uit'],
    ['Turn on Jan', 'Zet Jan aan'],
    ['Could you not turn on the reading lamp?', 'Wil je de leeslamp niet aanzetten?'],
    ['No kitchen light on', 'Geen keukenlicht aan'],
    ['Do not turn it on', 'Doe hem niet aan'],
    ['Don t switch it off', 'Zet hem nooit uit'],
    ['Switch it off if the light is on', 'Zet hem uit als het licht aan is'],
    ['Dim the kitchen light to 20 or 50%', 'Dim de keukenlamp tot 20 of 50%'],
    ['Turn it on and off', 'Zet hem aan en uit'],
    ['Switch off lamp in de kuuk en', 'Zet lamp in de kuuk en uit'],
    ['Turn off the reading lamp later', 'Doe de leeslamp later uit'],
    ['Switch on the lamp tomorrow', 'Doe de lamp morgen aan'],
    ['Open the garage door', 'Open de garagedeur'],
    ['Switch off the socket', 'Zet het stopcontact uit'],
    ['Turn it on for zero minutes', 'Zet hem aan voor nul minuten'],
    ['Turn it off, but not now', 'Doe hem uit, maar niet nu'],
    ['Set it to 22', 'Zet hem op 22'],
  ])('refuses to reinterpret “%s” / “%s” using the previous target', async (en, nl) => {
    const s = setup(locale);
    s.page.targets.push(lamp('f', 'Star 2', 'kitchen', 'star'), lamp('g', 'Jas', 'kitchen', 'short'));
    expect((await s.dialogue.ask(say('Is the ceiling on?', 'Staat Ceiling aan?'))).kind).toBe('answer');
    const result = await s.dialogue.ask(say(en, nl));
    expect(result.kind, result.text).toBe('problem');
    expect(result.choices).toEqual([]);
    expect((await s.dialogue.ask(say('Turn it on', 'Zet hem aan'))).confirm).toBeNull();
    expect(s.asked).toEqual([]);
    expect(s.writes()).toEqual([]);
  });
});
