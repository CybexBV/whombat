/** The frame document's script (`assets/frame.<hash>.js`, docs/decisions/feedback.md FB-03). */
import { widgetTranslator } from '../i18n/catalog';
import { FrameApp } from './app';
import { connectBridge, frameLanguage, frameParams } from './bridge';
import { applyFrameLanguage, applyTheme } from './dom';
import { ancestorOriginsOf, controlOrigin } from './drop';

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
  applyTheme(document, params.theme);
  let app: FrameApp | null = null;
  const bridge = connectBridge(window, params, (message, origin) => app?.handle(message, origin));
  app = new FrameApp({
    params,
    bridge,
    fetch: (url, init) => fetch(url, init),
    baseUrl: location.href,
    root,
    lang,
    // Drop mode (a site key in the URL, Whombat FD-27): control's origin from frame.html, the frame's ancestors.
    ...(params.key
      ? { drop: { control: controlOrigin(document), ancestorOrigins: ancestorOriginsOf(location) } }
      : {}),
  });
  bridge.post({ type: 'ready', payload: {} });
  void app.load();
}
