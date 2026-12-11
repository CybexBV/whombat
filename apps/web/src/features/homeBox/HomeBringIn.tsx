/**
 * Bring in from Home Assistant (docs/decisions/home.md; Whombat Home's design reference, its `import` screen): the
 * owner picks where Home reads Home Assistant's setup (this Whombat's connection, a GitHub repository or a zip of the
 * configuration), Home shows what it would bring in before anything changes, and one “Bring in 145 devices” does it.
 * Home Assistant is only read. Members are told only owners bring in.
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
import { Info, Layers, ShieldCheck, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBase, useHomeBurrow } from '../homeBoxApp/context';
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
  const base = useHomeBase();
  const { preview, commit } = useHomeBringIn(homeBox, useHomeBurrow());
  const hasHa = settings.data ? settings.data.homeAssistant !== null : false;
  // A Home box reads Home Assistant itself; GitHub/zip import was only for the retired burrow-level Home path.
  const [typed, setDraft] = useState<HomeImportDraft | null>(null);
  const draft = typed ?? homeImportDraft(hasHa);
  const [readFrom, setReadFrom] = useState<ImportFrom | null>(null);
  const id = useId();

  const check = homeImportCheck(draft, o);
  const choose = (kind: HomeImportKind) => {
    setDraft({ ...draft, kind });
    preview.reset();
  };

  const read = (from: ImportFrom) => {
    setReadFrom(from);
    commit.reset();
    preview.mutate(from);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (check.from && !preview.isPending) read(check.from);
  };

  const bringIn = (previewId: ImportPreview['preview']) =>
    commit.mutate(previewId, {
      onSuccess: (result) => {
        toast.show(homeImportDoneText(result, o));
        void navigate({ to: base } as never);
      },
    });

  const failed = commit.error ?? preview.error;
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
            line={settings.data && !hasHa ? t.fromHaBoxNone : t.fromHaBoxLine}
          />
        </fieldset>
      </section>
      {alert}
      <ShadowLine text={t.onlyReads} icon={ShieldCheck} />
      <div>
        <button
          type="submit"
          className={cx(styles.btn, s.primary)}
          disabled={draft.kind === null || preview.isPending}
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
