// A single visit. The lamp's latest reading is independent of the Good night results.
let lit = true;
let end = '22:02';
const another = state === 'another';
let origin = another ? t('Another resident chose On','Een andere bewoner koos Aan') :
  t('Switched on at the wall','Aangezet met de wandschakelaar');
let requested = null;
let blindRequest = false;
let changed = false;
let position = 60;
let late = state !== 'waiting';
const original = t('Good night','Welterusten');
const miss = t('The car missed its charging goal','De auto heeft het laaddoel niet gehaald');
const reason = t('The car was plugged in 15 minutes before the deadline. The busiest phase limited charging to 7 A.',
  'De auto werd 15 minuten voor de eindtijd aangesloten. Door de drukste fase kon de auto met maximaal 7 A laden.');
const amount = t('1.17 of 12 kWh by 21:15','1,17 van 12 kWh om 21:15');
const waiting = t('Waiting for a reading','Wachten op een meting');
function endCopy() {
  if (paused()) return t('Routines are paused','Routines zijn gepauzeerd');
  if (cached()) return t('Last known pause until 22:02','Laatst bekende pauze tot 22:02');
  return end ? t(`Routines resume at ${end}`,`Routines gaan om ${end} weer verder`) :
    t('Routines can run again','Routines kunnen weer starten');
}
const within = () => values.goal <= 21.1;
const comfort = () => within() ? t(`Within the ${goalBand()} goal`,`Binnen het doel van ${goalBand()}`) :
  t(`Below the ${goalBand()} goal`,`Onder het doel van ${goalBand()}`);
const reported = () => lit ? on : off;
const blindState = () => t(`${position}% open`,`${position}% open`);
const detail = () => requested ? waiting : endCopy();
const chargeFacts = () => `<div class="facts">${row('clock-3',t('Time connected','Aangesloten'),t('21:00 to 21:15 · 30 seconds to confirm the current','21:00 tot 21:15 · na 30 seconden was de stroomsterkte bevestigd'))}
  ${row('gauge',t('Charging limit','Laadlimiet'),t('7 A on each phase. Home kept room for heating and cooling.','7 A per fase. Home hield ruimte voor verwarming en koeling.'))}
  ${row('calendar-clock',t('Next time','Volgende keer'),t('Plug in earlier or allow more time. The deadline stays as you set it.','Sluit de auto eerder aan of geef hem meer tijd. De eindtijd blijft zoals je die hebt ingesteld.'))}</div>`;
const unknown = t('No recent reading','Geen recente meting');
const unavailable = () => state === 'limited' || state === 'stale';
function home() {
  const attention = unavailable() ? t('Check the car’s meter','Controleer de meter van de auto') : miss;
  const summary = unavailable() ? t('Home can’t tell how much the car charged.','Home weet niet hoeveel de auto heeft geladen.') :
    t(`${amount}. Plug in earlier next time or allow more time.`,`${amount}. Sluit de auto de volgende keer eerder aan of geef hem meer tijd.`);
  return `<section class="hero"><div>${kicker(t('Needs you','Actie nodig'),'circle-alert')}<h2>${attention}</h2><p>${summary}</p>
    ${actions(primary('energy',t('See energy plan','Energieplan bekijken'),'zap'))}</div>${driveway()}</section>
    <div class="columns"><div>
    ${card(t('Around the house','In huis'),
      link('rooms', living, 'armchair', `${lamp} · ${reported()} · ${requested ? waiting : origin}`,lit ? 'amber':'') +
      link('blinds',blind,'blinds', `${living} · ${blindRequest ? waiting : blindState()}`) +
      link('energy',t('Room temperature','Kamertemperatuur'),'thermometer',`${num(21.1,1)} °C · ${comfort()}`,within() ? 'sage':'amber'),
      more('rooms', names.rooms[0]))}
    </div><div>
    ${card(t('Up next','Straks'),row('clock-3',lamp,detail()) +
      (enabled && active() ? link('routines',routine,'moon-star',t('Next Saturday · 21:01','Volgende zaterdag · 21:01'),'lilac') : ''),more('routines','Routines'))}
    ${card(t('Last reply','Laatste reactie'),link('activity',ceiling,'lamp-ceiling', late ? t('Off confirmed after 25 seconds','Na 25 seconden bevestigd dat de lamp uit is') : waiting, late ? 'sage':'amber'))}
    </div></div>`;
}
function controls() {
  if (!active()) return '';
  if (requested) return actions(button('read',verify,'refresh-cw'));
  return actions(primary('switch',lit ? t('Turn off','Uitzetten') : t('Turn on','Aanzetten'),'power'),
    ...(end ? [button('resume',t('Resume','Hervatten'),'play')] : []),
    ...(end === '22:02' ? [button('extend',t('Extend','Verlengen'),'clock-plus')] : []));
}
function current() {
  return `<section class="card choice">${kicker(cached() ? asOf : t('Right now','Nu'),'lamp-floor')}
    <h2>${lamp} · ${reported()}</h2><p>${origin}.</p>
    <p class="strong">${endCopy()}.</p>${requested ? note(requested === 'lost' ?
      t('No reply. Check the reading before trying again.','Geen antwoord. Controleer de meting voordat je het opnieuw probeert.') :
      `${lit ? t('Off requested','Uit aangevraagd') : t('On requested','Aan aangevraagd')} · ${waiting}`,'clock-3') : ''}
    ${controls()}</section>`;
}
function rooms() {
  return `<div class="between sectionTitle"><h2>${living}</h2>${more('activity',names.activity[0])}</div>
    ${current()}<div class="columns">
    ${card(t('Lights and blinds','Lampen en rolgordijnen'),
      row('lamp-floor',lamp,reported(),'',lit ? 'amber':'') +
      row('lamp-ceiling',ceiling,late ? off : waiting) +
      row('blinds',blind,blindRequest ? `${blindState()} · ${state === 'lost' ? t('No reply','Geen antwoord') : waiting}` : blindState(),
        !active() ? '' : blindRequest ? button('read-blind',verify,'refresh-cw') : button('blind',t('Adjust','Aanpassen'))))}
    ${card('Comfort',row('thermometer',t('21.1 °C measured','21,1 °C gemeten'),comfort(),'',within() ? 'sage':'amber') +
      link('routines',t('Your preference','Je voorkeur'),'sliders-horizontal',t('Review without changing the heating','Bekijk je voorkeur zonder de verwarming te wijzigen')) +
      link('activity',original,'moon-star',t('View each light’s reply','Bekijk de reactie van elke lamp'),'lilac'))}</div>`;
}
function roomReview(action) {
  const switching = action === 'switch';
  const title = switching ? (lit ? t('Turn off','Uitzetten') : t('Turn on','Aanzetten')) :
    action === 'resume' ? t('Resume routines','Routines hervatten') : t('Extend by 30 minutes','Met 30 minuten verlengen');
  const next = action === 'resume' ? t('Now','Nu') : switching ? '22:31' : '22:32';
  ask(`${title} · ${lamp}`, `<p>${reported()} · ${origin}</p>${row('clock-3',t('Routines resume','Routines gaan verder'),`${end || t('Now','Nu')} → ${next}`)}
    <p>${switching ? t('This replaces the current choice. Wait for the lamp to reply.','Dit vervangt de huidige keuze. Wacht op de reactie van de lamp.') :
      t('This changes the pause only. The lamp stays as it is.','Hiermee wijzig je alleen de pauze. De lamp blijft zoals hij is.')}</p>`,
    [close(),primary('accept-'+action,title)]);
}
function energy() {
  const missing = unavailable();
  const cost = missing ? t('Unknown','Onbekend') : t('€0.36 estimated','Naar schatting €0,36');
  const costHint = missing ? t('The source or rate is missing.','De bron of het tarief ontbreekt.') :
    t('Based on €0.31 per kWh from the grid. The live price is unknown.','Op basis van €0,31 per kWh van het net. De actuele prijs is onbekend.');
  return `<section class="card energy"><div>${kicker(t('Car charging','Auto opladen'),'car')}
      <h2>${missing ? unknown : amount}</h2>
      ${missing ? `<p>${t('Progress is unknown. Check the meter before planning another charge.','De voortgang is onbekend. Controleer de meter voordat je weer gaat laden.')}</p>` :
        `<div class="meter" aria-hidden="true"><span></span></div><div class="between"><strong>${t('1.17 kWh delivered','1,17 kWh geladen')}</strong>
        <span>${t('10.83 kWh short','10,83 kWh te weinig')}</span></div>`}
    </div><div>${missing ? button('retry',verify,'refresh-cw') :
      `<h3>${t('Why 12 kWh was out of reach','Waarom 12 kWh niet haalbaar was')}</h3><p>${reason}</p>
      ${more('charge',t('How to reach the goal','Zo haal je het doel'))}`}</div></section>
    <div class="columns"><div>${card(t('Comfort at home','Comfort in huis'),
      row('thermometer',`${living} · ${num(21.1,1)} °C`,comfort(),'',within() ? 'sage':'amber')+
      row('gauge',t('Room for heating and cooling','Ruimte voor verwarming en koeling'),missing ? unknown :
        t('Home kept up to 3 A free on each phase during charging.','Tijdens het laden hield Home op elke fase tot 3 A vrij.'))+
      more('routines',t('See household goals','Doelen bekijken')))}
    ${card(t('Battery reserve','Accureserve'),row('battery-low',missing ? unknown : t('At 9% this morning','Vanochtend bij 9%'),missing ?
      t('Discharge is unknown.','Het is onbekend of de accu ontlaadt.') :
      t('Home asked the battery to stop discharging. There’s no confirmation yet.','Home vroeg de accu te stoppen met ontladen. Er is nog geen bevestiging.'),'','amber'))}</div>
    <div>${card(t('Charging cost','Laadkosten'),`<h3 class="big">${cost}</h3><p>${costHint}</p>`+
      row('clock-3',t('Live price unavailable','Actuele prijs ontbreekt'),t('Home can’t pick cheaper hours without a recent price.','Zonder een recente prijs kan Home geen goedkopere uren kiezen.')))}
    ${card(t('What happened','Wat er gebeurde'),link('activity', t('Heating and lighting','Verwarming en verlichting'),'history',t('See the original decisions and replies','Bekijk de oorspronkelijke besluiten en reacties')))}</div></div>`;
}
function event(at, glyph, title, copy, tone = '') {
  return `<li>${mark(glyph,tone)}<div class="flex"><time>${at}</time><h3>${title}</h3><p>${copy}</p></div></li>`;
}
function activity() {
  const reply = late ? t('The ceiling light confirmed Off after 25 seconds.','De plafondlamp bevestigde na 25 seconden dat hij uit was.') :
    t('The ceiling light hasn’t replied yet.','De plafondlamp heeft nog niet gereageerd.');
  const events =
    (changed ? event(time,'lamp-floor',lamp,`${reported()} · ${endCopy()}`) : '') +
    event('22:01','toggle-right',t('The reading lamp came back on','De leeslamp ging weer aan'),another ?
      t('Another resident chose On until 22:02.','Een andere bewoner koos Aan tot 22:02.') :
      t('The wall switch took priority until 22:02.','De wandschakelaar kreeg voorrang tot 22:02.'),'amber') +
    event(late ? '22:00:25':'22:00','lamp-ceiling',late ? t('Late reply','Late reactie') : waiting,
      reply + (!late && active() ? actions(button('later',verify,'refresh-cw')) : ''),late ? 'sage':'') +
    event('22:00','moon-star',original,t('You asked for the lights to go off. The reading lamp confirmed Off. The desk lamp was already off.',
      'Je vroeg om de lampen uit te zetten. De leeslamp bevestigde dat hij uit was. De bureaulamp was al uit.'),'lilac') +
    (unavailable() ? '' : event('21:15','car',amount,reason));
  const evidence = state === 'private' ? t('The reason is private.','De reden is privé.') :
    state === 'missing' ? t('No reason was recorded.','Er is geen reden vastgelegd.') :
      t('At 14:32 the room was 21.1 °C. Closing the valve needed at least 21.2 °C (21 °C + 0.2 °C) or below 18 °C. Neither was true. Home sent nothing.',
        'Om 14:32 was het 21,1 °C. De klep zou sluiten vanaf 21,2 °C (21 °C + 0,2 °C) of onder 18 °C. Geen van beide klopte. Home stuurde niets.');
  return `<div class="columns feed"><div>${card(t('Today · Living room and car','Vandaag · Woonkamer en auto'),`<ol>${events}</ol>`)}</div>
    <div>${current()}${card(t('Heating · Original reason','Verwarming · Oorspronkelijke reden'),
      `<p>${evidence}</p>${state === 'clipped' ? note(t('Only part of this decision was kept.','Dit besluit is maar deels bewaard.')):''}`)}</div></div>`;
}
function settings() {
  const privacy = row('users', t('Share whether I’m home','Delen of ik thuis ben'), sharing ?
    t('On · People in this home can see the current status you share.','Aan · Huisgenoten zien de status die je nu deelt.') :
    t('Off · Your status is hidden.','Uit · Je status is verborgen.'),sharing && active() ? button('withdraw',t('Stop sharing','Delen stoppen')):'');
  return `<div class="columns"><div>${card(t('Your privacy','Je privacy'),privacy)}
    ${owner && !cached() ? card(t('Set up this home','Dit huis inrichten'),
      link('setup',t('Devices and rooms','Apparaten en ruimtes'),'house',t('Check a device before adding it','Controleer een apparaat voordat je het toevoegt'))+
      link('impact',t('Replacement impact','Gevolgen van vervangen'),'plug',t('What depends on the living room bridge?','Wat hangt af van de bridge in de woonkamer?'))+
      link('diagnostics',t('Diagnostics','Diagnose'),'activity',t('Meters, prices and phase readings','Meters, prijzen en fasemetingen'))) : ''}
    </div><div>${card(t('On this device','Op dit apparaat'),link('theme',t('Appearance','Weergave'),'sun-moon',root.dataset.theme === 'dark' ? t('Dark','Donker'):t('Light','Licht'))+
      link('widget-info',t('Home screen widgets','Widgets op je beginscherm'),'monitor',t('Saved readings and access','Bewaarde metingen en toegang')))}</div></div>`;
}
function ownerDetails(action) {
  if (!owner || cached() || lost()) return;
  const parts = {
    setup: [t('Before adding a device','Voordat je een apparaat toevoegt'),
      row('house',living,t('Choose a room and check the physical switch.','Kies een ruimte en controleer de fysieke schakelaar.'))+
      row('shield-check', t('Check each light separately','Controleer elke lamp apart'),t('Only allow control once the right light replies. Keep the existing controls until then.','Sta bediening pas toe als de juiste lamp reageert. Behoud tot die tijd de bestaande bediening.'))],
    impact: [t('Replace the living room bridge?','De bridge in de woonkamer vervangen?'),
      row('lightbulb',t('Two light switches','Twee lichtschakelaars'),`${lamp} · ${ceiling}`)+
      row('plug',t('Shared equipment','Gedeelde apparatuur'),t('The socket shares this bridge. Leave it in place.','Het stopcontact gebruikt dezelfde bridge. Laat het aangesloten.'))+
      row('calendar-clock',t('One rule · No scenes','Eén regel · Geen scènes'),t('Check the hall rule, your reading lamp favourite and its history.','Controleer de regel voor de hal, je favoriete leeslamp en de meetgeschiedenis.'))+
      note(t('Review only. Nothing has been replaced.','Alleen ter controle. Er is niets vervangen.'))],
    diagnostics: [t('Energy diagnostics','Energiediagnose'),
      row('gauge',t('Selected meter · 1,350 W','Gekozen meter · 1.350 W'),t('Smart meter · Also used for billing. Household use is calculated.','Slimme meter · Ook voor de afrekening. Het huisverbruik is berekend.'))+
      row('activity',t('Controller · Shadow','Regeling · Schaduw'),t('Victron · Last reading 3,300 W, out of date. Home sends nothing.','Victron · Laatste meting 3.300 W, verouderd. Home stuurt niets.'))+
      row('zap',t('Phase readings','Fasemetingen'),t('L1 · 6 A. L2 · Missing. L3 · Out of date. Total unknown.','L1 · 6 A. L2 · Ontbreekt. L3 · Verouderd. Totaal onbekend.'))+
      row('clock-3',t('Fallback price','Vervangende prijs'),t('€0.23/kWh from a time slot. The external price is out of date.','€0,23/kWh uit een tijdvak. De externe prijs is verouderd.'))],
  };
  ask(...parts[action],[button('close',done)]);
}
