/**
 * Worth a look (Whombat docs/decisions/projects-place.md): what the assistant noticed across a project's work, said as a
 * maybe, each with what could help and a way to talk it over in the project chat. Nothing here changes anything.
 */
import type { ProjectSignal } from '@whombat/core';
import { Button } from '../../components/Button';
import s from './Board.module.css';
import { type PlaceWords, SectionHead } from './parts';

/** “A”, “B” and “C” in the page's language. */
export function quotedList(titles: readonly string[], locale: string): string {
  const quoted = titles.map((x) => `“${x}”`);
  try {
    return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(quoted);
  } catch {
    return quoted.join(', ');
  }
}

/** The signal as a sentence: what may be going on. */
export function signalSentence(signal: ProjectSignal, { tp, locale }: PlaceWords): string {
  return tp(`cp.signal.${signal.kind}`, signal.titles.length, { titles: quotedList(signal.titles, locale) });
}

export function Signals({
  signals,
  words,
  onTalk,
}: {
  signals: readonly ProjectSignal[];
  words: PlaceWords;
  /** Talk about it: words in the project chat's box. */
  onTalk: (text: string) => void;
}) {
  const { t } = words;
  if (!signals.length) return null;
  return (
    <section aria-labelledby="cp-signals">
      <SectionHead id="cp-signals">{t('cp.signals.title', { n: signals.length })}</SectionHead>
      <p className={s.intro}>{t('cp.signals.intro')}</p>
      {signals.map((signal) => {
        const what = signalSentence(signal, words);
        return (
          <div
            key={`${signal.kind}:${signal.titles.join('|')}`}
            className={s.signal}
            data-signal={signal.kind}
          >
            <span className={s.signalMark} aria-hidden="true" />
            <div className={s.text}>
              <div className={s.signalText}>{what}</div>
              <div className={s.meta}>{t(`cp.signal.${signal.kind}.advice`)}</div>
            </div>
            <Button size="sm" onClick={() => onTalk(t('cp.signal.draft', { what }))}>
              {t('cp.idea.talk')}
            </Button>
          </div>
        );
      })}
    </section>
  );
}
