// The same shell, navigation, translations and controls as the household examples.
// Only the owner's fixture loads the private report. None of the examples contact a box.
root.dataset.theme = theme;
page = owner ? 'settings' : 'rooms';
const resident = !surface && [null, 'member', 'admin'].includes(query.get('as'));
const examples = document.querySelector('#examples');
const title = t('Control handover', 'Bediening overdragen');
const practice = t('Simulation · No devices connected', 'Oefening · Geen apparaten verbonden');
const physical = t('Wall switches and safety protections still work.', 'De wandschakelaars en beveiligingen blijven werken.');
const back = (action, text) => button(action, text, 'chevron-left', 'bare');
function show(heading, content, previous = '', announcement = '', focus = '') {
  dialog.close();
  dialog.replaceChildren();
  app.innerHTML = `${navigation()}<main>
    <div class="between breadcrumb">${previous}<span class="stamp">${icon('shield-check')}${practice}</span></div>
    <header><h1 tabindex="-1">${heading}</h1></header>${content}</main>`;
  document.title = heading + ' · Whombat Home';
  document.querySelector('[role=status]').textContent = announcement;
  if (focus) app.querySelector(`[data-do="${focus}"]`).focus({preventScroll:true});
  else {
    document.querySelector('h1').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}
function unavailable(words) {
  dialog.close();
  dialog.replaceChildren();
  examples.replaceChildren();
  document.title = 'Whombat Home';
  app.innerHTML = `<main><h1 tabindex="-1">Whombat Home</h1>${note(words,'lock-keyhole')}</main>`;
  document.querySelector('[role=status]').textContent = words;
  document.querySelector('h1').focus();
}
function household(place) {
  const params = new URLSearchParams({theme, view:place, lang:nl ? 'nl':'en', as:owner ? 'owner':'member'});
  if (!modern) params.set('older','');
  location.href = '../home-everywhere/index.html?' + params;
}
document.addEventListener('click', event => {
  const action = event.target.closest('button')?.dataset.do;
  if (pages.includes(action) && !event.defaultPrevented) household(action);
});
function exampleLinks(items) {
  if (query.has('shot')) return;
  const makeLink = (name, changes) => {
    const params = new URLSearchParams({theme, lang:nl ? 'nl':'en', as:owner ? 'owner':'member', ...changes});
    return `<a href="?${params}">${name}</a>`;
  };
  examples.innerHTML = `<h2>${t('Design examples','Ontwerpvoorbeelden')}</h2>
    <p>${t('Each example starts a separate simulation.', 'Elk voorbeeld start een aparte oefening.')}</p>
    ${items.map(([id,label]) => makeLink(label,{state:id})).join('')}
    ${makeLink(nl ? 'English':'Nederlands',{lang:nl ? 'en':'nl'})}
    ${makeLink(theme === 'light' ? t('Dark','Donker'):t('Light','Licht'),{theme:theme === 'light' ? 'dark':'light'})}`;
}

// An illustration of the room, never a reading of the lamp or the blind.
function readingCorner() {
  return `<svg class="corner" viewBox="0 0 320 214" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="glass" x2="0" y2="1"><stop stop-color="var(--face-dusty-deep)"/>
        <stop offset="1" stop-color="var(--tone-3)"/></linearGradient>
      <linearGradient id="chair" x2=".3" y2="1"><stop stop-color="var(--tone-5)"/>
        <stop offset="1" stop-color="var(--tone-2)"/></linearGradient>
    </defs>
    <path d="M37 181V124a123 110 0 0 1 246 0v57" fill="var(--room-wall)" opacity=".21"/>
    <ellipse cx="160" cy="184" rx="149" ry="15" fill="var(--wood)" opacity=".28"/>
    <path d="M21 181H299" stroke="var(--wood-edge)" stroke-width="2"/>
    <g stroke="var(--wood-edge)" stroke-width="4">
      <path d="M136 130V79a48 42 0 0 1 96 0v51Z" fill="url(#glass)"/>
      <path d="M184 38v91m-48-46h96M128 130h112"/>
    </g>
    <path d="M169 53a10 10 0 1 0 8 15 13 13 0 0 1-8-15M208 68v7m-3.5-3.5h7m0 22v6m-3-3h6"
      stroke="var(--plaque)" fill="var(--plaque)" stroke-linecap="round"/>
    <path d="M243 155q-4-22 13-38m-13 34-10-13" stroke="var(--plaque-ok)" stroke-width="3"/>
    <path d="M243 148q-22 0-22-17 20 1 22 17m3-12q0-30 20-30 2 21-20 30m1 13q7-19 24-13-7 14-24 13" fill="var(--plaque-ok)"/>
    <path d="M226 151h36l-6 28h-24" fill="var(--wood-top)"/>
    <path d="M224 151h40" stroke="var(--wood-edge)" stroke-width="5"/>
    <path d="M75 178V86m-21 92h42m27-16-3 17m76-16 3 17" stroke="var(--plaque-ink)" stroke-width="5" stroke-linecap="round"/>
    <path d="M42 96l15-40h36l15 40Z" fill="var(--plaque)"/>
    <path d="M46 96h58" stroke="var(--wood-top)" stroke-width="5" stroke-linecap="round"/>
    <path d="M93 99v17" stroke="var(--wood-edge)" stroke-width="2"/>
    <circle cx="93" cy="116" r="3" fill="var(--wood-edge)"/>
    <rect x="112" y="95" width="93" height="70" rx="23" fill="url(#chair)" stroke="var(--plaque-ok)" stroke-width="2"/>
    <path d="M143 110l-15 25 29 10 11-27Z" fill="var(--wood-top)"/>
    <rect x="108" y="137" width="101" height="30" rx="12" fill="var(--tone-2)" stroke="var(--plaque-ok)" stroke-width="2"/>
    <g fill="var(--plaque-ok)"><rect x="100" y="124" width="22" height="43" rx="9"/>
      <rect x="195" y="124" width="22" height="43" rx="9"/></g>
    <path d="M165 142v-21q20-6 32 19l-1 35h-30Z" fill="var(--face-dusty-deep)"/>
    <path d="M171 126v45m7-45v45m7-43v43" stroke="var(--tone-4)" stroke-width="2"/>
  </svg>`;
}
function residentView() {
  // A small permitted room status, independent of the owner inventory and its reasons.
  const ordinary = state === 'normal';
  const stopped = ['interrupted','paused','outside','returning','restore'].includes(state);
  const known = ordinary || stopped;
  const headline = ordinary ? t('Routines are running','De routines zijn actief') :
    stopped ? t('Light routines are paused','De lichtroutines zijn gepauzeerd') :
      t('Light routines · Status unknown','Lichtroutines · Status onbekend');
  const explanation = ordinary ?
    t('The reading lamp follows its usual routine. You can still use the wall switch.',
      'De leeslamp volgt de gewone routine. Je kunt de wandschakelaar blijven gebruiken.') :
    stopped ? t('The owner needs to check which routine controls this light before it can run again.',
      'De eigenaar moet eerst nakijken welke routine deze lamp bedient. Daarna kan de routine weer starten.') :
      t('Home can’t confirm what’s running. Ask the owner to check.', 'Home weet niet welke routines actief zijn. Vraag de eigenaar om dit na te kijken.');
  show(living,`<section class="hero resident"><div>${kicker(lamp,'lamp-floor')}<h2>${headline}</h2>
    <p>${explanation}</p>${ordinary ? '' : `<p><strong>${physical}</strong></p>`}
    ${actions(button('read',verify,'refresh-cw'))}</div>${readingCorner()}</section>
    ${message ? note(message,'clock-3') : ''}`,back('rooms',names.rooms[0]),message);
  app.querySelector('[data-do="read"]').onclick = () => {
    message = known ? t('Checked again. Nothing changed.', 'Opnieuw gekeken. Er is niets veranderd.') :
      t('Still no answer. Use the wall switch.', 'Nog geen antwoord. Gebruik de wandschakelaar.');
    residentView();
  };
  exampleLinks([['interrupted',t('Paused','Gepauzeerd')],['normal',t('Running','Actief')],['unknown',t('Unknown','Onbekend')]]);
}
if (lost() || (!owner && !resident) || surface) {
  unavailable(t('This view isn’t available.', 'Dit overzicht is niet beschikbaar.'));
} else if (!modern || state === 'unsupported') {
  show(t('Unavailable on this box','Niet beschikbaar op deze box'),
    note(t('This box does not support a handover review. Your usual controls are unchanged.',
      'Deze box ondersteunt geen overdrachtscontrole. Je gewone bediening blijft hetzelfde.'),'circle-help',button('rooms',names.rooms[0])));
} else if (!owner) {
  if (!scenario) state = 'interrupted';
  residentView();
} else {
  const script = document.createElement('script');
  script.src = 'owner.js';
  document.body.append(script);
}
