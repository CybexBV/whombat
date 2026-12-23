/**
 * “Add a device”: the search on top, what Home found with one card for each connector, what it can learn and what doesn't
 * work yet folded away, then everything that works with Home as tiles, and the other ways in at the end.
 */
import { homeSince } from '@whombat/client/home-box';
import {
  type AddCard,
  type AddFold,
  type AddTile,
  connectorAdd,
  connectorDirectoryWords,
  fillWords,
  homeDiscoveryWords,
} from '@whombat/client/home-box-app';
import {
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  GraduationCap,
  Info,
  type LucideIcon,
  Radar,
  Search,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Input } from '../../../components/Input';
import { useWebI18n } from '../../../i18n/provider';
import a from './AddDevice.module.css';
import { Results } from './AddFound';
import { useAddFound } from './addFound';
import s from './Connect.module.css';
import type { Connect } from './connect';
import { Button, LinkButton, Note, useConnectWords } from './frame';
import { LogoTile } from './LogoTile';

const GROUPS_SHOWN = 6;

export function AddDevice(props: Connect & { back: ReactNode; note: ReactNode }) {
  const { d, o, place, choose, enabled } = props;
  const { t } = useWebI18n();
  const w = useConnectWords();
  const words = connectorDirectoryWords(o.locale);
  const add = connectorAdd({ view: d, locale: o.locale ?? null });
  const id = useId();
  const [all, expand] = useState(false);
  const searching = !!d.query.trim();
  const open = (family: string) => place.go({ connector: family });
  // A card whose devices were just added keeps its place with the results, though Home found nothing new there.
  const [kept, keep] = useState<readonly { at: number; card: AddCard }[]>([]);
  const cards = [...add.found];
  for (const { at, card } of kept) {
    const there = cards.findIndex((c) => c.key === card.key);
    if (there < 0) cards.splice(Math.min(at, cards.length), 0, card);
    else cards[there] = card;
  }
  const shown = all || searching ? cards : cards.slice(0, GROUPS_SHOWN);
  const tools = add.tools.filter(enabled);
  return (
    <div className={s.page} data-connect-add="">
      {props.back}
      <header className={a.top}>
        <div>
          <h1 tabIndex={-1}>{add.title}</h1>
          {searching ? null : <p className={s.mut}>{add.lead}</p>}
        </div>
        <div className={a.search}>
          <Icon icon={Search} size={18} />
          <Input
            type="search"
            autoComplete="off"
            spellCheck={false}
            aria-label={w.add.search}
            placeholder={w.add.search}
            value={d.query}
            onChange={(event) => d.setQuery(event.currentTarget.value)}
          />
        </div>
      </header>
      {props.note}
      {d.legacy ? <Note icon={Info}>{words.older}</Note> : null}
      {d.pending.length ? (
        <section className={a.section} aria-labelledby={`${id}-half`} data-home-connector-list="pending">
          <h2 className={s.h2} id={`${id}-half`}>
            {w.title.half}
          </h2>
          <ul className={a.cards}>
            {d.pending.map((p) => {
              const tile = d.families.find((f) => f.id === p.family);
              const card = tile && add.tiles.find((x) => x.family === tile.id);
              return (
                <li key={p.setup} className={a.card}>
                  {card ? <LogoTile logo={card.logo} size={44} /> : null}
                  <div className={s.words}>
                    <h3 className={s.h3}>{p.name}</h3>
                    <small>
                      <Icon icon={Clock} size={13} className={s.inline} />{' '}
                      {t('homeSettings.expires', { when: homeSince(p.expires, o) })}
                    </small>
                  </div>
                  <Button
                    primary
                    label={`${p.action.label} · ${p.name}`}
                    data-home-connector-action="resume"
                    onClick={() => choose(p.action, p.family)}
                  >
                    {p.action.label}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {cards.length || d.canScan ? (
        <section className={a.section} aria-labelledby={`${id}-found`} data-home-connector-list="found">
          <div className={a.head}>
            <h2 className={s.h2} id={`${id}-found`} tabIndex={-1}>
              {w.add.found}
            </h2>
            {d.canScan ? <Scan {...props} /> : null}
          </div>
          {d.scanFailed || d.discoveryFailed ? (
            <Note icon={CircleAlert} tone="warn" role="alert">
              {words.discoveryFailed}
            </Note>
          ) : null}
          {shown.length ? (
            <ul className={a.cards}>
              {shown.map((card) => (
                <Card
                  key={card.key}
                  {...props}
                  card={card}
                  open={open}
                  keep={() =>
                    keep((had) =>
                      had.some((k) => k.card.key === card.key)
                        ? had
                        : [...had, { at: cards.indexOf(card), card }],
                    )
                  }
                />
              ))}
            </ul>
          ) : (
            <p className={s.mut}>{searching ? w.add.noneHere : w.add.nothing}</p>
          )}
          {cards.length > shown.length || (all && !searching && cards.length > GROUPS_SHOWN) ? (
            <div>
              <LinkButton aria-expanded={all} onClick={() => expand(!all)}>
                {t(all ? 'homeSettings.fewer' : 'homeSettings.more')}
              </LinkButton>
            </div>
          ) : null}
          {add.learn || add.notYet ? (
            <div className={a.quiet}>
              {add.learn ? <Fold {...props} icon={GraduationCap} fold={add.learn} /> : null}
              {add.notYet ? <Fold {...props} icon={null} fold={add.notYet} /> : null}
            </div>
          ) : null}
        </section>
      ) : null}
      {add.empty ? (
        <p role="status" className={s.soft}>
          {add.empty}
        </p>
      ) : null}
      {d.legacy ? <Tools {...props} tools={tools} open /> : null}
      <section className={a.section} aria-labelledby={`${id}-all`} data-home-connector-list="browse">
        {add.tiles.length ? (
          <h2 className={s.h2} id={`${id}-all`}>
            {w.add.all}
          </h2>
        ) : null}
        {d.categories.length > 1 ? (
          <fieldset className={a.filters} aria-label={t('homeSettings.filters')}>
            {d.categories.map((category) => (
              <button
                key={category}
                type="button"
                aria-pressed={d.category === category}
                onClick={() => d.setCategory(category)}
              >
                {words.category[category]}
              </button>
            ))}
          </fieldset>
        ) : null}
        <ul className={a.tiles}>
          {add.tiles.map((tile) => (
            <Tile
              key={tile.family}
              tile={tile}
              maker={d.browse.find((f) => f.id === tile.family)?.maker}
              open={open}
            />
          ))}
        </ul>
      </section>
      {d.legacy ? null : <Tools {...props} tools={tools} />}
    </div>
  );
}

function Scan({ d, o }: Connect) {
  const { t } = useWebI18n();
  const w = useConnectWords();
  return (
    <div className={a.scan}>
      <span className={cx(s.small, s.mut)}>
        {d.lastScanAt ? (
          <time dateTime={d.lastScanAt}>
            {fillWords(homeDiscoveryWords(o.locale).lastScan, { when: homeSince(d.lastScanAt, o) })}
          </time>
        ) : (
          t('homeSettings.noScan')
        )}
      </span>
      <LinkButton
        icon={Radar}
        disabled={d.scanning}
        onClick={() => void d.scan()}
        data-home-connector-scan=""
      >
        <span role="status">{d.scanning ? w.button.looking : w.button.lookAgain}</span>
      </LinkButton>
    </div>
  );
}

/** One connector Home found something of: what it is, and the one way on. */
function Card({
  card,
  here,
  d,
  o,
  choose,
  enabled,
  openDevice,
  open,
  keep,
}: Connect & { card: AddCard; open: (family: string) => void; keep: () => void }) {
  const add = useAddFound(here, o.locale);
  const w = useConnectWords();
  const together = card.addAll.length > 0;
  const allowed = !card.action || enabled(card.action);
  const { busy, results } = add;
  const settled = results.length > 0 && !busy;
  const { refresh } = d;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the last one is done
  useEffect(() => {
    if (settled) refresh();
  }, [settled]);
  return (
    <li
      className={cx(a.card, results.length > 0 && a.wide)}
      data-connect-found={card.family ?? card.key}
      data-fit={card.fit}
    >
      <LogoTile logo={card.logo} size={44} />
      <div className={s.words}>
        <h3 className={s.h3}>{card.name}</h3>
        <small>
          {results.length ? w.found.doneOf(results.filter((r) => r.is === 'added').length) : card.text}
        </small>
        {card.note && card.items[0]?.item.needs && !results.length ? <small>{card.note}</small> : null}
      </div>
      {results.length || !allowed ? null : (
        <Button
          label={`${card.button} · ${card.name}`}
          disabled={busy}
          data-home-connector-action={card.action?.kind ?? (together ? 'together' : 'open')}
          onClick={() => {
            if (together) {
              keep();
              void add.start(card.addAll);
            } else if (card.action) choose(card.action, card.family, { found: card.items[0]?.item.id ?? '' });
            else if (card.family) open(card.family);
          }}
        >
          {card.button}
        </Button>
      )}
      {add.problem ? (
        <div className={a.below}>
          <Note icon={CircleAlert} tone="warn" role="alert">
            {add.problem}
          </Note>
        </div>
      ) : null}
      {results.length ? (
        <div className={a.below}>
          <Results results={results} openDevice={openDevice} />
          {settled && results.some((r) => r.is === 'failed') ? (
            <Button
              onClick={() => void add.start(results.filter((r) => r.is === 'failed').map((r) => r.item))}
            >
              {w.found.again}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Fold({ fold, icon, choose, enabled }: Connect & { fold: AddFold; icon: LucideIcon | null }) {
  const teach = fold.items.filter((f) => f.action && enabled(f.action));
  return (
    <details className={s.fold} data-connect-fold={icon ? 'learn' : 'not-yet'}>
      <summary>
        {icon ? <Icon icon={icon} size={17} /> : null}
        {fold.title}
        <Icon icon={ChevronDown} size={16} />
      </summary>
      <p className={cx(s.small, s.mut)}>{fold.text}</p>
      {teach.length ? (
        <ul className={cx(s.lines, a.teach)}>
          {teach.map(({ item, action }) => (
            <li key={item.id} className={s.row}>
              <div className={s.words}>
                <b>{item.name}</b>
                <small>{[item.model, item.address].filter(Boolean).join(' · ')}</small>
              </div>
              {action ? (
                <Button
                  label={`${action.label} · ${item.name}`}
                  data-home-connector-action={action.kind}
                  onClick={() => choose(action)}
                >
                  {action.label}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}

function Tile({
  tile,
  maker,
  open,
}: {
  tile: AddTile;
  maker: string | undefined;
  open: (family: string) => void;
}) {
  const w = useConnectWords();
  return (
    <li>
      <button
        type="button"
        className={a.tile}
        onClick={() => open(tile.family)}
        data-home-connector-family={maker}
        data-connect-tile={tile.family}
      >
        <LogoTile logo={tile.logo} size={38} />
        <span className={a.tileWords}>
          <b>{tile.name}</b>
          <small>{tile.line}</small>
          {tile.connected ? (
            <span className={s.tag}>
              <Icon icon={Check} size={14} />
              {w.add.have}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

/** Device sources, learning, and everything Home saw with what was ignored. */
function Tools({
  tools,
  choose,
  open = false,
}: Connect & { tools: Connect['d']['shortcuts']; open?: boolean }) {
  const w = useConnectWords();
  const { t } = useWebI18n();
  if (!tools.length) return null;
  const icons: Partial<Record<string, LucideIcon>> = {
    sources: Settings2,
    discovery: Radar,
    learning: Sparkles,
  };
  const rows = (
    <ul className={a.tools}>
      {tools.map((action) => {
        const key = action.kind === 'device' ? action.maker : action.kind;
        const icon = icons[action.kind];
        return (
          <li key={key}>
            <button
              type="button"
              className={s.link}
              onClick={() => choose(action)}
              data-home-connector-shortcut={key}
            >
              {icon ? <Icon icon={icon} size={17} /> : null}
              {action.kind === 'discovery' ? w.add.everything : action.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
  if (open)
    return (
      <section className={a.quiet} data-home-connector-list="tools">
        <h2 className={cx(s.h3, a.toolsTitle)}>{t('homeSettings.setupTools')}</h2>
        {rows}
      </section>
    );
  return (
    <div className={a.quiet} data-home-connector-list="tools">
      <details className={s.fold}>
        <summary>
          {w.add.tools}
          <Icon icon={ChevronDown} size={16} />
        </summary>
        {rows}
      </details>
    </div>
  );
}
