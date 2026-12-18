/**
 * Step 1 of Migrate from Home Assistant: Connect. It opens on the address and token, which work with the Home box alone.
 * Home asks the person's Whombats nothing until the person picks one their Whombats reach (docs/decisions/product-apps.md):
 * then the Home Assistants their Whombats reach, each tested; when exactly one works Home chooses it by itself, else the
 * person picks. One that can't be used stays in sight, greyed, with why and what to do. Continue has that Whombat make
 * the Home box a token of its own. The pick is offered where the page holds the person's Whombats: one tab, with both
 * their Home and their Whombat sessions, which is also where Whombat Home on a phone sends them for it.
 */

import {
  type HomeMoveConnectRow,
  type HomeMoveConnectView,
  homeMoveConnectView,
  homeMoveFill,
  homeMoveHead,
  homeMoveManualProblem,
  homeMoveScreen,
  homeMoveToBringIn,
  homeMoveTokenLine,
  homeMoveUrlOk,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  HomeAssistantConnectError,
  HomeHandOverError,
  useHomeAssistantConnect,
  useHomeHaCandidates,
  useHomeHandOver,
  useHomeMigrationSet,
  useHomeMoveLook,
} from '@whombat/client/home-box-app/react';
import { ChevronLeft, ChevronRight, Folder, Info, KeyRound, RefreshCw, TriangleAlert } from 'lucide-react';
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { WhombatMark } from '../unified/WhombatMark';
import m from './HomeMigrate.module.css';
import {
  Chip,
  Foot,
  HaMark,
  Head,
  type MoveCtx,
  Note,
  Primary,
  Spin,
  Split,
  useMoveWhombats,
} from './HomeMigrateBits';
import c from './HomeMigrateConnect.module.css';
import { NO_WHOMBATS, useMoveWhombatsHeld } from './homeMigrateLook';

/** Where Continue goes once the Home box reads this Home Assistant: Bring in, as the move now stands. */
function toBringIn(ctx: MoveCtx, next: Migration) {
  ctx.go(homeMoveScreen(next) === 'bring_in' ? {} : { step: 'bring_in' }, true);
}

export function ConnectScreen({ ctx, manual }: { ctx: MoveCtx; manual: boolean }) {
  const { here, home, o } = ctx;
  const look = useHomeMoveLook(here.box);
  const held = useMoveWhombatsHeld(here);
  const asked = look.asked && held;
  // The app's sessions with the person's Whombats open only once the person asked to look through them.
  const { whombats, looking } = useMoveWhombats(here, asked);
  const { answers, again, testing } = useHomeHaCandidates(asked ? whombats : NO_WHOMBATS, asked);
  const view = homeMoveConnectView(answers, home, o);
  const asking = asked && (testing || (looking && view.rows.length === 0));
  const pick = held
    ? () => {
        look.ask();
        ctx.go({ step: 'connect' });
      }
    : null;
  if (manual || !asked) return <Manual ctx={ctx} fromList={pick} back={asked} />;
  return <FromWhombats ctx={ctx} view={view} asking={asking} again={again} whombats={whombats} />;
}

function FromWhombats({
  ctx,
  view,
  asking,
  again,
  whombats,
}: {
  ctx: MoveCtx;
  view: HomeMoveConnectView;
  asking: boolean;
  again: () => void;
  whombats: Parameters<typeof useHomeHandOver>[3];
}) {
  const { here, home, o, w, m: mig } = ctx;
  const [picked, setPicked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const handOver = useHomeHandOver(here.app, here.box, home, whombats);
  const set = useHomeMigrationSet(here.app);
  const listRef = useRef<HTMLDivElement>(null);
  const works = view.rows.filter((r) => r.state === 'works');
  const chosen = works.find((r) => r.key === picked) ?? works.find((r) => r.key === view.first) ?? null;
  // Exactly one works: it is chosen, with no radio; a row that can't be used beside it still says why.
  const solo = view.chosen !== null;
  const none = view.none && !asking;
  // Home Assistants reached, but none can be used: each says why; nothing to pick, nothing to continue with.
  const cant = view.cant && !asking;
  const plain = solo || cant;
  const token = homeMoveTokenLine(home, o);
  const busy = handOver.isPending || set.isPending;

  const go = () => {
    if (!chosen) return;
    setProblem(null);
    const ha = mig.homeAssistant;
    // The Home box already reads this Home Assistant with a token of its own: no second token.
    if (ha && (ha.ha ?? ha.url) === (chosen.ha ?? chosen.url)) {
      if (homeMoveToBringIn(mig))
        return set.mutate(
          { do: 'step', step: 'bring_in' },
          { onSuccess: (next) => toBringIn(ctx, next), onError: ctx.fail },
        );
      return toBringIn(ctx, mig);
    }
    const via = chosen.via.find((v) => v.works) ?? chosen.via[0];
    if (!via) return;
    handOver.mutate(
      { via, ha: chosen.ha },
      {
        onSuccess: (next) => toBringIn(ctx, next),
        onError: (e) =>
          setProblem(
            e instanceof HomeHandOverError && e.step === 'set'
              ? w.failed
              : homeMoveFill(w.connect.makeFailed, { whombat: via.whombat }),
          ),
      },
    );
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (!works.length || !chosen) return;
    e.preventDefault();
    const at = works.findIndex((r) => r.key === chosen.key);
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = works[(at + step + works.length) % works.length];
    if (!next) return;
    setPicked(next.key);
    listRef.current?.querySelector<HTMLElement>(`[data-home-migrate-ha="${CSS.escape(next.key)}"]`)?.focus();
  };

  return (
    <div data-home-migrate-step="connect">
      <Head head={homeMoveHead(1, o)} kick={w.kick} title={view.title} lead={view.lead} />
      <div className={m.body}>
        {none ? (
          <>
            <div className={m.linkrow}>
              <button
                type="button"
                className={m.btn}
                onClick={() => ctx.go({ step: 'connect', manual: true })}
                data-home-migrate-manual=""
              >
                <Icon icon={KeyRound} size={16} />
                {view.manual}
              </button>
            </div>
            <NotHere view={view} again={again} asking={asking} bare />
          </>
        ) : (
          <>
            <section className={m.card} aria-label={view.list} data-home-migrate-list="">
              <div className={m.ch}>
                <div>
                  <h3>{view.list}</h3>
                  {view.tested ? <small>{view.tested}</small> : null}
                </div>
              </div>
              {view.rows.length === 0 ? (
                <div className={cx(m.cardline)} role="status" style={{ borderTop: 0 }}>
                  <Spin />
                  <span>{view.testingLabel}</span>
                </div>
              ) : (
                (() => {
                  const list = view.rows.map((r, i) => (
                    <Candidate
                      key={r.key}
                      row={r}
                      first={i === 0}
                      solo={plain}
                      checked={chosen?.key === r.key}
                      testing={asking}
                      testingLabel={view.testingLabel}
                      onPick={() => setPicked(r.key)}
                    />
                  ));
                  if (plain) return list;
                  return (
                    <div ref={listRef} role="radiogroup" aria-label={view.list} onKeyDown={onKey}>
                      {list}
                    </div>
                  );
                })()
              )}
              {chosen?.folder ? (
                <div className={m.cardline} data-home-migrate-folder="">
                  <Icon icon={Folder} size={17} />
                  <span>{chosen.folder}</span>
                </div>
              ) : null}
              {view.rows.length > 1 || cant ? <NotHere view={view} again={again} asking={asking} /> : null}
            </section>
            <div className={m.linkrow}>
              <button
                type="button"
                className={m.qlink}
                onClick={() => ctx.go({ step: 'connect', manual: true })}
                data-home-migrate-manual=""
              >
                {view.manual}
                <Icon icon={ChevronRight} size={16} />
              </button>
            </div>
            {cant ? null : (
              <p className={c.what}>
                <Icon icon={KeyRound} size={17} />
                <span>
                  <b>{token.label}</b> {token.line}
                </span>
              </p>
            )}
          </>
        )}
        {problem ? (
          <Note warn icon={TriangleAlert}>
            {problem}
          </Note>
        ) : null}
      </div>
      <Foot
        ctx={ctx}
        primary={
          none || cant ? null : (
            <Primary busy={busy} disabled={!chosen || asking} onClick={go} testid="connect">
              {handOver.isPending ? w.connect.making : w.continue}
            </Primary>
          )
        }
      />
    </div>
  );
}

/** Not in the list? With Test again: under several, and when there is none. */
function NotHere({
  view,
  again,
  asking,
  bare = false,
}: {
  view: HomeMoveConnectView;
  again: () => void;
  asking: boolean;
  bare?: boolean;
}) {
  const line = (
    <div className={m.cardline} style={bare ? { borderTop: 0 } : undefined} data-home-migrate-not-here="">
      <Icon icon={Info} size={17} />
      <span>{view.notHere}</span>
      <button
        type="button"
        className={cx(m.btn, m.sm)}
        onClick={again}
        disabled={asking}
        data-home-migrate-test-again=""
      >
        {asking ? <Spin /> : <Icon icon={RefreshCw} size={15} />}
        {asking ? view.testingLabel : view.testAgain}
      </button>
    </div>
  );
  return bare ? <section className={m.card}>{line}</section> : line;
}

/** One Home Assistant as a Whombat reaches it, tested. A radio when two or more work, to pick one. */
function Candidate({
  row,
  first,
  solo,
  checked,
  testing,
  testingLabel,
  onPick,
}: {
  row: HomeMoveConnectRow;
  first: boolean;
  solo: boolean;
  checked: boolean;
  testing: boolean;
  testingLabel: string;
  onPick: () => void;
}) {
  const ok = row.state === 'works';
  const radio = solo
    ? {}
    : {
        role: 'radio' as const,
        tabIndex: checked ? 0 : -1,
        'aria-checked': checked,
        'aria-disabled': ok ? undefined : true,
        onClick: ok ? onPick : undefined,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if ((e.key === ' ' || e.key === 'Enter') && ok) {
            e.preventDefault();
            onPick();
          }
        },
      };
  return (
    <div
      className={cx(c.pk, first && c.first, solo && c.solo, !ok && c.off)}
      data-home-migrate-ha={row.key}
      data-home-migrate-ha-state={row.state}
      {...radio}
    >
      {solo ? null : <span className={c.rd} aria-hidden="true" />}
      <span className={c.halogo}>
        <HaMark size={24} />
      </span>
      <div className={c.nm}>
        <b>{row.name}</b>
        <small>
          <Split s={row.at} />
        </small>
        <span className={c.via}>
          <WhombatMark name={row.whombat} small />
          {row.through}
        </span>
      </div>
      {testing ? (
        <div className={c.test}>
          <Chip tone="plain">
            <Spin /> {testingLabel}
          </Chip>
        </div>
      ) : (
        <div className={cx(c.test, !ok && c.warn)}>
          <Chip tone={ok ? 'ok' : 'warn'}>{row.chip}</Chip>
          <span>{row.line}</span>
        </div>
      )}
    </div>
  );
}

/**
 * The address and a long-lived access token, given to the Home box by hand. `fromList` picks one the person's Whombats
 * reach instead: back to the list where it showed (`back`), else forward to it.
 */
function Manual({ ctx, fromList, back }: { ctx: MoveCtx; fromList: (() => void) | null; back: boolean }) {
  const { here, home, o, w, m: mig } = ctx;
  const id = useId();
  const [url, setUrl] = useState(mig.homeAssistant?.url ?? '');
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState<ReturnType<typeof homeMoveManualProblem> | null>(null);
  const connect = useHomeAssistantConnect(here.app, home);
  const set = useHomeMigrationSet(here.app);
  const u = url.trim();
  const t = token.trim();
  const keeping = !!mig.homeAssistant && u === mig.homeAssistant.url && t === '';
  const busy = connect.isPending || set.isPending;

  const go = () => {
    setProblem(null);
    if (keeping) {
      if (homeMoveToBringIn(mig))
        return set.mutate(
          { do: 'step', step: 'bring_in' },
          { onSuccess: (next) => toBringIn(ctx, next), onError: ctx.fail },
        );
      return toBringIn(ctx, mig);
    }
    if (!homeMoveUrlOk(u)) return setProblem(homeMoveManualProblem('bad_url', o));
    connect.mutate(
      { url: u, token: t },
      {
        onSuccess: (next) => toBringIn(ctx, next),
        onError: (e) =>
          setProblem(homeMoveManualProblem(e instanceof HomeAssistantConnectError ? e.problem : 'failed', o)),
      },
    );
  };
  const err = (field: 'url' | 'token') =>
    problem?.field === field ? (
      <small className={c.warn} id={`${id}-${field}-problem`} role="alert">
        <Icon icon={TriangleAlert} size={14} />
        <span>{problem.text}</span>
      </small>
    ) : null;

  return (
    <div data-home-migrate-step="connect" data-home-migrate-manual-form="">
      <Head
        head={homeMoveHead(1, o)}
        kick={w.kick}
        title={homeMoveFill(w.connect.title, { home })}
        lead={w.manual.lead}
      />
      <div className={m.body}>
        <section className={m.card}>
          <div className={m.ch}>
            <span className={cx(c.halogo, c.small)}>
              <HaMark size={20} />
            </span>
            <div>
              <h3>{w.manual.title}</h3>
            </div>
          </div>
          <form
            className={c.form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              go();
            }}
          >
            <div className={c.field}>
              <label htmlFor={`${id}-url`}>{w.manual.url}</label>
              <input
                id={`${id}-url`}
                className={cx(c.input, problem?.field === 'url' && c.bad)}
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="http://homeassistant.local:8123"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={problem?.field === 'url' || undefined}
                aria-describedby={problem?.field === 'url' ? `${id}-url-problem` : undefined}
                data-home-migrate-ha-url=""
              />
              {err('url')}
            </div>
            <div className={c.field}>
              <label htmlFor={`${id}-token`}>{w.manual.token}</label>
              <input
                id={`${id}-token`}
                className={cx(c.input, c.mono, problem?.field === 'token' && c.bad)}
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                aria-invalid={problem?.field === 'token' || undefined}
                aria-describedby={problem?.field === 'token' ? `${id}-token-problem` : `${id}-token-hint`}
                data-home-migrate-ha-token=""
              />
              {err('token') ?? <small id={`${id}-token-hint`}>{w.manual.tokenHint}</small>}
            </div>
            <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
          </form>
        </section>
        {fromList ? (
          <div className={m.linkrow}>
            <button type="button" className={m.qlink} onClick={fromList} data-home-migrate-from-whombats="">
              {back ? <Icon icon={ChevronLeft} size={16} /> : null}
              {w.manual.pick}
              {back ? null : <Icon icon={ChevronRight} size={16} />}
            </button>
          </div>
        ) : null}
        <p className={c.what}>
          <Icon icon={KeyRound} size={17} />
          <span>
            <b>{w.connect.what}</b> {w.manual.whatLine}
          </span>
        </p>
        {problem?.field === 'form' ? (
          <Note warn icon={TriangleAlert}>
            {problem.text}
          </Note>
        ) : null}
      </div>
      <Foot
        ctx={ctx}
        primary={
          <Primary busy={busy} disabled={!keeping && (u === '' || t === '')} onClick={go} testid="connect">
            {busy ? w.manual.checking : w.continue}
          </Primary>
        }
      />
    </div>
  );
}
