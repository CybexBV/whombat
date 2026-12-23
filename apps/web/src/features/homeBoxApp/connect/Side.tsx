/** Beside the next step: what the person gets, what to know before they start, and the technical facts, folded. */
import type { ConnectorPage, StoryAfter } from '@whombat/client/home-box-app';
import { ChevronDown } from 'lucide-react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { AfterList } from './After';
import s from './Connect.module.css';
import { useConnectWords } from './frame';
import { STORY_ICONS } from './icons';

export function Side({
  page,
  after,
}: {
  page: ConnectorPage;
  /** What to do with it, in place of what one would get: it is connected. */
  after: { list: readonly StoryAfter[]; open: (one: StoryAfter) => void } | null;
}) {
  const w = useConnectWords();
  return (
    <section className={s.card} data-connect-side={after ? 'after' : 'gets'}>
      {after ? (
        <>
          <h2 className={s.h2}>{w.title.after}</h2>
          <AfterList {...after} />
        </>
      ) : (
        <>
          <h2 className={s.h2}>{w.title.gets}</h2>
          {page.gets.map((get) => (
            <div key={get.title} className={s.get}>
              <span className={s.icon} aria-hidden="true">
                <Icon icon={STORY_ICONS[get.icon]} size={18} />
              </span>
              <div>
                <h3 className={s.h3}>{get.title}</h3>
                {get.text ? <p>{get.text}</p> : null}
                {get.example ? (
                  <dl className={s.example}>
                    <div>
                      <dt>{w.example.when}</dt>
                      <dd>{get.example.when}</dd>
                    </div>
                    <div>
                      <dt>{w.example.does}</dt>
                      <dd>{get.example.does}</dd>
                    </div>
                  </dl>
                ) : null}
              </div>
            </div>
          ))}
        </>
      )}
      {page.know.length ? (
        <div className={cx(s.part, s.know)}>
          <h3 className={s.h3}>{w.title.know}</h3>
          {page.know.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {page.technical.length ? (
        <details className={s.fold} data-connect-technical="">
          <summary>
            {w.title.details}
            <Icon icon={ChevronDown} size={16} />
          </summary>
          <dl className={s.facts}>
            {page.technical.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
    </section>
  );
}
