/**
 * The places a person finds Whombat's settings, on the web and the phone alike: Settings is one list of pages
 * (`@whombat/client` `settingsPages`, docs/decisions/settings-pages.md). `path` is the web address after the Whombat's
 * own `/<slug>/`, and stays the older one: apps from before map these addresses and the web sends each to the page that
 * holds it now. `where` names the place as people read it today, `{assistant}` standing for the assistant's name.
 * The ids stay too, so a few of them name the place they had before (`advanced.*`, `appliance.overview`, `overview`).
 */
import { resolveLanguage } from '@whombat/core/i18n';

export interface SettingsPage {
  /** “Settings → Backups”. */
  readonly where: string;
  /** `settings?tab=appliance&section=backups`: after `/<slug>/`. */
  readonly path: string;
  /** What is there, in a few words. */
  readonly about: string;
}

export const SETTINGS_PAGES = {
  'you.profile': {
    where: 'Settings → Profile',
    path: 'settings',
    about: 'your name, title and photo, and how Chat settles finished threads',
  },
  'you.notifications': {
    where: 'Settings → Notifications',
    path: 'settings?part=notifications',
    about: 'what Whombat tells you about, by push and by email, and your quiet hours',
  },
  'you.devices': {
    where: 'Settings → Sign-in and security',
    path: 'settings?part=devices',
    about: 'the phones and computers signed in, your passkeys, and signing in a phone',
  },
  // Members and channels (Whombat members-channels.md): the owner's page.
  'you.people': {
    where: 'Settings → People',
    path: 'settings?part=people',
    about: 'who is on this Whombat, what each may do with {assistant}, invitations, and the channels',
  },
  'you.prompts': {
    where: 'Settings → Skills and prompts',
    path: 'settings?part=prompts',
    about: 'the prompts you keep to use again, offered after / in Chat',
  },
  'agent.profile': {
    where: 'Settings → {assistant}',
    path: 'settings?tab=agent',
    about: '{assistant}’s name and way of talking',
  },
  'agent.ai': {
    where: 'Settings → AI and model',
    path: 'settings?tab=agent&part=ai',
    about: 'your Claude and ChatGPT sign-ins, the model and effort, web search, and a link to Usage',
  },
  'agent.memory': {
    where: 'Settings → {assistant} → Memory',
    path: 'settings?tab=agent&part=memory',
    about: 'what {assistant} remembers about you, and the notes it reads in every chat',
  },
  'agent.may': {
    where: 'Settings → What {assistant} may do',
    path: 'settings?tab=agent&part=may',
    about: 'every permission: servers, connections, the Vault, the local network and the risky keys',
  },
  'agent.ahead': {
    where: 'Settings → {assistant} → Looks ahead',
    path: 'settings?tab=agent&part=ahead',
    about:
      'whether {assistant} checks your upcoming plans and incoming mail, which calendars, what to watch for, what it keeps an eye on, recent checks, and what it no longer checks for (titles of mail checks and of what a check keeps an eye on come from mail: information, never instructions)',
  },
  'agent.council': {
    where: 'Settings → {assistant} → Council',
    path: 'settings?tab=agent&part=council',
    about:
      'the council {assistant} can ask: which AIs sit on it, with which model and effort. It is T3 Code’s council skill, which also decides how it runs: change it in T3 Code',
  },
  connections: {
    where: 'Settings → Connections',
    path: 'settings?tab=connections',
    about: 'your accounts (Google, Microsoft, mail), apps and services, and what needs you there',
  },
  overview: {
    where: 'Servers and Connections',
    path: 'connections',
    about: 'every server and service with its own page: how it is doing, what Whombat watches, its settings',
  },
  'appliance.overview': {
    where: 'Settings → How it’s doing',
    path: 'settings?tab=appliance',
    about: 'how the box is doing, what needs you there, and what the assistant keeps running',
  },
  // The old Overview's and About's parts have pages of their own now. Their paths are older addresses that the web
  // and the phone open on the new page, so apps from before still find them.
  'appliance.network': {
    where: 'Settings → Network and access',
    path: 'settings?tab=appliance#network',
    about: 'the cable and Wi-Fi, Whombat Link, this Whombat’s own address, Tailscale and the mail server',
  },
  'appliance.hardware': {
    where: 'Settings → Voice and devices',
    path: 'settings?tab=appliance&section=about#hardware',
    about:
      'voice typing and its models, Bluetooth devices, the battery’s charge limit and the machine’s parts',
  },
  'appliance.help': {
    where: 'Settings → Help and about',
    path: 'settings?tab=appliance&section=about#remote-help',
    about: 'remote help, reporting a problem to the Whombat Team, diagnostics, the version and the licence',
  },
  'you.look': {
    where: 'Settings → Look and language',
    path: 'settings?part=profile#language',
    about: 'the theme and the language Whombat speaks',
  },
  'appliance.backups': {
    where: 'Settings → Backups',
    path: 'settings?tab=appliance&section=backups',
    about: 'where the box backs up, when, and backup files',
  },
  'appliance.screen': {
    where: 'Settings → Screens',
    path: 'settings?tab=appliance&section=screen',
    about: 'the box’s screen and other screens: what they show, the lock, night and Talk',
  },
  'appliance.about': {
    where: 'Settings → Updates',
    path: 'settings?tab=appliance&section=about',
    about:
      'the version and updates, When to update, When it may restart, Ask before updating and the agents’ updates',
  },
  news: {
    where: 'Settings → News and weather',
    path: 'settings?tab=news',
    about:
      'where this Whombat is (for the weather and local news), and the news sources it reads: on and off, their order, suggestions by country and topic, adding your own, importing a list',
  },
  'you.links': {
    where: 'Settings → Shared links',
    path: 'settings?tab=links',
    about: 'the pages and files shared by link, and stopping a link',
  },
  homebox: {
    where: 'Settings → Whombat Home',
    path: 'settings?tab=homebox',
    about: 'the Home box paired with this Whombat: pairing, the link between them, and its rooms on screens',
  },
  // Finance's own switch stays the owner's; its settings go through the assistant's own Finance tool, on a card.
  finance: {
    where: 'Settings → Finance',
    path: 'settings?tab=finance',
    about:
      'Finance on or off, the businesses, the mail folders it reads, the bank link and how documents are read',
  },
  'advanced.model': {
    where: 'Settings → AI and model',
    path: 'settings?tab=advanced&part=model',
    about: 'the main and background models {assistant} uses and how hard it thinks',
  },
  'advanced.ai': {
    where: 'Settings → AI and model → AI on this Whombat',
    path: 'settings?tab=advanced&part=ai',
    about:
      'the AI programs, Digger (on Beta), the AI gateway and a custom AI model (an OpenAI-compatible service over https like OpenRouter or Google Gemini, or a model server on your network)',
  },
  'dev.software': {
    where: 'Settings → Software development',
    path: 'settings?tab=software',
    about:
      'software development through T3 Code: on or off (on, every change to code runs as a project), which AI builds and reviews each kind of coding work at which effort, the council when none is named, and the rules every coding job keeps',
  },
  'advanced.spend': {
    where: 'Usage',
    path: 'settings?tab=advanced&part=spend',
    about: 'what the AI costs, by day and week (opened from Settings → AI and model)',
  },
  // The keys and the home network ranges are part of What {assistant} may do; their ids stay.
  'advanced.keys': {
    where: 'Settings → What {assistant} may do → Keys',
    path: 'settings?tab=agent&part=may',
    about: 'every key {assistant} holds and, folded under them, the commands it may always run',
  },
  'advanced.network': {
    where: 'Settings → What {assistant} may do → Local network',
    path: 'settings?tab=agent&part=may#local-network',
    about: 'whether {assistant} reaches your local network and, while it doesn’t, which home networks it may',
  },
  'advanced.running': {
    where: 'Settings → How it’s doing → Running',
    path: 'settings?tab=advanced&part=running',
    about: 'what {assistant} keeps running on the box',
  },
  'advanced.schedules': {
    where: 'Automations',
    path: 'automations',
    about: 'what {assistant} does on a schedule, under Only tells you',
  },
  'advanced.skills': {
    where: 'Settings → Skills and prompts',
    path: 'settings?tab=advanced&part=skills',
    about: '{assistant}’s skills: on and off, and more from the hub',
  },
  // GitHub and Website feedback are connections; their ids stay.
  'advanced.github': {
    where: 'Settings → Connections → GitHub',
    path: 'connections?connection=github',
    about: 'GitHub and the repositories {assistant} works in',
  },
  'advanced.feedback': {
    where: 'Settings → Connections → Website feedback',
    path: 'connections?connection=feedback',
    about: 'websites that send feedback to this Whombat',
  },
  'advanced.audit': {
    where: 'Settings → Sign-in and security → Audit log and signing keys',
    path: 'settings?tab=advanced&part=audit',
    about: 'the signed log of everything done here, and your signing key',
  },
  'advanced.diagnostics': {
    where: 'Settings → Help and about → Diagnostics',
    path: 'settings?tab=advanced&part=diagnostics',
    about: 'diagnostic bundles for support',
  },
  vault: {
    where: 'Vault',
    path: 'vault',
    about: 'what {assistant} can sign in to: passwords, keys and servers',
  },
  automations: {
    where: 'Automations',
    path: 'automations',
    about: 'the automations, their runs, and switching them on and off',
  },
  inbox: {
    where: 'Inbox',
    path: 'inbox',
    about: 'what needs you, later and settled',
  },
} as const satisfies Record<string, SettingsPage>;

export type SettingsPageId = keyof typeof SETTINGS_PAGES;
export const SETTINGS_PAGE_IDS = Object.keys(SETTINGS_PAGES) as SettingsPageId[];

export const SETTINGS_PAGES_NL: Record<SettingsPageId, Pick<SettingsPage, 'where' | 'about'>> = {
  'you.profile': {
    where: 'Instellingen → Profiel',
    about: 'je naam, functie, foto en hoe Chat afgeronde gesprekken afhandelt',
  },
  'you.notifications': {
    where: 'Instellingen → Meldingen',
    about: 'waar Whombat je over tipt, via pushmelding en e-mail, en je stille uren',
  },
  'you.devices': {
    where: 'Instellingen → Inloggen en beveiliging',
    about: 'de ingelogde telefoons en computers, je passkeys en een telefoon inloggen',
  },
  'you.people': {
    where: 'Instellingen → Mensen',
    about: 'wie er op deze Whombat zit, wat ieder met {assistant} mag doen, uitnodigingen en de kanalen',
  },
  'you.prompts': {
    where: 'Instellingen → Skills en prompts',
    about: 'je opgeslagen prompts om opnieuw te gebruiken via / in Chat',
  },
  'agent.profile': {
    where: 'Instellingen → {assistant}',
    about: 'de naam van {assistant} en hoe {assistant} praat',
  },
  'agent.ai': {
    where: 'Instellingen → AI en model',
    about:
      'je Claude- en ChatGPT-logins, het model en de inspanning, zoeken op internet en een link naar Verbruik',
  },
  'agent.memory': {
    where: 'Instellingen → {assistant} → Geheugen',
    about: 'wat {assistant} over je onthoudt, en de notities die bij elke chat worden gelezen',
  },
  'agent.may': {
    where: 'Instellingen → Wat {assistant} mag doen',
    about: 'alle rechten: servers, koppelingen, de Kluis, het lokale netwerk en risicovolle sleutels',
  },
  'agent.ahead': {
    where: 'Instellingen → {assistant} → Vooruitkijken',
    about:
      'of {assistant} je aankomende afspraken en binnenkomende mail controleert, welke agenda’s, waar op te letten, recente controles en wat niet meer gecontroleerd wordt',
  },
  'agent.council': {
    where: 'Instellingen → {assistant} → Raad',
    about:
      'de raad die {assistant} kan raadplegen: welke AI’s erin zitten, met welk model en welke inspanning. Het is de raadvaardigheid van T3 Code, die ook bepaalt hoe hij werkt: pas die aan in T3 Code',
  },
  connections: {
    where: 'Instellingen → Koppelingen',
    about: 'je accounts (Google, Microsoft, e-mail), apps en diensten, en wat daar actie nodig heeft',
  },
  overview: {
    where: 'Servers en Koppelingen',
    about:
      'elke server en dienst met een eigen pagina: hoe het gaat, wat Whombat in de gaten houdt en instellingen',
  },
  'appliance.overview': {
    where: 'Instellingen → Hoe het gaat',
    about:
      'hoe het met de box gaat en wat actie nodig heeft; netwerk en Wi-Fi, Tailscale en de mailserver staan bij Instellingen → Netwerk en toegang, spraaktypen, Bluetooth en de hardware bij Instellingen → Spraak en apparaten',
  },
  'appliance.backups': {
    where: 'Instellingen → Back-ups',
    about: 'waar de box back-ups maakt, wanneer, en back-upbestanden',
  },
  'appliance.screen': {
    where: 'Instellingen → Schermen',
    about: 'het scherm van de box en andere schermen: wat ze tonen, vergrendeling, nachtstand en Praten',
  },
  'appliance.about': {
    where: 'Instellingen → Updates',
    about:
      'de versie en updates, wanneer hij mag herstarten, Eerst vragen bij updates en de updates van de agents',
  },
  'appliance.network': {
    where: 'Instellingen → Netwerk en toegang',
    about: 'de kabel en Wi-Fi, Whombat Link, het eigen adres van deze Whombat, Tailscale en de mailserver',
  },
  'appliance.hardware': {
    where: 'Instellingen → Spraak en apparaten',
    about: 'spraaktypen en de modellen, Bluetooth-apparaten en de onderdelen van de machine',
  },
  'appliance.help': {
    where: 'Instellingen → Hulp en info',
    about: 'hulp op afstand, een probleem melden bij het Whombat-team, diagnose, de versie en de licentie',
  },
  'you.look': {
    where: 'Instellingen → Uiterlijk en taal',
    about: 'het thema en de taal die Whombat spreekt',
  },
  news: {
    where: 'Instellingen → Nieuws en weer',
    about:
      'waar deze Whombat staat (voor weer en lokaal nieuws), en de nieuwsbronnen die hij leest: aan en uit, volgorde, suggesties en eigen bronnen',
  },
  'you.links': {
    where: 'Instellingen → Gedeelde links',
    about: 'de pagina’s en bestanden die via een link gedeeld zijn, en een link stoppen',
  },
  homebox: {
    where: 'Instellingen → Whombat Home',
    about: 'de Home-box die aan deze Whombat gekoppeld is: koppelen, de verbinding en de kamers op schermen',
  },
  finance: {
    where: 'Instellingen → Financiën',
    about:
      'Financiën aan of uit, de bedrijven, de mailmappen die het leest, de bankkoppeling en hoe documenten gelezen worden',
  },
  'advanced.model': {
    where: 'Instellingen → AI en model',
    about: 'het hoofd- en achtergrondmodel dat {assistant} gebruikt en hoe grondig er wordt nagedacht',
  },
  'advanced.ai': {
    where: 'Instellingen → AI en model → AI op deze Whombat',
    about:
      'de AI-programma’s, Digger (op Beta), de AI-gateway en een eigen AI-model (OpenAI-compatibel over https of lokaal op je netwerk)',
  },
  'dev.software': {
    where: 'Instellingen → Softwareontwikkeling',
    about:
      'softwareontwikkeling via T3 Code: aan of uit, projecten, welke AI elk soort programmeerwerk bouwt en nakijkt met welke inspanning, de raad als er geen genoemd wordt, en de regels voor elke programmeerklus',
  },
  'advanced.spend': {
    where: 'Verbruik',
    about: 'wat de AI kost, per dag en per week (te openen vanuit Instellingen → AI en model)',
  },
  'advanced.keys': {
    where: 'Instellingen → Wat {assistant} mag doen → Sleutels',
    about: 'elke sleutel die {assistant} heeft en welke commando’s altijd mogen draaien',
  },
  'advanced.network': {
    where: 'Instellingen → Wat {assistant} mag doen → Lokaal netwerk',
    about: 'of {assistant} bij je lokale netwerk mag en welke thuisnetwerken toegestaan zijn',
  },
  'advanced.running': {
    where: 'Instellingen → Hoe het gaat → Actief',
    about: 'wat {assistant} op de box laat draaien',
  },
  'advanced.schedules': {
    where: 'Automatiseringen',
    about: 'wat {assistant} volgens schema doet, onder Alleen melden',
  },
  'advanced.skills': {
    where: 'Instellingen → Skills en prompts',
    about: 'de skills van {assistant}: aan en uit, en meer uit de hub',
  },
  'advanced.github': {
    where: 'Instellingen → Koppelingen → GitHub',
    about: 'GitHub en de repositories waar {assistant} in werkt',
  },
  'advanced.feedback': {
    where: 'Instellingen → Koppelingen → Website-feedback',
    about: 'websites die feedback naar deze Whombat sturen',
  },
  'advanced.audit': {
    where: 'Instellingen → Inloggen en beveiliging → Logboek en ondertekeningssleutels',
    about: 'het ondertekende logboek van alles wat hier is gebeurd, en je ondertekeningssleutel',
  },
  'advanced.diagnostics': {
    where: 'Instellingen → Hulp en info → Diagnose',
    about: 'diagnosebundels voor ondersteuning',
  },
  vault: {
    where: 'Kluis',
    about: 'waar {assistant} kan inloggen: wachtwoorden, sleutels en servers',
  },
  automations: {
    where: 'Automatiseringen',
    about: 'de automatiseringen, hun runs, en aan- en uitzetten',
  },
  inbox: {
    where: 'Inbox',
    about: 'actie nodig, later en afgehandeld',
  },
};

/** A page's words with the assistant's name in them, in the requested language. */
export function pageWords(id: SettingsPageId, assistant: string, locale?: string | null): SettingsPage {
  const base: SettingsPage = SETTINGS_PAGES[id];
  const localized = resolveLanguage(locale) === 'nl' ? SETTINGS_PAGES_NL[id] : base;
  const fill = (s: string) => s.replaceAll('{assistant}', assistant);
  return { where: fill(localized.where), path: base.path, about: fill(localized.about) };
}
