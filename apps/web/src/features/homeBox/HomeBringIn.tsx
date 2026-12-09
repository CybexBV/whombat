/**
 * Bring in from Home Assistant (docs/decisions/home.md; Whombat Home's design reference, its `import` screen): the
 * owner picks where Home reads Home Assistant's setup (this Whombat's connection, a GitHub repository or a zip of the
 * configuration), Home shows what it would bring in before anything changes, and one “Bring in 145 devices” does it.
 * Home Assistant is only read. Members are told only owners bring in.
 */

import { useNavigate } from '@tanstack/react-router';
import { blobChunkSource } from '@whombat/client';
import {
  formatHomeBytes,
  type HomeImportDraft,
  type HomeImportKind,
  type HomeViewOptions,
  homeBoxErrorText,
  homeImportCheck,
  homeImportDoneText,
  homeImportDraft,
  homeImportPreviewView,
  homeSetupWords,
  homeZipChosen,
  type ImportFrom,
  type ImportPreview,
} from '@whombat/client/home-box';
import { useHomeBoxSettings, useHomeBoxStatus, useHomeBringIn } from '@whombat/client/home-box/react';
import { Info, Layers, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBase, useHomeBoxHere, useHomeBurrow } from '../homeBoxApp/context';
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

function BringIn({ o }: { o: HomeViewOptions }) {
  const homeBox = useHomeApi();
  const t = useLocaleWords(homeSetupWords).bringIn;
  const toast = useToast();
  const navigate = useNavigate();
  const settings = useHomeBoxSettings(homeBox);
  const status = useHomeBoxStatus(homeBox).data;
  const switching = status?.paired === true && status.mode === 'switching';
  const shared = useHomeBoxHere() !== null;
  const base = useHomeBase();
  const { upload, preview, commit } = useHomeBringIn(homeBox, useHomeBurrow());
  const hasHa = settings.data ? settings.data.homeAssistant !== null : false;
  // This Home Assistant is chosen at first when this Whombat has a connection to one (as `settings` says).
  const [typed, setDraft] = useState<HomeImportDraft | null>(null);
  const draft = typed ?? homeImportDraft(hasHa);
  const [tried, setTried] = useState(false);
  const [zip, setZip] = useState<{ name: string; size: string } | null>(null);
  const [zipProblem, setZipProblem] = useState<string | null>(null);
  const [readFrom, setReadFrom] = useState<ImportFrom | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();

  const check = homeImportCheck(draft, o);
  const change = (next: Partial<HomeImportDraft>) => setDraft({ ...draft, ...next });
  const choose = (kind: HomeImportKind) => {
    change({ kind });
    setTried(false);
    preview.reset();
  };

  const read = (from: ImportFrom) => {
    setReadFrom(from);
    commit.reset();
    preview.mutate(from);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (check.from && !preview.isPending) read(check.from);
  };

  const chooseZip = (chosen: File | undefined) => {
    if (!chosen) return;
    setZipProblem(null);
    upload.reset();
    preview.reset();
    if (!homeZipChosen(chosen.name)) {
      setZip(null);
      change({ upload: null });
      setZipProblem(t.badZip);
      return;
    }
    setZip({ name: chosen.name, size: formatHomeBytes(chosen.size, o.locale) });
    change({ upload: null });
    upload.mutate(
      { source: blobChunkSource(chosen) },
      {
        onSuccess: (done) => setDraft((was) => ({ ...(was ?? draft), kind: 'upload', upload: done.upload })),
      },
    );
  };

  const bringIn = (previewId: ImportPreview['preview']) =>
    commit.mutate(previewId, {
      onSuccess: (result) => {
        toast.show(homeImportDoneText(result, o));
        void navigate({ to: base } as never);
      },
    });

  const failed = commit.error ?? preview.error ?? upload.error;
  const alert = failed ? (
    <section className={styles.card} data-home-bring-in-problem="">
      <div className={styles.notice}>
        <span role="alert">{homeBoxErrorText(failed, o)}</span>
      </div>
    </section>
  ) : null;

  if (preview.data && readFrom) {
    const view = homeImportPreviewView(preview.data, readFrom, { ...o, switching });
    const previewId = preview.data.preview;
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
          <button
            type="button"
            className={s.linkBtn}
            disabled={preview.isPending}
            onClick={() => read(readFrom)}
          >
            {t.readAgain}
          </button>
        </p>
      </>
    );
  }

  const repoProblem = tried ? check.problems.repo : undefined;
  const refProblem = tried ? check.problems.ref : undefined;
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
            checked={draft.kind === 'home_assistant'}
            disabled={settings.data !== undefined && !hasHa}
            onChoose={() => choose('home_assistant')}
            title={t.fromHa}
            line={
              settings.data && !hasHa
                ? shared
                  ? t.fromHaBoxNone
                  : t.fromHaNone
                : shared
                  ? t.fromHaBoxLine
                  : t.fromHaLine
            }
          />
          {/* A shared Home box reads Home Assistant itself; a file or a repository would have to come through a Whombat. */}
          {shared ? null : (
            <>
              <Choice
                name={`${id}-kind`}
                checked={draft.kind === 'github'}
                onChoose={() => choose('github')}
                title={t.fromGithub}
                line={t.fromGithubLine}
              />
              <Choice
                name={`${id}-kind`}
                checked={draft.kind === 'upload'}
                onChoose={() => choose('upload')}
                title={t.fromUpload}
                line={t.fromUploadLine}
              />
            </>
          )}
        </fieldset>
        {draft.kind === 'github' ? (
          <div className={s.choiceFields}>
            <div className={s.field}>
              <label className={s.fieldLabel} htmlFor={`${id}-repo`}>
                {t.repo}
              </label>
              <input
                id={`${id}-repo`}
                className={cx(s.input, s.monoInput)}
                value={draft.repo}
                placeholder={t.repoPlaceholder}
                onChange={(e) => change({ repo: e.target.value })}
                aria-invalid={repoProblem ? true : undefined}
                aria-describedby={repoProblem ? `${id}-repo-problem` : undefined}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              {repoProblem ? (
                <p className={s.problem} id={`${id}-repo-problem`}>
                  {repoProblem}
                </p>
              ) : null}
            </div>
            <div className={s.field}>
              <label className={s.fieldLabel} htmlFor={`${id}-ref`}>
                {t.branch}
              </label>
              <input
                id={`${id}-ref`}
                className={cx(s.input, s.monoInput)}
                value={draft.ref}
                placeholder={t.branchPlaceholder}
                onChange={(e) => change({ ref: e.target.value })}
                aria-invalid={refProblem ? true : undefined}
                aria-describedby={`${id}-ref-hint`}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
              />
              <span className={s.fieldHint} id={`${id}-ref-hint`}>
                {refProblem ? <span className={s.problem}>{refProblem}</span> : t.branchLine}
              </span>
            </div>
          </div>
        ) : null}
        {draft.kind === 'upload' ? (
          <div className={s.zip}>
            <input
              ref={file}
              id={`${id}-zip`}
              type="file"
              accept=".zip,application/zip"
              className={s.srOnly}
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                chooseZip(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              disabled={upload.isPending}
              onClick={() => file.current?.click()}
              data-home-bring-in-zip=""
            >
              {zip ? t.chooseOther : t.chooseZip}
            </button>
            {zip ? (
              <span className={s.zipName}>
                {t.zipChosen.replace('{name}', zip.name).replace('{size}', zip.size)}
              </span>
            ) : null}
            {upload.isPending ? (
              <span className={styles.muted} role="status">
                {t.uploading}
              </span>
            ) : null}
            {zipProblem ? (
              <p className={s.problem} role="alert">
                {zipProblem}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
      {alert}
      <ShadowLine text={t.onlyReads} icon={ShieldCheck} />
      <div>
        <button
          type="submit"
          className={cx(styles.btn, s.primary)}
          disabled={
            draft.kind === null ||
            (draft.kind === 'upload' && !draft.upload) ||
            preview.isPending ||
            upload.isPending
          }
          data-home-bring-in-read=""
        >
          {preview.isPending ? t.reading : t.read}
        </button>
      </div>
    </form>
  );
}

/** One of the three places to read from, as a card around its radio button. */
function Choice({
  name,
  checked,
  disabled,
  onChoose,
  title,
  line,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChoose: () => void;
  title: string;
  line: string;
}) {
  return (
    <label className={cx(s.choice, disabled && s.choiceOff)}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} />
      <b>{title}</b>
      <small>{line}</small>
    </label>
  );
}
