// Every link starts a new rehearsal. A fresh grant starts empty, even after withdrawal.
const reports = ['empty','conflict','waiting','confirmed','private','held','inconsistent'];
const proposals = ['proposal','changed','refused','lost','late','timeout','expiredGrant'];
const routines = ['saved','paused','restore','competing','revoking','unknown'];
let grant = proposals.includes(state) || reports.includes(state);
let saved = manager && routines.includes(state) ? {...original} : null;
let enabled = false;
let draft = null;
let screen = '';
let outdated = false;
let pending = '';
let waitingFor = '';
// The owner’s pause and other writers are independent of this person's permission.
const ownerPause = ['paused','restore'].includes(scenario);
let otherWriter = ['competing','conflict','waiting','confirmed'].includes(scenario);
const blocked = () => ownerPause || otherWriter;
let reviewTimer;
const ended = t('Help is off','Hulp staat uit');
const cleared = t('The report and suggestion are gone. Your routines and activity log stay.',
  'Het overzicht en het voorstel zijn weg. Je routines en activiteit blijven staan.');
function clearReview() {
  clearTimeout(reviewTimer);
  outdated = false;
  pending = '';
}
function endAccess() {
  clearReview();
  draft = saved = null;
  grant = enabled = false;
  screen = 'locked';
  lockOut();
}
function expireReview(words) {
  clearTimeout(reviewTimer);
  outdated = true;
  const panel = app.querySelector('.decision-actions');
  const focused = panel.contains(document.activeElement);
  const leave = screen === 'permission' ? button('no',t('No thanks','Nee, bedankt')) :
    button('decline',screen === 'manualReview' ? cancel:decline);
  panel.innerHTML = note(words,'clock-3') + actions(leave,checkAgain());
  if (focused) panel.querySelector('[data-do="check"]').focus();
  document.querySelector('[role=status]').textContent = words;
}
function showReview(kind) {
  clearReview();
  screen = kind;
  if (kind === 'permission') permission();
  else review(kind === 'manualReview');
  reviewTimer = setTimeout(() => expireReview(expiredCopy),30000);
}
function openHelp() {
  clearReview();
  if (!grant) return showReview('permission');
  if (manager && proposals.includes(state)) return showReview('proposal');
  screen = 'report';
  report();
}
function notice(title,body,extra='',ordinary=true) {
  clearReview();
  screen = 'notice';
  outcome(title,body,extra,ordinary);
}
function errorPage() {
  screen = 'error';
  const checking = state === 'loading';
  const words = checking ? t('Checking with Home…','Home haalt de gegevens op…') :
    cached() ? t('Can’t reach Home. Reconnect on your home network. The wall switch still works.',
      'Home is niet bereikbaar. Verbind opnieuw via je thuisnetwerk. De wandschakelaar werkt nog.') :
    t('Home didn’t reply. Try reading it again.','Home gaf geen antwoord. Probeer het opnieuw op te halen.');
  show(helpTitle,note(words,checking ? 'refresh-cw':'wifi-off',checking ? '':button('retry',retry)),true,words);
}
function start() {
  if (scenario === 'restore' && !saved) return list();
  if (['error','loading','offline'].includes(state)) return errorPage();
  if (state === 'unverified') return show(helpTitle,note(t('No suitable light. Home needs a recent reading and permission to control the switch.',
    'Geen geschikte lamp. Home heeft een recente meting en toestemming voor de schakelaar nodig.')) + alternatives(false));
  if (query.get('view') === 'routines') return list();
  if (saved) return current();
  openHelp();
}
function list() {
  clearReview();
  draft = null;
  screen = 'list';
  landing();
}
function current() {
  clearReview();
  screen = 'saved';
  savedRoutine();
}
function stopHelp() {
  grant = false;
  draft = null;
  const timeout = state === 'late';
  state = 'ready';
  if (timeout) {
    waitingFor = 'status';
    // Drop the report as soon as the person withdraws. A missing reply proves nothing.
    notice(t('Waiting for Home','Wacht op Home'),
      t('Your report is hidden. Check whether Home stopped using your choices.','Je overzicht is verborgen. Kijk of Home je keuzes nog gebruikt.'),
      actions(button('readStatus',verify)),false);
    return;
  }
  notice(ended,cleared,saved ? actions(button('detail',t('View routine','Routine bekijken'))):'');
}
function beginEdit(plan) {
  clearReview();
  if (screen === 'proposal') state = 'empty'; // Cancel that review. The grant remains.
  draft = {...plan};
  screen = 'form';
  editor();
}
function save() {
  const suggested = screen === 'proposal';
  if (scenario === 'refused') return endAccess();
  if (state === 'expiredGrant') return stopHelp();
  if (['changed','timeout'].includes(state)) {
    return expireReview(state === 'changed' ? modified:expiredCopy);
  }
  if (state === 'lost') {
    grant = false;
    waitingFor = 'rules';
    return notice(t('Save not confirmed','Opslaan niet bevestigd'),
      t('Check the routine list before doing anything else. Home may have saved it.',
        'Kijk eerst in de lijst met routines. Home heeft de routine misschien opgeslagen.'),
      actions(button('readRules',t('Check routines','Routines controleren'))),false);
  }
  saved = suggested ? {...original}:draft;
  draft = null;
  if (suggested) grant = false;
  state = 'ready';
  enabled = false;
  current();
}
function handleRule(action) {
  if (action === 'check') return current();
  if ((action === 'remove' && !enabled) || (action === 'disable' && enabled) ||
      (action === 'enable' && !enabled && !blocked())) {
    pending = action;
    return confirmRoutine(action);
  }
  if (action !== 'confirm' || !dialog.open || !pending) return;
  if (scenario === 'revoking') return endAccess();
  if (pending === 'remove') {
    saved = null;
    return notice(t('Routine removed','Routine verwijderd'),
      t('The lamp stays as it is.','De lamp blijft zoals hij is.'));
  }
  if (state === 'unknown') {
    saved = null;
    waitingFor = 'rules';
    return notice(t('Routine status unknown','Status van routine onbekend'),
      t('Home didn’t confirm the change. Read the routine list again.',
        'Home heeft de wijziging niet bevestigd. Lees de lijst met routines opnieuw.'),
      actions(button('readRules',t('Check routines','Routines controleren'))),false);
  }
  enabled = pending === 'enable';
  current();
}
document.addEventListener('submit', event => {
  event.preventDefault();
  if (screen !== 'form' || !manager || !draft) return;
  const data = new FormData(event.target);
  const at = data.get('at');
  const index = Number(data.get('days'));
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at) || !days[index] || !['0','1'].includes(data.get('power'))) return;
  draft = {at,days:index,on:data.get('power') === '1'};
  showReview('manualReview');
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  pending = '';
  dialog.replaceChildren();
});
document.addEventListener('click', event => {
  const control = event.target.closest('button');
  const action = control?.dataset.do;
  if (!action || screen === 'locked' || !control.isConnected) return;
  if (waitingFor) {
    if (action === 'routines') {
      const read = waitingFor === 'rules' ? 'readRules':'readStatus';
      return show('Routines',note(t('Check the last request with Home first.',
        'Controleer eerst het laatste verzoek bij Home.'),'refresh-cw',button(read,verify)) + alternatives(false),false);
    }
    if (pages.includes(action)) return household(action);
    if (action !== (waitingFor === 'rules' ? 'readRules':'readStatus')) return;
    waitingFor = '';
  }
  if (action === 'close') return dialog.close();
  if (pages.includes(action)) {
    if (action === 'routines' && screen !== 'error' && state !== 'unverified') return list();
    return household(action);
  }
  if (screen === 'error' && action === 'retry') {
    state = 'ready';
    return openHelp();
  }
  if (action === 'withdraw' && grant) return stopHelp();
  if (action === 'detail' && saved) return current();
  if (action === 'manual' && manager && !saved && !blocked()) return beginEdit(fresh());
  if (screen === 'list' && action === 'open') return openHelp();
  if (action === 'readStatus' && screen === 'notice') return notice(ended,cleared);
  if (action === 'readRules' && screen === 'notice' && manager) {
    // The ordinary list in this example has exactly one matching, disabled rule.
    saved = {...original};
    enabled = false;
    state = 'ready';
    return current();
  }
  if (action === 'check' && screen !== 'saved') {
    if (screen === 'manualReview') return showReview(screen);
    if (state === 'waiting') state = 'confirmed';
    if (state === 'changed') {
      otherWriter = true;
      state = 'conflict';
    }
    if (state === 'timeout') state = 'proposal';
    return openHelp();
  }
  if (screen === 'permission') {
    if (action === 'no') return notice(ended,t('No permission given. You can still use the room as usual.',
      'Je hebt geen toestemming gegeven. Je kunt de ruimte gewoon blijven bedienen.'));
    if (action !== 'allow' || outdated) return;
    grant = true;
    state = enabled || otherWriter ? 'freshConflict' : 'empty';
    return openHelp();
  }
  if (!manager) return;
  if (screen === 'form' && action === 'abandon') return list();
  if (screen === 'saved' && saved) return handleRule(action);
  if (!['manualReview','proposal'].includes(screen) || (outdated && action !== 'decline')) return;
  if (action === 'edit') return beginEdit(draft ?? original);
  if (action === 'decline') {
    if (screen === 'manualReview') return list();
    state = 'empty';
    return notice(t('Suggestion declined','Voorstel afgewezen'),
      t('Nothing was saved. Permission stays on until you stop it or it expires.',
        'Er is niets opgeslagen. Je toestemming blijft gelden tot je stopt of de tijd om is.'));
  }
  if (action === 'save') return save();
});
function gallery() {
  if (query.has('shot')) return;
  const sample = (title,params) => {
    const url = new URLSearchParams({theme,lang:nl ? 'nl':'en',as:role,...params});
    return `<a href="?${url}">${title}</a>`;
  };
  examples.innerHTML = `<h2>${t('Design examples','Ontwerpvoorbeelden')}</h2>
    <p>${t('Each example starts a separate simulation.','Elk voorbeeld start een aparte oefening.')}</p>
    ${sample('Routines',{view:'routines'})}${sample(t('Owner','Eigenaar'),{as:'owner'})}
    ${sample(t('Two evenings later','Twee avonden later'),{state:'proposal',as:'owner'})}
    ${sample(t('Member','Lid'),{state:'waiting',as:'member'})}
    ${sample(t('Private reason','Privéreden'),{state:'private'})}
    ${sample(t('Paused','Gepauzeerd'),{state:'paused',as:'owner'})}
    ${sample(t('Wall','Wand'),{view:'wall'})}${sample('Widgets',{view:'widgets'})}
    ${sample(nl ? 'English':'Nederlands',{lang:nl ? 'en':'nl',state:scenario || 'ready'})}
    ${sample(theme === 'light' ? t('Dark','Donker'):t('Light','Licht'),{theme:theme === 'light' ? 'dark':'light',state:scenario || 'ready'})}`;
}
gallery();
start();
