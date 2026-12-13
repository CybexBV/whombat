// These views have their own small fixture. Never reuse a private room, log or member name.
const light1 = t('Light 1','Lamp 1');
const light2 = t('Light 2','Lamp 2');
const blind1 = t('Blind 1','Rolgordijn 1');
const openApp = t('Open Home','Home openen');
const lastRead = t('As of 12 Dec, 22:01','Stand van 12 dec, 22:01');
const expiredCopy = t('Open Home to refresh.','Open Home om te vernieuwen.');
const shared = [
  {name:light1, glyph:'lamp-floor', value:on, held:true},
  {name:light2, glyph:'lamp-ceiling', value:off},
  {name:blind1, glyph:'blinds', value:t('60% open','60% open')},
];
const guest = surface === 'guest';
const visit = guest || surface === 'installer';
const expired = () => lost() || state === 'withdrawn';
const limitedView = () => expired() || state === 'unsupported' || !modern;
let pendingTile = null;
function wall() {
  const title = guest ? t('Guest access','Gasttoegang') : surface === 'installer' ?
    t('Equipment check','Apparaatcontrole') : t('Home','Thuis');
  const header = `<header><h1 tabindex="-1">${title}</h1>${!limitedView() ? `<time>${time}</time>`:''}</header>`;
  const shell = body => `<main class="wall">${header}${body}</main>`;
  if (limitedView() || (visit && cached())) return shell(note(t('This view is unavailable.','Deze weergave is niet beschikbaar.'),'lock-keyhole'));
  if (problem()) return shell(problem());
  if (surface === 'installer') return shell(`<div class="card">${row('lightbulb',t('Light','Lamp'),state === 'stale' ?
    unknown : t('Recent reading','Recente meting'))}${row('shield-check',t('Control','Bediening'),paused() ?
      t('Paused','Gepauzeerd'):t('Not paused','Niet gepauzeerd'))}</div>`);
  const tiles = (guest ? [shared[0]] : shared).map((item, index) => {
    const held = item.held && state !== 'free';
    const current = state === 'stale' ? unknown : item.value;
    const hint = held ? (guest ? t('A choice is in effect','Er geldt een keuze') :
      t('Held until 22:02','Vast tot 22:02')) : t('Measured','Gemeten');
    const canPress = !held && active() && state !== 'stale' && pendingTile === null;
    const label = index === 2 ? (item.closed ? t('Review opening','Openen bekijken') : t('Review closing','Sluiten bekijken')) :
      current === on ? t('Turn off','Uitzetten') : t('Turn on','Aanzetten');
    return `<section class="card tile ${current === on ? 'glow':''}">${mark(item.glyph,current === on ? 'amber':'')}
      <h2>${item.name}</h2><strong>${current}</strong>
      <p>${pendingTile === index ? waiting : state === 'stale' ? t('Unavailable','Niet beschikbaar') : hint}</p>
      ${canPress ? button('tile-'+index,label,'','',`${label} · ${item.name}`) : pendingTile === index && active() ? button('check-tile',verify) : ''}</section>`;
  }).join('');
  return shell(`${banner()}${message ? note(message,'circle-check'):''}
    <div class="between">${kicker(guest ? t('Until 22:15','Tot 22:15') : t('Lights and blinds','Lampen en rolgordijnen'))}
    <span class="stamp">${lastRead}</span></div><div class="tiles">${tiles}</div>
    ${actions(button('leave',visit ? t('End visit','Bezoek beëindigen') : t('Leave wall display','Wandscherm verlaten'),'lock-keyhole'))}`);
}
function wallStep(action) {
  if (action === 'leave') {
    state = 'closed';
    pendingTile = null;
    return draw();
  }
  if (!active() || limitedView() || state === 'stale' || surface === 'installer') return;
  if (action === 'check-tile' && pendingTile !== null) {
    const item = shared[pendingTile];
    if (pendingTile === 2) {
      item.closed = !item.closed;
      item.value = item.closed ? t('Closed','Dicht') : t('Open','Open');
    } else item.value = item.value === on ? off : on;
    pendingTile = null;
    return draw(t('Reading updated.','Meting bijgewerkt.'));
  }
  const i = Number(action.split('-').at(-1));
  if (!shared[i] || (guest && i !== 0) || (shared[i].held && state !== 'free') || pendingTile !== null) return;
  if (action === `tile-${i}`) {
    const next = i === 2 ? (shared[i].closed ? t('Open','Openen') : t('Close','Sluiten')) :
      shared[i].value === on ? t('Turn off','Uitzetten') : t('Turn on','Aanzetten');
    ask(shared[i].name,`<p>${shared[i].value} · ${next}?</p>`,[close(),primary('confirm-'+i,next)]);
  } else if (action === `confirm-${i}`) {
    pendingTile = i;
    draw();
  }
}
// Simulated signing states only. The disabled case is guidance inside the app.
const signedExample = {enabled:true, appGroup:'example', extensionGroup:'example', signedDeviceChecked:true};
function hasWidget(access) {
  return access?.enabled === true && access.signedDeviceChecked === true &&
    Boolean(access.appGroup) && access.appGroup === access.extensionGroup;
}
function snapshot(platform, mode) {
  const ios = platform === 'iphone';
  const fallback = ios && !hasWidget(mode === 'verified' ? signedExample : {enabled:false});
  const noData = fallback || limitedView() || mode === 'empty' || ['loading','error','empty','stale'].includes(state);
  const title = fallback ? t('Use the iPhone app','Gebruik de iPhone-app') : 'Whombat Home';
  const explanation = fallback ? t('The widget is unavailable on this iPhone. Home works in the app.',
    'De widget is niet beschikbaar op deze iPhone. Home werkt in de app.') : expiredCopy;
  return `<section class="card widget" data-widget="${platform}-${mode}"><h3>${icon('house')}${title}</h3>
    ${noData ? `<p>${explanation}</p>` :
      `<time>${lastRead}</time><div class="snapshot">${shared.slice(0,2).map(item =>
        `<div>${icon(item.glyph)}${item.name}<strong>${item.value}</strong></div>`).join('')}</div>`}
    ${button('launch',openApp,'arrow-right','bare more')}</section>`;
}
function widgets() {
  const example = t('iPhone · After verification','iPhone · Na verificatie');
  return `<main class="widgets"><h1 tabindex="-1">${t('Home screen widgets','Widgets op je beginscherm')}</h1>
    <p>${t('Taps open Home. Check the latest reading there before changing anything.',
      'Tik om Home te openen. Controleer daar de laatste meting voordat je iets wijzigt.')}</p>
    <div class="boards">${['light','dark'].map(mode =>
      `<div class="board" data-theme="${mode}"><div>${kicker('Android')}${snapshot('android','recent')}</div>
      <div>${kicker(t('Android · Expired','Android · Verlopen'))}${snapshot('android','empty')}</div>
      <div>${kicker(t('iPhone · Widget off','iPhone · Widget uit'))}${snapshot('iphone','disabled')}</div>
      <div>${kicker(example)}${snapshot('iphone','verified')}</div></div>`).join('')}</div></main>`;
}
