/**
 * Whombat's own list of well-known suppliers (Whombat finance.md, To do → Suppliers): the Dutch, European and big
 * international names small businesses here buy from, each with what their invoices are usually for. A supplier card
 * whose supplier is on the list starts with that choice suggested; nothing is ever applied without the owner's press.
 * A few are usually private (supermarkets, streaming, health insurers): those suggest *Private?*.
 *
 * A supplier is matched by its VAT id first, then the domain of its email address, then its name: the name as
 * compared (`normalizeName`: lower case, punctuation and legal forms left out, and a card payment's 3-D Secure marker)
 * starts with a listed name, word for word. Short or common names (`Plus`, `Coop`, `Mega`) match only when the whole
 * name is that word. Pure.
 */
import type { SupplierChoiceKey } from '../domain/finance-supplier-choice.js';
import { normalizeName } from './fields.js';

/** What a listed supplier's invoices are usually for: a plain choice, or *Private*. */
export type KnownSupplierChoice = Exclude<SupplierChoiceKey, 'other' | 'for_accountant'>;

/** One listed supplier: its names, its email domains and VAT ids. */
export interface KnownSupplier {
  readonly choice: KnownSupplierChoice;
  /** Each name with whether only the whole name matches (a common word on its own), never as a longer one's start. */
  readonly names: readonly { readonly name: string; readonly exact: boolean }[];
  readonly domains: readonly string[];
  readonly vatIds: readonly string[];
}

/**
 * The list, by choice: `names|more names` (compared as `normalizeName` makes them), `domains` (space separated),
 * optional VAT ids, and `=` in front of a name that must match whole.
 */
type Row = readonly [names: string, domains: string, vatIds?: string];

const ROWS: Readonly<Record<KnownSupplierChoice, readonly Row[]>> = {
  software: [
    ['microsoft|microsoft ireland operations', 'microsoft.com', 'IE8256796U'],
    ['adobe|adobe systems software ireland', 'adobe.com'],
    ['atlassian', 'atlassian.com'],
    ['slack|slack technologies', 'slack.com'],
    ['zoom|zoom video communications', 'zoom.us zoom.com'],
    ['dropbox|dropbox international', 'dropbox.com'],
    ['github', 'github.com'],
    ['gitlab', 'gitlab.com'],
    ['jetbrains', 'jetbrains.com'],
    ['notion|notion labs', 'notion.so notion.com'],
    ['figma', 'figma.com'],
    ['=canva|canva pty', 'canva.com'],
    ['miro|realtimeboard', 'miro.com'],
    ['asana', 'asana.com'],
    ['monday com', 'monday.com'],
    ['salesforce', 'salesforce.com'],
    ['openai', 'openai.com'],
    ['anthropic', 'anthropic.com'],
    ['1password|agilebits', '1password.com'],
    ['lastpass', 'lastpass.com'],
    ['bitwarden', 'bitwarden.com'],
    ['nordvpn|nord security', 'nordvpn.com'],
    ['=proton|proton ag', 'proton.me protonmail.com'],
    ['zapier', 'zapier.com'],
    ['airtable', 'airtable.com'],
    ['calendly', 'calendly.com'],
    ['docusign', 'docusign.com docusign.net'],
    ['typeform', 'typeform.com'],
    ['surveymonkey|momentive', 'surveymonkey.com'],
    ['=loom', 'loom.com'],
    ['grammarly', 'grammarly.com'],
    ['autodesk', 'autodesk.com'],
    ['=sketch', 'sketch.com'],
    ['=framer', 'framer.com'],
    ['webflow', 'webflow.com'],
    ['wix|wix com', 'wix.com'],
    ['squarespace', 'squarespace.com'],
    ['automattic|wordpress com', 'wordpress.com automattic.com'],
    ['shopify|shopify international', 'shopify.com'],
    ['lightspeed', 'lightspeedhq.com lightspeedhq.nl'],
    ['teamleader', 'teamleader.eu'],
    ['pipedrive', 'pipedrive.com'],
    ['freshworks', 'freshworks.com freshdesk.com'],
    ['zendesk', 'zendesk.com'],
    ['intercom', 'intercom.com intercom.io'],
    ['twilio', 'twilio.com'],
    ['messagebird|=bird', 'messagebird.com bird.com'],
    ['sendgrid', 'sendgrid.com'],
    ['postmark|activecampaign postmark', 'postmarkapp.com'],
    ['mailgun', 'mailgun.com'],
    ['sentry|functional software', 'sentry.io'],
    ['datadog', 'datadoghq.com'],
    ['moneybird', 'moneybird.com moneybird.nl'],
    ['=exact|exact online|exact software', 'exact.com'],
    ['twinfield', 'twinfield.com'],
    ['e boekhouden|e-boekhouden', 'e-boekhouden.nl'],
    ['snelstart', 'snelstart.nl'],
    ['=yuki', 'yuki.nl'],
    ['visma', 'visma.com visma.nl'],
    ['xero', 'xero.com'],
    ['intuit|quickbooks', 'intuit.com quickbooks.com'],
    ['jortt', 'jortt.nl'],
    ['rompslomp', 'rompslomp.nl'],
    ['=informer', 'informer.nl'],
    ['tellow', 'tellow.nl'],
    ['sendcloud', 'sendcloud.com sendcloud.nl'],
    ['myparcel', 'myparcel.nl'],
    ['mailerlite', 'mailerlite.com'],
    ['hubspot', 'hubspot.com'],
    ['=elastic', 'elastic.co'],
    ['mongodb', 'mongodb.com'],
    ['supabase', 'supabase.com supabase.io'],
    ['apple distribution international|apple distribution', '', 'IE9700053D'],
  ],
  hosting: [
    ['amazon web services|aws emea', 'aws.amazon.com', 'LU26888617'],
    ['hetzner|hetzner online', 'hetzner.com hetzner.de'],
    ['digitalocean', 'digitalocean.com'],
    ['ovh|ovhcloud', 'ovh.com ovhcloud.com ovh.nl'],
    ['transip', 'transip.nl transip.eu'],
    ['strato', 'strato.nl strato.de'],
    ['antagonist', 'antagonist.nl'],
    ['vimexx', 'vimexx.nl'],
    ['hostnet', 'hostnet.nl'],
    ['mijn host', 'mijn.host'],
    ['combell', 'combell.com'],
    ['one com', 'one.com'],
    ['godaddy', 'godaddy.com'],
    ['namecheap', 'namecheap.com'],
    ['gandi', 'gandi.net'],
    ['leaseweb', 'leaseweb.com'],
    ['cloudflare', 'cloudflare.com'],
    ['vercel', 'vercel.com'],
    ['netlify', 'netlify.com'],
    ['heroku', 'heroku.com'],
    ['linode|akamai technologies', 'linode.com akamai.com'],
    ['scaleway', 'scaleway.com'],
    ['backblaze', 'backblaze.com'],
    ['fastly', 'fastly.com'],
    ['bunnyway|bunny net', 'bunny.net'],
    ['fly io', 'fly.io'],
    ['render services', 'render.com'],
    ['railway corporation', 'railway.app'],
    ['versio', 'versio.nl'],
    ['argeweb', 'argeweb.nl'],
    ['=byte|byte internet', 'byte.nl'],
    ['hypernode', 'hypernode.com'],
    ['kinsta', 'kinsta.com'],
    ['wp engine', 'wpengine.com'],
    ['siteground', 'siteground.com'],
    ['hostinger', 'hostinger.com hostinger.nl'],
    ['ionos|1&1 ionos', 'ionos.com ionos.nl ionos.de'],
    // Domain registrars: a domain is part of hosting a website or mail.
    ['openprovider', 'openprovider.nl openprovider.com openprovider.eu'],
    ['neostrada', 'neostrada.nl'],
    ['mijndomein|mijn domein', 'mijndomein.nl'],
    ['realtime register', 'realtimeregister.com'],
    ['yourhosting', 'yourhosting.nl'],
    ['hosting2go', 'hosting2go.nl'],
    ['vevida', 'vevida.com vevida.nl'],
    ['savvii', 'savvii.nl savvii.com'],
    ['flexwebhosting', 'flexwebhosting.nl'],
    ['greenhost', 'greenhost.nl'],
    ['infomaniak', 'infomaniak.com'],
    ['porkbun', 'porkbun.com'],
    ['dynadot', 'dynadot.com'],
    ['name com', 'name.com'],
    ['namesilo', 'namesilo.com'],
    ['=hover|hover com|tucows', 'hover.com tucows.com'],
  ],
  phone_internet: [
    ['kpn|koninklijke kpn', 'kpn.com kpn.nl'],
    ['vodafone|vodafonezigg|vodafoneziggo', 'vodafone.nl vodafone.com vodafoneziggo.nl'],
    ['ziggo', 'ziggo.nl'],
    ['t mobile|t-mobile netherlands', 't-mobile.nl'],
    ['odido', 'odido.nl'],
    ['tele2', 'tele2.nl'],
    ['simyo', 'simyo.nl'],
    ['=ben', 'ben.nl'],
    ['lebara', 'lebara.nl'],
    ['lycamobile', 'lycamobile.nl'],
    ['hollandsnieuwe', 'hollandsnieuwe.nl'],
    ['youfone', 'youfone.nl'],
    ['budget mobiel', 'budgetmobiel.nl'],
    ['delta fiber|=delta', 'delta.nl deltafiber.nl'],
    ['caiway', 'caiway.nl'],
    ['freedom internet', 'freedom.nl'],
    ['online nl', 'online.nl'],
    ['xs4all', 'xs4all.nl'],
    ['telfort', 'telfort.nl'],
    ['proximus', 'proximus.be'],
    ['telenet', 'telenet.be'],
    ['orange belgium|=orange', 'orange.be orange.fr'],
    ['deutsche telekom|telekom deutschland', 'telekom.de'],
    ['voys', 'voys.nl'],
    ['vonage', 'vonage.com'],
    ['starlink|space exploration technologies', 'starlink.com'],
    ['solcon', 'solcon.nl'],
    ['kabelnoord', 'kabelnoord.nl'],
  ],
  energy: [
    ['eneco', 'eneco.nl'],
    ['vattenfall', 'vattenfall.nl'],
    ['essent', 'essent.nl'],
    ['greenchoice', 'greenchoice.nl'],
    ['budget energie', 'budgetenergie.nl'],
    ['energiedirect', 'energiedirect.nl'],
    ['vandebron', 'vandebron.nl'],
    ['oxxio', 'oxxio.nl'],
    ['engie', 'engie.nl engie.be'],
    ['pure energie', 'pure-energie.nl'],
    ['frank energie', 'frankenergie.nl'],
    ['zonneplan', 'zonneplan.nl'],
    ['tibber', 'tibber.com'],
    ['united consumers', 'unitedconsumers.com'],
    ['=mega|mega energie', 'mega.nl'],
    ['innova energie', 'innova-energie.nl'],
    ['nextenergy', 'nextenergy.nl'],
    ['energiek', 'energiek.nl'],
    ['liander', 'liander.nl'],
    ['stedin', 'stedin.net'],
    ['enexis', 'enexis.nl'],
    ['vitens', 'vitens.nl'],
    ['evides', 'evides.nl'],
    ['=pwn', 'pwn.nl'],
    ['brabant water', 'brabantwater.nl'],
    ['waternet', 'waternet.nl'],
    ['dunea', 'dunea.nl'],
    ['oasen', 'oasen.nl'],
    ['=wml|waterleiding maatschappij limburg', 'wml.nl'],
    ['waterbedrijf groningen', 'waterbedrijfgroningen.nl'],
    ['luminus', 'luminus.be'],
  ],
  office: [
    ['lyreco', 'lyreco.com'],
    ['viking|viking direct', 'viking-direct.nl vikingdirect.nl'],
    ['office centre|staples', 'officecentre.nl staples.nl'],
    ['bol com|=bol', 'bol.com'],
    ['amazon eu|amazon', 'amazon.nl amazon.de amazon.com'],
    ['123inkt', '123inkt.nl'],
    ['inktweb', 'inktweb.nl'],
    ['postnl', 'postnl.nl'],
    ['dhl|dhl parcel', 'dhl.com dhl.nl'],
    ['=ups|united parcel service', 'ups.com'],
    ['=dpd', 'dpd.nl dpd.com'],
    ['=gls', 'gls-info.nl gls-group.eu'],
    ['ikea', 'ikea.com ikea.nl'],
    ['bruynzeel|ahrend', 'ahrend.com'],
    ['kantoorartikelen nl|kantoorartikelen', 'kantoorartikelen.nl'],
    ['paperfellows', 'paperfellows.nl'],
  ],
  equipment: [
    ['coolblue', 'coolblue.nl coolblue.be'],
    ['mediamarkt|media markt', 'mediamarkt.nl'],
    ['alternate', 'alternate.nl'],
    ['azerty', 'azerty.nl'],
    ['megekko', 'megekko.nl'],
    ['dell', 'dell.com'],
    ['apple retail|apple store', 'apple.com'],
    ['=hp|hp nederland', 'hp.com'],
    ['lenovo', 'lenovo.com'],
    ['logitech', 'logitech.com'],
    ['bax shop|bax music', 'bax-shop.nl'],
    ['informatique', 'informatique.nl'],
    ['paradigit', 'paradigit.nl'],
    ['centralpoint', 'centralpoint.nl'],
    ['conrad', 'conrad.nl'],
    ['raspberry pi|kiwi electronics', 'kiwi-electronics.com'],
    ['samsung', 'samsung.com'],
  ],
  travel: [
    ['=ns|nederlandse spoorwegen|ns reizigers', 'ns.nl'],
    ['ns international', 'nsinternational.com'],
    ['klm|klm royal dutch airlines', 'klm.com klm.nl'],
    ['transavia', 'transavia.com'],
    ['easyjet', 'easyjet.com'],
    ['ryanair', 'ryanair.com'],
    ['lufthansa', 'lufthansa.com'],
    ['air france', 'airfrance.com airfrance.nl'],
    ['british airways', 'ba.com britishairways.com'],
    ['eurostar', 'eurostar.com'],
    ['deutsche bahn|db fernverkehr', 'bahn.de'],
    ['nmbs|sncb', 'belgiantrain.be'],
    ['booking com', 'booking.com'],
    ['expedia', 'expedia.com expedia.nl'],
    ['airbnb', 'airbnb.com airbnb.nl'],
    ['hotels com', 'hotels.com'],
    ['=uber|uber bv|uber b v', 'uber.com'],
    ['=bolt|bolt operations', 'bolt.eu'],
    ['translink', 'translink.nl ov-chipkaart.nl'],
    ['=gvb', 'gvb.nl'],
    ['=ret', 'ret.nl'],
    ['=htm', 'htm.nl'],
    ['arriva', 'arriva.nl'],
    ['connexxion', 'connexxion.nl'],
    ['qbuzz', 'qbuzz.nl'],
    ['keolis', 'keolis.nl'],
    ['shuttel', 'shuttel.nl'],
    ['hertz', 'hertz.nl hertz.com'],
    ['sixt', 'sixt.nl sixt.com'],
    ['europcar', 'europcar.nl europcar.com'],
    ['=avis|avis budget', 'avis.nl avis.com'],
    ['nh hotels|nh hotel', 'nh-hotels.com'],
    ['van der valk', 'valk.com'],
    ['fletcher hotels|fletcher', 'fletcher.nl'],
    ['=ibis|accor', 'accor.com all.accor.com'],
    ['marriott', 'marriott.com'],
    ['hilton', 'hilton.com'],
  ],
  insurance: [
    ['centraal beheer', 'centraalbeheer.nl'],
    ['interpolis', 'interpolis.nl'],
    ['nationale nederlanden|nationale-nederlanden', 'nn.nl'],
    ['aegon', 'aegon.nl'],
    ['allianz|allianz direct', 'allianz.nl allianzdirect.nl'],
    ['=asr|asr verzekeringen|a s r', 'asr.nl'],
    ['achmea', 'achmea.nl'],
    ['fbto', 'fbto.nl'],
    ['=ohra', 'ohra.nl'],
    ['unive', 'unive.nl'],
    ['hiscox', 'hiscox.nl'],
    ['markel', 'markel.nl'],
    ['=axa|axa verzekeringen', 'axa.nl axa.be'],
    ['generali', 'generali.nl'],
    ['klaverblad', 'klaverblad.nl'],
    ['de goudse|goudse', 'goudse.nl'],
    ['movir', 'movir.nl'],
    ['zurich insurance|=zurich', 'zurich.nl zurich.com'],
    ['chubb', 'chubb.com'],
    ['anker verzekeringen', 'anker.nl'],
    ['bovemij', 'bovemij.nl'],
    ['inshared', 'inshared.nl'],
    ['ditzo', 'ditzo.nl'],
    ['insify', 'insify.nl'],
    ['schouten zekerheid', 'schoutenzekerheid.nl'],
  ],
  accountant: [
    ['deloitte', 'deloitte.nl deloitte.com'],
    ['pwc|pricewaterhousecoopers', 'pwc.nl pwc.com'],
    ['=ey|ernst & young', 'ey.com'],
    ['kpmg', 'kpmg.nl kpmg.com'],
    ['=bdo|bdo audit', 'bdo.nl'],
    ['grant thornton', 'gt.nl grantthornton.nl'],
    ['baker tilly', 'bakertilly.nl'],
    ['=rsm|rsm netherlands', 'rsmnl.nl rsm.global'],
    ['mazars|forvis mazars', 'mazars.nl forvismazars.com'],
    ['crowe foederer|=crowe', 'crowe.nl'],
    ['flynth', 'flynth.nl'],
    ['alfa accountants|=alfa', 'alfa.nl'],
    ['visser & visser', 'visser-visser.nl'],
    ['=moore|moore mth', 'moore-mth.nl moore.nl'],
    ['countus', 'countus.nl'],
    ['=abab', 'abab.nl'],
    ['jan accountants', 'jan.nl'],
    ['=wea', 'wea.nl'],
    ['ruitenburg', 'ruitenburg.nl'],
    ['joanknecht', 'joanknecht.nl'],
    ['dubois', 'dubois.nl'],
    ['administratiekantoor', ''],
  ],
  car: [
    ['shell|shell nederland verkoopmaatschappij|shell recharge', 'shell.com shell.nl'],
    ['=bp|bp europa', 'bp.com'],
    ['esso|exxonmobil', 'esso.nl'],
    ['totalenergies|=total', 'totalenergies.nl totalenergies.com'],
    ['texaco', 'texaco.nl'],
    ['=tango', 'tango.nl'],
    ['tinq', 'tinq.nl'],
    ['=gulf', 'gulf.nl'],
    ['=avia', 'avia.nl'],
    ['q8|kuwait petroleum', 'q8.nl'],
    ['=argos', 'argos.nl'],
    ['firezone', 'firezone.nl'],
    ['fastned', 'fastned.nl fastnedcharging.com'],
    ['allego', 'allego.eu'],
    ['vattenfall incharge|incharge', 'incharge.vattenfall.nl'],
    ['newmotion', 'newmotion.com'],
    ['ionity', 'ionity.eu'],
    ['tesla', 'tesla.com'],
    ['leaseplan|ayvens|ald automotive', 'leaseplan.com ayvens.com'],
    ['athlon', 'athlon.com'],
    ['arval', 'arval.nl'],
    ['anwb', 'anwb.nl'],
    ['kwik fit', 'kwik-fit.nl'],
    ['profile car & tyre|=profile', 'profile.nl'],
    ['euromaster', 'euromaster.nl'],
    ['carglass', 'carglass.nl'],
    ['q park', 'q-park.nl q-park.com'],
    ['interparking', 'interparking.nl'],
    ['parkmobile', 'parkmobile.nl'],
    ['yellowbrick', 'yellowbrick.nl'],
    ['easypark', 'easypark.nl easypark.net'],
    ['greenwheels', 'greenwheels.nl'],
    ['mywheels', 'mywheels.nl'],
    ['snappcar', 'snappcar.nl'],
    ['travelcard', 'travelcard.nl'],
    ['multitankcard', 'multitankcard.nl'],
  ],
  marketing: [
    [
      'meta platforms ireland|meta platforms|facebook ireland|facebook',
      'facebook.com meta.com fb.com',
      'IE9692928F',
    ],
    ['linkedin|linkedin ireland', 'linkedin.com'],
    ['mailchimp|rocket science group', 'mailchimp.com'],
    ['vistaprint|cimpress', 'vistaprint.nl vistaprint.com'],
    ['helloprint', 'helloprint.nl helloprint.com'],
    ['drukwerkdeal', 'drukwerkdeal.nl'],
    ['drukzo', 'drukzo.nl'],
    ['moo print|=moo', 'moo.com'],
    ['flyerzone', 'flyerzone.nl'],
    ['semrush', 'semrush.com'],
    ['ahrefs', 'ahrefs.com'],
    ['trustpilot', 'trustpilot.com'],
    ['kiyoh', 'kiyoh.com'],
    ['tiktok', 'tiktok.com'],
    ['pinterest', 'pinterest.com'],
    ['=snap|snapchat', 'snapchat.com'],
    ['outbrain', 'outbrain.com'],
    ['taboola', 'taboola.com'],
    ['criteo', 'criteo.com'],
    ['activecampaign', 'activecampaign.com'],
    ['brevo|sendinblue', 'brevo.com sendinblue.com'],
    ['spotler', 'spotler.com spotler.nl'],
    ['hootsuite', 'hootsuite.com'],
    ['=buffer', 'buffer.com'],
    ['google ads', ''],
    ['microsoft advertising|bing ads', ''],
  ],
  rent: [
    ['regus|iwg', 'regus.com regus.nl iwgplc.com'],
    ['=spaces', 'spacesworks.com'],
    ['wework', 'wework.com'],
    ['mindspace', 'mindspace.me'],
    ['seats2meet', 'seats2meet.com'],
    ['the office operators', 'theofficeoperators.com'],
    ['tribes', 'tribes.work'],
    ['hoofdkwartier', 'hoofdkwartier.nl'],
    ['bouwinvest', ''],
  ],
  food: [
    ['thuisbezorgd|just eat takeaway|takeaway com', 'thuisbezorgd.nl takeaway.com justeattakeaway.com'],
    ['deliveroo', 'deliveroo.nl deliveroo.com'],
    ['uber eats', 'ubereats.com'],
    ["domino's|domino's pizza|dominos", 'dominos.nl'],
    ['starbucks', 'starbucks.nl'],
    ["mcdonald's|mcdonalds", 'mcdonalds.nl'],
    ['la place', 'laplace.com'],
    ['vapiano', 'vapiano.nl'],
    ['bagels & beans', 'bagelsbeans.nl'],
    ['coffee company', 'coffeecompany.nl'],
    ['anne&max|anne & max', 'annemax.nl'],
    ['le pain quotidien', 'lepainquotidien.com'],
    ['wagamama', 'wagamama.nl'],
    ['eetnu', ''],
    ['=hutspot', 'hutspot.nl'],
  ],
  training: [
    ['udemy', 'udemy.com'],
    ['coursera', 'coursera.org'],
    ['linkedin learning', ''],
    ['pluralsight', 'pluralsight.com'],
    ["o'reilly|oreilly", 'oreilly.com'],
    ['skillshare', 'skillshare.com'],
    ['masterclass', 'masterclass.com'],
    ['ncoi', 'ncoi.nl'],
    ['=loi|leidse onderwijsinstellingen', 'loi.nl'],
    ['=nti', 'nti.nl'],
    ['springest', 'springest.nl springest.com'],
    ['goodhabitz', 'goodhabitz.com'],
    ['managementboek', 'managementboek.nl'],
    ['studystore', 'studystore.nl'],
    ['bruna', 'bruna.nl'],
    ['standaard boekhandel', 'standaardboekhandel.be'],
    ['frontend masters', 'frontendmasters.com'],
    ['egghead', 'egghead.io'],
  ],
  freelancers: [
    ['upwork', 'upwork.com'],
    ['fiverr', 'fiverr.com'],
    ['=malt', 'malt.nl malt.com'],
    ['freelancer com|=freelancer', 'freelancer.com'],
    ['hoofdkraan', 'hoofdkraan.nl'],
    ['toptal', 'toptal.com'],
    ['youngcapital', 'youngcapital.nl'],
    ['randstad', 'randstad.nl'],
    ['tempo team', 'tempo-team.nl'],
    ['adecco', 'adecco.nl'],
    ['manpower|manpowergroup', 'manpower.nl'],
    ['=olympia', 'olympia.nl'],
    ['werkspot', 'werkspot.nl'],
    ['=temper', 'temper.works'],
    ['brigad', 'brigad.co'],
  ],
  bank_costs: [
    ['=ing|ing bank', 'ing.nl ing.com'],
    ['abn amro|abn amro bank', 'abnamro.nl'],
    ['rabobank', 'rabobank.nl'],
    ['triodos|triodos bank', 'triodos.nl'],
    ['asn bank', 'asnbank.nl'],
    ['=sns|sns bank|de volksbank', 'snsbank.nl devolksbank.nl'],
    ['bunq', 'bunq.com'],
    ['knab', 'knab.nl'],
    ['revolut', 'revolut.com'],
    ['n26', 'n26.com'],
    ['=wise|wise europe', 'wise.com'],
    ['qonto', 'qonto.com'],
    ['finom', 'finom.co'],
    ['mollie', 'mollie.com'],
    ['stripe|stripe technology europe', 'stripe.com'],
    ['paypal|paypal europe', 'paypal.com'],
    ['adyen', 'adyen.com'],
    ['sumup', 'sumup.com'],
    ['zettle|izettle', 'zettle.com'],
    ['multisafepay', 'multisafepay.com'],
    ['buckaroo', 'buckaroo.nl'],
    ['pay nl|tintegral', 'pay.nl'],
    ['worldline', 'worldline.com'],
    ['=ccv', 'ccv.eu'],
    ['american express|amex', 'americanexpress.com'],
    ['icscards|international card services', 'icscards.nl'],
  ],
  private: [
    ['albert heijn', 'ah.nl'],
    ['jumbo|jumbo supermarkten', 'jumbo.com'],
    ['lidl', 'lidl.nl'],
    ['aldi', 'aldi.nl'],
    ['=plus|plus retail', 'plus.nl'],
    ['=dirk|dirk van den broek', 'dirk.nl'],
    ['hoogvliet', 'hoogvliet.com'],
    ['=coop|coop supermarkten', 'coop.nl'],
    ['picnic', 'picnic.app'],
    ['ekoplaza', 'ekoplaza.nl'],
    ['vomar', 'vomar.nl'],
    ['dekamarkt', 'dekamarkt.nl'],
    ['=spar', 'spar.nl'],
    ['netflix', 'netflix.com'],
    ['disney|disney plus', 'disneyplus.com'],
    ['videoland', 'videoland.com'],
    ['hbo max|=max|warner bros discovery', 'max.com hbomax.com'],
    ['spotify', 'spotify.com'],
    ['viaplay', 'viaplay.nl'],
    ['npo plus', 'npo.nl'],
    ['kruidvat', 'kruidvat.nl'],
    ['etos', 'etos.nl'],
    ['gall & gall', 'gall.nl'],
    ['zalando', 'zalando.nl'],
    ['h&m|hennes & mauritz', 'hm.com'],
    ['primark', 'primark.com'],
    ['wehkamp', 'wehkamp.nl'],
    ['zilveren kruis', 'zilverenkruis.nl'],
    ['=cz|centrale zorgverzekeraars', 'cz.nl'],
    ['vgz', 'vgz.nl'],
    ['menzis', 'menzis.nl'],
    ['=dsw|dsw zorgverzekeraar', 'dsw.nl'],
    ['onvz', 'onvz.nl'],
    ['basic fit', 'basic-fit.com'],
    ['sportcity', 'sportcity.nl'],
  ],
};

/** The list, flattened. */
export const KNOWN_SUPPLIERS: readonly KnownSupplier[] = Object.freeze(
  (Object.entries(ROWS) as [KnownSupplierChoice, readonly Row[]][]).flatMap(([choice, rows]) =>
    rows.map(([names, domains, vatIds]) => {
      return Object.freeze({
        choice,
        names: names
          .split('|')
          .filter(Boolean)
          .map((n) => Object.freeze({ name: n.replace(/^=/, ''), exact: n.startsWith('=') })),
        domains: domains.split(' ').filter(Boolean),
        vatIds: vatIds ? vatIds.split(' ') : [],
      });
    }),
  ),
);

/** What a supplier shows of itself, for looking it up in the list. */
export interface SupplierLookup {
  /** Its names: as Finance knows it, and as its invoices print it. */
  names: readonly (string | null | undefined)[];
  vatIds: readonly (string | null | undefined)[];
  emails: readonly (string | null | undefined)[];
}

/** How a listed supplier was matched, the strongest first. */
export type KnownSupplierMatch = 'vat_id' | 'domain' | 'name';

/** A VAT id as compared: upper case, letters and digits only. */
const vatKey = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The domain of an email address, lower case; null when it isn't one. */
function domainOf(email: string): string | null {
  const at = email.trim().toLowerCase().lastIndexOf('@');
  if (at < 1) return null;
  const domain = email
    .trim()
    .toLowerCase()
    .slice(at + 1)
    .replace(/[>\s].*$/, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? domain : null;
}

/** Whether a domain is the listed one or one of its subdomains (`mail.kpn.com` is `kpn.com`'s). */
const underDomain = (domain: string, listed: string) => domain === listed || domain.endsWith(`.${listed}`);

/**
 * A name's words as the list compares them. A card payment's shop can carry the 3-D Secure marker the card network
 * glued to its name (`OpenProvider3DS ROTTERDAM`) or wrote as a word of its own: it says how the card was checked, not
 * who was paid, so it is left out. A city after the name is no matter: a listed name matches the start.
 */
function comparedWords(name: string): string[] {
  return name.split(' ').flatMap((word) => {
    if (word === '3ds') return [];
    const glued = /^([a-z0-9]*[a-z])3ds$/.exec(word)?.[1];
    return [glued && glued.length >= 2 ? glued : word];
  });
}

/** The words of a listed name, as `normalizeName` makes names (the list is written that way already). */
const listedWords = (name: string) => normalizeName(name)?.split(' ') ?? [];

/** Whether a name's words start with the listed name's words (`kpn b v` → `kpn`), or are them when it must be whole. */
function nameMatches(words: readonly string[], listed: string, exact: boolean): boolean {
  const want = listedWords(listed);
  if (want.length === 0 || words.length < want.length) return false;
  if (exact && words.length !== want.length) return false;
  return want.every((w, i) => words[i] === w);
}

/**
 * The listed supplier a supplier is, with how it was matched: by VAT id, else by its email's domain, else by name. When
 * two listed suppliers fit the same way, the one whose name or domain is the longer (the more particular) wins:
 * `Vattenfall InCharge` is charging, not energy.
 */
export function knownSupplierOf(
  supplier: SupplierLookup,
): { supplier: KnownSupplier; by: KnownSupplierMatch } | null {
  const vats = new Set(supplier.vatIds.flatMap((v) => (v ? [vatKey(v)] : [])).filter((v) => v.length >= 4));
  if (vats.size > 0) {
    const hit = KNOWN_SUPPLIERS.find((k) => k.vatIds.some((v) => vats.has(vatKey(v))));
    if (hit) return { supplier: hit, by: 'vat_id' };
  }
  const domains = supplier.emails.flatMap((e) => {
    const d = e ? domainOf(e) : null;
    return d ? [d] : [];
  });
  let best: { supplier: KnownSupplier; length: number } | null = null;
  for (const k of KNOWN_SUPPLIERS)
    for (const listed of k.domains)
      if (domains.some((d) => underDomain(d, listed)) && (!best || listed.length > best.length))
        best = { supplier: k, length: listed.length };
  if (best) return { supplier: best.supplier, by: 'domain' };
  const names = supplier.names.flatMap((n) => {
    const norm = normalizeName(n);
    const words = norm ? comparedWords(norm) : [];
    return words.length > 0 ? [words] : [];
  });
  for (const k of KNOWN_SUPPLIERS)
    for (const { name, exact } of k.names)
      if (names.some((w) => nameMatches(w, name, exact)) && (!best || name.length > best.length))
        best = { supplier: k, length: name.length };
  return best ? { supplier: best.supplier, by: 'name' } : null;
}
