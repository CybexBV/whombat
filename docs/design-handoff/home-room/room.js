// Interactive design only. A reload starts over. No network, storage or equipment calls.
const params = new URLSearchParams(location.search);
const root = document.documentElement;
const nl = params.get('lang') === 'nl';
const t = (en, dutch) => nl ? dutch : en;
root.lang = t('en-GB', 'nl-NL');
root.dataset.theme = params.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const room = t('Living room', 'Woonkamer');
const night = t('Good night', 'Welterusten');
const activity = t('Activity', 'Activiteit');
const back = t('Rooms', 'Ruimtes');
const on = t('On', 'Aan');
const off = t('Off', 'Uit');
const turnOff = t('Turn off', 'Uitzetten');
const turnOn = t('Turn on', 'Aanzetten');
const resume = t('Resume', 'Hervatten');
const extend = t('Extend', 'Verlengen');
const check = t('Check again', 'Opnieuw kijken');
const retry = t('Try again', 'Opnieuw proberen');
const cancel = t('Cancel', 'Annuleren');
const done = t('Done', 'Klaar');
const unknown = t('Origin unknown', 'Oorzaak onbekend');
const offline = t('Offline', 'Offline');
const waiting = t('Waiting for a reading', 'Wachten op een meting');
const missing = t('Off not confirmed', 'Uit niet bevestigd');
const already = t('Already off', 'Was al uit');
const confirmed = t('Confirmed off', 'Uit bevestigd');
const late = t('Off confirmed after 25 seconds', 'Na 25 seconden bevestigd dat de lamp uit is');
const pause = t('The owner paused control. You can still use the wall switch.',
  'De eigenaar heeft de bediening gepauzeerd. De wandschakelaar werkt nog.');
const until = time => t(`Routines resume at ${time}`, `Routines gaan om ${time} weer verder`);
const now = t('Now', 'Nu');
const label = light => light.value === null ? t('Unknown', 'Onbekend') : light.value ? on : off;
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const mark = (name, tone = '') => `<span class="mark ${tone}">${icon(name)}</span>`;
const button = (action, text, glyph, kind = '', spoken = '') =>
  `<button type="button" class="${kind}" data-action="${action}"${spoken ? ` aria-label="${spoken}"` : ''}>
    ${glyph ? icon(glyph) : ''}${text}</button>`;
const shell = document.querySelector('#shell');
const sheet = document.querySelector('dialog');
const speak = words => { document.querySelector('#announcement').textContent = words; };
const replay = JSON.parse(document.querySelector('#replay').textContent);
const screen = params.get('screen');
const story = params.get('state') || (screen === 'preview' ? 'ready' : screen === 'results' ? 'pending' : 'wall');
let page = screen === 'activity' ? 'activity' : 'room';
let problem = ['loading', 'empty', 'error'].includes(story) ? story : null;
const paused = story === 'paused';
let batch = null;
let notice = '';
let focus = 'lamp.on';
let historyRows = [];
let lateReply = false;

// Two separate bulbs on the same bridge. The plug on the first endpoint never appears.
const names = {
  'lamp.on': [t('Reading lamp', 'Leeslamp'), 'lamp-floor'],
  'bridge.on-ep3': [t('Ceiling light', 'Plafondlamp'), 'lamp-ceiling'],
  'bridge.on-ep2': [t('Desk lamp', 'Bureaulamp'), 'lamp-desk'],
};
if (params.has('long')) names['lamp.on'][0] = t('Reading lamp by the tall bookcase overlooking the back garden',
  'Leeslamp bij de boekenkast naast het grote raam met uitzicht op de achtertuin');
const lights = Object.entries(names).map(([id, [name, glyph]]) => ({
  id, name, glyph, value: id !== 'bridge.on-ep2', end: null, pending: null, reason: '', unavailable: '',
}));
const [lamp, ceiling] = lights;
const current = () => lights.find(light => light.id === focus);
const row = (time, glyph, title, detail, tone = '', link = false) => ({time, glyph, title, detail, tone, link});
const event = (...args) => historyRows.unshift(row(...args));
const problems = {
  pending: waiting, offline, timeout: missing, unknown,
  stale: t('Last seen on at 22:01', 'Om 22:01 voor het laatst aan gezien'),
};
const wallReason = t('The wall switch turned it back on at 22:01.', 'De wandschakelaar zette de lamp om 22:01 weer aan.');
const otherReason = t('Someone else chose On at 22:01.', 'Iemand anders koos om 22:01 voor Aan.');
const unknownReason = t('Origin unknown. Home is waiting for a fresh reading.', 'Oorzaak onbekend. Home wacht op een nieuwe meting.');
const batchRow = () => row('22:00', 'moon-star', night,
  t('Home asked two lights to turn off. One was already off.', 'Home vroeg twee lampen om uit te gaan. Eén was al uit.'), '', true);
const lateRow = () => row('22:00:25', 'circle-check', ceiling.name, late, 'ok');
const lampRow = () => row('22:00:01', 'circle-check', lamp.name, confirmed, 'ok');

function loadStory() {
  if (problem || ['ordinary','ready'].includes(story)) return;
  batch = structuredClone(replay.pending);
  historyRows = [lampRow(), batchRow()];
  lamp.value = false;
  if (story === 'pending' || story === 'timeout') {
    ceiling.unavailable = 'pending';
    focus = ceiling.id;
    if (story === 'timeout') {
      batch.results.find(r => r.value === ceiling.id).status = 'not_confirmed';
      ceiling.unavailable = 'timeout';
      event('22:00:10', 'circle-alert', ceiling.name, missing, 'warn');
    }
    return;
  }
  ceiling.value = false;
  batch = structuredClone(replay.late);
  if (story === 'offline') {
    const result = batch.results.find(r => r.value === lamp.id);
    result.status = 'unreachable';
    result.command = null;
    batch.at = '2026-12-12T21:00:01.000Z';
    lamp.value = null;
    lamp.unavailable = 'offline';
    historyRows = [row('22:00:01', 'wifi-off', lamp.name, offline, 'warn'),
      row('22:00:01', 'circle-check', ceiling.name, confirmed, 'ok'), batchRow()];
    return;
  }
  lateReply = true;
  historyRows.unshift(lateRow());
  if (story === 'late') { focus = ceiling.id; return; }
  lamp.value = true;
  if (story === 'unknown') {
    lamp.unavailable = 'unknown';
    event('22:01', 'circle-help', lamp.name, unknownReason, 'warn');
    return;
  }
  lamp.end = 22 * 60 + 2;
  lamp.reason = story === 'another' ? otherReason : wallReason;
  event('22:01', story === 'another' ? 'lightbulb' : 'toggle-right', lamp.name, lamp.reason, 'lit');
  if (story === 'stale') {
    lamp.value = null;
    lamp.unavailable = 'stale';
  }
}
loadStory();

const time = mins => {
  const hour = String(Math.floor(mins / 60) % 24).padStart(2, '0');
  return (mins >= 1440 ? t('tomorrow ', 'morgen ') : '') + hour + ':' + String(mins % 60).padStart(2, '0');
};
const active = l => !paused && !l.unavailable && l.value !== null && !l.pending;
const busy = () => lights.some(l => l.unavailable || l.end || l.pending);
const count = () => {
  const n = lights.filter(l => l.value === true).length;
  return lights.some(l => l.value === null)
    ? t(`${n} on · 1 unknown`, `${n} aan · 1 onbekend`)
    : t(`${n} of 3 on`, `${n} van 3 aan`);
};

function sidebar() {
  return `<aside>
    <div class="brand"><span class="home-mark">${icon('house')}<i></i></span>Linden Lane ${icon('chevron-down')}</div>
    <div class="selected">${icon('house')}${t('Home', 'Thuis')}</div>
    <div>${icon('users')}${t('People', 'Mensen')}</div>
    <div>${icon('settings')}${t('Settings', 'Instellingen')}</div>
    <div class="person"><span aria-hidden="true">TL</span><div>Teo Lindqvist<small>${t('Member', 'Lid')}</small></div></div>
  </aside>`;
}

function heading() {
  const live = !problem && lamp.unavailable !== 'stale';
  return `<header>
    ${button('rooms', back, 'chevron-left', 'bare back')}
    <div class="line heading">
      <div><h1 tabindex="-1">${room}</h1>
        <div class="sub">${t('Ground floor', 'Begane grond')}
          ${live ? `<span class="live"><i></i>${t('Live', 'Live')}</span>` : ''}</div>
      </div>
      ${!problem && !paused ? button('night', night, 'moon-star', 'night', batch ? t('Good night results', 'Welterusten · Resultaten') : night) : ''}
    </div>
    <nav aria-label="${room}">${[['room', t('Room', 'Ruimte'), 'armchair'], ['activity', activity, 'history']]
      .map(([id, title, glyph]) => `<button data-action="${id}" ${page === id ? 'aria-current="page"' : ''}>
        ${icon(glyph)}${title}</button>`).join('')}</nav>
  </header>`;
}

function explanation(light) {
  if (light.pending) return light.pending.to
    ? t('You asked to turn it on. Waiting for a reading.', 'Je vroeg om de lamp aan te zetten. We wachten op een meting.')
    : t('You asked to turn it off. Waiting for a reading.', 'Je vroeg om de lamp uit te zetten. We wachten op een meting.');
  if (light.unavailable === 'unknown') return unknownReason;
  if (light.unavailable === 'offline') return t('Offline. Home couldn’t check whether it went off.', 'Offline. Home kon niet nagaan of de lamp uitging.');
  if (light.unavailable === 'timeout') return t('Good night asked to turn it off. No confirmation came back.',
    'Welterusten vroeg om de lamp uit te zetten. Er kwam geen bevestiging.');
  if (light.unavailable === 'pending') return t('Good night asked to turn it off. Waiting for a reading.',
    'Welterusten vroeg om de lamp uit te zetten. We wachten op een meting.');
  if (light.unavailable) return problems[light.unavailable];
  if (light.reason) return light.reason;
  if (batch && !light.value) return batch.results.find(r => r.value === light.id)?.status === 'already_off'
    ? t('It was already off when Good night ran.', 'Deze lamp was al uit toen Welterusten begon.')
    : t('It reported off after Good night.', 'De lamp meldde na Welterusten dat hij uit was.');
  return t('The lamp just reported its state.', 'De lamp heeft net een meting doorgegeven.');
}

function hero(compact = false) {
  const light = current();
  const choice = light.value ? turnOff : turnOn;
  const actions = active(light) ? [
    button('set', choice, 'power', 'primary', choice + ' · ' + light.name),
    light.end ? button('resume', resume, 'play', '', resume + ' · ' + light.name) : '',
    light.end && light.end + 30 <= 22 * 60 + 1 + 1440
      ? button('extend', extend, 'clock-plus', '', extend + ' · ' + light.name) : '',
  ].join('') : '';
  const showCheck = light.pending || light.unavailable;
  return `<section class="card hero ${compact ? 'compact' : ''} ${lamp.value ? 'warm' : ''}">
    <div class="copy">
      <div class="eyebrow">${icon(light.glyph)}${t('Right now', 'Op dit moment')}</div>
      <h2>${light.name} <span>· ${label(light)}</span></h2>
      <p>${explanation(light)}</p>
      ${light.end ? `<div class="end">${icon('clock-3')}${paused || light.unavailable || light.pending ?
        t(`Choice until ${time(light.end)}`, `Keuze tot ${time(light.end)}`) : until(time(light.end))}</div>` : ''}
      ${actions || showCheck ? `<div class="actions">${actions}${showCheck ? button('check', check, 'refresh-cw') : ''}</div>` : ''}
    </div>
    ${!compact ? document.querySelector('#nook').innerHTML : ''}
  </section>`;
}

function lightList() {
  return `<section class="card list"><div class="line"><h2>${t('Lights', 'Lampen')}</h2><small>${count()}</small></div>
    ${lights.map((l,i) => {
      const detail = l.pending ? waiting : problems[l.unavailable] || (l.end ? t(`Until ${time(l.end)}`, `Tot ${time(l.end)}`) : '');
      return `<div class="device">
        ${mark(l.glyph, l.value ? 'lit' : '')}
        <div class="name">
          ${l !== current() ? button('focus-' + i, l.name, 'chevron-right', 'bare choose') : `<b>${l.name}</b>`}
          ${detail ? `<small id="detail-${i}">${detail}</small>` : ''}
        </div>
        <span class="value">${label(l)}</span>
        ${active(l) ? `<button data-action="light-${i}" class="switch" role="switch" aria-checked="${l.value}"
          aria-label="${l.name}" ${detail ? `aria-describedby="detail-${i}"` : ''}><span></span></button>` : ''}
      </div>`;
    }).join('')}
  </section>`;
}

function timeline(all) {
  const rows = all ? historyRows : historyRows.slice(0, 3);
  return `<section class="card list log">
    <div class="line"><h2>${all ? t('Today', 'Vandaag') : t('Recent activity', 'Recente activiteit')}</h2>
      ${all ? `<small>${t('12 December', '12 december')}</small>` : button('activity', t('See all', 'Alles bekijken'), 'arrow-right', 'bare more')}
    </div>
    ${rows.length ? `<ol>${rows.map(r => `<li>
      ${mark(r.glyph, r.tone)}
      <div class="name"><div class="line"><b>${r.title}</b><time>${r.time}</time></div>
        <small>${r.detail}</small>
        ${r.link ? button('results', t('View results', 'Resultaten bekijken'), 'chevron-right', 'bare more') : ''}
      </div>
    </li>`).join('')}</ol>` : `<p class="quiet">${t('No activity in this room yet.', 'Er is nog geen activiteit in deze ruimte.')}</p>`}
  </section>`;
}

function stateCard() {
  const [glyph, title, detail] = {
    loading: ['refresh-cw', t('Reading the room…', 'Ruimte ophalen…'), ''],
    empty: ['armchair', t('Nothing in this room yet', 'Deze ruimte is nog leeg'),
      t('Lights appear here when they’re added.', 'Hier zie je de lampen zodra ze zijn toegevoegd.')],
    error: ['wifi-off', t('Can’t reach Home', 'Home is niet bereikbaar'),
      t('You can still use the wall switch.', 'Je kunt de wandschakelaar nog gebruiken.')],
  }[problem];
  return `<section class="card state" role="status">${mark(glyph)}<h2>${title}</h2><p>${detail}</p>
    ${problem === 'error' ? button('retry', retry, 'refresh-cw') : ''}</section>`;
}
function draw() {
  document.title = (page === 'activity' ? activity + ' · ' : '') + room + ' · Linden Lane';
  const content = problem ? stateCard() : `
    ${paused || notice ? `<p class="notice">${icon(paused ? 'circle-pause' : 'circle-alert')}${paused ? pause : notice}</p>` : ''}
    ${page === 'activity' ? `<div class="grid feed">${hero(true)}${timeline(true)}</div>`
      : hero() + `<div class="grid">${lightList()}${timeline(false)}</div>`}`;
  shell.innerHTML = sidebar() + `<main>${heading()}${content}</main>`;
}

let opener;
let selected;
let proposed;
function show(title, sub, content, footer, glyph) {
  if (!sheet.open) opener = document.activeElement;
  sheet.innerHTML = `<div class="sheet-body">
    <div class="line">${mark(glyph)}${button('close', '', 'x', 'bare close', t('Close', 'Sluiten'))}</div>
    <h2 tabindex="-1" id="sheet-title">${title}</h2><p id="sheet-sub">${sub}</p>
    ${content}<div class="actions">${footer}</div></div>`;
  if (!sheet.open) sheet.showModal();
  sheet.querySelector('h2').focus();
  sheet.scrollTop = 0;
}
function closeSheet() {
  sheet.close();
  sheet.replaceChildren();
  selected = undefined;
  proposed = undefined;
  opener?.focus();
  opener = null;
}
sheet.addEventListener('cancel', e => {
  e.preventDefault();
  closeSheet();
});
function update(message = '') {
  if (sheet.open) closeSheet();
  draw();
  document.querySelector('h1').focus();
  speak(message);
}

function preview() {
  const n = lights.filter(l => l.value).length;
  const blocked = busy() || paused;
  const message = blocked
    ? t('Check the lights in this room first. Home won’t replace a choice or repeat a request.',
        'Controleer eerst de lampen in deze ruimte. Home vervangt geen keuze en herhaalt geen verzoek.')
    : n === 2 ? t('Turn off two lights in the living room?', 'Twee lampen in de woonkamer uitzetten?')
    : n === 0 ? t('All three lights are already off.', 'Alle drie de lampen zijn al uit.')
    : t('Turn off the lights in the living room?', 'De lampen in de woonkamer uitzetten?');
  const list = lights.map(l => {
    const plan = l.pending ? waiting : problems[l.unavailable] || (l.end ? t(`Choice until ${time(l.end)}`, `Keuze tot ${time(l.end)}`) :
      !l.value ? already : blocked ? t('No change', 'Geen wijziging') : turnOff);
    return reportLine(l, label(l), plan, l.value ? 'lit' : '');
  }).join('');
  show(night, message, `<div class="report">${list}</div>
    <p class="hint">${t('Only lights in this room. Plugs and other rooms stay as they are.',
      'Alleen de lampen in deze ruimte. Stopcontacten en andere ruimtes blijven zoals ze zijn.')}</p>`,
    !blocked && n ? button('close', cancel) + button('start', t('Turn off lights', 'Lampen uitzetten'), 'moon-star', 'primary')
    : button('close', done), 'moon-star');
}
function reportLine(l, value, detail, tone) {
  return `<div class="device">${mark(l.glyph, tone)}
    <div class="name"><b>${l.name}</b><small>${detail}</small></div><strong class="${tone}">${value}</strong></div>`;
}
function results() {
  const outcomes = {
    confirmed: [t('Off', 'Uit'), confirmed, 'ok'],
    pending: [t('Pending', 'In afwachting'), waiting, 'warn'],
    already_off: [off, already, ''],
    not_confirmed: [t('Unconfirmed', 'Onbevestigd'), missing, 'warn'],
    unreachable: [offline, t('Couldn’t reach this light', 'Deze lamp was niet bereikbaar'), 'warn'],
    refused: [t('Refused', 'Geweigerd'), t('Home declined the request', 'Home weigerde het verzoek'), 'warn'],
    held: [t('Skipped', 'Overgeslagen'), t('No request sent', 'Geen verzoek gestuurd'), ''],
    unsupported: [t('Unavailable', 'Niet beschikbaar'), t('No light control', 'Geen lampbediening'), ''],
    unknown: [t('Unknown', 'Onbekend'), t('No result received', 'Geen resultaat ontvangen'), 'warn'],
  };
  const pendingResult = batch.results.some(r => r.status === 'pending');
  const complete = batch.results.length === lights.length && batch.results.every(r => ['already_off','confirmed'].includes(r.status));
  const summary = batch.immediate
    ? t('All three lights reported off.', 'Alle drie de lampen zijn uit.')
    : complete ? t('Two confirmed off. One was already off.', 'Twee lampen gingen uit. Eén was al uit.')
    : pendingResult ? t('One confirmed off. One already off. Waiting for one.', 'Eén lamp ging uit. Eén was al uit. We wachten nog op één lamp.')
    : t('Two lights reported off. One needs a look.', 'Twee lampen zijn uit. Kijk nog even naar de derde.');
  const list = lights.map(l => {
    const status = batch.results.find(r => r.value === l.id)?.status ?? 'unknown';
    const [value, detail, tone] = outcomes[status];
    const delayed = l === ceiling && status === 'confirmed' && lateReply;
    return reportLine(l, value, delayed ? late : detail, tone);
  }).join('');
  const changed = lights.filter(l => l.value && batch.results.some(r => r.value === l.id && ['confirmed','already_off'].includes(r.status)));
  show(night, summary, `<div class="eyebrow">${room} · ${batch.immediate ? '22:01' : '22:00'}</div><div class="report">${list}</div>
    ${changed.map(l => `<p class="hint">${l.name} · ${t('On now', 'Nu aan')}. ${l.reason || problems[l.unavailable] || unknown}</p>`).join('')}
    ${complete ? '' : `<p class="hint" role="status">${t('Checking again only reads the results.', 'Opnieuw kijken haalt alleen de resultaten op.')}</p>`}`,
    button('close', done, '', complete ? 'primary' : '') + (complete ? '' : button('refresh', check, 'refresh-cw', 'primary')), 'moon-star');
}
function review(action, light) {
  if (!active(light)) return;
  selected = {action, light};
  const isSet = action === 'set';
  const isResume = action === 'resume';
  proposed = isSet ? 22 * 60 + 31 : isResume ? null : light.end + 30;
  const title = isSet ? (light.value ? turnOff : turnOn) : isResume ? resume : extend;
  const explain = isResume
    ? t('Routines can run again. The light stays as it is. Home won’t repeat skipped actions.',
        'Home mag de routines voor deze lamp weer uitvoeren. De lamp blijft zoals hij is. Overgeslagen acties worden niet herhaald.')
    : isSet ? t('Your choice pauses routines for this light for 30 minutes.',
        'Je keuze pauzeert de routines voor deze lamp 30 minuten.')
    : t('Add 30 minutes to this pause. The light stays as it is.',
        'Verleng deze pauze met 30 minuten. De lamp blijft zoals hij is.');
  show(`${title} · ${light.name}`, `${now} · ${label(light)}. ${light.reason}`,
    `<dl><div><dt>${t('Routines resume', 'Routines gaan verder')}</dt>
      <dd>${light.end ? time(light.end) : t('No pause', 'Geen pauze')}</dd></div>
      <div><dt>${t('After this change', 'Na deze wijziging')}</dt><dd>${proposed ? time(proposed) : now}</dd></div></dl>
      <p class="hint">${explain}</p>`, button('close', cancel) + button('confirm', title, '', 'primary'),
      isSet ? 'power' : isResume ? 'play' : 'clock-plus');
}

let firstAttempt = true;
function apply() {
  const {action, light} = selected;
  focus = light.id;
  notice = '';
  if (firstAttempt && (story === 'conflict' || story === 'failed')) {
    firstAttempt = false;
    if (story === 'conflict') {
      light.end = 22 * 60 + 15;
      light.reason = t('Someone else changed the pause.', 'Iemand anders heeft de pauze gewijzigd.');
      notice = t('That choice changed. Check the new time before choosing again.',
        'Die keuze is gewijzigd. Controleer de nieuwe tijd voordat je opnieuw kiest.');
    } else {
      notice = t('Nothing was sent. Your previous choice still stands.', 'Er is niets verstuurd. Je eerdere keuze blijft gelden.');
    }
    update(notice);
    return;
  }
  if (action === 'set') {
    // A request alone does not move the switch. Check again advances the scripted reading.
    light.pending = {to: !light.value, end: proposed};
    event('22:01', 'clock-3', light.name, light.value ? t('Off requested', 'Uit aangevraagd') : t('On requested', 'Aan aangevraagd'), 'warn');
  } else {
    light.end = proposed;
    event('22:01', proposed ? 'clock-plus' : 'play', light.name, proposed ? until(time(proposed))
      : t('Routines resumed. The light didn’t change.', 'Routines hervat. De lamp is niet veranderd.'));
  }
  update(historyRows[0].detail + '. ' + light.name + ' · ' + label(light));
}

function checkAgain(inReport) {
  const light = current();
  if (light.pending && !inReport) {
    const {end, to} = light.pending;
    light.value = to;
    light.end = end;
    light.reason = to ? t('You chose On at 22:01. The lamp confirmed it.', 'Je koos om 22:01 voor Aan. De lamp heeft dat bevestigd.')
      : t('You chose Off at 22:01. The lamp confirmed it.', 'Je koos om 22:01 voor Uit. De lamp heeft dat bevestigd.');
    light.pending = null;
    event('22:01', 'circle-check', light.name, light.reason, 'ok');
  } else if ((inReport || current() === ceiling) && batch?.results.some(r => r.status === 'pending')) {
    batch = structuredClone(replay.late);
    ceiling.unavailable = '';
    ceiling.value = false;
    lateReply = true;
    historyRows.splice(historyRows.findIndex(r => r.time.startsWith('22:00')), 0, lateRow());
  } else if (!inReport && ['unknown','stale'].includes(lamp.unavailable)) {
    lamp.value = true;
    lamp.unavailable = '';
    if (story === 'unknown') lamp.reason = t('Origin unknown. Home has checked that the lamp is on.',
      'Oorzaak onbekend. Home heeft gecontroleerd dat de lamp aan is.');
  } else {
    const unchanged = t('No new reading yet.', 'Er is nog geen nieuwe meting.');
    if (inReport) {
      sheet.querySelector('[role="status"]').textContent = unchanged;
    } else {
      notice = unchanged;
      update(notice);
    }
    return;
  }
  const msg = current().name + ' · ' + label(current()) + '. ' + explanation(current());
  if (inReport) {
    draw();
    opener = shell.querySelector('[data-action="night"]') || shell.querySelector('h1');
    results();
  } else update(msg);
}

document.addEventListener('click', e => {
  const action = e.target.closest('button')?.dataset.action;
  if (!action) return;
  if (action.startsWith('light-')) return review('set', lights[Number(action.slice(6))]);
  if (action.startsWith('focus-')) {
    focus = lights[Number(action.slice(6))].id;
    notice = '';
    draw();
    const target = shell.querySelector('.hero h2');
    target.tabIndex = -1;
    target.focus();
    speak(explanation(current()));
    return;
  }
  switch (action) {
    case 'room': case 'activity':
      page = action;
      if (sheet.open) closeSheet();
      draw();
      shell.querySelector('[aria-current]').focus();
      break;
    case 'rooms':
      show(back, 'Linden Lane', button('room', room, 'armchair', 'pick'), button('close', cancel), 'house');
      break;
    case 'close': closeSheet(); break;
    case 'resume': case 'extend': case 'set': review(action, current()); break;
    case 'confirm': apply(); break;
    case 'night': batch ? results() : preview(); break;
    case 'results': results(); break;
    case 'start':
      if (busy() || paused || batch) break;
      if (historyRows.length || story === 'ordinary') {
        // The ordinary example gets immediate measurements for the exact lights previewed.
        batch = {immediate: true, results: lights.map(l => ({value: l.id, status: l.value ? 'confirmed' : 'already_off'}))};
        for (const l of lights) {
          l.value = false;
          l.reason = '';
        }
        event('22:01', 'moon-star', night, t('All three lights reported off.', 'Alle drie de lampen zijn uit.'), '', true);
      } else {
        batch = structuredClone(replay.pending);
        lamp.value = false;
        ceiling.unavailable = 'pending';
        focus = ceiling.id;
        historyRows = [lampRow(), batchRow()];
      }
      draw();
      opener = shell.querySelector('[data-action="night"]');
      results();
      break;
    case 'refresh': checkAgain(true); break;
    case 'check': checkAgain(false); break;
    case 'retry':
      problem = null;
      loadStory();
      update(room);
      break;
  }
});
draw();
if (!problem && !paused) {
  if (screen === 'preview') preview();
  if (screen === 'results' && batch) results();
  if (screen === 'review') review('set', lamp);
  if (screen === 'entry') shell.querySelector('[data-action="rooms"]').click();
}


// Outside the reference frame. Hide this picker for captures and the resident walk-through.
if (!params.has('shot')) {
  const links = [
    [t('Find the lamp', 'Zoek de lamp'), 'screen=entry'],
    [night, 'screen=preview'],
    [t('Pending', 'In afwachting'), 'screen=results'],
    [t('Late reply', 'Late reactie'), 'screen=results&state=late'],
    [offline, 'screen=results&state=offline'],
    [missing, 'screen=results&state=timeout'],
    [unknown, 'state=unknown'],
    [t('Another choice', 'Andere keuze'), 'state=another'],
    [t('Owner pause', 'Pauze door eigenaar'), 'state=paused'],
    [t('Old reading', 'Oude meting'), 'state=stale'],
    [t('Choice changed', 'Keuze gewijzigd'), 'state=conflict'],
    [t('Failed press', 'Mislukte poging'), 'state=failed'],
    [t('Loading', 'Laden'), 'state=loading'],
    [t('Empty', 'Leeg'), 'state=empty'],
    [retry, 'state=error'],
    [t('Long names', 'Lange namen'), 'long=1'],
  ];
  const picker = document.createElement('footer');
  const same = new URLSearchParams(params);
  const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  same.set('lang', nl ? 'en' : 'nl');
  const languageLink = '?' + same;
  same.set('lang', nl ? 'nl' : 'en');
  same.set('theme', theme);
  const fixture = query => '?' + query + '&lang=' + (nl ? 'nl' : 'en') + '&theme=' + (theme === 'dark' ? 'light' : 'dark');
  picker.innerHTML = `<b>${t('Design examples','Ontwerpvoorbeelden')}</b>
    <a href="${languageLink}">${nl ? 'English' : 'Nederlands'}</a>
    <a href="?${same}">${theme === 'dark' ? t('Dark','Donker') : t('Light','Licht')}</a>
    ${links.map(([name, query]) => `<a href="${fixture(query)}">${name}</a>`).join('')}`;
  document.body.append(picker);
}
