/**
 * Asking about a home from Whombat Home (docs/decisions/product-apps.md). The question starts in Home
 * and is asked on the website, in one browser tab that holds both the person's Home and Whombat sessions: there they
 * choose a Whombat they own, read exactly what goes to private Chat, and review any suggestion within ten minutes
 * before Home changes anything. The phone only opens that page, after saying what happens there, and reads the home
 * again when the person is back. Whombat has no Home: under a suggestion it says where it is reviewed.
 */
import { type HomeAskStart, homeMayAsk, homeQuestionWords } from '@whombat/client/home-box-app';
import { useI18n } from '../i18n';
import { HomeSuggestion } from '../ui/HomeSuggestion';
import { Button } from '../ui/primitives';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';
import { useHomeBoxScope } from './here';
import { useHomeWebHandoff } from './questionHost';

export { HomeSuggestion };

/** Home → the website's page of the same home, where the person asks their own Whombat in private Chat. */
export function HomeAsk({ start }: { start: HomeAskStart }) {
  const { rawLocale } = useI18n();
  const here = useHomeBoxScope();
  const w = homeQuestionWords(rawLocale);
  const label = start.kind === 'rule' ? w.newRule : w.ask;
  const web = useHomeWebHandoff({ box: here?.box ?? '', home: here?.name ?? '', page: start, ask: label });
  if (here?.state.phase !== 'open' || !homeMayAsk(here.role) || !web.handoff) return null;
  return (
    <>
      <Button label={label} variant="secondary" onPress={web.start} />
      <HomeWebHandoffSheet web={web} />
    </>
  );
}
