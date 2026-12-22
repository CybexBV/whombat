/**
 * What the Software page says about the thing that was tapped (FlowsView.tsx), in the burrow's place under the ground:
 * what a thread did over the last half hour, a council at its table, a model's hour and where its tokens go, or what
 * needs the person.
 */

import { CouncilRoom } from './FlowsCouncil';
import { colourOf, HourLine } from './FlowsParts';
import f from './flows.module.css';
import { councilStateOf, type Lane, ROOMS } from './flowsLayout';
import { elapsed, type FlowWords, helpersText, type Need, shortCount, type Words, whole } from './flowsText';
import { keyed, useEnv, useScreenWords } from './parts';
import type { DeskFlowMaker, DeskFlowTrailPart } from './types';
import { fillWords, screenNumberText } from './words';

export type Story =
  | { kind: 'lane'; lane: Lane }
  | { kind: 'maker'; maker: DeskFlowMaker }
  | { kind: 'needs'; needs: readonly Need[] };

/** What asks the assistant to fix a need, where the page can. */
export type FixOf = (need: Need) => (() => void) | undefined;

export function StoryPanel({
  story,
  words,
  now,
  onClose,
  fixOf,
}: {
  story: Story;
  words: Words;
  now: number;
  onClose: () => void;
  fixOf: FixOf;
}) {
  const fw = words.flows;
  return (
    <section
      className={f.story}
      style={{ left: ROOMS.x, top: ROOMS.y, width: ROOMS.w, height: ROOMS.h }}
      data-story={story.kind}
    >
      {story.kind === 'lane' ? (
        <LaneStory lane={story.lane} words={words} now={now} />
      ) : story.kind === 'maker' ? (
        <MakerStory maker={story.maker} fw={fw} />
      ) : (
        <Needs needs={story.needs} fixOf={fixOf} />
      )}
      <button type="button" className={f.close} onClick={onClose}>
        {fw.story.close}
      </button>
    </section>
  );
}

function LaneStory({ lane, words, now }: { lane: Lane; words: Words; now: number }) {
  const env = useEnv();
  const fw = words.flows;
  const { thread: t, council } = lane;
  const rate = (t?.inflow ?? []).reduce((sum, i) => sum + (i.rate ?? 0), 0);
  const facts = [
    t?.project ?? lane.change?.project ?? council?.project,
    t?.model,
    t?.helpers ? helpersText(t.helpers, fw) : undefined,
    rate >= 0.5 ? fillWords(fw.story.rate, { n: whole(rate, env.locale) }) : undefined,
  ].filter(Boolean);
  const title = t?.title ?? council?.topic ?? lane.change?.title ?? fw.change.hidden;
  if (council) {
    const state = councilStateOf(council);
    const thinking = council.seats.filter((s) => s.pose === 'thinking').length;
    const round = council.round
      ? council.rounds
        ? fillWords(fw.round, { i: council.round, n: council.rounds })
        : fillWords(fw.roundOnly, { i: council.round })
      : fw.council;
    const say = thinking
      ? thinking === 1
        ? fw.thinkingOne
        : fillWords(fw.thinking, { n: thinking })
      : state.allAgreed
        ? fw.allAgreed
        : council.seats.some((s) => s.pose === 'doubts')
          ? fw.changesWanted
          : fw.wrapping;
    return (
      <>
        <h2>{title}</h2>
        <p>{facts.join(' · ')}</p>
        <p className={f.storySay}>
          {[round, say, elapsed(council.since, now, words, env.locale)].filter(Boolean).join(' · ')}
        </p>
        <CouncilRoom council={council} words={words} />
      </>
    );
  }
  return (
    <>
      <h2>{title}</h2>
      <p>{[...facts, t?.step].filter(Boolean).join(' · ')}</p>
      {t?.trail && t.trail.length > 0 && <Trail parts={t.trail} fw={fw} />}
    </>
  );
}

/** The last half hour, oldest left: each part in the colour of what it did then, a failed test apart. */
function Trail({ parts, fw }: { parts: readonly DeskFlowTrailPart[]; fw: FlowWords }) {
  const kindOf = (p: DeskFlowTrailPart) => (p.failed ? 'failed' : (p.doing ?? 'nothing'));
  const nameOf = (p: DeskFlowTrailPart) =>
    p.failed ? fw.story.testFailed : p.doing ? fw.doing[p.doing] : fw.story.nothing;
  const kinds = new Map(parts.map((p) => [kindOf(p), nameOf(p)]));
  let from = 0;
  const placed = parts.map((p) => {
    const key = from;
    from += p.s;
    return { key, p };
  });
  return (
    <>
      <div className={f.trail} aria-hidden="true">
        {placed.map(({ key, p }) => (
          <i key={key} data-doing={kindOf(p)} style={{ flexGrow: p.s }} title={nameOf(p)} />
        ))}
      </div>
      <div className={f.key}>
        {[...kinds].map(([kind, name]) => (
          <span key={kind}>
            <i data-doing={kind} />
            {name}
          </span>
        ))}
        <span className={f.keyEnd}>{fw.story.last}</span>
      </div>
    </>
  );
}

const HOUR_H = 58;

function MakerStory({ maker: m, fw }: { maker: DeskFlowMaker; fw: FlowWords }) {
  const env = useEnv();
  const minutes = (m.minutes ?? []).slice(-60);
  return (
    <>
      <h2>{m.name}</h2>
      <p>
        {[
          m.models,
          m.rate !== undefined ? fillWords(fw.story.now, { n: whole(m.rate, env.locale) }) : undefined,
          ...(m.to ?? [])
            .filter((o) => o.name && o.rate >= 0.5)
            .map((o) => fillWords(fw.story.to, { n: shortCount(o.rate, env.locale), name: o.name ?? '' })),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <svg
        className={f.hour}
        viewBox={`0 0 600 ${HOUR_H}`}
        height={HOUR_H}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <HourLine
          values={minutes}
          max={Math.max(1, ...minutes)}
          height={HOUR_H}
          colour={colourOf(m.id)}
          wash
        />
      </svg>
      <div className={f.key}>
        {keyed(m.limits ?? [], (l) => l.label).map(([key, l]) => (
          <span key={key} className={l.tone === 'warn' || l.tone === 'bad' ? f.warnText : undefined}>
            {l.label}:{' '}
            {fillWords(fw.weekLeft, {
              pct: screenNumberText(Math.max(0, 100 - Math.round(l.pct)), env.locale),
            })}
          </span>
        ))}
        {minutes.length > 1 && <span className={f.keyEnd}>{fw.story.hour}</span>}
      </div>
    </>
  );
}

function Needs({ needs, fixOf }: { needs: readonly Need[]; fixOf: FixOf }) {
  const env = useEnv();
  const fw = useScreenWords().flows;
  return (
    <ul className={f.needs}>
      {needs.slice(0, 3).map((n) => {
        const fix = fixOf(n);
        return (
          <li key={n.key} data-tone={n.tone}>
            <b>{n.title}</b>
            <span>{n.about}</span>
            <p>{n.text}</p>
            {fix && (
              <button type="button" onClick={fix}>
                {fillWords(fw.need.fix, { assistant: env.assistant })}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
