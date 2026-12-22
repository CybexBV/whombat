/**
 * What is out, at the Software page's right (FlowsView.tsx): Beta or the release on its way there, the phone apps under
 * it, and Production behind the gate only its owner opens.
 */

import { Fragment, type ReactNode } from 'react';
import { LiveEta } from './FlowsParts';
import f from './flows.module.css';
import { APP_X, OUT_X, OUT_Y } from './flowsLayout';
import { type FlowWords, jobEtaS, parse, releaseName } from './flowsText';
import { Mark, useEnv } from './parts';
import type { DeskFlowShip } from './types';
import { inRelease } from './wayText';
import { clockText, fillWords } from './words';

const RING_R = 16;
const RING = 2 * Math.PI * RING_R;

type Tone = 'live' | 'wait' | 'bad' | 'done';

/** How the release at the top is getting on: the next one while it is built, stopped or waited for, else Beta. */
export function releaseTone(ship: DeskFlowShip): Tone {
  const state = ship.release.candidate?.state;
  if (state === 'running') return 'live';
  if (state === 'failed') return 'bad';
  if (state === 'queued' || state === 'waiting' || inRelease(ship).length > 0) return 'wait';
  return 'done';
}

export function OutNodes({ ship, dim }: { ship: DeskFlowShip; dim: boolean }) {
  const tone = releaseTone(ship);
  const colour = tone === 'bad' ? 'var(--bad)' : tone === 'wait' ? 'var(--warn)' : 'var(--ok)';
  const share = tone === 'live' ? Math.max(3, Math.min(100, ship.release.candidate?.progress ?? 8)) / 100 : 1;
  const building = (platform: 'android' | 'ios') =>
    ship.apps.find((a) => a.platform === platform)?.job.state === 'running';
  const y = OUT_Y.beta;
  return (
    <g opacity={dim ? 0.28 : 1} data-release={tone}>
      {(['android', 'ios'] as const).map(
        (p) =>
          !building(p) &&
          ship.apps.some((a) => a.platform === p) && (
            <path
              key={p}
              className={f.branch}
              d={`M ${OUT_X} ${y + 20} C ${OUT_X} ${OUT_Y[p] - 6} ${OUT_X} ${OUT_Y[p]} ${APP_X} ${OUT_Y[p]}`}
            />
          ),
      )}
      <path className={f.ahead} d={`M ${OUT_X} ${OUT_Y.ios + 8} L ${OUT_X} ${OUT_Y.production - 18}`} />
      <path className={f.gate} d={`M ${OUT_X - 13} ${OUT_Y.gate} h 26`} />
      <circle cx={OUT_X} cy={y} r="18" fill="var(--bg)" />
      <circle cx={OUT_X} cy={y} r={RING_R} fill="none" stroke={colour} strokeWidth="5" opacity="0.22" />
      <circle
        cx={OUT_X}
        cy={y}
        r={RING_R}
        fill="none"
        stroke={colour}
        strokeWidth="5"
        strokeDasharray={`${RING * share} ${RING}`}
        transform={`rotate(-90 ${OUT_X} ${y})`}
      />
      {tone === 'done' && <path className={f.tick} d={`M ${OUT_X - 6} ${y} l 5 5 l 8 -10`} />}
      <circle
        cx={OUT_X}
        cy={OUT_Y.production}
        r="13"
        fill="var(--bg)"
        stroke="var(--mut)"
        strokeWidth="3"
        opacity="0.9"
      />
    </g>
  );
}

export function OutWords({
  ship,
  at,
  dim,
  fw,
}: {
  ship: DeskFlowShip;
  at: string | undefined;
  dim: (node: string) => boolean;
  fw: FlowWords;
}) {
  const env = useEnv();
  const now = parse(at);
  const { candidate, beta, production } = ship.release;
  const tone = releaseTone(ship);
  const eta = (s: number | undefined) =>
    s === undefined ? undefined : <LiveEta baseS={s} at={at} still={env.editing} words={fw} />;
  const since = (iso: string | undefined) => {
    const ms = parse(iso);
    return Number.isFinite(ms)
      ? fillWords(fw.out.since, { clock: clockText(ms, env.timeZone, env.locale) })
      : undefined;
  };
  const place = (
    y: number,
    node: string,
    title: string,
    lines: ReactNode[],
    x = OUT_X + 30,
    small?: string,
  ) => (
    <div
      className={f.out}
      style={{ left: x, top: y }}
      data-out={node}
      data-big={x === OUT_X + 30 || undefined}
      data-dim={dim(node) || undefined}
    >
      <b>
        {title}
        {small && <small>{small}</small>}
      </b>
      {lines.filter(Boolean).map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines' order is fixed
        <span key={i} data-line={i}>
          {line}
        </span>
      ))}
    </div>
  );

  const joined = inRelease(ship);
  const named = joined.length === 1 ? joined[0]?.title : undefined;
  const withWhat = named
    ? fillWords(fw.out.withOne, { what: named })
    : joined.length > 1
      ? fillWords(fw.out.withMany, { n: joined.length })
      : undefined;
  const name = candidate?.label?.startsWith('whombat-')
    ? releaseName(candidate.label, fw, env.locale)
    : undefined;
  const release =
    tone === 'done'
      ? place(OUT_Y.beta, 'beta', fw.beta, [
          releaseName(beta?.version, fw, env.locale),
          beta?.at && <em data-tone="ok">{since(beta.at)}</em>,
        ])
      : place(OUT_Y.beta, 'beta', name ? fillWords(fw.out.next, { name }) : fw.release.next, [
          <em key="state" data-tone={tone === 'live' ? 'ok' : tone === 'bad' ? 'bad' : 'warn'}>
            {tone === 'live'
              ? (candidate && eta(jobEtaS(candidate, now))) || fw.out.building
              : tone === 'bad'
                ? fw.out.stopped
                : fw.out.waiting}
          </em>,
          withWhat,
        ]);

  return (
    <>
      {release}
      {(['android', 'ios'] as const).map((platform) => {
        const app = ship.apps.find((a) => a.platform === platform);
        if (!app) return null;
        const state = app.job.state;
        return (
          <Fragment key={platform}>
            <span
              className={f.phone}
              style={{ left: APP_X + 6, top: OUT_Y[platform] }}
              data-dim={dim(`app:${platform}`) || undefined}
            >
              <Mark mark={platform === 'android' ? 'android' : 'iphone'} name={fw.apps[platform]} size={22} />
            </span>
            {place(
              OUT_Y[platform],
              `app:${platform}`,
              fw.apps[platform],
              [
                <em
                  key="state"
                  data-tone={state === 'running' ? 'ok' : state === 'failed' ? 'bad' : undefined}
                >
                  {state === 'running'
                    ? (eta(jobEtaS(app.job, now)) ?? fw.out.building)
                    : state === 'failed'
                      ? fw.out.failed
                      : state === 'queued' || state === 'waiting'
                        ? fw.out.waiting
                        : (since(app.job.at) ?? fw.out.isOut)}
                </em>,
              ],
              APP_X + 36,
              app.version,
            )}
          </Fragment>
        );
      })}
      {place(OUT_Y.production, 'production', fw.production, [
        releaseName(production?.version, fw, env.locale),
        fw.out.onYourWord,
      ])}
    </>
  );
}
