/**
 * Bring in from Home Assistant (docs/decisions/home.md; Whombat Home's design reference, its `import` screen): the
 * owner picks where Home reads Home Assistant's setup (this Whombat's connection, a GitHub repository or a zip of the
 * configuration), Home shows what it would bring in before anything changes, and one “Bring in 145 devices” does it.
 * Home Assistant is only read. Members are told only owners bring in. In a shared Home box, besides its own connection,
 * Home Assistant's folder through each of the owner's Whombats that reaches it over SSH (HOM-275: the Whombat reads the
 * folder, the app hands the zip to the Home box).
 */

import { useNavigate } from '@tanstack/react-router';
import {
  type HomeImportDraft,
  type HomeImportKind,
  type HomeViewOptions,
  homeBoxErrorText,
  homeImportCheck,
  homeImportDoneText,
  homeImportDraft,
  homeImportPreviewView,
  homeSetupWords,
  type ImportFrom,
  type ImportPreview,
} from '@whombat/client/home-box';
import { useHomeBoxSettings, useHomeBoxStatus, useHomeBringIn } from '@whombat/client/home-box/react';
import {
  type HomeFolderChoice,
  homeFolderProblemText,
  homeFolderStageText,
} from '@whombat/client/home-box-app';
import { type HomeMigrateWhombat, useHomeBringInFolder } from '@whombat/client/home-box-app/react';
import { Info, Layers, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import {
  type HomeBoxHere,
  useHomeApi,
  useHomeBase,
  useHomeBoxHere,
  useHomeBurrow,
} from '../homeBoxApp/context';
import { ImportOperationsNote } from './HomeOperationReview';
import styles from './HomeSection.module.css';
import s from './HomeSetup.module.css';
import { BackLink, ShadowLine, type Words } from './homeParts';

export function BringInPage({
  owner,
  o,
  w,
  banner,
}: {
  owner: boolean;
  o: HomeViewOptions;
  w: Words;
  banner: ReactNode;
}) {
  const t = useLocaleWords(homeSetupWords).bringIn;
  return (
    <>
      <BackLink target={{ kind: 'tab', tab: 'rooms' }} label={w.section.placeName} />
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{t.title}</h1>
      </div>
      <p className={styles.sub}>{t.lead}</p>
      <div className={styles.body}>
        {banner}
        {owner ? (
          <BringIn o={o} />
        ) : (
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{t.ownersOnly}</span>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

const NO_WHOMBATS: readonly HomeMigrateWhombat[] = [];
const noWhombats = () => NO_WHOMBATS;
const noChange = () => () => {};
/** How often the page asks the app to keep its sessions with the person's Whombats open, as the move's step 1 does. */
const HOLD_WHOMBATS_MS = 20_000;

/** The person's own Whombats the app holds, kept open while Bring in shows; none on a Whombat's own Home. */
function useFolderWhombats(here: HomeBoxHere | null): readonly HomeMigrateWhombat[] {
  const hub = here?.hub ?? null;
  const whombats = useSyncExternalStore(
    hub?.subscribe ?? noChange,
    hub?.haWhombats ?? noWhombats,
    hub?.haWhombats ?? noWhombats,
  );
  useEffect(() => {
    if (!hub) return;
    hub.holdWhombats();
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub]);
  return whombats;
}

function BringIn({ o }: { o: HomeViewOptions }) {
  const homeBox = useHomeApi();
  const here = useHomeBoxHere();
  const t = useLocaleWords(homeSetupWords).bringIn;
  const toast = useToast();
  const navigate = useNavigate();
  const settings = useHomeBoxSettings(homeBox);
  const status = useHomeBoxStatus(homeBox).data;
  const switching = status?.paired === true && status.mode === 'switching';
  const base = useHomeBase();
  const { preview, commit } = useHomeBringIn(homeBox, useHomeBurrow());
  const hasHa = settings.data ? settings.data.homeAssistant !== null : false;
  // A Home box reads Home Assistant itself; GitHub/zip import was only for the retired burrow-level Home path.
  const [typed, setDraft] = useState<HomeImportDraft | null>(null);
  const draft = typed ?? homeImportDraft(hasHa);
  const [readFrom, setReadFrom] = useState<ImportFrom | { kind: 'folder' } | null>(null);
  const id = useId();
  // Home Assistant's folder through one of the owner's Whombats: its choice's key when picked, and the one read.
  const folder = useHomeBringInFolder(
    here?.app ?? null,
    useFolderWhombats(here),
    settings.data?.homeAssistant?.url ?? null,
    { enabled: here !== null, locale: o.locale ?? null },
  );
  const [folderKey, setFolderKey] = useState<string | null>(null);
  const [readChoice, setReadChoice] = useState<HomeFolderChoice | null>(null);
  const folderChoice = folderKey
    ? (folder.choices.find((c) => c.key === folderKey && c.ready) ?? null)
    : null;
  const fromFolder = readFrom?.kind === 'folder';
  const shown = fromFolder ? folder.read.data : preview.data;
  const reading = preview.isPending || folder.read.isPending;

  const check = homeImportCheck(draft, o);
  const choose = (kind: HomeImportKind) => {
    setDraft({ ...draft, kind });
    setFolderKey(null);
    preview.reset();
    folder.stop();
  };
  const chooseFolder = (key: string) => {
    setFolderKey(key);
    preview.reset();
    folder.stop();
  };

  const read = (from: ImportFrom | { kind: 'folder' }, choice: HomeFolderChoice | null = readChoice) => {
    setReadFrom(from);
    commit.reset();
    if (from.kind !== 'folder') {
      preview.mutate(from);
      return;
    }
    if (!choice) return;
    setReadChoice(choice);
    folder.read.mutate(choice);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reading) return;
    if (folderChoice) read({ kind: 'folder' }, folderChoice);
    else if (check.from) read(check.from);
  };

  const bringIn = (previewId: ImportPreview['preview']) =>
    commit.mutate(previewId, {
      onSuccess: (result) => {
        toast.show(homeImportDoneText(result, o));
        void navigate({ to: base } as never);
      },
    });

  const failed = commit.error ?? (fromFolder ? folder.read.error : preview.error);
  const alert = failed ? (
    <section className={styles.card} data-home-bring-in-problem="">
      <div className={styles.notice}>
        <span role="alert">
          {fromFolder && !commit.error && readChoice
            ? homeFolderProblemText(failed, readChoice, o.locale)
            : homeBoxErrorText(failed, o)}
        </span>
      </div>
    </section>
  ) : null;

  if (shown && readFrom) {
    const view = homeImportPreviewView(shown, readFrom, { ...o, switching });
    const previewId = shown.preview;
    return (
      <>
        <section className={styles.card} data-home-bring-in-preview="">
          <div className={styles.ch}>
            <span className={styles.ic} aria-hidden="true">
              <Icon icon={Layers} size={18} />
            </span>
            <div className={styles.chText}>
              <h3>{view.title}</h3>
              <small>{view.sub}</small>
            </div>
          </div>
          {view.columns.length ? (
            <div className={s.kinds}>
              {view.columns.map((c) => (
                <div key={c.key}>
                  <span className={styles.label}>{c.label}</span>
                  <b>{c.count}</b>
                  <ul>
                    {c.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                    {c.note ? <li className={s.note}>{c.note}</li> : null}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
          <ImportOperationsNote answer={shown} locale={o.locale ?? null} />
        </section>
        {view.needsLook.length || view.leftOut.length ? (
          <div className={styles.two}>
            {view.needsLook.length ? (
              <section className={styles.card}>
                <div className={styles.ch}>
                  <span className={styles.ic} aria-hidden="true">
                    <Icon icon={Info} size={18} />
                  </span>
                  <div className={styles.chText}>
                    <h3>{t.needsLook}</h3>
                  </div>
                </div>
                {view.needsLook.map((n, i) => (
                  <div key={n.title} className={cx(styles.lr, i === 0 && styles.first)}>
                    <div className={cx(styles.tx, styles.plainName)}>
                      <b>{n.title}</b>
                      <small>{n.line}</small>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            {view.leftOut.length ? (
              <section className={styles.card}>
                <div className={styles.ch}>
                  <span className={styles.ic} aria-hidden="true">
                    <Icon icon={X} size={18} />
                  </span>
                  <div className={styles.chText}>
                    <h3>{t.leftOut}</h3>
                    <small>{t.leftOutLine}</small>
                  </div>
                </div>
                {view.leftOut.map((l, i) => (
                  <div key={l.title} className={cx(styles.lr, i === 0 && styles.first)}>
                    <div className={cx(styles.tx, styles.plainName)}>
                      <b>{l.title}</b>
                      {l.line ? <small>{l.line}</small> : null}
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        ) : null}
        {alert}
        <section className={styles.card}>
          <div className={s.actionbar}>
            {view.submit ? (
              <button
                type="button"
                className={cx(styles.btn, s.primary)}
                disabled={commit.isPending}
                onClick={() => bringIn(previewId)}
                data-home-bring-in-submit=""
              >
                {commit.isPending ? t.bringing : view.submit}
              </button>
            ) : (
              <span className={styles.muted}>{view.nothingNew}</span>
            )}
            <button
              type="button"
              className={styles.btn}
              onClick={() => {
                preview.reset();
                folder.stop();
                commit.reset();
              }}
            >
              {t.cancel}
            </button>
            <span className={s.actionNote}>{view.afterNote}</span>
          </div>
        </section>
        <p className={s.until}>
          <span>{view.until}</span>
          <button type="button" className={s.linkBtn} disabled={reading} onClick={() => read(readFrom)}>
            {t.readAgain}
          </button>
        </p>
      </>
    );
  }

  return (
    <form onSubmit={submit} noValidate className={styles.stack} data-home-bring-in="">
      <section className={styles.card}>
        <div className={styles.ch}>
          <div className={styles.chText}>
            <h3 id={`${id}-from`}>{t.from}</h3>
          </div>
        </div>
        <fieldset className={s.choices} aria-labelledby={`${id}-from`}>
          <Choice
            name={`${id}-kind`}
            disabled={(settings.data !== undefined && !hasHa) || reading}
            onChoose={() => choose('home_assistant')}
            title={t.fromHa}
            line={settings.data && !hasHa ? t.fromHaBoxNone : t.fromHaBoxLine}
            checked={draft.kind === 'home_assistant' && !folderChoice}
          />
          {folder.choices.map((c) => (
            <Choice
              key={c.key}
              name={`${id}-kind`}
              checked={folderChoice?.key === c.key}
              disabled={!c.ready || reading}
              onChoose={() => chooseFolder(c.key)}
              title={c.title}
              line={c.line}
              folder
            />
          ))}
        </fieldset>
      </section>
      {alert}
      <ShadowLine text={t.onlyReads} icon={ShieldCheck} />
      <div>
        <button
          type="submit"
          className={cx(styles.btn, s.primary)}
          disabled={folderChoice ? reading : draft.kind === null || reading}
          data-home-bring-in-read=""
        >
          {folder.stage && readChoice
            ? homeFolderStageText(folder.stage, readChoice.whombat, o.locale)
            : reading
              ? t.reading
              : t.read}
        </button>
      </div>
    </form>
  );
}

/** One of the places to read from, as a card around its radio button. */
function Choice({
  name,
  checked,
  disabled,
  onChoose,
  title,
  line,
  folder,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChoose: () => void;
  title: string;
  line: string;
  /** Home Assistant's folder through a Whombat. */
  folder?: boolean;
}) {
  return (
    <label
      className={cx(s.choice, disabled && s.choiceOff)}
      data-home-bring-in-folder={folder ? '' : undefined}
    >
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} />
      <b>{title}</b>
      <small>{line}</small>
    </label>
  );
}
