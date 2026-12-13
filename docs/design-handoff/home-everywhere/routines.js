// Only the explicitly capable fixture can return a review. All changes last for this visit.
const routine = t('Quiet evening','Rustige avond');
const titles = {
  preference: t('Your preference','Je voorkeur'),
  goal: t('Household goal','Gezamenlijk doel'),
  routine,
};
const unsaved = t('Preview only · Nothing saved','Alleen een voorbeeld · Niets opgeslagen');
const changedElsewhere = t('Someone changed this. Check the latest version before trying again.',
  'Iemand heeft dit gewijzigd. Bekijk de laatste versie voordat je het opnieuw probeert.');
const values = {preference: null, goal: 20, routine: false};
let undo = null;
let review = null;
let revision = 1;
let enabled = false;
let editKind = 'routine';
let draft = 22;
const canEdit = kind => active() && capable && (kind === 'preference' || owner);
const canUndo = () => undo && canEdit(undo.kind) && revision === undo.revision;
const goalBand = () => `${values.goal}–22 °C`;
function schedule() {
  return row('calendar-days',t('Saturdays · 21:01','Zaterdag · 21:01'),t('Skip when guests are staying','Overslaan als er gasten zijn'),'','lilac') +
    row('lamp-floor',t('Turn off the reading lamp','Leeslamp uitzetten'),t('Leave the ceiling light as it is.','Laat de plafondlamp zoals hij is.')) +
    row('clock-3',t('For 10 minutes','10 minuten lang'),t('Other routines for this light can resume at 21:11.','Andere routines voor deze lamp kunnen om 21:11 verder.'));
}
function routines() {
  const personal = values.preference === null ? t('No preference saved','Geen voorkeur opgeslagen') : `${values.preference} °C`;
  const advanced = `<details><summary>${icon('sliders-horizontal')}${t('Advanced rules','Geavanceerde regels')}</summary>
    ${row('thermometer',t('Floor heating','Vloerverwarming'),t('Home manages the floor valves. Safety limits still apply.','Home regelt de vloerverwarming. De veiligheidsgrenzen blijven gelden.'))}
    ${link('activity',t('Last decision','Laatste besluit'),'history',t('See the readings and checks','Bekijk de metingen en controles'))}</details>`;
  const saved = values.routine;
  const status = saved ? tag(enabled ? on : off,enabled ? 'sage':'') : tag(preview,'lilac');
  const reviewControl = saved
    ? (!enabled && canEdit('routine') ? primary('enable',t('Turn on routine','Routine aanzetten'),'play') : '')
    : more('routine', t('Review routine','Routine bekijken'));
  return `<div class="columns">
    <div>${card(t('Your preferences','Je voorkeuren'),row('thermometer',living,capable ? personal :
       t('Try a temperature in a preview.','Probeer een temperatuur in een voorbeeld.'),'','amber')+
       more('preference',t('Choose temperature','Temperatuur kiezen')),tag(t('Private','Privé'),'sage'))}
    ${card(t('Household goals','Gezamenlijke doelen'),
      row('armchair',`${living} · ${goalBand()}`,t('Keep the room comfortable.','Houd de kamer comfortabel.'),'','sage') +
      row('zap',t('Use less power at once','Gebruik minder stroom tegelijk'),t('Stay below 5 kW across the home.','Blijf in huis onder 5 kW.'))+
      more('goal',t('Review comfort goal','Comfortdoel bekijken')))}
    </div><div>
    ${card(routine,`<p>${saved ? (enabled ? t('On for the next scheduled evening.','Aan voor de volgende geplande avond.') :
      t('Saved and off. Turn it on separately.','Opgeslagen en uit. Zet de routine apart aan.')) : unsaved}</p>${schedule()}${reviewControl}`,status,'schedule')}
    </div></div>
    ${canUndo() ? note(`${t('Saved','Opgeslagen')} · ${titles[undo.kind]}`,'circle-check',button('undo',t('Undo my last edit','Mijn laatste wijziging herstellen'),'undo-2')) : ''}
    ${advanced}`;
}
function openEdit(kind) {
  editKind = kind;
  if (kind === 'routine') return showPreview();
  draft = kind === 'goal' ? Math.min(22,values.goal + 1) : values.preference ?? 22;
  const title = kind === 'goal' ? t('Minimum for the room','Minimum voor de kamer') : t('Your preferred temperature','Je gewenste temperatuur');
  const input = `<div class="picker">${button('minus','', 'minus','',t('Lower','Lager'))}<output>${draft} °C</output>${button('plus','','plus','',t('Higher','Hoger'))}</div>`;
  ask(title, `<p>${living} · ${goalBand()}</p>${input}<p>${t('This won’t change the thermostat.','Dit verandert de thermostaat niet.')}</p>`,
    [close(),primary('preview',preview)]);
}
function showPreview() {
  const kind = editKind;
  const permitted = canEdit(kind);
  const blocked = state === 'unverified' && kind === 'routine';
  review = permitted && !blocked ? {kind, draft, revision} : null;
  let body = `<p class="strong">${unsaved}</p>`;
  if (kind === 'routine') {
    body += schedule() + note(blocked ?
      t('Home couldn’t verify the lamp. Check it in Setup.','Home kon de lamp niet controleren. Kijk bij de instellingen.') :
      t('Another rule also uses this lamp. A new routine starts off.','Een andere regel gebruikt deze lamp ook. Een nieuwe routine staat eerst uit.'));
  } else if (kind === 'preference') {
    body += row('thermometer',`${living} · ${draft} °C`,t('Only you can see this preference. The household goal stays the same.','Alleen jij ziet deze voorkeur. Het gezamenlijke doel blijft gelijk.'));
    if (draft < values.goal || draft > 22) body += note(t(`Outside the household goal of ${goalBand()}.`,`Buiten het gezamenlijke doel van ${goalBand()}.`));
  } else {
    body += row('armchair',`${goalBand()} → ${draft}–22 °C`,
      t('A shared goal guides the plan. It won’t change the thermostat.','Dit gezamenlijke doel helpt bij de planning. De thermostaat verandert niet.'));
  }
  if (!permitted) body += `<p>${!capable ? t('This Home can’t save changes from this app.','Dit huis kan wijzigingen uit deze app niet opslaan.') :
    t('You can only preview this choice here.','Je kunt hier alleen een voorbeeld van deze keuze bekijken.')}</p>`;
  ask(`${preview} · ${titles[kind]}`,body,review ? [close(),primary('save',kind === 'routine' ?
    t('Save turned off','Uitgeschakeld opslaan') : t('Save','Opslaan'))] : [button('close',done)]);
}
function editStep(action) {
  if (Object.hasOwn(titles,action)) return openEdit(action);
  if (action === 'plus' || action === 'minus') {
    draft = Math.max(7,Math.min(editKind === 'goal' ? 22 : 28,draft + (action === 'plus' ? 1 : -1)));
    dialog.querySelector('output').value = `${draft} °C`;
    return;
  }
  if (action === 'preview') return showPreview();
  if (action === 'undo' && canUndo()) {
    return ask(t('Undo your last edit?','Je laatste wijziging herstellen?'),`<p>${titles[undo.kind]} · ${t('Devices stay as they are.','De apparaten blijven zoals ze zijn.')}</p>`,
      [close(), primary('restore-edit',t('Undo','Herstellen'))]);
  }
  if (action === 'enable' && canEdit('routine') && values.routine && !enabled) {
    return ask(t('Turn on Quiet evening?','Rustige avond aanzetten?'),schedule(),[close(),primary('activate',t('Turn on','Aanzetten'))]);
  }
  if (action === 'save' && review && canEdit(review.kind)) {
    const {kind,draft: next,revision: expected} = review;
    review = null;
    if (state === 'changed') revision++;
    if (state === 'timeout') return draw(t('The review expired. Preview the change again.','Het voorbeeld is verlopen. Bekijk de wijziging opnieuw.'));
    if (expected !== revision) return draw(changedElsewhere);
    undo = {kind,previous:values[kind],revision:++revision};
    values[kind] = kind === 'routine' ? true : next;
    return draw();
  }
  if (action === 'restore-edit' && undo) {
    if (state === 'superseded') revision++;
    if (!canUndo()) return draw(changedElsewhere);
    values[undo.kind] = undo.previous;
    undo = null;
    revision++;
    return draw(t('Your last edit was undone.','Je laatste wijziging is hersteld.'));
  }
  if (action === 'activate' && canEdit('routine') && values.routine) {
    enabled = true;
    revision++;
    draw(t('Quiet evening is on.','Rustige avond staat aan.'));
  }
}
