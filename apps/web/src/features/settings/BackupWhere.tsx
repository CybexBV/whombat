/**
 * Settings → This Whombat → Backups, WHERE YOUR BACKUPS ARE (design-handoff backup-places): one card per place, side by
 * side, the copy's arrow between them; one above the other on a narrow screen, the arrow pointing down with how often
 * a copy is made. The main place (“At home”: the NAS, the server or the disk) says when it last backed up, how often,
 * how long it keeps them, its space and its count, with Change. The copy away from home (a bucket the person owns, or
 * Whombat Link) says the same of the copy, with Copy now (or *Turn on*, or *What can I do?* while it needs the person)
 * and the rest in its ⋯ menu. Without that copy, an open slot offers Whombat Link (for the owner, while offered) and the
 * person's own storage. MORE PLACES ON YOUR NETWORK folds the other places into one row until Show. The cards are
 * `@whombat/client`'s (`backupHomeCard`, `backupAwayCard`, `backupOfferCard`, `backupOthers`), so the phone says the
 * same.
 */
import { startedChatPath } from '@whombat/client';
import {
  type AwayMenuItem,
  awayCardButtons,
  type BackupAwayCard,
  type BackupCardFact,
  type BackupCardMark,
  type BackupCardMeter,
  type BackupHomeCard,
  type BackupOfferCard,
  type BackupOthers,
  backupCardsText,
  backupFixText,
  offsiteText,
} from '@whombat/client/managed';
import { useStartChat } from '@whombat/client/react';
import {
  ArrowDown,
  ArrowRight,
  CloudUpload,
  Database,
  Ellipsis,
  HardDrive,
  History,
  House,
  type LucideIcon,
  Repeat,
  Server,
} from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { liveText } from '../../i18n/clientWords';
import { currentLocale } from '../../i18n/provider';
import { ProviderLogo } from '../connectors/ConnectionsOverview';
import { backupErrorText } from './BackupDestination';
import type { BackupAwayFlow } from './BackupOffsite';
import styles from './BackupWhere.module.css';
import ss from './SettingsScreen.module.css';

const C = liveText(backupCardsText);
const O = liveText(offsiteText);

const MARK_ICONS: Record<'disk' | 'bucket' | 'server', LucideIcon> = {
  disk: HardDrive,
  bucket: Database,
  server: Server,
};

const FACT_ICONS: Record<BackupCardFact['icon'], LucideIcon> = { repeat: Repeat, history: History };

export function BackupWhereSection({
  home,
  away,
  offer,
  flow,
  homeChange,
  homeProgress,
  homeNote,
  burrow,
}: {
  home: BackupHomeCard | null;
  away: BackupAwayCard | null;
  offer: BackupOfferCard | null;
  flow: BackupAwayFlow;
  /** Where the backups go, chosen again; null when there is nothing to choose. */
  homeChange: (() => void) | null;
  /** What the main place is busy with now (moving its backups). */
  homeProgress: string | null;
  homeNote: { text: string; error: boolean } | null;
  /** The burrow *What can I do?* starts its thread in; null: no such button. */
  burrow: string | null;
}) {
  const id = useId();
  const second = away ?? offer;
  if (!home && !second) return null;
  return (
    <section className={styles.section} aria-labelledby={id} data-backup-where="">
      <SectionLabel as="h2" id={id}>
        {C.where}
      </SectionLabel>
      <div className={styles.places} data-single={!home || !second ? '' : undefined}>
        {home ? (
          <HomeCardView card={home} onChange={homeChange} progress={homeProgress} note={homeNote} />
        ) : null}
        {home && second ? (
          <div className={styles.flow} aria-hidden="true">
            {away ? (
              <>
                <span className={styles.flowDot}>
                  <Icon icon={ArrowRight} size={15} className={styles.flowRight} />
                  <Icon icon={ArrowDown} size={15} className={styles.flowDown} />
                </span>
                {away.flow ? <span className={styles.flowNote}>{away.flow}</span> : null}
              </>
            ) : null}
          </div>
        ) : null}
        {away ? (
          <AwayCardView card={away} flow={flow} burrow={burrow} />
        ) : offer ? (
          <OfferCardView card={offer} flow={flow} />
        ) : null}
      </div>
      {flow.dialogs}
    </section>
  );
}

/** A place's mark: the maker's logo, or a plain icon on the same tile. */
function Mark({ mark }: { mark: BackupCardMark }) {
  if ('logo' in mark) return <ProviderLogo provider={mark.logo} size={40} />;
  return (
    <span className={styles.markIcon} aria-hidden="true">
      <Icon icon={MARK_ICONS[mark.icon]} size={20} />
    </span>
  );
}

/** The parts every place's card has, top to bottom: the kicker, who, the state, the facts, the meter. */
function CardTop({
  kicker,
  kickerIcon,
  kickerId,
  card,
}: {
  kicker: string;
  kickerIcon: LucideIcon;
  kickerId: string;
  card: Pick<BackupHomeCard, 'mark' | 'name' | 'sub' | 'state'>;
}) {
  return (
    <>
      <div className={styles.kicker} id={kickerId}>
        <Icon icon={kickerIcon} size={13} />
        {kicker}
      </div>
      <div className={styles.who}>
        <Mark mark={card.mark} />
        <div className={styles.whoText}>
          <span className={styles.name}>{card.name}</span>
          {card.sub ? <span className={styles.sub}>{card.sub}</span> : null}
        </div>
      </div>
      <p className={styles.state}>
        <span className={styles.dot} data-tone={card.state.dot} aria-hidden="true" />
        {card.state.text}
      </p>
    </>
  );
}

function Facts({ facts }: { facts: readonly BackupCardFact[] }) {
  if (!facts.length) return null;
  return (
    <ul className={styles.facts}>
      {facts.map((fact) => (
        <li key={fact.icon}>
          <Icon icon={FACT_ICONS[fact.icon]} size={15} />
          <span>{fact.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Meter({ meter }: { meter: BackupCardMeter | null }) {
  if (!meter) return null;
  return (
    <div className={styles.meter}>
      <div className={styles.track}>
        <div className={styles.fill} style={{ width: `${Math.round(meter.fraction * 1000) / 10}%` }} />
      </div>
      <p className={styles.meterText}>
        <span>{meter.used}</span>
        {meter.right ? <span>{meter.right}</span> : null}
      </p>
    </div>
  );
}

function Note({ note }: { note: { text: string; error: boolean } | null }) {
  if (!note) return null;
  return (
    <p className={note.error ? styles.error : styles.note} role={note.error ? 'alert' : 'status'}>
      {note.text}
    </p>
  );
}

function HomeCardView({
  card,
  onChange,
  progress,
  note,
}: {
  card: BackupHomeCard;
  onChange: (() => void) | null;
  progress: string | null;
  note: { text: string; error: boolean } | null;
}) {
  const id = useId();
  return (
    <article
      className={styles.place}
      aria-labelledby={id}
      data-backup-home=""
      data-backup-place={card.placeId ?? 'main'}
    >
      <CardTop kicker={card.kicker} kickerIcon={card.atHome ? House : Server} kickerId={id} card={card} />
      <Facts facts={card.facts} />
      <Meter meter={card.meter} />
      {progress ? (
        <p className={styles.note} role="status">
          {progress}
        </p>
      ) : (
        <Note note={note} />
      )}
      <div className={styles.foot}>
        <span className={styles.count}>{card.count}</span>
        {onChange ? (
          <Button variant="ghost" size="sm" disabled={progress !== null} onClick={onChange}>
            {C.change}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function AwayCardView({
  card,
  flow,
  burrow,
}: {
  card: BackupAwayCard;
  flow: BackupAwayFlow;
  burrow: string | null;
}) {
  const id = useId();
  const [asked, setAsked] = useState<{ text: string; error: boolean } | null>(null);
  const { main, menu } = awayCardButtons(card, {
    canAsk: burrow !== null,
    linkAvailable: flow.link?.available === true,
  });
  const labels: Record<AwayMenuItem, string> = {
    copyNow: O.copyNow,
    change: card.atLink ? C.away.useOwn : O.change,
    useLink: C.away.useLink,
    remove: card.remove.label,
  };
  const actions: Record<AwayMenuItem, () => void> = {
    copyNow: flow.copyNow,
    change: () => flow.openForm('change'),
    useLink: flow.turnOnLink,
    remove: flow.askRemove,
  };
  const items: MenuItem[] = menu.map((key) => ({
    key,
    label: labels[key],
    onSelect: actions[key],
    ...(key === 'copyNow' ? { disabled: flow.copying } : {}),
    ...(key === 'remove' ? { serious: true } : {}),
  }));
  const copying = flow.copying || !card.canCopy;
  return (
    <article
      className={styles.place}
      data-trouble={card.trouble ? '' : undefined}
      aria-labelledby={id}
      data-backup-offsite-state={flow.offsite?.state}
    >
      <CardTop kicker={card.kicker} kickerIcon={CloudUpload} kickerId={id} card={card} />
      {card.problem ? (
        <p className={styles.why} role="alert">
          {card.problem}
        </p>
      ) : null}
      {card.kept ? (
        <p className={styles.why} data-backup-offsite-kept="">
          {card.kept}
        </p>
      ) : null}
      <Facts facts={card.facts} />
      <Meter meter={card.meter} />
      <Note note={asked ?? flow.note} />
      <div className={styles.foot}>
        <span className={styles.count}>{card.count}</span>
        <span className={styles.footActions}>
          {main === 'turnOn' ? (
            <Button variant="secondary" size="sm" onClick={flow.turnOnLink}>
              {O.link.turnOn}
            </Button>
          ) : main === 'whatCanIDo' && burrow ? (
            <AskAbout card={card} burrow={burrow} onNote={setAsked} />
          ) : main === 'copyNow' ? (
            <Button variant="secondary" size="sm" disabled={copying} onClick={flow.copyNow}>
              {copying ? O.copyingNow : O.copyNow}
            </Button>
          ) : null}
          <CardMenu label={C.away.more} items={items} />
        </span>
      </div>
    </article>
  );
}

/** *What can I do?*: what is wrong with the copy goes to the assistant in its own thread. */
function AskAbout({
  card,
  burrow,
  onNote,
}: {
  card: BackupAwayCard;
  burrow: string;
  onNote: (note: { text: string; error: boolean } | null) => void;
}) {
  const start = useStartChat(burrow);
  const navigateHref = useNavigateHref();
  const ask = async () => {
    onNote(null);
    const text = backupFixText({ title: C.away.fixTitle, problem: card.problem }, currentLocale());
    const result = await start.mutateAsync({ text }).catch(() => null);
    if (result?.status === 'ok') navigateHref(startedChatPath(result.data));
    else onNote({ text: backupErrorText(null), error: true });
  };
  return (
    <Button variant="secondary" size="sm" disabled={start.isPending} onClick={() => void ask()}>
      {C.away.whatCanIDo}
    </Button>
  );
}

function OfferCardView({ card, flow }: { card: BackupOfferCard; flow: BackupAwayFlow }) {
  const id = useId();
  return (
    <article className={cx(styles.place, styles.offer)} aria-labelledby={id} data-backup-offsite-offer="">
      <div className={styles.kicker} id={id}>
        <Icon icon={CloudUpload} size={13} />
        {card.kicker}
      </div>
      <p className={styles.lead}>{card.lead}</p>
      {card.link ? (
        <div className={styles.choice} data-backup-offsite-link="">
          <ProviderLogo provider="whombat" size={32} />
          <div className={styles.choiceText}>
            <span className={styles.choiceTitle}>{card.link.title}</span>
            <span className={styles.choiceMeta}>{card.link.meta}</span>
          </div>
          <Button variant="primary" size="sm" onClick={flow.turnOnLink}>
            {card.link.turnOn}
          </Button>
        </div>
      ) : null}
      <div className={styles.choice} data-backup-offsite-own="">
        <span className={cx(styles.markIcon, styles.markSmall)} aria-hidden="true">
          <Icon icon={Database} size={16} />
        </span>
        <div className={styles.choiceText}>
          <span className={styles.choiceTitle}>{card.own.title}</span>
          <span className={styles.choiceMeta}>{card.own.meta}</span>
        </div>
        <Button variant="secondary" size="sm" onClick={() => flow.openForm('new')}>
          {card.own.setUp}
        </Button>
      </div>
      <Note note={flow.note} />
    </article>
  );
}

interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** Stops something: drawn in the serious colour. */
  serious?: boolean;
}

/** ⋯ with the card's other actions. Escape or a click elsewhere closes it. */
function CardMenu({ label, items }: { label: string; items: readonly MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !wrap.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div ref={wrap} className={styles.menuWrap}>
      <button
        type="button"
        className={styles.menuButton}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon icon={Ellipsis} size={16} />
      </button>
      {open ? (
        <div className={styles.menu} role="menu" aria-label={label}>
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              className={it.serious ? styles.menuSerious : undefined}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** MORE PLACES ON YOUR NETWORK: one row until Show, then each place with its one action. */
export function BackupOthersSection({
  others,
  open,
  onToggle,
  rows,
  kitRow,
  sectionRef,
}: {
  others: BackupOthers | null;
  open: boolean;
  onToggle: () => void;
  /** The places' rows, shown while open. */
  rows: ReactNode;
  /** “Save a new recovery kit”, once a new place needs one. */
  kitRow: ReactNode;
  sectionRef?: Ref<HTMLElement>;
}) {
  const id = useId();
  if (!others && !kitRow) return null;
  return (
    <section ref={sectionRef} className={styles.section} aria-labelledby={id} data-backup-places="">
      <SectionLabel as="h2" id={id}>
        {C.others.label}
      </SectionLabel>
      {others ? (
        <div className={styles.others}>
          <span className={styles.stack} aria-hidden="true">
            {others.marks.map((mark, i) => (
              // The same kind of place can be there twice: their order is their key.
              // biome-ignore lint/suspicious/noArrayIndexKey: a mark has no id of its own
              <ProviderLogo key={i} provider={mark} size={32} />
            ))}
          </span>
          <div className={styles.othersText}>
            <span className={styles.choiceTitle}>{others.title}</span>
            <span className={styles.choiceMeta}>{others.names}</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={open}
            aria-controls={`${id}-rows`}
            onClick={onToggle}
          >
            {open ? C.others.hide : C.others.show}
          </Button>
        </div>
      ) : null}
      {(open && others) || kitRow ? (
        <div id={`${id}-rows`} className={ss.card}>
          {open ? rows : null}
          {kitRow}
        </div>
      ) : null}
    </section>
  );
}
