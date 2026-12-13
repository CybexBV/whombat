// Offline storybook. Only the paths named below can be opened from the address bar.
const query = new URLSearchParams(location.search);
const root = document.documentElement;
const app = document.querySelector('#app');
const dialog = document.querySelector('dialog');
const nl = query.get('lang') === 'nl';
const t = (en, dutch) => nl ? dutch : en;
const num = (n, digits = 0) => n.toLocaleString(root.lang, {minimumFractionDigits: digits, maximumFractionDigits: digits});
root.lang = t('en-GB', 'nl-NL');
let theme = query.get('theme') === 'dark' ? 'dark' : 'light';
const names = {
  home: [t('Home','Thuis'), 'house'],
  rooms: [t('Rooms','Ruimtes'), 'armchair'],
  routines: ['Routines', 'calendar-clock'],
  energy: [t('Energy','Energie'), 'zap'],
  activity: [t('Activity','Activiteit'), 'history'],
  settings: [t('Settings','Instellingen'), 'settings'],
};
const pages = Object.keys(names);
const surface = ['wall','guest','installer','widgets'].find(s => query.get('view') === s);
const owner = !surface && query.get('as') === 'owner';
const modern = !query.has('older');
const capable = modern && query.has('editing');
const scenario = query.get('state');
let state = scenario || 'ready';
let page = pages.find(id => id === query.get('view')) ?? 'home';
let message = '';
let sharing = state !== 'withdrawn';
const lost = () => ['denied','closed','expired','revoked'].includes(state);
const cached = () => state === 'offline';
const paused = () => state === 'paused' || state === 'restore';
const active = () => !lost() && !cached() && !paused() && !['loading','error','empty','stale'].includes(state);
const living = t('Living room','Woonkamer');
const lamp = query.has('long')
  ? t('Reading lamp by the tall bookcase overlooking the back garden','Leeslamp naast de hoge boekenkast bij de openslaande deuren naar de achtertuin')
  : t('Reading lamp','Leeslamp');
const ceiling = t('Ceiling light','Plafondlamp');
const blind = t('Window blind','Raamrolgordijn');
const on = t('On','Aan');
const off = t('Off','Uit');
const done = t('Done','Klaar');
const cancel = t('Cancel','Annuleren');
const retry = t('Try again','Opnieuw proberen');
const verify = t('Check again','Opnieuw kijken');
const preview = t('Preview','Voorbeeld');
const time = '22:01';
const asOf = t('As of 12 Dec, 22:01','Stand van 12 dec, 22:01');
const pauseText = state === 'restore'
  ? t('Control is paused after a restore. Only the owner can resume it.','De bediening is na het terugzetten gepauzeerd. Alleen de eigenaar kan die hervatten.')
  : t('The owner paused control. You can still use the wall switch.','De eigenaar heeft de bediening gepauzeerd. De wandschakelaar werkt nog.');
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const mark = (glyph, tone = '') => `<span class="mark ${tone}">${icon(glyph)}</span>`;
const button = (action, label, glyph = '', style = '', spoken = '') =>
  `<button type="button" class="${style}" data-do="${action}"${spoken ? ` aria-label="${spoken}"` : ''}>${glyph ? icon(glyph) : ''}${label}</button>`;
const actions = (...buttons) => `<div class="actions">${buttons.join('')}</div>`;
const row = (glyph, title, detail, ending = '', tone = '') =>
  `<div class="row">${glyph ? mark(glyph, tone) : ''}<div class="flex"><strong>${title}</strong>${detail ? `<small>${detail}</small>` : ''}</div>${ending}</div>`;
const link = (action, title, glyph, detail, tone) =>
  button(action,row(glyph,title,detail,icon('chevron-right'),tone),'','link');
const card = (title, body, extra = '', kind = '') =>
  `<section class="card ${kind}"><div class="between"><h2>${title}</h2>${extra}</div>${body}</section>`;
const tag = (text, tone = '') => `<span class="tag ${tone}">${text}</span>`;
const note = (text, glyph = 'circle-alert', control = '') =>
  `<div class="notice">${icon(glyph)}<span class="flex">${text}</span>${control}</div>`;
const kicker = (text, glyph = '') => `<div class="kicker">${glyph ? icon(glyph) : ''}${text}</div>`;
const primary = (action, label, glyph) => button(action,label,glyph,'primary');
const more = (action, label) => button(action,label,'chevron-right','bare more');
const close = () => button('close',cancel);
function ask(title, body, buttons) {
  dialog.innerHTML = `<h2 id="question">${title}</h2>${body}${actions(...buttons)}`;
  dialog.showModal();
}
function navigation() {
  const tabs = pages.slice(0,5).map(id => {
    const [label, glyph] = names[id];
    return `<button data-do="${id}"${page === id ? ' aria-current="page"' : ''}>${icon(glyph)}${label}</button>`;
  }).join('');
  const settings = `<button data-do="settings"${page === 'settings' ? ' aria-current="page"' : ''}>${icon('settings')}${names.settings[0]}</button>`;
  const role = owner ? t('Owner','Eigenaar') : t('Member','Lid');
  const brand = `<span class="seal">${icon('house')}</span>Linden Lane`;
  return `<aside><div class="brand">${brand}</div>
    <nav aria-label="${t('My home','Mijn huis')}">${tabs}</nav>
    <div class="tools">${settings}</div>
    <div class="person"><span>${owner ? 'MO':'TL'}</span><div>${owner ? 'Mara Okafor':'Teo Lindqvist'}<small>${role}</small></div></div></aside>
    <div class="phone"><div class="brand">${brand}</div>${settings}</div>`;
}
function problem() {
  if (lost()) return note(t('Access ended. Open Home to sign in again.','Je toegang is verlopen. Open Home om opnieuw in te loggen.'),'lock-keyhole');
  if (state === 'loading') return note(t('Checking with Home…','Home haalt de gegevens op…'),'refresh-cw');
  if (state === 'error') return note(t('Home didn’t reply. Nothing was sent.','Home gaf geen antwoord. Er is niets verstuurd.'),'wifi-off',button('retry', retry));
  if (state === 'empty') {
    const empty = {
      home: t('Nothing needs attention.','Er is niets dat je aandacht vraagt.'),
      rooms: t('No rooms yet.','Er zijn nog geen ruimtes.'),
      routines: t('No preferences or routines yet.','Er zijn nog geen voorkeuren of routines.'),
      energy: t('No meter readings yet.','Er zijn nog geen meterstanden.'),
      activity: t('Nothing recorded yet.','Er is nog niets vastgelegd.'),
      settings: t('No devices yet.','Er zijn nog geen apparaten.'),
    };
    return note(empty[page],'circle-help',button('retry', verify));
  }
  return '';
}
function banner() {
  if (cached()) return note(t(`Offline · ${asOf}. Reconnect before making changes.`,`Offline · ${asOf}. Maak opnieuw verbinding voordat je iets wijzigt.`),'wifi-off',button('retry',retry));
  return paused() ? note(pauseText,'circle-pause') : '';
}
function frame(content) {
  const title = names[page][0];
  const stamp = cached() ? asOf : t(`On your home network · ${time}`,`Op je thuisnetwerk · ${time}`);
  return `${navigation()}<main><header><h1 tabindex="-1">${title}</h1>
    ${problem() ? '' : `<div class="stamp">${icon(cached() ? 'wifi-off' : 'circle-check')}${stamp}</div>`}</header>
    ${banner()}${message ? note(message,'circle-check') : ''}${content}</main>`;
}
