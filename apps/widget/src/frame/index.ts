/** The frame document's script (`assets/frame.<hash>.js`, docs/decisions/feedback.md FB-03). */
import { widgetTranslator } from '../i18n/catalog';
import { FrameApp } from './app';
import { connectBridge, frameLanguage, frameParams } from './bridge';
import { applyFrameLanguage, applyTheme } from './dom';
import { ancestorOriginsOf, controlOrigin, loadCard } from './drop';
import type { FetchLike } from './submit';

const root = document.getElementById('wb-root') ?? document.body;
const lang = frameLanguage(window);
const params = frameParams(window);
if ('refused' in params) {
  // Not framed by the page its URL names: show nothing interactive and never talk to anyone.
  const p = document.createElement('p');
  p.className = 'refused';
  const words = widgetTranslator(lang);
  applyFrameLanguage(document, lang, words);
  p.textContent = words.t('unavailable');
  root.replaceChildren(p);
} else {
  const fetchImpl: FetchLike = (url, init) => fetch(url, init);
  // Drop mode (a site key in the URL): control's origin from frame.html, the frame's ancestors.
  const drop = params.key
    ? { control: controlOrigin(document), ancestorOrigins: ancestorOriginsOf(location) }
    : undefined;
  // The card is the slowest step of opening: ask for it before anything else, so the wait overlaps the set-up below.
  const card = drop ? loadCard(fetchImpl, params, drop) : undefined;
  applyTheme(document, params.theme);
  let app: FrameApp | null = null;
  const bridge = connectBridge(window, params, (message, origin) => app?.handle(message, origin));
  app = new FrameApp({
    params,
    bridge,
    fetch: fetchImpl,
    baseUrl: location.href,
    root,
    lang,
    ...(drop ? { drop } : {}),
  });
  bridge.post({ type: 'ready', payload: {} });
  void app.load(card);
}
