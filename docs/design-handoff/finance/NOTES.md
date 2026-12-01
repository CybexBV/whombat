# Whombat Finance · design mocks

`index.html` is the visual and copy reference for the pilot’s Finance screens on the web. It is one standalone file,
like `../servers-connections/`: the tokens inlined as light and dark variables, a mock bar (screen, theme, width 1440 or
390) and numbered notes under the frame. Open it in a browser; an address such as
`index.html?screen=reports&report=vat&theme=dark&width=phone` opens one state directly (`&shot=1` hides the mock’s
own chrome, which is how the pictures were taken).

The shell is the final design’s (`../council-ui-2026-11/16-final/SHELL.md`), with Finance added. Everything in the
frame uses `@whombat/tokens` colours, radii and type; the only fixed colours are the human avatar tone and the PDF
page, which is drawn light in both themes because it stands for the document’s own picture.

The world is made up: Voorbeeld Holding B.V. and Example Trading B.V., suppliers named Acme, Voorbeeld or Example,
test IBANs, VAT ids in `NL0000999…` and addresses in “Voorbeeldstraat 1, 1234 AB Utrecht”. “Today” is Wednesday 14
April 2027, two weeks after the first quarter. The assistant appears by its default name, Dusty; in the product it is
`{assistant}`.

## Pictures

Each screen at 1440 × 900 in both themes: `<screen>-desktop-light.png`, `<screen>-desktop-dark.png`. Screens:
`finance`, `questions`, `documents`, `document` (ready to approve), `document-choose` (which business?), `bank`,
`journal`, `reports-trial`, `reports-open`, `reports-vat`, `reports-compare`, `import`, `settings`, `business`, `inbox`.
Phone width (390 × 844), both themes: `finance`, `questions`, `document`, `document-choose`, `inbox`
(`<screen>-phone-<theme>.png`). Taken with Playwright’s Chromium from `index.html?…&shot=1`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | Finance sits in the sidebar after Automations, only when it is on. Files · Vault · Usage stay together and Settings stays last. Dutch place name: Financiën. |
| 2 | The screens say “business” (bedrijf), the word an owner uses. Code, contracts and decisions keep “administration”. |
| 3 | Finance is one place with tabs: Overview, Questions, Documents, Bank, Journal, Reports, Import. A document’s page (the dossier) opens under Documents with “‹ Documents”. |
| 4 | “All businesses” in Finance’s header filters every tab; reports and imports pick one business in their own row instead. |
| 5 | Shadow mode is one quiet line on Overview, said once. No banner and no colour. |
| 6 | On the dossier, “Approve and book” is the one filled button, in the title row so it is always in view. Not an invoice and Same as another sit beside it; Choose another sits on the Business card. |
| 7 | When Whombat can’t choose the business, the dossier’s Business card becomes the question, with the businesses as choices, and there is no booking yet. |
| 8 | Each field read from a document carries one marker: UBL, PDF, You or the assistant’s name. Clicking a field lights up where it sits on the original. |
| 9 | Amounts follow the page’s language (`formatLocaleCurrency`): €1,391.50 in English, €1.391,50 in Dutch, minus as “−” before the €. VAT return boxes are whole euros; everything else shows cents. |
| 10 | Questions group by business, then by reason, each reason with one line of what to do. The Inbox gets one item per group. |
| 11 | The Finance Inbox item is an ordinary needs-you row: title, one line, “Finance · Opened 09:12”, Open, and Settle under More. No amounts, suppliers or numbers, in the row or a push. |
| 12 | The disk note lives on Settings → Finance only, as a grey info note. Nothing is refused or repeated elsewhere. |
| 13 | Settings → Finance shows sections, not separate pages: Businesses (each opens its form), Accounts, Bank accounts, Mail, Months. |
| 14 | Phone width works (rows instead of tables, the original above the fields, actions as Approve plus ⋯), but the phone app gets only the Inbox item; its Open lands on the web screen. |

## Copy, English and Dutch

Dutch follows `docs/decisions/i18n.md`: informal “je”, curly quotes, `·`, `−`, `€1.234,56`, day-first dates with short
lower-case months (`9 apr 2027`). `{…}` are values. Names of businesses, suppliers, files, labels and what a person
typed are data and are not translated. Shell words (Search, Chat, Inbox, Overview, Automations, Files, Vault, Usage,
Settings, Places, Needs you, More, Settled) already exist in the catalogs and are not repeated here.

### Sidebar, header and tabs

| English | Nederlands |
| --- | --- |
| Finance | Financiën |
| All businesses | Alle bedrijven |
| Add documents | Documenten toevoegen |
| Overview | Overzicht |
| Questions | Vragen |
| Documents | Documenten |
| Bank | Bank |
| Journal | Boekingen |
| Reports | Rapporten |
| Import | Importeren |

### 1 · Finance (Overview)

| English | Nederlands |
| --- | --- |
| Whombat keeps these books next to your accountant’s. It sends nothing to your bank, the tax office or anyone else. | Whombat houdt deze boekhouding bij naast die van je accountant. Er gaat niets naar je bank, de Belastingdienst of wie dan ook. |
| KVK {number} · VAT per quarter | KVK {number} · btw per kwartaal |
| VAT per month · VAT per year | btw per maand · btw per jaar |
| Questions for you | Vragen voor jou |
| Documents to check | Documenten om te controleren |
| Bank lines to book | Bankregels om te boeken |
| Draft bookings | Conceptboekingen |
| Differences to explain | Verschillen om uit te leggen |
| Nothing waits. | Er wacht niets. |
| Last closed month | Laatst afgesloten maand |
| Files officially | Doet de officiële aangifte |
| Your accountant | Je accountant |
| Waiting for a business | Wacht op een bedrijf |
| {n} documents (one: 1 document) | {n} documenten (één: 1 document) |
| Whombat can’t tell which business these are for. Choose one for each and they carry on. | Whombat kan niet zien voor welk bedrijf deze zijn. Kies er voor elk een, dan gaan ze verder. |
| Choose | Kiezen |
| Coming in | Binnenkomend |
| Read only: Whombat never sends, moves or marks mail | Alleen lezen: Whombat verstuurt, verplaatst of markeert nooit mail |
| Label {label} · both businesses | Label {label} · beide bedrijven |
| checked {n} min ago | {n} min geleden bekeken |
| Added by you | Door jou toegevoegd |
| Upload or drop on Documents | Uploaden of neerzetten bij Documenten |
| {n} today | {n} vandaag |

### 2 · Documents

| English | Nederlands |
| --- | --- |
| Drop invoices and receipts here | Zet facturen en bonnetjes hier neer |
| PDF or e-invoice (UBL), up to 20 MB each. Whombat reads them and finds the business. | Pdf of e-factuur (UBL), tot 20 MB per stuk. Whombat leest ze en zoekt het bedrijf erbij. |
| All · To do · Booked · Not an invoice | Alle · Te doen · Geboekt · Geen factuur |
| Supplier, number or amount | Leverancier, nummer of bedrag |
| Supplier or customer · Number · Date · Amount · Status · Business | Leverancier of klant · Nummer · Datum · Bedrag · Status · Bedrijf |
| Purchase invoice · Sales invoice · Credit note · Other | Inkoopfactuur · Verkoopfactuur · Creditnota · Overig |
| To check | Te controleren |
| Needs a business | Bedrijf nodig |
| Doesn’t add up | Klopt niet |
| Maybe a duplicate | Misschien dubbel |
| Can’t be read | Niet leesbaar |
| Booked | Geboekt |
| Not an invoice | Geen factuur |
| Not chosen yet | Nog niet gekozen |
| Show {n} more | Nog {n} tonen |

### 3 · Document (dossier)

| English | Nederlands |
| --- | --- |
| Documents (back) | Documenten |
| Purchase invoice · e-invoice and PDF · came in by mail, {date} | Inkoopfactuur · e-factuur en pdf · per mail binnengekomen, {date} |
| Purchase invoice · came in by mail, {date} | Inkoopfactuur · per mail binnengekomen, {date} |
| Purchase invoice · added by you, {date} | Inkoopfactuur · door jou toegevoegd, {date} |
| Approve and book | Goedkeuren en boeken |
| Not an invoice | Geen factuur |
| Same as another… | Zelfde als een andere… |
| More choices (button name on phones) | Meer keuzes |
| {file} · page {n} of {m} | {file} · pagina {n} van {m} |
| Open original | Origineel openen |
| Business | Bedrijf |
| Choose another | Ander kiezen |
| Why: the VAT id it’s billed to, {vatId}, is {business}’s. | Waarom: het btw-id op de factuur, {vatId}, is van {business}. |
| Which business is this for? | Voor welk bedrijf is dit? |
| It’s billed to “{name}”, a name both businesses use. There’s no VAT id or KVK number on it. | De factuur is gericht aan “{name}”, een naam die beide bedrijven gebruiken. Er staat geen btw-id of KVK-nummer op. |
| Choose | Kiezen |
| Read from the document | Gelezen uit het document |
| Edit | Wijzigen |
| Supplier | Leverancier |
| Supplier’s VAT id | Btw-id van de leverancier |
| Billed to | Gericht aan |
| Invoice number | Factuurnummer |
| Invoice date | Factuurdatum |
| Pay by | Betalen vóór |
| What for | Waarvoor |
| Amount without VAT | Bedrag zonder btw |
| VAT {rate} % | Btw {rate} % |
| Total | Totaal |
| Pay to | Betalen aan |
| UBL · PDF · You · {assistant} (markers) | UBL · PDF · Jij · {assistant} |
| Read from the e-invoice · Read from the PDF text · Filled in by you · Filled in by {assistant} (marker names) | Gelezen uit de e-factuur · Gelezen uit de tekst van de pdf · Door jou ingevuld · Door {assistant} ingevuld |
| Checks | Controles |
| {n} of {m} fine | {n} van {m} in orde |
| The lines add up to {amount} | De regels tellen op tot {amount} |
| VAT {rate} % of {base} is {vat} | {rate} % btw over {base} is {vat} |
| The total matches: {amount} | Het totaal klopt: {amount} |
| Pay-by date is {n} days after the invoice date | De betaaldatum ligt {n} dagen na de factuurdatum |
| The PDF and the e-invoice say the same | De pdf en de e-factuur zeggen hetzelfde |
| Not seen before from {supplier} | Nog niet eerder gezien van {supplier} |
| Not seen before | Nog niet eerder gezien |
| Booking | Boeking |
| {date} · {month} is open | {date} · {month} is open |
| Change | Wijzigen |
| Account · Description · Debit · Credit · VAT | Rekening · Omschrijving · Debet · Credit · Btw |
| High {rate} % (VAT code) | Hoog {rate} % |
| Balanced | In balans |
| Balanced: {amount} on each side (phone) | In balans: {amount} aan beide kanten |
| debit · credit (phone) | debet · credit |
| Whombat proposes the booking once you’ve chosen the business. | Whombat stelt de boeking voor zodra je het bedrijf hebt gekozen. |

Account names in the demo chart (template words, translated with the template): Office costs · Kantoorkosten; VAT to
claim back · Te vorderen btw; Suppliers to pay · Te betalen aan leveranciers; Customers to receive · Te ontvangen van
klanten; Bank · Bank; Bank costs · Bankkosten; Printing and paper · Drukwerk en papier; VAT to pay · Te betalen btw;
Share capital · Aandelenkapitaal; Retained profit · Ingehouden winst; Turnover · Omzet; Shares in {business} · Aandelen
in {business}; Current account {business} · Rekening-courant {business}.

### 4 · Questions

| English | Nederlands |
| --- | --- |
| Not chosen yet | Nog niet gekozen |
| Which business is this for? | Voor welk bedrijf is dit? |
| Whombat can’t tell from the invoice. Choose the business and it carries on. | Whombat kan het niet uit de factuur halen. Kies het bedrijf, dan gaat hij verder. |
| The amounts don’t add up | De bedragen kloppen niet |
| The lines and the total on the invoice differ. Check the numbers and correct them. | De regels en het totaal op de factuur verschillen. Controleer de bedragen en verbeter ze. |
| lines {amount}, total {amount} | regels {amount}, totaal {amount} |
| Is this a duplicate? | Is dit dubbel? |
| Same supplier, number and amount as an invoice that’s already here. | Zelfde leverancier, nummer en bedrag als een factuur die er al is. |
| like one from {date} | net als die van {date} |
| This document can’t be read | Dit document is niet te lezen |
| There’s no text in the PDF. Fill in the fields yourself, or ask {assistant}. | Er staat geen tekst in de pdf. Vul de velden zelf in, of vraag het {assistant}. |
| Open | Openen |

The other question reasons, in the same form (title, then the line):

| English | Nederlands |
| --- | --- |
| Which VAT applies? · The invoice doesn’t say which VAT applies. Choose it. | Welke btw hoort hierbij? · De factuur zegt niet welke btw geldt. Kies die. |
| Check these fields · Whombat isn’t sure it read these right. Check them. | Controleer deze velden · Whombat weet niet zeker of het deze goed las. Controleer ze. |
| Paid by another business · {business} paid this. The invoice stays where it is. | Betaald door een ander bedrijf · {business} heeft dit betaald. De factuur blijft waar hij is. |

### 5 · Bank

| English | Nederlands |
| --- | --- |
| {business} · Current account | {business} · Betaalrekening |
| Last statement · {from} – {to} | Laatste afschrift · {from} – {to} |
| Opening · Closing | Begin · Eind |
| Balanced | Sluit aan |
| Not balanced | Sluit niet aan |
| {amount} is missing between {date} and {date}. A statement may be missing: import it to fix this. | Tussen {date} en {date} ontbreekt {amount}. Misschien mist er een afschrift: importeer het om dit op te lossen. |
| Add a statement | Afschrift toevoegen |
| {n} to book | {n} te boeken |
| Lines to book | Te boeken |
| Date · From or to · Amount · Whombat proposes · Business | Datum · Van of naar · Bedrag · Whombat stelt voor · Bedrijf |
| Invoice {number} from {supplier} | Factuur {number} van {supplier} |
| Your invoice {number} | Jouw factuur {number} |
| Same amount and invoice number | Zelfde bedrag en factuurnummer |
| Bank costs ({account}) | Bankkosten ({account}) |
| Booked like this every month | Elke maand zo geboekt |
| Waits: that invoice has a question | Wacht: die factuur heeft een vraag |
| Waits: that invoice can’t be read | Wacht: die factuur is niet te lezen |
| No match yet | Nog niets gevonden |
| Book · Choose… · Open | Boeken · Kiezen… · Openen |
| Transfer · Bank costs (bank line words) | Overboeking · Bankkosten |

### 6 · Journal

| English | Nederlands |
| --- | --- |
| {n} entries · {n} draft waits | {n} boekingen · {n} concept wacht |
| New entry | Nieuwe boeking |
| No. · Date · Description and accounts · Debit · Credit | Nr. · Datum · Omschrijving en rekeningen · Debet · Credit |
| {customer} paid {invoice} | {customer} betaalde {invoice} |
| Bank costs {month} | Bankkosten {month} |
| Reverses {n} | Draait {n} terug |
| Reversed by {n} | Teruggedraaid door {n} |
| Why: {reason} | Waarom: {reason} |
| D · C (phone, after an amount) | D · C |

### 7 · Reports

| English | Nederlands |
| --- | --- |
| Trial balance | Saldibalans |
| Open invoices | Openstaande facturen |
| VAT return | Btw-aangifte |
| Compared with accountant | Vergeleken met accountant |
| {date} – {date} · Q{n} {year} · On {date} | {date} – {date} · K{n} {year} · Op {date} |
| Account · Debit · Credit | Rekening · Debet · Credit |
| Balanced | In balans |
| Click an account to see its lines. Export as CSV from ⋯. | Klik op een rekening om de regels te zien. Exporteren als CSV via ⋯. |
| Customers owe you | Klanten moeten jou betalen |
| You owe | Jij moet betalen |
| Due {date} | Vervalt {date} |
| {n} days late | {n} dagen te laat |
| Part paid · {amount} of {amount} | Deels betaald · {amount} van {amount} |
| {n} lines to review | {n} regels om na te kijken |
| The return isn’t complete until you’ve decided these | De aangifte is pas compleet als je hierover hebt beslist |
| No VAT on the invoice. Is it exempt, or missing? | Geen btw op de factuur. Is die vrijgesteld, of ontbreekt hij? |
| Car lease: part of it may be private use | Autolease: een deel kan privégebruik zijn |
| Choose VAT | Btw kiezen |
| VAT return, Q{n} {year} | Btw-aangifte, K{n} {year} |
| Due {date} · your accountant files it | Uiterlijk {date} · je accountant doet de aangifte |
| Box · What · Turnover · VAT | Rubriek · Wat · Omzet · Btw |
| 1a Sales at 21 % | 1a Verkopen tegen 21 % |
| 1b Sales at 9 % | 1b Verkopen tegen 9 % |
| 1c Sales at other rates | 1c Verkopen tegen andere tarieven |
| 1d Private use | 1d Privégebruik |
| 1e Sales at 0 % or not taxed here | 1e Verkopen tegen 0 % of niet bij jou belast |
| 2a VAT moved to you (reverse charge) | 2a Btw naar jou verlegd |
| 3a Goods sold to countries outside the EU | 3a Goederen naar landen buiten de EU |
| 3b Goods and services to EU countries | 3b Goederen en diensten naar EU-landen |
| 3c Distance and installation sales in the EU | 3c Afstandsverkopen en installaties in de EU |
| 4a From countries outside the EU | 4a Uit landen buiten de EU |
| 4b From EU countries | 4b Uit EU-landen |
| 5a VAT you owe | 5a Btw die je moet betalen |
| 5b VAT you can claim back | 5b Btw die je terugvraagt |
| 5c Subtotal | 5c Subtotaal |
| 5d Small business reduction | 5d Vermindering kleine ondernemers |
| 5e Estimate from an earlier return | 5e Schatting eerdere aangifte |
| 5f Estimate in this return | 5f Schatting deze aangifte |
| 5g To pay | 5g Te betalen |
| Whole euros, as on the return: what you owe rounded down, what you claim back rounded up. | Hele euro’s, zoals op de aangifte: wat je betaalt naar beneden afgerond, wat je terugvraagt naar boven. |
| {n} differences to explain. The accountant’s figures came from {file}, imported {date}. | {n} verschillen om uit te leggen. De cijfers van je accountant komen uit {file}, geïmporteerd op {date}. |
| Per box, whole euros | Per rubriek, hele euro’s |
| Accounts · Balance on {date} | Rekeningen · Saldo op {date} |
| Whombat · Accountant · Difference | Whombat · Accountant · Verschil |
| Explain | Uitleggen |
| Follows from {box} | Volgt uit {box} |
| Explained | Uitgelegd |

### 8 · Import

| English | Nederlands |
| --- | --- |
| What are you bringing in? | Wat wil je importeren? |
| Audit file | Auditfile |
| Your accountant’s books: opening balance, open invoices and totals per month. | De boekhouding van je accountant: beginbalans, openstaande facturen en totalen per maand. |
| Opening balance | Beginbalans |
| The balance of each account on your start date. | Het saldo van elke rekening op je startdatum. |
| Bank statement | Bankafschrift |
| The statement file you download from your bank. | Het afschriftbestand dat je bij je bank downloadt. |
| Payroll journal | Loonjournaal |
| The totals of each pay run, from your payroll provider. | De totalen per verloning, van je salarisverwerker. |
| Accountant’s VAT figures | Btw-cijfers van je accountant |
| The return as your accountant filed it, to compare. | De aangifte zoals je accountant die deed, om te vergelijken. |
| {size} · for {business}, found from the account number in the file | {size} · voor {business}, gevonden via het rekeningnummer in het bestand |
| Choose another file | Ander bestand kiezen |
| Before you import | Voordat je importeert |
| Nothing has changed yet | Er is nog niets veranderd |
| {from} – {to} · {n} lines, {m} new | {from} – {to} · {n} regels, {m} nieuw |
| Opening · Money in · Money out · Closing | Begin · Erbij · Eraf · Eind |
| same as the last statement | gelijk aan het vorige afschrift |
| {n} lines | {n} regels |
| adds up | klopt |
| {n} lines were imported before | {n} regels waren al geïmporteerd |
| From {file} on {date}. They’re skipped. | Uit {file} op {date}. Die worden overgeslagen. |
| Import {n} lines | {n} regels importeren |
| Cancel | Annuleren |
| Earlier imports | Eerdere imports |
| {kind} · {business} | {kind} · {business} |
| {n} boxes · {n} lines · opening balance, {n} months | {n} rubrieken · {n} regels · beginbalans, {n} maanden |
| {date} · done | {date} · klaar |

### 9 · Settings → Finance, and one business

| English | Nederlands |
| --- | --- |
| Settings (back) | Instellingen |
| Finance | Financiën |
| Books for your businesses, next to your accountant’s. Only you see them. | Boekhouding voor je bedrijven, naast die van je accountant. Alleen jij ziet die. |
| Keep books in Whombat | Boekhouden in Whombat |
| Turn it off to hide Finance. Nothing is deleted. | Zet het uit om Financiën te verbergen. Er wordt niets verwijderd. |
| This Whombat’s disk isn’t encrypted. Your books and payroll files are stored on it as they are, so keep the box somewhere safe. | De schijf van deze Whombat is niet versleuteld. Je boekhouding en loonbestanden staan er zoals ze zijn, dus zet de box op een veilige plek. |
| Businesses | Bedrijven |
| {form} · KVK {number} · VAT per quarter | {form} · KVK {number} · btw per kwartaal |
| Add a business | Bedrijf toevoegen |
| Accounts | Grootboekrekeningen |
| The list of accounts each business books to. | De rekeningen waarop elk bedrijf boekt. |
| Small business (RGS) · {n} accounts · since {date} | Klein bedrijf (RGS) · {n} rekeningen · sinds {date} |
| Edit · Change | Wijzigen · Wijzigen |
| Bank accounts | Bankrekeningen |
| {business} · Current account · books to {account} | {business} · Betaalrekening · boekt op {account} |
| Add a bank account | Bankrekening toevoegen |
| Mail | Mail |
| Whombat only reads these. It never sends, moves or marks mail. | Whombat leest deze alleen. Het verstuurt, verplaatst of markeert nooit mail. |
| Label {label} · both businesses · from {date} | Label {label} · beide bedrijven · vanaf {date} |
| Add a mailbox | Mailbox toevoegen |
| Months | Maanden |
| A closed month can’t change. Reopen one only with a reason. | Een afgesloten maand verandert niet meer. Heropen er alleen een met een reden. |
| Closed up to {month} | Afgesloten tot en met {month} |
| Close {month} | {month} afsluiten |
| {month} · reopened | {month} · heropend |
| {month} is open again | {month} is weer open |
| Reopened {date}: “{reason}” | Heropend op {date}: “{reason}” |
| Close again | Weer afsluiten |
| Reopen a month… | Maand heropenen… |
| Finance (back) | Financiën |
| The business | Het bedrijf |
| Legal name | Statutaire naam |
| As registered with the KVK. | Zoals ingeschreven bij de KVK. |
| Short name | Korte naam |
| Shown in lists. | Zo heet het in lijsten. |
| Legal form | Rechtsvorm |
| Country · Netherlands | Land · Nederland |
| KVK number | KVK-nummer |
| Former names | Vroegere namen |
| Until {date} · old invoices in this name still come here | Tot {date} · oude facturen op deze naam komen nog steeds hier |
| Remove | Verwijderen |
| Add a former name | Vroegere naam toevoegen |
| VAT | Btw |
| VAT id | Btw-id |
| The one on your invoices. | Het nummer op je facturen. |
| VAT tax number | Omzetbelastingnummer |
| The one on letters from the tax office. | Het nummer op brieven van de Belastingdienst. |
| VAT return every | Btw-aangifte elke |
| Month · Quarter · Year | Maand · Kwartaal · Jaar |
| Books | Boekhouding |
| Currency · Euro (EUR) | Valuta · Euro (EUR) |
| Year starts in · January | Boekjaar begint in · januari |
| Books start on | Boekhouding begint op |
| Whombat books from this day. What came before is the opening balance. | Whombat boekt vanaf deze dag. Wat ervoor kwam is de beginbalans. |
| Who files officially | Wie doet de officiële aangifte |
| Whombat never files anything itself. | Whombat doet zelf nooit aangifte. |
| Your accountant | Je accountant |
| Their figures are the ones to compare with | Met hun cijfers vergelijk je |
| You, from these books | Jij, vanuit deze boekhouding |
| Someone else | Iemand anders |
| Save · Cancel | Opslaan · Annuleren |

### 10 · Inbox

One item per business (or “not chosen yet”) and reason. The body names the business when there is one; never an
amount, supplier, invoice number or account number.

| English | Nederlands |
| --- | --- |
| {n} documents need a business (one: 1 document needs a business) | {n} documenten hebben een bedrijf nodig (één: 1 document heeft een bedrijf nodig) |
| Whombat can’t tell which business they’re for. | Whombat kan niet zien voor welk bedrijf ze zijn. |
| {n} documents can’t be read | {n} documenten zijn niet te lezen |
| {n} invoices don’t add up | {n} facturen kloppen niet |
| {n} invoices may be duplicates | {n} facturen zijn misschien dubbel |
| {n} invoices need their VAT | {n} facturen missen hun btw |
| For {business}. | Voor {business}. |
| Finance · Opened {time} | Financiën · Geopend {time} |
| Open | Openen |
| Finance needs you (push title) | Financiën heeft je nodig |
