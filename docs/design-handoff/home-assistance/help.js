// Private examples only. The times and replies are made up, in Home’s local time.
const manager = owner || role === 'admin';
const controls = t('Room controls','Ruimte bedienen');
const manualTitle = t('Make a routine','Routine maken');
const decline = t('Decline','Afwijzen');
const withdraw = t('Stop using my choices','Mijn keuzes niet meer gebruiken');
const reviewTitle = t('Review suggestion','Voorstel bekijken');
const saveTitle = t('Save turned off','Uitgeschakeld opslaan');
const end = t('Until 19 Dec, 20:45','Tot 19 dec, 20:45');
const goal = t('Turn off','Uitzetten');
const startLight = t('Turn on','Aanzetten');
const days = [t('Every day','Elke dag'),t('Weekdays','Op werkdagen'),t('Weekends','In het weekend')];
const original = {at:'21:00',days:0,on:false};
const fresh = () => ({at:'20:00',days:0,on:false});
const scope = `${living} · ${lamp}`;
const walkAway = t('You can always use the wall switch.','Je kunt altijd de wandschakelaar gebruiken.');
const manualHeading = t('Do it yourself','Zelf doen');
const draftOnly = t('Nothing will run until you turn the routine on separately.',
  'Er gebeurt pas iets als je de routine apart aanzet.');
const hold = t('After a manual change, this routine waits 10 minutes.',
  'Na een handmatige wijziging wacht deze routine 10 minuten.');
const skips = t('Skip when guests are staying','Overslaan als er gasten zijn');
const modified = t('Something changed. Review it again before saving.',
  'Er is iets veranderd. Bekijk het opnieuw voordat je opslaat.');
const expiredCopy = t('This review expired. Check again when you’re ready.',
  'Dit overzicht is verlopen. Kijk opnieuw als je zover bent.');
const checkAgain = () => button('check',verify,'refresh-cw');
const surfaceArt = '<svg class="evening" viewBox="0 0 360 200" aria-hidden="true"><use href="#evening"/></svg>';
const hero = (label,title,detail,extra='') => `<section class="hero"><div>${kicker(label,'lamp-floor')}
  <h2>${title}</h2><p>${detail}</p>${extra}</div>${surfaceArt}</section>`;
const pair = (first,second) => `<div class="columns"><div>${first}</div><div>${second}</div></div>`;
const access = () => card(t('Your permission','Je toestemming'),
  `<p class="scope">${icon('lamp-floor')}${scope} · ${end}</p>` +
  `<p>${t('Stopping clears this report and any suggestion. Saved routines and the usual activity log stay.',
    'Als je stopt, verdwijnen dit overzicht en het voorstel. Opgeslagen routines en de gewone activiteit blijven staan.')}</p>` +
  actions(button('withdraw',withdraw,'lock-keyhole')),tag(on,'sage'),'permission bottom');
function alternatives(canCreate = true) {
  const ordinary = link('rooms',controls,'armchair',walkAway);
  const make = manager && canCreate && !blocked() ? link('manual',manualTitle,'calendar-clock',
    t('Choose a time yourself. No activity needed.','Kies zelf een tijd. Daar is geen activiteit voor nodig.')) : '';
  return card(manualHeading,ordinary + make);
}
function landing() {
  const entry = scenario === 'restore' ? note(pauseText,'circle-pause') : link('open',helpTitle,'lamp-floor',grant ? `${scope} · ${end}` :
    t('Off · See what Home would use for one light.','Uit · Kijk wat Home voor één lamp zou gebruiken.'),'lilac');
  const current = saved ? link('detail',scope,'calendar-clock',`${summary(saved)} · ${enabled ? on:off}`) : '';
  show('Routines',pair(card(t('Your choices','Jouw keuzes'),entry + current),alternatives(!saved)),false);
}
function permission() {
  const about = manager ?
    t('Home can explain a decision and suggest a time for this switch. You decide what to save.',
      'Home kan een besluit uitleggen en een tijd voor deze schakelaar voorstellen. Jij beslist of er iets verandert.') :
    t('Home can explain a decision for this switch. Only owners and admins can review new routines.',
      'Home kan een besluit voor deze schakelaar uitleggen. Alleen eigenaren en beheerders kunnen nieuwe routines bekijken.');
  const use = row('power',t('Your confirmed choices','Je bevestigde keuzes'),
    t('Up to 128 of your latest on or off choices after you agree. Other people’s taps don’t count.',
      'De laatste 128 keer dat je de lamp na je toestemming aan- of uitzette. Keuzes van anderen tellen niet mee.'),'','lilac') +
    row('history',t('The last decision for this light','Het laatste besluit voor deze lamp'),
      t('What started it, what held it back and what the lamp reported. Private reasons stay hidden.',
        'Wat de aanleiding was, wat het tegenhield en wat de lamp meldde. Privéredenen blijven verborgen.')) +
    row('clock-3',t('Up to 7 days','Maximaal 7 dagen'),
      t('Stop any time in Routines. A restart also ends permission. The usual activity log stays.',
        'Stop wanneer je wilt bij Routines. Opnieuw opstarten beëindigt ook je toestemming. De gewone activiteit blijft staan.'));
  const privacy = card(t('Only on this Home','Alleen op deze Home'),
    row('lock-keyhole',t('Just for you','Alleen voor jou'),
      t('Your choices stay on this Home. Shared screens can’t see them. No internet or AI needed.',
        'Geen internet of AI nodig. Er gaat niets naar buiten en er verschijnt niets op gedeelde schermen.'),'','sage'));
  const consent = `<div class="decision-actions">${actions(button('no',t('No thanks','Nee, bedankt')),
    primary('allow',t('Allow for 7 days','7 dagen toestaan')))}</div>`;
  show(helpTitle,hero(`${living} · ${t('Help off','Hulp uit')}`,lamp,about) +
    `<div class="columns explain"><div>${privacy}${alternatives(!saved)}</div>
      ${card(t('What Home would use','Wat Home zou gebruiken'),use + consent,'','bottom')}</div>`);
}
function decision() {
  const title = t('Last decision for this light','Laatste besluit voor deze lamp');
  if (['private','empty','inconsistent','freshConflict'].includes(state))
    return card(title,row('circle-help',t('Unknown','Onbekend'),
      t('There’s no explanation to show.','Er is geen uitleg beschikbaar.')));
  const waiting = state === 'waiting';
  const held = state === 'held';
  const why = held ? t('Manual choice in effect','Handmatige keuze geldt') : t('No hold recorded','Geen pauze vastgelegd');
  const reply = held ? t('Skipped','Overgeslagen') : waiting ? t('Waiting for reply','Wacht op antwoord') : t('Confirmed on','Aan bevestigd');
  const result = (label,value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  return card(title,`<dl class="facts">${result(t('Trigger','Aanleiding'),t('Schedule','Tijdschema'))}
    ${result(t('Hold','Pauze'),why)}${result(t('Requested','Gevraagd'),on)}
    ${result(t('Result then','Resultaat toen'),reply)}</dl>
    <p>${t('This is the original decision. Check the room for the light’s state now.',
      'Dit is het oorspronkelijke besluit. Kijk in de ruimte voor de huidige stand van de lamp.')}</p>`);
}
function report() {
  const conflict = ['conflict','waiting','confirmed','freshConflict'].includes(state);
  const reason = conflict ? t('Another routine controls this light. Home won’t add a second one.',
      'Een andere routine bedient deze lamp. Home voegt geen tweede toe.') :
    state === 'inconsistent' ? t('You chose both on and off around the same time.',
      'Je koos rond dezelfde tijd voor aan én uit.') :
    manager ? t('No suggestion yet. Home looks for the same confirmed choice in the same 15 minutes on two different days.',
      'Nog geen voorstel. Home zoekt op twee verschillende dagen naar dezelfde bevestigde keuze in hetzelfde kwartier.') :
    t('You can check the explanation here. Only owners and admins get suggestions.',
      'Je kunt hier de uitleg bekijken. Alleen eigenaren en beheerders krijgen voorstellen.');
  show(helpTitle,hero(living,lamp,reason,actions(checkAgain())) +
    pair(decision() + alternatives(!conflict && !saved),access()));
}
function summary(plan) {
  return `${days[plan.days]} · ${plan.at} · ${plan.on ? startLight:goal}`;
}
function schedule(plan) {
  return `<div class="schedule-head">${mark('lamp-floor','amber')}<div>${kicker(living)}
    <h2>${lamp}</h2></div></div>
    <div class="timing">${icon('clock-3')}<strong>${plan.at}</strong><span>${days[plan.days]} · ${plan.on ? startLight:goal}</span></div>` +
    row('users',skips,t('Only this light changes.','Alleen deze lamp verandert.')) +
    row('shield-check',t('Manual control comes first','Handmatig bedienen gaat voor'),hold);
}
function review(manual) {
  const plan = manual ? draft:original;
  const why = card(t('Why 21:00?','Waarom 21:00?'),
    row('calendar-days',t('2 different days','2 verschillende dagen'),
      t('You turned this lamp off between 21:00 and 21:15. The lamp confirmed both choices.',
        'Je zette deze lamp tussen 21:00 en 21:15 uit. De lamp bevestigde beide keuzes.'),'','lilac') +
    `<p>${t('Home suggests the start of that quarter hour. It only counts your confirmed choices since you agreed.',
      'Home stelt het begin van dat kwartier voor. Alleen je bevestigde keuzes sinds je toestemming tellen mee.')}</p>`);
  const effect = manual ? draftOnly : t('Saving ends this permission. The routine stays off until you turn it on separately.',
    'Opslaan beëindigt deze toestemming. De routine blijft uit totdat je die apart aanzet.');
  const choices = `<div class="decision-actions"><p class="limit">${icon('clock-3')}${t('Valid for 30 seconds. You can always review again.',
      '30 seconden geldig. Je kunt het opnieuw bekijken.')}</p>${actions(
      button('decline',manual ? cancel:decline),button('edit',t('Edit','Wijzigen'),'sliders-horizontal'),primary('save',saveTitle))}</div>`;
  const left = `<section class="card plan">${schedule(plan)}<p class="effect">${effect}</p>${choices}</section>`;
  const right = (grant ? access():'') + alternatives(false);
  show(manual ? t('Review your routine','Je routine bekijken'):reviewTitle,
    manual ? pair(left,right) :
      `<div class="columns explain"><div>${why}${decision()}</div><div>${left}${access()}</div></div>`);
}
function editor() {
  const select = (name,title,options,index) => `<label>${title}<select name="${name}">${options.map((item,i) =>
    `<option value="${i}"${i === index ? ' selected':''}>${item}</option>`).join('')}</select></label>`;
  const form = `<form class="card plan" id="manual">
    ${kicker(living,'armchair')}<h2>${lamp}</h2>
    <label>${t('Time at home','Tijd thuis')}<input type="time" required name="at" value="${draft.at}"></label>
    ${select('days',t('Repeat','Herhalen'),days,draft.days)}
    ${select('power',t('Action','Actie'),[goal,startLight],Number(draft.on))}
    ${row('users',skips,hold)}
    <p class="effect">${t('Home checks this as a new routine. Saving leaves it off.',
      'Home controleert dit als een nieuwe routine. Na het opslaan blijft de routine uit.')}</p>
    ${actions(button('abandon',cancel),`<button type="submit" class="primary" data-do="preview">${t('Review routine','Routine bekijken')}</button>`)}
  </form>`;
  const from = grant ? card(t('Your own version','Je eigen versie'),
    `<p>${t('This draft is separate from any suggestion. Editing doesn’t end your permission.',
      'Dit ontwerp staat los van een voorstel. Je toestemming blijft gelden als je iets wijzigt.')}</p>`) : '';
  show(manualTitle,pair(form,from + (grant ? access():'') + alternatives(false)));
}
function savedRoutine() {
  const title = enabled ? t('Routine is on','Routine staat aan'):t('Saved and off','Opgeslagen en uit');
  const status = scenario === 'restore' ? t('This routine is off.','Deze routine staat uit.') : enabled ? t('It can run at the next scheduled time. The lamp hasn’t been switched now.',
    'De routine kan op het volgende geplande tijdstip starten. De lamp is nu niet geschakeld.') :
    t('The lamp hasn’t changed. You can leave this routine off or remove it.',
    'De lamp is niet veranderd. Je kunt deze routine uit laten of verwijderen.');
  const issue = ownerPause ? pauseText:t('Another routine controls this light. Leave this one off.',
    'Een andere routine bedient deze lamp. Laat deze routine uit.');
  const switchAction = enabled ? button('disable',t('Turn off routine','Routine uitzetten'),'power') :
    primary('enable',t('Turn on routine','Routine aanzetten'),'play');
  const body = `<section class="card plan">${schedule(saved)}<p class="effect">${status}</p>
    ${blocked() ? note(issue,'circle-pause',checkAgain()):''}${actions(
      !enabled && scenario !== 'restore' ? button('remove',t('Remove routine','Routine verwijderen')):'',
      blocked() ? '':switchAction)}</section>`;
  const help = grant ? access() : card(helpTitle,row('lock-keyhole',t('Help is off','Hulp staat uit'),
    t('The routine works without help, internet or AI.','Deze routine werkt zonder hulp, internet of AI.'),'','sage'));
  show(title,pair(body,help + alternatives(false)),true,title);
}
function confirmRoutine(action) {
  const remove = action === 'remove';
  const start = action === 'enable';
  const title = remove ? t('Remove this routine?','Deze routine verwijderen?') :
    start ? t('Turn on this routine?','Deze routine aanzetten?') : t('Turn off this routine?','Deze routine uitzetten?');
  const effect = remove ? t('This removes the saved schedule.','Dit verwijdert het opgeslagen schema.') :
    start ? t('Home checks your access, the light, pauses and other routines first.',
      'Home controleert eerst je toegang, de lamp, pauzes en andere routines.') :
    t('The schedule will stop. You can turn it back on later.',
      'Het schema stopt. Je kunt het later weer aanzetten.');
  ask(title,`<p>${simulation}</p>${schedule(saved)}<p>${effect} ${t('The light stays as it is.','De lamp blijft zoals hij is.')}</p>`,
    [close(),primary('confirm',remove ? t('Remove','Verwijderen'):start ? startLight:goal)]);
}
function outcome(title,words,extra='',ordinary=true) {
  const body = hero(living,title,words,extra);
  show(helpTitle,body + (grant ? pair(access(),alternatives(!saved)):ordinary ? pair(alternatives(!saved),''):''),true,title);
}
