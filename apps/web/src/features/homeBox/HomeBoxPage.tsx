/**
 * Settings → This Whombat → Whombat Home (docs/decisions/home.md; Whombat Home's design
 * reference, decisions 15–20): the owner's page for the Home box. Not paired, it is one quiet row with **Pair a Home
 * box**, which opens the letters dialog: Whombat looks for the Home box on the home network while the owner types the
 * six letters on its screen (grouped `KXQ MTR`), and a wrong try asks for the new ones. Paired, it is the Home box's
 * card: its version and who paired it with the link's state, from Home API 1.2 the Control switch that pauses all
 * control at once (on while control works), the link with its key (short, the whole one a tap away),
 * away from home, what it reads (each source, a way to change them and to Devices), its updates and backups (the
 * recovery code, the backups this Whombat keeps, restoring one), who sees Home, the wall screens and **Unpair the Home
 * box**, which says first what goes. Not paired, the backups this Whombat still keeps of a Home box show under it. Every change is the Home
 * request's (`homeBox.call`), answered by this Whombat; nothing of Home is kept on this device but in memory.
 */

import {
  type HomeBoxApi,
  type HomeBoxCardView,
  homeBoxCardView,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeBoxLettersProblem,
  homeBoxSettingsRows,
  homeBoxWaitingLabel,
  homeBoxWords,
  homeControlSettingView,
  homeLettersInput,
  homeLettersReady,
  PAIR_LETTERS_LENGTH,
  type PairedBox,
} from '@whombat/client/home-box';
import {
  useHomeBoxPairing,
  useHomeBoxSettings,
  useHomeBoxStatus,
  useHomePause,
  useHomePauseSet,
} from '@whombat/client/home-box/react';
import { whombatSpeaksHomeV2 } from '@whombat/client/home-box/v2';
import { homeMigratePausedRow } from '@whombat/client/home-box-app';
import { useBootstrap, useSessionProtocol } from '@whombat/client/react';
import { Home } from 'lucide-react';
import { type FormEvent, type ReactNode, type Ref, useEffect, useId, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { StatusDot } from '../../components/StatusDot';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { currentLocale } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { WhombatHomeLinks } from '../homeBoxApp/WhombatHomeLinks';
import styles from './HomeBox.module.css';
import { BackupsRow, SourcesRow, UnpairedBackups } from './HomeBoxSetup';

/**
 * A Whombat that speaks Home API 2 no longer answers for one Home box of its own: it carries the person's own sessions
 * with their Home boxes, so this page lists the Home boxes it links for its owner instead (`WhombatHomeLinks`).
 */
export function HomeBoxPage({ burrow }: { burrow: string }) {
  const { homeBoxes, managed } = useAppServices();
  const protocol = useSessionProtocol();
  const device = managed?.applianceId ?? homeBoxes?.whombats()[0]?.device ?? null;
  if (homeBoxes && device && whombatSpeaksHomeV2(protocol)) return <WhombatHomeLinks device={device} />;
  return <PairedHomeBoxPage burrow={burrow} />;
}

/** The page of a Whombat answering for its one Home box (Home API 1). */
function PairedHomeBoxPage({ burrow }: { burrow: string }) {
  const { homeBox } = useAppServices();
  const w = useLocaleWords(homeBoxWords);
  const status = useHomeBoxStatus(homeBox);
  const [dialog, setDialog] = useState<'pair' | 'unpair' | null>(null);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const whombat = bootstrap?.burrow.name ?? '';

  let body: ReactNode = null;
  if (status.isError) {
    body = (
      <div className={styles.card} data-home-box="error">
        <div className={styles.quietRow}>
          <span className={styles.quietText} role="alert">
            {w.page.loadError}
          </span>
          <Button size="sm" onClick={() => void status.refetch()}>
            {w.page.retry}
          </Button>
        </div>
      </div>
    );
  } else if (status.data && !status.data.paired) {
    body = (
      <div className={styles.card} data-home-box="unpaired">
        <div className={styles.unpairedRow}>
          <span className={styles.tile} aria-hidden="true">
            <Icon icon={Home} size={18} />
          </span>
          <span className={styles.unpairedText}>
            <b className={styles.unpairedTitle}>{w.page.unpairedTitle}</b>
            <small className={styles.unpairedLine}>{w.page.unpairedLine}</small>
          </span>
          <Button variant="primary" onClick={() => setDialog('pair')} data-home-box-pair="">
            {w.page.pair}
          </Button>
        </div>
      </div>
    );
    body = (
      <>
        {body}
        <UnpairedBackups />
      </>
    );
  } else if (status.data?.paired) {
    body = (
      <PairedCard box={status.data} me={bootstrap?.me.name ?? null} onUnpair={() => setDialog('unpair')} />
    );
  }

  return (
    <div className={styles.page} data-settings-home-box="">
      {status.data?.paired ? <p className={styles.owners}>{w.page.ownersOnly}</p> : null}
      {body}
      <PairDialog open={dialog === 'pair'} onClose={() => setDialog(null)} />
      <UnpairDialog open={dialog === 'unpair'} whombat={whombat} onClose={() => setDialog(null)} />
    </div>
  );
}

/** The Home box's card once it is paired. */
function PairedCard({ box, me, onUnpair }: { box: PairedBox; me: string | null; onUnpair: () => void }) {
  const words = useLocaleWords(homeBoxWords);
  const w = words.page;
  const b = words.box;
  const { homeBox } = useAppServices();
  const view: HomeBoxCardView = homeBoxCardView(box, { locale: currentLocale() });
  // The Home box's own rows (what it reads, its updates and backups, the wall screens), as it answers `settings`;
  // while it can't be reached they wait, and the rest of the card stands.
  const settings = useHomeBoxSettings(homeBox);
  const switching = box.mode === 'switching';
  const rows = settings.data
    ? homeBoxSettingsRows(settings.data, { locale: currentLocale() }, switching)
    : null;
  const [whole, setWhole] = useState(false);
  const titleId = useId();
  return (
    <section className={styles.card} aria-labelledby={titleId} data-home-box="paired">
      <div className={styles.head}>
        <span className={styles.tile} aria-hidden="true">
          <Icon icon={Home} size={18} />
        </span>
        <span className={styles.headText}>
          <h2 id={titleId} className={styles.headTitle}>
            {w.boxTitle}
          </h2>
          <small className={styles.headMeta}>{view.meta}</small>
        </span>
        <span
          className={cx(styles.chip, styles[view.chip.tone])}
          role="status"
          data-home-box-link={box.link.state}
        >
          <StatusDot tone={view.chip.tone} size={7} label={null} />
          {view.chip.label}
        </span>
      </div>
      {view.unreachable ? (
        <p className={styles.unreachable} data-home-box-unreachable="">
          {view.unreachable}
        </p>
      ) : null}
      <dl className={styles.rows}>
        {switching ? <ControlRow api={homeBox} me={me} /> : null}
        <div className={styles.row}>
          <dt className={styles.rowLabel}>{w.link}</dt>
          <dd className={styles.rowText}>
            {w.linkText}
            <small className={styles.rowSmall}>
              {w.itsKey}{' '}
              <button
                type="button"
                className={styles.key}
                onClick={() => setWhole((was) => !was)}
                aria-label={`${w.itsKey}: ${whole ? view.key.whole : view.key.short}. ${whole ? w.shortKey : w.wholeKey}`}
                data-home-box-key=""
              >
                {whole ? view.key.whole : view.key.short}
              </button>
            </small>
          </dd>
        </div>
        <div className={styles.row}>
          <dt className={styles.rowLabel}>{w.away}</dt>
          <dd className={styles.rowText}>{w.awayText}</dd>
        </div>
        {rows && settings.data ? (
          <>
            <SourcesRow reads={rows.reads} readsNote={rows.readsNote} />
            <div className={styles.row} data-home-box-row="updates">
              <dt className={styles.rowLabel}>{b.updates}</dt>
              <dd className={styles.rowText}>{rows.updates}</dd>
            </div>
            <BackupsRow settings={settings.data} text={rows.backups} last={rows.backupLast} />
          </>
        ) : null}
        <div className={styles.row}>
          <dt className={styles.rowLabel}>{w.whoSees}</dt>
          <dd className={styles.rowText}>{switching ? w.whoSeesTextSwitching : w.whoSeesText}</dd>
        </div>
        {rows ? (
          <div className={styles.row} data-home-box-row="wall-screens">
            <dt className={styles.rowLabel}>{b.wallScreens}</dt>
            <dd className={styles.rowText}>
              {rows.wallScreens}
              <small className={styles.rowSmall}>{rows.wallScreensNote}</small>
            </dd>
          </div>
        ) : null}
      </dl>
      <div className={styles.actionBar}>
        <Button className={styles.danger} onClick={onUnpair} data-home-box-unpair="">
          {w.unpair}
        </Button>
        <span className={styles.note}>{w.unpairNote}</span>
      </div>
    </section>
  );
}

/**
 * The owners' Control switch: on while control works, off pauses all control at once. It acts at once, both ways,
 * without asking: it is the stop for when something goes wrong. `rules`: the Home box runs automations, which a pause
 * stops too.
 */
export function ControlRow({
  api,
  me,
  rules = false,
}: {
  api: HomeBoxApi;
  me: string | null;
  rules?: boolean;
}) {
  const pause = useHomePause(api);
  const set = useHomePauseSet(api);
  const toast = useToast();
  const w = useLocaleWords(homeBoxWords);
  const labelId = useId();
  const view = homeControlSettingView(pause.data, me, { locale: currentLocale(), rules });
  // Paused for Shadow says so: turning control on there is the first step of Take over.
  const shadow =
    pause.data?.paused && pause.data.reason === 'shadow'
      ? homeMigratePausedRow(pause.data, me, { locale: currentLocale() })
      : null;
  return (
    <div
      className={cx(styles.row, styles.controlRow, !view.on && styles.controlPaused)}
      data-home-box-row="control"
    >
      <dt id={labelId} className={styles.rowLabel}>
        {view.label}
      </dt>
      <dd className={styles.rowText}>
        {shadow ? (
          <>
            <b className={styles.rowLead}>{shadow.strong}</b> {shadow.text}
          </>
        ) : (
          <>
            <b className={styles.rowLead}>{view.lead}</b> {view.text}
            <small className={styles.rowSmall}>{view.note}</small>
          </>
        )}
      </dd>
      <Toggle
        checked={view.on}
        disabled={!pause.data || set.isPending}
        aria-labelledby={labelId}
        onCheckedChange={(on) => set.mutate(!on, { onError: () => toast.show(w.control.failed) })}
        data-home-box-control=""
      />
    </div>
  );
}

/**
 * Pair a Home box: Whombat looks for the Home boxes showing letters while the six are typed; with more than one, the
 * owner picks theirs by its address. A wrong try clears the boxes for the new letters; no Home box found offers
 * Look again.
 */
function PairDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { homeBox } = useAppServices();
  const words = useLocaleWords(homeBoxWords);
  const w = words.pairDialog;
  const { begin, prove } = useHomeBoxPairing(homeBox);
  const toast = useToast();
  const id = useId();
  const [letters, setLetters] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ letters: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const beginReset = begin.reset;
  const beginAsk = begin.mutate;
  const proveReset = prove.reset;

  // Opening looks for the Home box at once, while the letters are typed.
  useEffect(() => {
    if (!open) return;
    setLetters('');
    setChosen(null);
    setProblem(null);
    beginReset();
    proveReset();
    beginAsk();
    // The dialog is for typing the letters: they go into the boxes at once (after the dialog takes the focus).
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, beginReset, beginAsk, proveReset]);

  const waiting = begin.data?.waiting ?? [];
  const box = chosen ?? (waiting.length === 1 ? (waiting[0]?.box ?? null) : null);
  const ready = homeLettersReady(letters);
  const looking = begin.isPending;
  const noneFound = begin.isSuccess && waiting.length === 0;
  const beginProblem = begin.isError ? homeBoxErrorText(begin.error, { locale: currentLocale() }) : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !box || prove.isPending) return;
    setProblem(null);
    prove.mutate(
      { box, letters: ready },
      {
        onSuccess: () => {
          toast.show(words.done.paired);
          onClose();
        },
        onError: (error) => {
          const code = homeBoxErrorCode(error);
          // New letters on the Home box: the old ones go; a Home box gone from the network is looked for again.
          if (code === 'wrong_letters' || code === 'too_many_tries') {
            setLetters('');
            input.current?.focus();
          }
          if (code === 'no_box_waiting') {
            setChosen(null);
            begin.mutate();
          }
          setProblem({
            letters: homeBoxLettersProblem(error),
            text: homeBoxErrorText(error, { locale: currentLocale() }),
          });
        },
      },
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      padded={false}
      className={styles.dialog}
    >
      <form onSubmit={submit} noValidate data-home-box-pair-dialog="">
        <ModalTitle className={styles.dialogTitle}>{w.title}</ModalTitle>
        <p className={styles.dialogText}>{w.lead}</p>
        <HomeLetters
          id={`${id}-letters`}
          inputRef={input}
          value={letters}
          label={w.letters}
          onChange={(v) => {
            setLetters(v);
            if (problem?.letters) setProblem(null);
          }}
          invalid={problem?.letters === true}
          describedBy={problem ? `${id}-problem` : undefined}
        />
        {problem ? (
          <p className={styles.problem} id={`${id}-problem`} role="alert">
            {problem.text}
          </p>
        ) : null}
        <p className={styles.dialogNote}>{w.note}</p>
        {looking ? (
          <p className={styles.dialogStatus} role="status">
            {w.looking}
          </p>
        ) : null}
        {waiting.length > 1 ? (
          <fieldset className={styles.which}>
            <legend className={styles.dialogStatus}>{w.which}</legend>
            {waiting.map((b) => (
              <label key={b.box} className={styles.whichRow}>
                <input
                  type="radio"
                  name={`${id}-box`}
                  value={b.box}
                  checked={box === b.box}
                  onChange={() => setChosen(b.box)}
                />
                {homeBoxWaitingLabel(b.address, currentLocale())}
              </label>
            ))}
          </fieldset>
        ) : null}
        {noneFound || beginProblem ? (
          <div className={styles.none} role="alert">
            <span>{beginProblem ?? words.errors.noBox}</span>
            <Button size="sm" onClick={() => begin.mutate()} data-home-box-look="">
              {w.lookAgain}
            </Button>
          </div>
        ) : null}
        <div className={styles.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {w.cancel}
          </Button>
          <Button size="lg" variant="primary" type="submit" disabled={!ready || !box || prove.isPending}>
            {prove.isPending ? w.busy : w.submit}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Unpair the Home box?: what goes, what the Home box keeps, then Unpair. */
function UnpairDialog({ open, whombat, onClose }: { open: boolean; whombat: string; onClose: () => void }) {
  const { homeBox } = useAppServices();
  const words = useLocaleWords(homeBoxWords);
  const w = words.unpairDialog;
  const { unpair } = useHomeBoxPairing(homeBox);
  const toast = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const reset = unpair.reset;
  useEffect(() => {
    if (!open) return;
    setProblem(null);
    reset();
  }, [open, reset]);
  const fillName = (text: string) => text.replaceAll('{whombat}', whombat);
  const go = () =>
    unpair.mutate(undefined, {
      onSuccess: () => {
        toast.show(words.done.unpaired);
        onClose();
      },
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: currentLocale() })),
    });
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      padded={false}
      className={styles.dialog}
    >
      <div data-home-box-unpair-dialog="">
        <ModalTitle className={styles.dialogTitle}>{w.title}</ModalTitle>
        <p className={styles.dialogText}>{fillName(w.leaves)}</p>
        <ul className={styles.dialogList}>
          <li>{w.section}</li>
          <li>{w.widgets}</li>
          <li>{fillName(w.kept)}</li>
        </ul>
        <p className={styles.dialogText}>{w.keeps}</p>
        {problem ? (
          <p className={styles.problem} role="alert">
            {problem}
          </p>
        ) : null}
        <div className={styles.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {w.cancel}
          </Button>
          <Button size="lg" variant="primary" disabled={unpair.isPending} onClick={go}>
            {unpair.isPending ? w.busy : w.submit}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Six letter boxes over one real input (so typing, pasting, the keyboard and a screen reader work as for any field),
 * grouped three and three as the Home box shows them (`KXQ MTR`).
 */
function HomeLetters({
  id,
  value,
  label,
  onChange,
  invalid,
  describedBy,
  inputRef,
}: {
  id: string;
  value: string;
  label: string;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
}) {
  const [focused, setFocused] = useState(false);
  const cur = Math.min(value.length, PAIR_LETTERS_LENGTH - 1);
  return (
    <div className={cx(styles.letters, invalid && styles.lettersInvalid)}>
      {Array.from({ length: PAIR_LETTERS_LENGTH }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the six boxes are places, not items
          key={i}
          className={cx(styles.letter, i === 3 && styles.letterGap, focused && i === cur && styles.letterCur)}
          aria-hidden="true"
        >
          {value[i] ?? ''}
        </span>
      ))}
      <input
        id={id}
        className={styles.lettersInput}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(homeLettersInput(e.target.value))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        inputMode="text"
        maxLength={16}
      />
    </div>
  );
}
