import { EN, NL, resolveScreenLanguage, screenFormatLocale } from './i18n/catalog';

type Word = (key: keyof typeof EN) => string;

/**
 * Every word the screen draws itself (the views bring the rest). Plain English, curly quotes, the middle dot; the words
 * Settings shows too (`DESK_SCREEN_WORDS` in core) are the same, which a test keeps so.
 */
function screenCatalog(word: Word) {
  return {
    /** Whombat's own widgets, as Settings lists them. */
    own: {
      clock: { name: word('own.clock.name') },
      status: { name: word('own.status.name') },
      now: { name: word('own.now.name') },
      strip: { name: word('own.strip.name') },
      work: { name: word('own.work.name') },
      coming: { name: word('own.coming.name') },
      done: { name: word('own.done.name') },
      weather: { name: word('own.weather.name') },
      news: { name: word('own.news.name') },
      software: { name: word('own.software.name') },
    },
    widget: {
      server: word('widget.server'),
      figures: word('widget.figures'),
      panel: word('widget.panel'),
      widget: word('widget.widget'),
    },
    pill: { one: word('pill.one'), many: word('pill.many') },
    locked: { ask: word('locked.ask'), hidden: word('locked.hidden') },
    /** A Home widget's controls (docs/decisions/home.md): the words the Home section says for the same moments. */
    home: {
      on: word('home.on'),
      off: word('home.off'),
      onLevel: word('home.onLevel'),
      open: word('home.open'),
      closed: word('home.closed'),
      closedPct: word('home.closedPct'),
      line: {
        waiting: word('home.waiting'),
        onItsWay: word('home.onItsWay'),
        not_confirmed: word('home.notConfirmed'),
        paused: word('home.refusedPaused'),
        no_answer: word('home.noAnswer'),
        failed: word('home.failed'),
        unlock: word('home.unlockFirst'),
      },
      paused: word('home.paused'),
      pausedTag: word('home.pausedTag'),
      scenes: word('home.scenes'),
      sceneSet: word('home.sceneSet'),
      scenePartly: word('home.scenePartly'),
      brightness: word('home.brightness'),
      howFarClosed: word('home.howFarClosed'),
      lower: word('home.lower'),
      raise: word('home.raise'),
      openDoor: word('home.openDoor'),
      closeDoor: word('home.closeDoor'),
      unlockToOpen: word('home.unlockToOpen'),
      doorName: word('home.doorName'),
    },
    now: {
      doneOne: word('now.doneOne'),
      doneMany: word('now.doneMany'),
      empty: word('now.empty'),
    },
    strip: {
      done: word('strip.done'),
      next: word('strip.next'),
      more: word('strip.more'),
      off: word('strip.off'),
    },
    server: {
      processor: word('server.processor'),
      memory: word('server.memory'),
      disk: word('server.disk'),
      /** The meters' short names, as the server cards wrote them. */
      keys: {
        cpu: word('server.keys.cpu'),
        memory: word('server.keys.memory'),
        disk: word('server.keys.disk'),
      },
      /** Under the big figure of the smallest form. */
      cpu: word('server.cpu'),
      chart: word('server.chart'),
      ranges: {
        '1h': word('server.ranges.1h'),
        '24h': word('server.ranges.24h'),
        '7d': word('server.ranges.7d'),
      },
      bad: word('server.bad'),
      off: word('server.off'),
    },
    work: { steps: word('work.steps'), now: word('work.now'), next: word('work.next') },
    done: { empty: word('done.empty') },
    list: { empty: word('list.empty'), count: word('list.count') },
    /** The weather widget's own words (the forecast's own come in its view: the place, what the sky does, the credit). */
    weather: {
      now: word('weather.now'),
      today: word('weather.today'),
      highLow: word('weather.highLow'),
      short: word('weather.short'),
      feels: word('weather.feels'),
      rain: word('weather.rain'),
      rainChance: word('weather.rainChance'),
      sun: word('weather.sun'),
      polarDay: word('weather.polarDay'),
      polarNight: word('weather.polarNight'),
      /** Core `WEATHER_WORDS`, kept equal by a test. */
      problem: word('weather.problem'),
      noPlace: word('weather.noPlace'),
    },
    /** The news widget's (core `NEWS_WORDS`, kept equal by a test). */
    news: { empty: word('news.empty'), problem: word('news.problem') },
    modal: {
      since: word('modal.since'),
      asks: word('modal.asks'),
      of: word('modal.of'),
      previous: word('modal.previous'),
      next: word('modal.next'),
      fix: word('modal.fix'),
      open: word('modal.open'),
      answer: word('modal.answer'),
      notNow: word('modal.notNow'),
      close: word('modal.close'),
      pin: word('modal.pin'),
      looking: word('modal.looking'),
      fixing: word('modal.fixing'),
      fixed: word('modal.fixed'),
      /** A screen elsewhere never answers or takes a step (DK-138). */
      elsewhereAsk: word('modal.elsewhereAsk'),
      elsewhereLook: word('modal.elsewhereLook'),
    },
    ago: {
      now: word('ago.now'),
      min: word('ago.min'),
      hour: word('ago.hour'),
      hourMin: word('ago.hourMin'),
      day: word('ago.day'),
    },
    back: word('back'),
    trying: word('trying'),
    /** A widget taking over for a moment, by why (the contract's `DESK_SCREEN_WORDS.spotlight`). */
    spotlight: { doorbell: word('spotlight.doorbell') },
    pages: word('pages'),
    page: word('page'),
    editing: { empty: word('editing.empty'), emptyMore: word('editing.emptyMore') },
    /** The Software page (Whombat software-page.md): its sections, states and notes. */
    flows: {
      quiet: word('flows.quiet'),
      threadsOne: word('flows.threadsOne'),
      threadsMany: word('flows.threadsMany'),
      noThreads: word('flows.noThreads'),
      helpers: word('flows.helpers'),
      helpersOne: word('flows.helpersOne'),
      nearlyOut: word('flows.maker.nearly'),
      thread: {
        working: word('flows.thread.working'),
        waiting: word('flows.thread.waiting'),
        starting: word('flows.thread.starting'),
        council: word('flows.thread.council'),
      },
      /** What a thread at work is busy with now, on its card's pill. */
      doing: {
        reading: word('flows.doing.reading'),
        thinking: word('flows.doing.thinking'),
        editing: word('flows.doing.editing'),
        testing: word('flows.doing.testing'),
        fixing: word('flows.doing.fixing'),
        building: word('flows.doing.building'),
        shipping: word('flows.doing.shipping'),
        helpers: word('flows.doing.helpers'),
        command: word('flows.doing.command'),
      },
      council: word('flows.council'),
      round: word('flows.round'),
      roundOnly: word('flows.roundOnly'),
      /** As the council card's plaques say them. */
      pose: {
        waiting: word('flows.pose.waiting'),
        thinking: word('flows.pose.thinking'),
        answered: word('flows.pose.answered'),
        agrees: word('flows.pose.agrees'),
        doubts: word('flows.pose.doubts'),
        resting: word('flows.pose.resting'),
      },
      /** Where the makers' output goes besides the threads and the council. */
      beta: word('flows.beta'),
      production: word('flows.production'),
      since: word('flows.since'),
      seconds: word('flows.seconds'),
      apps: { android: word('flows.android'), ios: word('flows.iphone') },
      now: word('flows.now'),
      /** A source nobody connected. */
      missing: {
        models: word('flows.missing.models'),
        code: word('flows.missing.code'),
        builds: word('flows.missing.builds'),
      },
      /** A source that is connected but didn't answer just now. */
      down: {
        models: word('flows.down.models'),
        code: word('flows.down.code'),
        builds: word('flows.down.builds'),
      },
      weekLeft: word('flows.weekLeft'),
      weekLeftOf: word('flows.weekLeftOf'),
      justNow: word('flows.justNow'),
      ago: word('flows.ago'),
      /** The line at the top: what is going on now, as parts of one sentence. */
      say: {
        quiet: word('flows.say.quiet'),
      },
      /** The newest thing that happened; `…Hidden` where a locked screen leaves out what it was about. */
      news: {
        started: word('flows.news.started'),
        startedHidden: word('flows.news.startedHidden'),
        done: word('flows.news.done'),
        doneHidden: word('flows.news.doneHidden'),
        waits: word('flows.news.waits'),
        waitsHidden: word('flows.news.waitsHidden'),
        council: word('flows.news.council'),
        councilHidden: word('flows.news.councilHidden'),
        round: word('flows.news.round'),
        roundOnly: word('flows.news.roundOnly'),
        councilDone: word('flows.news.councilDone'),
        councilDoneHidden: word('flows.news.councilDoneHidden'),
        passed: word('flows.news.passed'),
        passedNoWhere: word('flows.news.passedNoWhere'),
        passedHidden: word('flows.news.passedHidden'),
        failed: word('flows.news.failed'),
        failedNoWhere: word('flows.news.failedNoWhere'),
        failedHidden: word('flows.news.failedHidden'),
        landed: word('flows.news.landed'),
        landedHidden: word('flows.news.landedHidden'),
        beta: word('flows.news.beta'),
        betaHidden: word('flows.news.betaHidden'),
        app: word('flows.news.app'),
        appOut: word('flows.news.appOut'),
        appHidden: word('flows.news.appHidden'),
      },
      machine: {
        processor: word('flows.machine.processor'),
        memoryShort: word('flows.machine.memoryShort'),
        nothing: word('flows.machine.nothing'),
        busyWith: word('flows.machine.busyWith'),
        busyOther: word('flows.machine.busyOther'),
        busyBoth: word('flows.machine.busyBoth'),
        off: word('flows.machine.off'),
        chart: word('flows.machine.chart'),
        work: {
          tests: word('flows.machine.work.tests'),
          land: word('flows.machine.work.land'),
          ci: word('flows.machine.work.ci'),
          candidate: word('flows.machine.work.candidate'),
          code: word('flows.machine.work.code'),
        },
      },
      machines: {
        none: word('flows.machines.none'),
        down: word('flows.machines.down'),
      },
      thinkingOne: word('flows.thinkingOne'),
      thinking: word('flows.thinking'),
      wrapping: word('flows.wrapping'),
      allAgreed: word('flows.allAgreed'),
      changesWanted: word('flows.changesWanted'),
      appsLabel: word('flows.appsLabel'),
      totalUnit: word('flows.totalUnit'),
      eta: {
        left: word('flows.etaLeft'),
        minSec: word('flows.etaMinSec'),
        min: word('flows.etaMin'),
        sec: word('flows.etaSec'),
        hourMin: word('flows.etaHourMin'),
      },
      whombat: {
        line: word('flows.whombatLine'),
      },
      way: {
        how: word('flows.way.how'),
      },
      change: {
        hidden: word('flows.change.hidden'),
        checking: word('flows.change.checking'),
        parts: word('flows.change.parts'),
        checkWaits: word('flows.change.checkWaits'),
        chipFixing: word('flows.change.chipFixing'),
        notYet: word('flows.change.notYet'),
        machine: word('flows.change.machine'),
        checked: word('flows.change.checked'),
        joining: word('flows.change.joining'),
        joinWaits: word('flows.change.joinWaits'),
        ahead: word('flows.change.ahead'),
        releaseWaits: word('flows.change.releaseWaits'),
        releasing: word('flows.change.releasing'),
        joinedAt: word('flows.change.joinedAt'),
        right: {
          waiting: word('flows.change.right.waiting'),
          joined: word('flows.change.right.joined'),
        },
      },
      release: {
        next: word('flows.release.next'),
        stopped: word('flows.release.stopped'),
        name: word('flows.release.name'),
      },
      night: {
        passed: word('flows.night.passed'),
        failed: word('flows.night.failed'),
        running: word('flows.night.running'),
        othersOne: word('flows.night.othersOne'),
        othersMany: word('flows.night.othersMany'),
      },
      how: {
        title: word('flows.how.title'),
        close: word('flows.how.close'),
        written: word('flows.how.written'),
        writtenText: word('flows.how.writtenText'),
        writtenTodayOne: word('flows.how.writtenTodayOne'),
        writtenToday: word('flows.how.writtenToday'),
        checked: word('flows.how.checked'),
        checkedText: word('flows.how.checkedText'),
        checkedToday: word('flows.how.checkedToday'),
        here: word('flows.how.here'),
        there: word('flows.how.there'),
        joined: word('flows.how.joined'),
        joinedText: word('flows.how.joinedText'),
        joinedToday: word('flows.how.joinedToday'),
        released: word('flows.how.released'),
        releasedText: word('flows.how.releasedText'),
        releasedTodayOne: word('flows.how.releasedTodayOne'),
        releasedToday: word('flows.how.releasedToday'),
        production: word('flows.how.production'),
        productionText: word('flows.how.productionText'),
        productionToday: word('flows.how.productionToday'),
        loopTitle: word('flows.how.loopTitle'),
        loop: word('flows.how.loop'),
        ok: word('flows.how.ok'),
        warn: word('flows.how.warn'),
        bad: word('flows.how.bad'),
      },
      /** One to nine as words, for the headline. */
      count: [
        word('flows.count.1'),
        word('flows.count.2'),
        word('flows.count.3'),
        word('flows.count.4'),
        word('flows.count.5'),
        word('flows.count.6'),
        word('flows.count.7'),
        word('flows.count.8'),
        word('flows.count.9'),
      ],
      /** The headline, in one breath. */
      head: {
        atWork: word('flows.head.atWork'),
        waitsOne: word('flows.head.waitsOne'),
        waitsMany: word('flows.head.waitsMany'),
        fixing: word('flows.head.fixing'),
        joining: word('flows.head.joining'),
        checkingOne: word('flows.head.checkingOne'),
        checkingMany: word('flows.head.checkingMany'),
        releasing: word('flows.head.releasing'),
        whombat: word('flows.head.whombat'),
        pair: word('flows.head.pair'),
        finishedOne: word('flows.head.finishedOne'),
        finishedMany: word('flows.head.finishedMany'),
      },
      /** The stops above the lanes, with the day’s numbers. */
      zone: {
        writing: word('flows.zone.writing'),
        checking: word('flows.zone.checking'),
        joining: word('flows.zone.joining'),
        out: word('flows.zone.out'),
        finished: word('flows.zone.finished'),
        joined: word('flows.zone.joined'),
        finishedToday: word('flows.zone.finishedToday'),
        today: word('flows.zone.today'),
        caught: word('flows.zone.caught'),
        more: word('flows.zone.more'),
      },
      /** What needs the person. */
      need: {
        show: word('flows.need.show'),
        fix: word('flows.need.fix'),
        asked: word('flows.need.asked'),
        nights: word('flows.need.nights'),
        nightNew: word('flows.need.nightNew'),
        nightNewText: word('flows.need.nightNewText'),
        fixing: word('flows.need.fixing'),
        fixingText: word('flows.need.fixingText'),
        failedTests: word('flows.need.failedTests'),
        failedMore: word('flows.need.failedMore'),
        more: word('flows.need.more'),
        answer: word('flows.need.answer'),
        stopped: word('flows.need.stopped'),
        app: word('flows.need.app'),
        nightText: word('flows.need.nightText'),
        appText: word('flows.need.appText'),
        appPlain: word('flows.need.appPlain'),
      },
      /** What is out, and what is on its way there. */
      out: {
        next: word('flows.out.next'),
        withOne: word('flows.out.withOne'),
        withMany: word('flows.out.withMany'),
        since: word('flows.out.since'),
        isOut: word('flows.out.isOut'),
        failed: word('flows.out.failed'),
        onYourWord: word('flows.out.onYourWord'),
        building: word('flows.out.building'),
        stopped: word('flows.out.stopped'),
        waiting: word('flows.out.waiting'),
      },
      /** What the assistant is asked, in the person's words; the thread's title is what the page later knows it by. */
      ask: {
        night: word('flows.ask.night'),
        nights: word('flows.ask.nights'),
        tests: word('flows.ask.tests'),
        release: word('flows.ask.release'),
        app: word('flows.ask.app'),
      },
      /** A lane’s own words. */
      lane: {
        caught: word('flows.lane.caught'),
        notYet: word('flows.lane.notYet'),
        machine: word('flows.lane.machine'),
        onward: word('flows.lane.onward'),
        finishedAt: word('flows.lane.finishedAt'),
        finished: word('flows.lane.finished'),
        waitsFor: word('flows.lane.waitsFor'),
        waitsPlain: word('flows.lane.waitsPlain'),
      },
      /** What a tapped thing did. */
      story: {
        close: word('flows.story.close'),
        last: word('flows.story.last'),
        hour: word('flows.story.hour'),
        nothing: word('flows.story.nothing'),
        testFailed: word('flows.story.testFailed'),
        rate: word('flows.story.rate'),
        now: word('flows.story.now'),
        to: word('flows.story.to'),
      },
    },
  } as const;
}

/**
 * A server widget's parts (`opts.show`, DK-153) as *Add a widget* lists them and their views are titled: the runtime's
 * catalogue and the apps' fixture worlds say them alike.
 */
function serverShowCatalog(word: Word) {
  return {
    overview: { name: word('serverShow.overview.name'), line: word('serverShow.overview.line') },
    cpu: { name: word('serverShow.cpu.name'), line: word('serverShow.cpu.line') },
    memory: { name: word('serverShow.memory.name'), line: word('serverShow.memory.line') },
    network: { name: word('serverShow.network.name'), line: word('serverShow.network.line') },
    storage: { name: word('serverShow.storage.name'), line: word('serverShow.storage.line') },
    guests: { name: word('serverShow.guests.name'), line: word('serverShow.guests.line') },
    temp: { name: word('serverShow.temp.name'), line: word('serverShow.temp.line') },
    alerts: { name: word('serverShow.alerts.name'), line: word('serverShow.alerts.line') },
  } as const;
}

const english: Word = (key) => EN[key];
const dutch: Word = (key) => NL[key] ?? EN[key];

export const SCREEN_WORDS = screenCatalog(english);
export const SERVER_SHOW_WORDS = serverShowCatalog(english);
const dutchScreen = screenCatalog(dutch);
const dutchServerShow = serverShowCatalog(dutch);

export function screenWords(locale?: string | null): typeof SCREEN_WORDS {
  return resolveScreenLanguage(locale) === 'nl' ? dutchScreen : SCREEN_WORDS;
}

export function serverShowWords(locale?: string | null): typeof SERVER_SHOW_WORDS {
  return resolveScreenLanguage(locale) === 'nl' ? dutchServerShow : SERVER_SHOW_WORDS;
}

/** `text` with each `{key}` replaced. */
export function fillWords(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));
}

/** How long ago, as the modal's “since” says it: “4 min”, “2 h 10 min”, “3 d”. */
export function agoText(sinceMs: number, nowMs: number, locale?: string | null): string {
  const words = screenWords(locale).ago;
  const min = Math.max(0, Math.floor((nowMs - sinceMs) / 60_000));
  if (min < 1) return words.now;
  if (min < 60) return fillWords(words.min, { n: min });
  const h = Math.floor(min / 60);
  if (h < 24)
    return min % 60 === 0 ? fillWords(words.hour, { n: h }) : fillWords(words.hourMin, { h, m: min % 60 });
  return fillWords(words.day, { n: Math.floor(h / 24) });
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(
  locale: string | null | undefined,
  timeZone: string | undefined,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const tag = screenFormatLocale(locale);
  const key = `${tag}|${timeZone ?? ''}|${JSON.stringify(opts)}`;
  let f = formats.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(tag, { ...opts, timeZone });
    } catch {
      // An unknown zone draws the device's own time rather than nothing.
      f = new Intl.DateTimeFormat(tag, opts);
    }
    formats.set(key, f);
  }
  return f;
}

/** “14:34”, in the Whombat's time zone. */
export function clockText(ms: number, timeZone?: string, locale?: string | null): string {
  return format(locale, timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
}

/** A forecast's day (`YYYY-MM-DD`, the place's own) by its short name: “Wed”. */
export function weekdayText(date: string, locale?: string | null): string {
  const ms = Date.parse(`${date}T12:00:00Z`);
  return Number.isNaN(ms) ? date : format(locale, 'UTC', { weekday: 'short' }).format(ms);
}

/** “Tuesday 27 October”. */
export function dateText(ms: number, timeZone?: string, locale?: string | null): string {
  const parts = format(locale, timeZone, { weekday: 'long', day: 'numeric', month: 'long' }).formatToParts(
    ms,
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}`;
}

const numbers = new Map<string, Intl.NumberFormat>();

/** A compact number for meters or weather, with the locale's decimal separator. */
export function screenNumberText(value: number, locale?: string | null): string {
  const tag = screenFormatLocale(locale);
  if (tag === 'en-GB') return String(value);
  let formatter = numbers.get(tag);
  if (!formatter) {
    formatter = new Intl.NumberFormat(tag, { useGrouping: false, maximumFractionDigits: 20 });
    numbers.set(tag, formatter);
  }
  return formatter.format(value);
}
