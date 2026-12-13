// These links pick offline examples. A real screen needs a fresh grant from Home.
root.dataset.theme = theme;
page = 'routines';
const role = query.get('as') ?? 'member';
const examples = document.querySelector('#examples');
const helpTitle = t('Optional help', 'Hulp naar keuze');
const simulation = t('Simulation · No devices connected', 'Oefening · Geen apparaten verbonden');
function household(view) {
  const params = new URLSearchParams({theme, view, lang:nl ? 'nl':'en', shot:''});
  if (!surface && owner) params.set('as','owner');
  if (lost() || cached()) params.set('state',state);
  if (['paused','restore'].includes(scenario)) params.set('state',scenario);
  if (!modern) params.set('older','');
  location.replace('../home-everywhere/index.html?' + params);
}
function lockOut() {
  dialog.close();
  dialog.replaceChildren();
  examples.replaceChildren();
  document.title = 'Whombat Home';
  const words = t('This view is unavailable. Open Home to check your access.',
    'Dit scherm is niet beschikbaar. Open Home om je toegang te controleren.');
  app.innerHTML = `<main><h1 tabindex="-1">Whombat Home</h1>${note(words,'lock-keyhole')}</main>`;
  document.querySelector('[role=status]').textContent = words;
  app.querySelector('h1').focus();
}
function show(title,body,back=true,announcement='') {
  dialog.close();
  dialog.replaceChildren();
  const previous = back ? button('routines','Routines','chevron-left','bare') : '';
  app.innerHTML = `${navigation()}<main>
    <div class="between crumb">${previous}<span class="stamp">${icon('shield-check')}${simulation}</span></div>
    <header><h1 tabindex="-1">${title}</h1></header>${body}</main>`;
  if (role === 'admin') app.querySelector('.person small').textContent = t('Admin','Beheerder');
  document.title = title + ' · Whombat Home';
  document.querySelector('[role=status]').textContent = announcement;
  app.querySelector('h1').focus({preventScroll:true});
  window.scrollTo(0,0);
}
function loadExample(file,ready) {
  const script = document.createElement('script');
  script.src = file;
  script.onload = ready;
  document.body.append(script);
}
if (surface) {
  // The existing shared examples have their own neutral data and no personal navigation.
  household(surface);
} else if (lost() || !['owner','member','admin'].includes(role) ||
    ![null,'routines','help'].includes(query.get('view'))) {
  lockOut();
} else if (!modern || ['unsupported','remote','invalid'].includes(state)) {
  show(helpTitle,note(t('Help isn’t available here. Use your usual Home controls.',
    'Hulp is hier niet beschikbaar. Gebruik de gewone bediening van Home.'),'lock-keyhole') +
    actions(button('rooms',names.rooms[0],'armchair')),false);
  app.onclick = e => {
    const target = e.target.closest('button')?.dataset.do;
    if (pages.includes(target)) household(target);
  };
} else {
  loadExample('help.js',()=>loadExample('walkthrough.js'));
}
