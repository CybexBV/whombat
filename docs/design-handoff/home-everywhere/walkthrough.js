// One event per step lets reviewers inspect intermediate replies without timers or a service.
const views = {home, rooms, routines, energy, activity, settings};
function draw(text = '') {
  dialog.close();
  dialog.replaceChildren();
  review = null;
  message = text;
  root.dataset.theme = surface && surface !== 'widgets' ? 'dark' : theme;
  if (surface) {
    app.innerHTML = surface === 'widgets' ? widgets() : wall();
  } else if (lost()) {
    app.innerHTML = `<main><h1 tabindex="-1">Whombat Home</h1>${problem()}</main>`;
  } else {
    if (!modern) {
      const size = innerWidth < 760 ? 'native' : 'desktop';
      app.innerHTML = `<main><h1 tabindex="-1">${names.rooms[0]}</h1>
        <a href="../home-controls/index.html?shot=1&screen=room&theme=${theme}&width=${size}&who=member">${t('Open original room controls','Oorspronkelijke kamerbediening openen')}</a></main>`;
    } else app.innerHTML = frame(problem() || views[page]());
  }
  document.querySelector('.sr').textContent = text;
  const heading = document.querySelector('h1');
  document.title = `${heading.textContent} · Whombat Home`;
  heading.focus({preventScroll:true});
  window.scrollTo(0,0);
}
function transition(next) {
  state = next;
  if (expired()) {
    pendingTile = null;
    requested = null;
    blindRequest = false;
    sharing = false;
    undo = null;
    values.preference = null;
    draft = 22;
  }
  draw();
}
function roomStep(action) {
  if (!active()) return;
  if (action === 'later') {
    late = true;
    return draw(t('Off confirmed after 25 seconds','Na 25 seconden bevestigd dat de lamp uit is'));
  }
  if (action === 'read' && requested) {
    const uncertain = requested === 'lost';
    if (!uncertain) {
      lit = !lit;
      changed = true;
      origin = t('You changed this at 22:01','Je hebt dit om 22:01 gewijzigd');
      end = '22:31';
    }
    requested = null;
    return draw(uncertain ? t('No new reading. Home didn’t repeat your request.','Geen nieuwe meting. Home heeft je verzoek niet herhaald.') :
      t('Confirmed by the device.','Bevestigd door het apparaat.'));
  }
  if (action === 'read-blind' && blindRequest) {
    blindRequest = false;
    if (state !== 'lost') position = position ? 0 : 100;
    return draw(state === 'lost' ? t('No reply','Geen antwoord') : blindState());
  }
  if (action === 'blind' && !blindRequest) {
    const next = position ? t('Close blind','Rolgordijn sluiten') : t('Open blind','Rolgordijn openen');
    return ask(next,`<p>${blindState()} → ${position ? '0':'100'}% ${t('open','open')}</p>`,[close(),primary('accept-blind',next)]);
  }
  if (action === 'accept-blind') {
    blindRequest = true;
    return draw(waiting);
  }
  if (requested) return;
  if (['switch','resume','extend'].includes(action)) return roomReview(action);
  if (!action.startsWith('accept-')) return;
  if (state === 'changed') return draw(changedElsewhere);
  if (action === 'accept-resume' || action === 'accept-extend') {
    end = action === 'accept-resume' ? null : '22:32';
    return draw(endCopy());
  }
  requested = state === 'lost' ? 'lost' : 'lamp';
  draw(waiting);
}
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    review = null;
    dialog.replaceChildren();
  }
});
document.addEventListener('click', event => {
  const action = event.target.closest('button')?.dataset.do;
  if (!action) return;
  if (action === 'close') return dialog.close();
  if (action === 'retry' && !lost()) {
    state = 'ready';
    return draw(t('Home sent a fresh reading.','Home heeft een nieuwe meting gestuurd.'));
  }
  if (surface === 'widgets') {
    if (action === 'launch') ask(openApp,`<p>${t('Unlock the app to check your access and refresh. No command was sent.',
      'Ontgrendel de app om je toegang te controleren en de metingen te vernieuwen. Er is niets verstuurd.')}</p>`,[button('close',done)]);
    return;
  }
  if (surface) return wallStep(action);
  if (lost()) return;
  if (pages.includes(action) || action === 'blinds') {
    page = action === 'blinds' ? 'rooms' : action;
    return draw();
  }
  if (!modern) return;
  if (action === 'charge') return ask(t('Plan the next charge','Volgende laadbeurt plannen'),chargeFacts(),[button('close',done)]);
  if (action === 'theme') {
    theme = root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    app.innerHTML = frame(settings());
    app.querySelector('[data-do="theme"]').focus();
    return;
  }
  if (action === 'widget-info') return ask(t('Home screen widgets','Widgets op je beginscherm'),
    `<p>${t('Android shows saved readings with a time. Open the app to check them. On iPhone, use the app while widgets are unavailable.',
    'Android toont bewaarde metingen met een tijdstip. Open de app om ze te controleren. Gebruik op je iPhone de app zolang widgets niet beschikbaar zijn.')}</p>`,[button('close',done)]);
  if (action === 'withdraw' && active()) {
    sharing = false;
    return draw(t('Sharing stopped. Your status is hidden.','Delen gestopt. Je status is verborgen.'));
  }
  if (['impact','setup','diagnostics'].includes(action)) return ownerDetails(action);
  if (page === 'routines') return editStep(action);
  roomStep(action);
});
function examples() {
  const footer = document.querySelector('#examples');
  if (query.has('shot') || surface) return footer.remove();
  const base = `lang=${nl ? 'nl':'en'}&theme=${theme}`;
  const choices = [
    ['',t('Member','Lid')],['view=routines&as=owner&editing',t('Owner with editing','Eigenaar met bewerkrechten')],
    ['view=routines&editing',t('Personal edit','Eigen voorkeur wijzigen')],
    ['view=routines&as=owner&editing&state=superseded',t('Change during undo','Wijziging tijdens herstel')],
    ['view=settings&as=owner',t('Setup','Inrichten')],['view=activity&state=waiting',t('Late reply','Late reactie')],
    ['view=rooms&state=lost',t('Lost reply','Gemiste reactie')],['view=energy&state=stale',t('Old reading','Oude meting')],
    ['view=rooms&state=another',t('Two residents','Twee bewoners')],['older',t('Older Home','Oudere Home')],
    ['state=offline','Offline'],['state=restore',t('Paused restore','Gepauzeerd na herstel')],
    ['view=wall',t('Wall','Wand')],['view=guest',t('Guest','Gast')],['view=installer',t('Installer','Installateur')],['view=widgets','Widgets'],
  ];
  footer.innerHTML = `<h2>${t('Design examples','Ontwerpvoorbeelden')}</h2><p>${t('Simulated only. Reload to reset.','Alleen een simulatie. Laad opnieuw om te beginnen.')}</p>
    ${choices.map(([q,word])=>`<a href="?${base}&${q}">${word}</a>`).join('')}
    <a href="?lang=${nl ? 'en':'nl'}&theme=${theme}">${nl ? 'English':'Nederlands'}</a>
    <a href="?theme=${theme === 'dark' ? 'light':'dark'}&lang=${nl ? 'nl':'en'}">${theme === 'dark' ? t('Light','Licht'):t('Dark','Donker')}</a>`;
}
examples();
draw();
if (query.get('panel') && !surface && !problem()) {
  const opener = app.querySelector(`[data-do="${CSS.escape(query.get('panel'))}"]`);
  opener?.focus();
  opener?.click();
}
