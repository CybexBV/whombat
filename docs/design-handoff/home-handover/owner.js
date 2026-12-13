// Display examples from the Home rehearsal. The clock below is UTC, like its report.
// Repeat occurrences share a row only when the old, simulated and expected results agree.
const motion = t('Home Assistant · Motion','Home Assistant · Beweging');
const sun = t('Sun controller','Zonregeling');
const garage = t('Garage timer','Timer in de garage');
const comfort = t('Home Assistant · Comfort','Home Assistant · Comfort');
const charger = t('Car charger','Laadpaal');
const air = t('Ventilation','Ventilatie');
const valve = t('Floor valve','Vloerverwarmingsventiel');
const oldTimer = t('The disabled timer stays off.', 'De uitgeschakelde timer blijft uit.');
const groups = [
  {
    key:'lights', name:t('Lights','Lampen'), icon:'lamp-floor', prior:'Home Assistant',
    devices:[[lamp, motion, t('Home · Lights','Home · Lampen')]],
    path:t('Motion runs the Evening script, which starts the Reading scene.','Beweging voert het script Avond uit. Dat start de scène Lezen.') + ' ' + oldTimer,
    changes:[{name:lamp, hours:[27,142], before:on, home:off, expected:off,
      why:t('After each restart the previous routine would switch the lamp on. Home left it off for the full minute someone chose.',
        'Na elke herstart zou de vorige routine de lamp weer aanzetten. Home liet hem de hele minuut uit, zoals gekozen.')}],
  },
  {
    key:'blinds', name:t('Blinds','Rolgordijnen'), icon:'blinds', prior:sun,
    devices:[[blind, sun, t('Home · Shade','Home · Zonwering')]],
    path:t('The sun controller runs its own schedule. The wall button and Stop stay available.',
      'De zonregeling heeft een eigen schema. De wandknop en Stop blijven werken.'),
    changes:[{name:blind, hours:[27,142], before:'0%', home:'80%', expected:'80%',
      why:t('The sun controller closed the blind after each restart. Home kept the position someone chose.',
        'Na elke herstart sloot de zonregeling het rolgordijn. Home behield de gekozen stand.')}],
  },
  {
    key:'energy', name:t('Energy and climate','Energie en klimaat'), icon:'zap',
    prior:t('Garage timer and Comfort','Garagetimer en Comfort'),
    devices:[
      [charger,garage,t('Home · Energy','Home · Energie')],
      [air,comfort,t('Home · Energy','Home · Energie')],
      [valve,comfort,t('Home · Floor heating','Home · Vloerverwarming')],
    ],
    path:t('Charging and current share one charger. Energy also sets ventilation. Comfort controls both ventilation and the valve. Keep all three devices together.',
      'Laden en stroomsterkte horen bij één laadpaal. Energie regelt ook de ventilatie. Comfort stuurt de ventilatie en het ventiel aan. Houd de drie apparaten bij elkaar.'),
    changes:[
      {name:charger, hours:[1], before:on, home:off, expected:off,
        why:t('Home stopped charging when the phase two reading got too old.','De meting van fase twee was te oud. Home stopte met laden.')},
      {name:air, hours:[62,110], before:'20 °C', home:'23 °C', expected:'23 °C',
        why:t('The humidity reading was too old to keep cooling.','De vochtmeting was te oud. Home herstelde de ingestelde temperatuur.')},
      {name:valve, hours:[62,110], before:'100%', home:'0%', expected:'0%',
        why:t('Home closed the valve for the same reason.','Door dezelfde verouderde vochtmeting sloot Home het ventiel.')},
    ],
  },
];
const problems = {
  interrupted:t('Home restarted before the switch was confirmed.', 'Home startte opnieuw op voordat de overdracht was bevestigd.'),
  returning:t('Home restarted during handback. The previous controller hasn’t been confirmed.', 'Home startte opnieuw op tijdens het teruggeven. De vorige regeling is niet bevestigd.'),
  outside:t('Another timer may still be running. Check which routines can switch the lamp.', 'Mogelijk is er nog een timer actief. Controleer welke routines de lamp kunnen schakelen.'),
  changed:t('The equipment changed. Check the connections and compare the new setup first.', 'De apparaten zijn gewijzigd. Controleer de aansluitingen en vergelijk de nieuwe situatie eerst.'),
  uncertain:t('An earlier request has no confirmed result. Check the device before doing anything else.', 'Het resultaat van een eerder verzoek is onbekend. Controleer eerst het apparaat.'),
  hold:t('The previous controller can’t keep a manual choice. Wait for that choice to end.', 'De vorige regeling kan een handmatige keuze niet behouden. Wacht tot die afloopt.'),
  restore:t('Home was restored from a backup. Control stays paused until the owner checks the restore.', 'Home is uit een back-up hersteld. De bediening blijft gepauzeerd tot de eigenaar het herstel heeft gecontroleerd.'),
  protection:t('Check the wall switches and safety protections before continuing.', 'Controleer eerst de wandschakelaars en beveiligingen.'),
  permission:t('Permission or the time could not be verified. Ask for a new check.', 'De toestemming of de tijd kon niet worden gecontroleerd. Vraag om een nieuwe controle.'),
  paused:t('You paused this rehearsal.', 'Je hebt deze oefening gepauzeerd.'),
};
const obstacles = {
  gap:t('Part of the week is missing. Compare seven complete days first.', 'Een deel van de week ontbreekt. Vergelijk eerst zeven volledige dagen.'),
  proof:t('The return to the previous controller wasn’t verified. Repeat the return check first.', 'De terugkeer naar de vorige regeling is niet bevestigd. Controleer eerst of teruggeven lukt.'),
  unsafe:t('A difference has no safety check. Resolve it and compare again.', 'De veiligheid van een verschil is niet gecontroleerd. Los dit op en vergelijk opnieuw.'),
};
const problemFor = key => Object.hasOwn(problems,key) ? problems[key] : '';
const obstacleFor = key => Object.hasOwn(obstacles,key) ? obstacles[key] : '';
const atHome = 'Whombat Home';
const pausedLabel = t('Both automations paused','Beide automatiseringen gepauzeerd');
const handback = t('Review handback','Teruggave bekijken');
const pauseLabel = t('Pause rehearsal','Oefening pauzeren');
const checkResult = t('Check result','Resultaat controleren');
const allowedStates = ['ready','active','returned','recorded','stale','revoking','lost',...Object.keys(problems),...Object.keys(obstacles)];
const phase = state === 'ready' ? 'rehearsed' : state === 'active' ? 'active' :
  state === 'returned' || obstacleFor(state) ? 'original' : state === 'recorded' ? 'recorded' : 'interrupted';
const allActive = state === 'active';
const report = groups.map((group,i) => {
  const stage = allActive || !i ? phase : 'original';
  return {
    stage,
    recorded:stage === 'active' || stage === 'recorded' ||
      (stage === 'interrupted' && !['returning','paused'].includes(state)) ? atHome : group.prior,
    reason:stage === 'interrupted' ? problemFor(state) || problems.interrupted : '',
    checked:false,
    returned:!i && state === 'returned',
  };
});
let selected = groups.findIndex(g => g.key === query.get('group'));
if (selected < 0) selected = allActive ? 2 : 0;
let revision = 1;
let review;
let ownerView = query.get('view') === 'settings' ? 'entry' : 'report';
const last = () => report.findLastIndex(r => r.stage !== 'original');
function current(i) {
  switch (report[i].stage) {
    case 'original':
    case 'rehearsed': return groups[i].prior;
    case 'active': return atHome;
    case 'interrupted': return t('Paused','Gepauzeerd');
    default: return t('Unconfirmed','Onbevestigd');
  }
}
function groupPicker() {
  const items = groups.map((g,i) => `<button data-do="group-${g.key}" aria-pressed="${i===selected}">
    ${icon(g.icon)}<span>${g.name}<small>${current(i)}</small></span></button>`);
  return `<div class="groups" role="group" aria-label="${t('Equipment groups','Apparaatgroepen')}">${items.join('')}</div>`;
}
function equipment(g) {
  const r = report[selected];
  const reverse = ['active','verifying'].includes(r.stage) || r.returned || r.checked || state === 'returning' && selected === 0;
  const heading = r.returned ? t('Restored routines','Herstelde routines') : reverse ? t('What would go back','Wat er teruggaat') : t('Original and proposed routines','Oorspronkelijke en voorgestelde routines');
  const arrow = `${icon('arrow-right')}<span class="sr">${t('to','naar')}</span>`;
  const devices = g.devices.map(([name,from,to],i) =>
    row(g.key === 'energy' ? ['car','thermometer','settings'][i] : g.icon, name,
      `<span class="route"><span>${reverse ? to : from}</span>${arrow}<span>${reverse ? from : to}</span></span>`)).join('');
  return card(heading,`
    ${devices}<p class="path">${g.path}</p>
    <div class="quiet">${icon('circle-help')}${t('The dashboard only shows status.','Het dashboard toont alleen de status.')}</div>`);
}
function comparison(g) {
  if (!selected && state === 'changed') return card(t('New comparison needed','Nieuwe vergelijking nodig'), `<p>${problems.changed}</p>`);
  if (!selected && state === 'gap') return card(t('Incomplete week','Onvolledige week'),`<p>${obstacles.gap}</p>`);
  const count = g.changes.flatMap(c => c.hours).length;
  const utc = hour => new Date(Date.UTC(2026,6,6,10+hour)).toLocaleString(root.lang,
    {timeZone:'UTC',day:'numeric', month:'short',hour:'2-digit',minute:'2-digit'});
  const showTimes = change => change.hours.map(h => `<time>${utc(h)}</time>`).join(' · ');
  const metric = (name,value) => `<div><small>${name}</small><strong>${value}</strong></div>`;
  const differences = g.changes.map(c => `<div class="difference">
    <div class="when"><strong>${c.name}</strong><div class="dates">${showTimes(c)} UTC</div></div>
    <div class="results">${metric(t('Previous','Vorige'),c.before)}${metric('Home',c.home)}${metric(t('Expected','Verwacht'),c.expected)}</div>
    <p>${c.why}</p></div>`).join('');
  const unknown = !selected && state === 'unsafe';
  return card(t(`${count} differences in 7 days`,`${count} verschillen in 7 dagen`),`
    <p>${t('6–13 July · 168 hourly checks per control','6–13 juli · 168 controles per onderdeel, elk uur')}</p>
    ${differences}
    <div class="verdict ${unknown ? 'amber':'sage'}">${icon(unknown ? 'circle-alert':'circle-check')}
      ${unknown ? obstacles.unsafe : t('Home matched the expected result in every check.','Home gaf bij elke controle het verwachte resultaat.')}</div>`,
    '', g.changes.length > 1 ? 'comparison several' : 'comparison');
}
const verified = t('Handback confirmed','Teruggave bevestigd');
const safe = t('Neither routine will restart on its own.', 'Geen van beide routines start vanzelf weer.');
const kept = t('Manual choices keep their original end times.', 'Handmatige keuzes behouden hun oorspronkelijke eindtijd.');
const locked = t('Real transfer unavailable','Echte overdracht niet beschikbaar');
const noTransfer = t('A simulation can’t prove a real controller stopped or give permission to switch.',
  'Een oefening bewijst niet dat een echte regeling is gestopt en geeft geen toestemming om over te stappen.');
const readyToReview = t('Both routines are off. Earlier requests are settled. Your choices can stay in place if you hand back.',
  'Beide routines staan uit. Eerdere verzoeken zijn afgehandeld. Je keuzes kunnen bij teruggave behouden blijven.');
function recoveryChecksPass() {
  return ['interrupted','returning','paused','stale','revoking','lost','active'].includes(state);
}
function offered(action) {
  if (ownerView !== 'report' || !allowedStates.includes(state)) return false;
  const r = report[selected];
  if (action === 'pause') return ['rehearsed','active','recorded'].includes(r.stage);
  if (action === 'check') return r.stage === 'interrupted' && !r.checked && selected === last();
  if (action === 'result') return r.stage === 'verifying';
  return action === 'review' && selected === last() &&
    (r.stage === 'active' || (r.stage === 'interrupted' && r.checked && recoveryChecksPass()));
}
function status(r) {
  const interrupted = r.stage === 'interrupted';
  const pending = ['recorded','verifying'].includes(r.stage);
  const titleNow = interrupted ? pausedLabel : pending ? t('Control unconfirmed','Bediening onbevestigd') : current(selected);
  const heading = interrupted ? t('Handover on hold','Overdracht gepauzeerd') :
    r.returned ? verified : pending ? t('Waiting for confirmation','Wachten op bevestiging') : t('In control now','Bedient nu');
  const description = interrupted ? (r.checked ? readyToReview : r.reason + ' ' + safe) :
    pending ? t('The name on record is not proof of control. Neither routine may run yet.',
      'De naam in het overzicht bewijst niet wie de bediening heeft. Beide routines moeten uit blijven.') :
    r.returned ? t('Only the original routines are back on.','Alleen de oorspronkelijke routines zijn weer actief.') + ' ' + kept :
    r.stage === 'active' ? t('Home runs this group in the simulation. Hand groups back in reverse order.',
      'Home regelt deze groep in de oefening. Geef groepen in omgekeerde volgorde terug.') :
    r.stage === 'rehearsed' ? t('Home compared the routines and practised handing back control. No commands went to your devices.',
      'Home vergelijkt alleen. Teruggeven lukte in de oefening. Geen enkel apparaat kreeg een opdracht.') :
    obstacleFor(state) && !selected ? obstacleFor(state) : t('This group keeps its original routines.','Deze groep behoudt de oorspronkelijke routines.');
  const buttons = [];
  if (offered('check')) buttons.push(primary('check',verify,'refresh-cw'));
  if (offered('review')) buttons.push(primary('review',handback,'undo-2'));
  if (offered('result')) buttons.push(primary('result',checkResult,'refresh-cw'));
  if (offered('pause')) buttons.push(button('pause',pauseLabel,'circle-pause'));
  const other = last() > selected && r.stage !== 'original';
  const orderNote = other ? t(`Hand back ${groups[last()].name} first.`,`Geef eerst ${groups[last()].name} terug.`) : '';
  return `<section class="choice card ${interrupted || pending ? 'waiting':''}">
    ${kicker(heading,interrupted ? 'circle-pause' : pending ? 'clock-3':'circle-check')}
    <h2>${titleNow}</h2><p>${description}</p>
    ${interrupted || pending ? `<small>${t('On record','Vastgelegd')} · ${r.recorded}</small>` : ''}
    ${orderNote ? `<p class="strong">${orderNote}</p>` : ''}
    ${buttons.length ? actions(...buttons) : ''}
    ${interrupted || pending ? `<div class="quiet">${icon('shield-check')}${state === 'protection' ? t('Nothing will run until those checks pass.', 'Er start niets totdat die controles slagen.') : physical}</div>` : ''}
    </section>`;
}
function draw(announcement = '', keepFocus = false) {
  review = null;
  if (lost()) return unavailable(t('Access ended. Open Home to sign in again.', 'Je toegang is verlopen. Open Home om opnieuw in te loggen.'));
  if (ownerView === 'entry') {
    show(names.settings[0],card(t('Owner tools','Voor de eigenaar'),
      link('open', title, 'list-checks',t('Compare routines and practise handing control back.','Vergelijk routines en oefen met het teruggeven van de bediening.'))),
      back('home',names.home[0]));
    return;
  }
  const previous = back('settings',names.settings[0]);
  if (!allowedStates.includes(state)) {
    const loading = state === 'loading';
    const empty = state === 'empty';
    const retryable = ['error','offline','empty'].includes(state);
    const words = loading ? t('Checking the rehearsal…','Oefening ophalen…') :
      empty ? t('No handover proposed. Your routines are unchanged.','Geen overdracht voorgesteld. Je routines zijn ongewijzigd.') :
        t('The review is unavailable. No action was sent.', 'Het overzicht is niet beschikbaar. Er is niets verstuurd.');
    show(title,note(words, loading ? 'refresh-cw' : empty ? 'circle-help' : 'wifi-off',
      retryable ? button('retry',empty ? verify : retry) : ''),previous);
    return;
  }
  const g = groups[selected];
  const r = report[selected];
  const summary = r.returned ? verified : r.checked && r.stage === 'interrupted' ? readyToReview : current(selected);
  show(title,`${groupPicker()}
    ${announcement ? note(announcement,'circle-alert') : ''}
    <div class="columns"><div>${status(r)}${equipment(g)}</div>
    <div>${comparison(g)}<div class="card lock">${row('lock-keyhole',locked,noTransfer)}</div></div></div>`,
    previous, announcement || g.name + ' · ' + summary, keepFocus ? 'group-' + g.key : '');
}
function askForReturn() {
  const g = groups[selected];
  review = {revision, selected};
  ask(t(`Hand back ${g.name}?`,`${g.name} teruggeven?`),
    `<p>${practice}</p>
    ${g.devices.map(([name,from]) => row(g.icon,name,from)).join('')}
    <p>${t('Only the routines shown here can restart, once the check confirms Home has stopped.',
      'Alleen deze routines mogen weer starten, zodra is bevestigd dat Home is gestopt.')}</p>
    <p>${kept} ${selected === 0 ? oldTimer : ''}</p>`,
    [close(),primary('confirm',t('Simulate handback','Teruggave oefenen'))]);
}
function confirmReturn() {
  if (!review || !dialog.open || review.selected !== selected || !offered('review')) return;
  // Simulate a change between opening and accepting the single-use review.
  if (state === 'revoking') {
    report.length = 0;
    state = 'denied';
    return draw();
  }
  const r = report[selected];
  if (state === 'stale') {
    revision++;
    state = 'changed';
  }
  if (review.revision !== revision) {
    r.checked = false;
    r.reason = problems.changed;
    return draw(t('This review is out of date. Nothing was sent.', 'Dit overzicht is verouderd. Er is niets verstuurd.'));
  }
  revision++;
  r.stage = 'verifying';
  r.recorded = groups[selected].prior;
  draw();
}
function act(action) {
  if (lost()) return;
  if (dialog.open) {
    if (action === 'close') dialog.close();
    if (action === 'confirm') confirmReturn();
    return;
  }
  if (action === 'settings' || action === 'open') {
    ownerView = action === 'settings' ? 'entry' : 'report';
    return draw();
  }
  if (action === 'retry' && ['empty','error','offline'].includes(state)) {
    state = 'ready';
    report[0] = {stage:'rehearsed',recorded:groups[0].prior};
    return draw();
  }
  if (!allowedStates.includes(state) || ownerView !== 'report') return;
  const index = groups.findIndex(g => 'group-' + g.key === action);
  if (index >= 0) {
    selected = index;
    return draw('',true);
  }
  if (!offered(action)) return;
  const r = report[selected];
  if (action === 'review') return askForReturn();
  // Any new report revision invalidates earlier recovery checks.
  for (const other of report) if (other !== r) other.checked = false;
  if (action === 'pause') {
    r.stage = 'interrupted';
    r.reason = problems.paused;
    r.checked = false;
    if (state === 'recorded' || state === 'ready') state = 'paused';
  } else if (action === 'check') {
    if (!recoveryChecksPass()) return draw(t('Still paused. The check found the same problem.', 'Nog gepauzeerd. Hetzelfde probleem is er nog.'));
    r.checked = true;
  } else if (action === 'result') {
    if (state === 'lost') {
      r.stage = 'interrupted';
      r.reason = problems.uncertain;
      r.checked = false;
      state = 'uncertain';
    } else {
      r.stage = 'original';
      r.returned = true;
    }
  }
  revision++;
  draw();
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  review = null;
  dialog.replaceChildren();
});
document.addEventListener('click', event => {
  const control = event.target.closest('button');
  if (!control) return;
  const action = control.dataset.do;
  if (action === 'settings') event.preventDefault();
  act(action);
},true);
draw();
exampleLinks([
  ['ready',t('Proposal','Voorstel')],['active',t('Home in control','Home bedient')],
  ['interrupted',t('Restart','Herstart')],['returning',t('Interrupted handback','Teruggave onderbroken')],
  ['outside',t('Outside change','Externe wijziging')],['stale',t('Old review','Verouderd overzicht')],
  ['lost',t('Missing reply','Geen antwoord')],['hold',t('Manual choice','Handmatige keuze')],
  ['proof',t('Missing proof','Bewijs ontbreekt')],['permission',t('Permission','Toestemming')],
  ['restore',t('Restore','Herstel')],['unsupported',t('Older box','Oudere box')],
]);
