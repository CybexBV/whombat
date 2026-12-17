/**
 * Ask my Whombat about the move from Home Assistant: what still needs it, why a thing can't be controlled, or how to
 * make a dashboard Home made more like the old one. The browser reads the counts from Home, shows exactly what goes,
 * and sends only when the person shares; a screenshot of the old dashboard is optional and made again here first.
 * Everything about the move stays usable without it.
 */
import { blobChunkSource } from '@whombat/client';
import {
  homeQuestionWords,
  MOVE_SCREENSHOT_QUALITY,
  type MoveAskStart,
  type MoveLayout,
  type MoveScreenshot,
  moveAskShown,
  moveScreenshotFit,
  moveScreenshotProblem,
} from '@whombat/client/home-box-app';
import { type MoveAskProps, type MoveSent, useMoveAsk } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import ds from '../homeBox/HomeDiscovery.module.css';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import home from './HomePeoplePage.module.css';
import { HomeQuestionPicker, useHomeAskChats } from './HomeQuestion';
import hq from './HomeQuestion.module.css';
import s from './MoveQuestion.module.css';

/** A picture larger than this isn't even opened: a screenshot is far smaller. */
const PICKED_MAX_BYTES = 40 * 1024 * 1024;

type Shot = MoveScreenshot & { release(): void };
type ShotProblem = 'type' | 'big' | 'failed';

/** The chosen picture drawn again at most 2048 pixels on its longest side, as JPEG: nothing of the file rides along. */
async function makeShot(file: File): Promise<Shot | ShotProblem> {
  if (!file.type.startsWith('image/')) return 'type';
  if (file.size > PICKED_MAX_BYTES) return 'big';
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return 'failed';
  }
  const size = moveScreenshotFit(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close();
    return 'failed';
  }
  // JPEG has no transparency: a see-through screenshot gets a plain page behind it.
  context.fillStyle = 'white';
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) =>
    canvas.toBlob(done, 'image/jpeg', MOVE_SCREENSHOT_QUALITY),
  );
  if (!blob) return 'failed';
  const shot = { type: blob.type || 'image/jpeg', size: blob.size };
  const problem = moveScreenshotProblem(shot);
  if (problem) return problem;
  const preview = URL.createObjectURL(blob);
  return {
    ...shot,
    ...size,
    preview,
    read: blobChunkSource(blob).read,
    release: () => URL.revokeObjectURL(preview),
  };
}

function Screenshot({
  shot,
  choose,
  busy,
  making,
  setMaking,
}: {
  making: boolean;
  setMaking: (making: boolean) => void;
  shot: Shot | null;
  choose: (shot: Shot | null) => void;
  busy: boolean;
}) {
  const { tag } = useWebI18n();
  const p = homeQuestionWords(tag).move.picture;
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<ShotProblem | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const pick = () => input.current?.click();
  return (
    <div className={s.shot} data-move-screenshot="">
      <div className={s.shotHead}>
        <span className={s.shotLabel}>{p.label}</span>
        <span className={ds.muted}>{p.optional}</span>
      </div>
      {shot ? (
        <div className={s.shotRow}>
          <img className={s.thumb} src={shot.preview} alt={p.alt} />
          <div className={ds.rowActions}>
            <Button size="sm" variant="secondary" disabled={busy || making} onClick={pick}>
              {p.change}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || making}
              onClick={() => {
                setProblem(null);
                choose(null);
              }}
            >
              {p.remove}
            </Button>
          </div>
        </div>
      ) : (
        <div className={ds.rowActions}>
          <Button size="sm" variant="secondary" disabled={busy || making} onClick={pick}>
            {making ? p.reading : p.add}
          </Button>
        </div>
      )}
      <input
        ref={input}
        className={s.file}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setMaking(true);
          setProblem(null);
          void makeShot(file)
            .catch((): ShotProblem => 'failed')
            .then((made) => {
              if (!live.current) {
                if (typeof made !== 'string') made.release();
                return;
              }
              setMaking(false);
              if (typeof made === 'string') setProblem(made);
              else choose(made);
            });
        }}
      />
      <div className={ds.muted}>{p.hint}</div>
      {problem ? (
        <div className={ds.feedbackWarn} role="alert">
          {p[problem]}
        </div>
      ) : null}
    </div>
  );
}

function Consent({ close, ...props }: Omit<MoveAskProps, 'screenshot'> & { close: () => void }) {
  const [making, setMaking] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  // A picture shown here is let go as soon as another replaces it or the form closes.
  useEffect(() => () => shot?.release(), [shot]);
  const form = useMoveAsk({ ...props, screenshot: shot });
  const { w } = form;
  return (
    <div className={ds.stack} data-move-question="">
      <div className={hq.pickers}>
        {form.pickers.map((p) => (
          <HomeQuestionPicker key={p.label} picker={p} disabled={form.busy} />
        ))}
      </div>
      <div className={ds.muted}>{form.scope}</div>
      {form.toggle ? (
        <label className={ds.fieldInline}>
          <input
            type="checkbox"
            checked={form.extra}
            disabled={form.busy}
            onChange={(e) => form.include(e.target.checked)}
          />
          {form.toggle}
        </label>
      ) : null}
      <label className={ds.field}>
        {w.question}
        <textarea
          className={ds.input}
          style={{ height: 'auto', paddingBlock: 8 }}
          rows={2}
          maxLength={400}
          autoComplete="off"
          disabled={form.busy}
          value={form.question}
          onChange={(e) => form.write(e.target.value)}
        />
      </label>
      <Screenshot shot={shot} choose={setShot} busy={form.busy} making={making} setMaking={setMaking} />
      {form.preview ? (
        <div className={ds.field}>
          <strong>{form.previewTitle}</strong>
          <div className={hq.preview} data-move-preview="">
            {form.preview}
          </div>
        </div>
      ) : null}
      <p className={ds.muted}>{form.privacy}</p>
      {form.loading ? <div role="status">{w.loading}</div> : null}
      {form.error ? (
        <div className={ds.feedbackWarn} role="alert">
          {form.error}
        </div>
      ) : null}
      <div className={home.dialogActions}>
        <Button
          size="lg"
          className={home.dialogButton}
          variant="secondary"
          disabled={form.busy}
          onClick={close}
        >
          {w.cancel}
        </Button>
        <Button
          size="lg"
          className={home.dialogButton}
          variant="primary"
          disabled={making || !form.canSend}
          onClick={() => void form.send()}
        >
          {form.busy ? w.loading : w.send}
        </Button>
      </div>
    </div>
  );
}

export interface MoveAskButtonProps {
  /** What the question starts on: `{ kind: 'gap', key }` from a row preselects that thing. */
  start: MoveAskStart;
  /** Home's dashboard made from the old one, to offer “Make this dashboard more familiar”. */
  layout?: MoveLayout | null;
}

/**
 * The entry: a secondary “Ask my Whombat” button that opens the move question, for owners and admins on Home API 2.22
 * with a private Chat they own. Renders nothing otherwise.
 */
export function MoveAsk({ start, layout }: MoveAskButtonProps) {
  const here = useHomeBoxHere();
  return here?.state.phase === 'open' &&
    moveAskShown(here.state.api, here.role) &&
    here.hub.assistantSources ? (
    <MoveButton here={here} start={start} layout={layout ?? null} />
  ) : null;
}

function MoveButton({
  here,
  start,
  layout,
}: {
  here: HomeBoxHere;
  start: MoveAskStart;
  layout: MoveLayout | null;
}) {
  const [open, show] = useState(false);
  const [busy, working] = useState(false);
  const [unsentPicture, keep] = useState<{ device: string; root: string } | null>(null);
  const { tag } = useWebI18n();
  const w = homeQuestionWords(tag);
  const { sources, openThread } = useHomeAskChats(here);
  if (!sources().length && !open) return null;
  const name = here.entry.name ?? here.entry.fingerprint;
  const sent = (device: string, result: MoveSent) => {
    // The question went: say so plainly when the screenshot didn't, then the person opens the thread.
    if (result.picture === 'failed') {
      keep({ device, root: result.root });
      return;
    }
    show(false);
    openThread(device, result.root);
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        data-move-ask=""
        onClick={() => {
          here.hub.holdWhombats();
          keep(null);
          show(true);
        }}
      >
        {w.ask}
      </Button>
      <Modal
        open={open}
        onOpenChange={(value) => {
          if (!busy) show(value);
        }}
      >
        <ModalTitle>
          {w.move.title} · {name}
        </ModalTitle>
        {open && unsentPicture ? (
          <div className={ds.stack}>
            <div role="status">{w.move.picture.notSent}</div>
            <div className={home.dialogActions}>
              <Button size="lg" className={home.dialogButton} variant="secondary" onClick={() => show(false)}>
                {w.close}
              </Button>
              <Button
                size="lg"
                className={home.dialogButton}
                variant="primary"
                onClick={() => {
                  show(false);
                  openThread(unsentPicture.device, unsentPicture.root);
                }}
              >
                {w.move.openChat}
              </Button>
            </div>
          </div>
        ) : open ? (
          <Consent
            key={here.box}
            busy={busy}
            working={working}
            locale={tag}
            connection={here.connection}
            sources={sources()}
            start={start}
            layout={layout}
            close={() => show(false)}
            sent={sent}
          />
        ) : null}
      </Modal>
    </>
  );
}
