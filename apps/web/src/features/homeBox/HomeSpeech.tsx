/** Ask Home stays in this personal sheet. The restricted wall has neither the opener nor the dialogue. */
import { fillWords, HOME_SPEECH_TEXT_LIMIT, localSpeechAllowed } from '@whombat/client/home-box-app';
import { type SpeechAdvisor, useLocalSpeech, useSpeechAdvisor } from '@whombat/client/home-box-app/react';
import { Check, CircleCheck, Mic, ShieldCheck, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HomeRoomMic } from '../homeBoxApp/HomeRoomMic';
import { createWebRecorder, webRecorderSupported } from '../voice/webRecorder';
import { HomeContractAdvisor } from './HomeContractAdvisor';
import s from './HomeSpeech.module.css';
import { HomeSpeechLan } from './HomeSpeechLan';
import { Button, Sheet } from './householdParts';

export function HomeSpeech({ here, onClose }: { here: HomeBoxHere; onClose: () => void }) {
  const { tag } = useWebI18n();
  const input = useRef<HTMLTextAreaElement>(null);
  const [local, setLocal] = useState<HomeBoxHere | null>(null);
  const [roomActive, setRoomActive] = useState(false);
  const source = local ?? here;
  const recorder = useMemo(() => (webRecorderSupported() ? createWebRecorder() : null), []);
  const speech = useLocalSpeech({
    box: source.box,
    app: source.app,
    state: source.state,
    locale: tag,
    recorder,
  });
  const { phase, reply, question, draft, problem, heard, busy, microphone } = speech;
  const { words: w, status, field, preview, cancel } = speech;
  const canAsk = !!draft.trim() && !busy && !roomActive;
  const listening = phase === 'recording';
  const showLan = !busy && !roomActive && !preview && !draft;

  useEffect(() => {
    const leave = () => {
      cancel();
      onClose();
    };
    const hidden = () => {
      if (document.visibilityState !== 'visible') leave();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leave);
    };
  }, [onClose, cancel]);

  return (
    <Sheet
      open
      pinActions
      title={w.title}
      onClose={onClose}
      data="speech"
      step={reply ? reply.kind : undefined}
      actions={
        <>
          {busy && phase !== 'confirming' ? (
            <Button onClick={cancel}>{w.cancel}</Button>
          ) : (
            <Button onClick={onClose}>{w.close}</Button>
          )}
          {listening ? (
            <Button primary icon={Square} onClick={speech.stop}>
              {w.stop}
            </Button>
          ) : null}
          {!busy && !roomActive && !preview && !speech.advisor ? (
            <Button primary disabled={!canAsk} onClick={speech.ask}>
              {w.submit}
            </Button>
          ) : null}
        </>
      }
    >
      <div className={s.body} data-speech-phase={phase}>
        {speech.advisor ? <AskContract visit={speech.advisor} /> : null}
        {question && !draft ? (
          <div className={s.question}>
            <span>{question}</span>
            {!busy && !roomActive ? (
              <button
                type="button"
                onClick={() => {
                  speech.revise();
                  input.current?.focus();
                }}
              >
                {w.edit}
              </button>
            ) : null}
          </div>
        ) : null}
        {reply ? (
          <section className={s.reply} data-speech-reply={reply.kind}>
            {preview ? (
              <div className={s.eyebrow}>
                <Icon icon={ShieldCheck} size={16} />
                {w.preview}
              </div>
            ) : null}
            <p role="status" className={s.answer}>
              {reply.kind === 'done' ? <Icon icon={CircleCheck} size={19} /> : null}
              {reply.text}
            </p>
            {reply.lines.length ? (
              <ul>
                {speech.lines.map(({ key, text }) => (
                  <li key={key}>{text}</li>
                ))}
              </ul>
            ) : null}
            {reply.choices.map((choice, i) => (
              <Button key={choice} onClick={() => speech.choose(reply, i)}>
                {choice}
              </Button>
            ))}
            {speech.compare ? (
              <Button primary onClick={speech.compare.open}>
                {speech.compare.label}
              </Button>
            ) : null}
            {preview ? (
              <div className={s.actions}>
                <Button onClick={speech.cancel}>{w.cancel}</Button>
                <Button primary icon={Check} onClick={() => speech.confirm(reply)}>
                  {preview}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}

        {status ? (
          <p role={problem ? 'alert' : 'status'} className={problem ? s.problem : s.status}>
            {status}
          </p>
        ) : null}
        {listening ? (
          <div className={s.listening}>
            <Icon icon={Mic} size={24} />
            <div className={s.meter} aria-hidden="true">
              <div style={{ width: `${Math.max(2, speech.level * 100)}%` }} />
            </div>
            <span role="timer">{fillWords(w.time, { seconds: String(speech.seconds) })}</span>
          </div>
        ) : null}
        {!busy && !roomActive && !speech.advisor ? (
          <>
            {microphone && !draft ? (
              <Button icon={Mic} className={s.mic} primary={!reply} onClick={speech.start}>
                {w.speak}
              </Button>
            ) : null}
            {!question && !draft ? (
              <p className={s.help}>
                {microphone ? w.local : !recorder ? w.unavailable : w.problem.remote} {w.review}
              </p>
            ) : null}
            <label className={s.field}>
              <span aria-live="polite">{field}</span>
              <textarea
                ref={input}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={draft}
                maxLength={HOME_SPEECH_TEXT_LIMIT}
                rows={2}
                placeholder={question ? w.placeholder : w.example}
                onChange={(event) => speech.edit(event.currentTarget.value)}
              />
            </label>
            {!question && !draft
              ? speech.examples.map((example) => (
                  <Button
                    key={example}
                    onClick={() => {
                      speech.edit(example);
                      input.current?.focus();
                    }}
                  >
                    {example}
                  </Button>
                ))
              : null}
            {(question || draft) && !preview ? (
              <div className={s.actions}>
                <button type="button" className={s.clear} onClick={cancel}>
                  {w.clear}
                </button>
                {microphone && heard ? (
                  <Button icon={Mic} onClick={speech.start}>
                    {w.again}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
        {microphone && !speech.advisor ? (
          <HomeRoomMic
            here={source}
            locale={tag}
            onText={speech.transcript}
            onActiveChange={setRoomActive}
            disabled={busy || !!draft || !!preview || !!reply?.choices.length}
          />
        ) : null}
        {/* Keep a connected session alive. Drop an unfinished connection if the person starts typing. */}
        {recorder && !localSpeechAllowed(here.state) && (local || showLan) ? (
          <div hidden={!showLan || !!speech.advisor}>
            <HomeSpeechLan here={here} onLocal={setLocal} />
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function AskContract({ visit }: { visit: SpeechAdvisor }) {
  const { form, message, back } = useSpeechAdvisor(visit);
  return form ? (
    <HomeContractAdvisor state={form} />
  ) : (
    <>
      <p role="status">{message}</p>
      <Button onClick={visit.close}>{back}</Button>
    </>
  );
}
