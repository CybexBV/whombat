# Whombat Finance · design mocks

`index.html` is the visual and copy reference for Finance on the web. It is one standalone file, like
`../servers-connections/`: the tokens inlined as light and dark variables, a mock bar (screen, theme, width 1440 or
390) and numbered notes under the frame. Open it in a browser; an address such as
`index.html?screen=reports&report=vat&theme=dark&width=phone` opens one state directly (`&shot=1` hides the mock’s
own chrome, which is how the pictures were taken). Short forms: `screen=reports-pl` (also `-vat`, `-open`,
`-trial`, `-bookings`, `-compare`) and `screen=document-choose`; `&menu=add` or `&menu=picker` opens the header’s
Add menu or business picker, `&from=documents` opens a document page as from Documents, `&boxes=1` unfolds the VAT
return’s empty boxes.

The shell is the final design’s (`../council-ui-2026-11/16-final/SHELL.md`), with Finance added. Everything in the
frame uses `@whombat/tokens` colours, radii and type; the only fixed colours are the human avatar tone and the PDF
page, which is drawn light in both themes because it stands for the document’s own picture.

The world is made up: Voorbeeld Holding B.V. (books since 1 Jan 2026) and Example Trading B.V. (books since 1 Jan
2027, its first year), suppliers named Acme, Voorbeeld or Example, test IBANs, VAT ids in `NL0000999…` and addresses
in “Voorbeeldstraat 1, 1234 AB Utrecht”. “Today” is Wednesday 14 April 2027, two weeks after the first quarter. The
assistant appears by its default name, Dusty; in the product it is `{assistant}`.

## Pictures

Taken with Playwright’s Chromium from `index.html?…&shot=1` at a 1440 × 900 viewport (390 × 844 for the phone). A
screen longer than that is taken whole, so every picture shows the full screen.

Desktop, both themes (`<screen>-desktop-light.png`, `<screen>-desktop-dark.png`): `finance` (Overview),
`finance-add` (the Add menu open), `todo`, `todo-picker` (the business picker open on To do), `documents`,
`document` (ready to approve, opened from To do), `document-choose` (which business?), `bank`, `reports-pl`,
`reports-vat`, `reports-open`, `reports-trial` (Balances), `reports-bookings` (All bookings), `reports-compare`
(With your accountant), `import`, `settings`, `business`, `inbox`.

Phone width, both themes (`<screen>-phone-<theme>.png`): `finance`, `todo`, `document`, `document-choose`, `inbox`.

## Decisions taken in this mock

| # | Decision |
| --- | --- |
| 1 | Finance sits in the sidebar after Automations, only when it is on. Files · Vault · Usage stay together and Settings stays last. Dutch place name: Financiën. |
| 2 | The screens say “business” (bedrijf), the word an owner uses. Code, contracts and decisions keep “administration”. |
| 3 | Finance is one place with five tabs: Overview, To do, Documents, Bank, Reports. Import is a page without a tab (header and tabs stay, no tab is current, “‹ Finance” leads back). A document’s page opens under To do (“‹ To do”) or Documents (“‹ Documents”), whichever it came from. |
| 4 | One business picker, always in the header, filters every tab; no tab has a picker of its own. On Reports and Import it has no “All businesses” and always shows one business. “Waiting for a business” is one of its choices on To do and Documents only, when something waits for one. |
| 5 | Shadow mode is one quiet line, last on Overview, said once. No banner and no colour. |
| 6 | On the document page the title row ends with Not an invoice (a quiet button), ⋯ (Same as another… and the rest) and Approve and book, the one filled button, last, with “↵”: Enter approves when nothing editable has focus. Choose another sits on the Business card. |
| 7 | When Whombat can’t choose the business, the document page’s Business card becomes the question, with the businesses as choices, and there is no booking yet. |
| 8 | Each field read from a document carries one marker: UBL, PDF, You or the assistant’s name. Clicking a field lights up where it sits on the original. |
| 9 | Amounts follow the page’s language (`formatLocaleCurrency`): €1,391.50 in English, €1.391,50 in Dutch, minus as “−” before the €. VAT return boxes, the VAT hero and the Overview tiles are whole euros, except “In the bank”, which keeps its cents; everything else shows cents. |
| 10 | Everything that waits for the owner is one To do list, one row per thing. From the top: what can’t wait, open (a bank link that needs the owner, a VAT return due within two weeks or overdue); one line of what comes up (“3 things to set up · Q4 return due 31 Jan, 9 things before it”), each part opening its rows; Ready to book with Book all; the grouped work, each section folded to its heading and count (“47 suppliers · 161 invoices”), opened showing five cards and “Show all {n}”, and staying open on that browser once opened; then Questions for you and Needs a look, inside each the oldest first. A question about a document or bank line hides that thing’s own row and draft. The Inbox gets one item per business and reason, and its Open lands on To do. *One at a time* (and Start on Overview) walks To do one card at a time: “{i} of about {n} · about {m} minutes left” (a payment group counted once), the main answer and at most two likely others as big buttons with the rest under More answers, Skip and Back, and “All done for now” with what is left for later. |
| 11 | The Finance Inbox item is an ordinary needs-you row: title, one line, “Finance · Opened 09:12”, Open, and Settle under More. No amounts, suppliers or numbers, in the row or a push. |
| 12 | The disk note lives on Settings → Finance only, as a grey info note. Nothing is refused or repeated elsewhere. |
| 13 | Settings → Finance shows calm sections, not separate pages: Businesses (each opens its form), Bank accounts, Where invoices arrive, Reading photos and scans with AI, and one closed For your accountant section holding accountant imports, Accounts (chart and roles) and Months. |
| 14 | Phone width works: the tabs become a segmented row of four, Overview · To do {n} · Bank · More (Documents, Reports, Import); the header is the title and Add. To do’s rows become cards (title and amount on one line, the sub line, the main button filling the width beside a 44 px ⋯, 44 px high). The walk’s buttons fill the width. Tables become rows and the original sits above the fields. The phone app gets only the Inbox item; its Open lands on the web screen. |
| 15 | Add is the header’s one filled button and opens a menu: Invoices or receipts (the file picker) and A bank statement (Import with the bank statement chosen). Accountant and setup imports live under Settings → Finance → For your accountant, the guided start (`/finance/setup`) and To do’s setup rows. Add documents stays as the drop zone’s own button on Documents. |
| 16 | Overview starts with one wait bar: how many things wait (the same number as To do’s tab: rows and cards, each once), a pill per non-empty section and how many documents are still being read, with Start walking To do one card at a time. With nothing waiting it is a calm row, “Nothing waits for you.” |
| 17 | Overview puts one three-part money picture row above the business cards (Yours to spend, Keep aside, Coming in, with *Why?* unfolding the sum and Coming in opening Open invoices). Under Yours to spend a warning line names what the figure leaves out (a business without a bank balance, accounts without statements) with *Add statements*; an old balance's day sits right beside the figure in the warning colour, and the figure drops its cents. Each business card opens with *Complete up to {day}* (or its one-line blocker), four one-line tiles (In the bank — showing “No euro balance” and the foreign balance when only foreign accounts exist — Result this year, VAT this period, Owed to you · you owe, with long small print folded behind *Why?*), Keep aside for tax (with *Tax bills* and rough estimates labelled), a *Ready for your accountant* checklist (*Ready to file* for an owner who files from these books) with a visible *Download package* button when a return is due within 30 days, and last closed month and who files. |
| 18 | *Where invoices arrive* (the mailboxes Finance reads) sits on Overview below the businesses. Documents that wait for a business are rows in To do (and a choice in the picker), not a card on Overview. |
| 19 | To do’s rows carry a kind on the left in mono capitals (INVOICE, CREDIT NOTE, RECEIPT, BANK, BOOKING, ACCOUNTANT, DOCUMENT), the amount right-aligned in cents, and on the right one main button, its likeliest answer, with ⋯ (“More answers for {row}”) holding the rest; focus goes into its menu, the arrow keys move between answers and Escape returns to ⋯. A payment waiting for its invoice keeps Add the invoice as that button. A business choice shows the business Whombat thinks likely as that button, else one “Choose…” listing every business. A row’s title opens its page when it has one. The Bank tab’s payments have the same buttons. |
| 20 | The document page’s right column starts with How Whombat books this: the lines in plain words by name (their codes only with Show account numbers in Settings → Finance), the line to pay or receive under a rule, who proposed it, the payment it will be matched with (green dot) and the four checks as chips. From To do it shows “{i} of {n}” with ‹ › through To do’s documents, and Approve and book opens the next one. |
| 21 | Reports has four top-level views in one segmented row (a select at phone width), with the period picker, a visible *Download package* button and ⋯ (CSV) at its right: Profit and loss (omitting €0.00 lines), VAT return, Open invoices (Money coming in and Bills to pay), and *For your accountant* (sub-views: Accountant’s list, Account totals, All bookings, With your accountant, and Opgaaf ICP only for a business with EU B2B sales). The business comes from the header. |
| 22 | The VAT return starts with the answer (To pay or To claim back, VAT on sales, VAT to claim back), then the *Ready for your accountant* checklist with a visible *Download package* button, *Mark as filed* (folding the debit/credit settlement table behind *Accounting details*), lines to decide first, boxes with an amount plus 5g, and threshold cards only from 70 % of a limit or once crossed. |
| 23 | A draft’s name tells an invoice from its payment: “Invoice from Acme Supplies B.V. · 2027-0412” and “Paid Acme Supplies B.V. · 2027-0412”. Bank and All bookings use the same names. On Bank, a line whose invoice still waits says “Probably invoice {number}, which waits for you” as a link to it. |

## Plain words (the glossary)

The owner’s screens speak to someone who isn’t a bookkeeper. Reports’ accountant views, the chart in Settings, the
Journal and exports keep the exact terms. “Book”, “Ready to book” and “Boeken” stay: owners know them. Accounts show
by name only; Settings → Finance has *Show account numbers* (per browser, off by default) for those who want the codes.

| Bookkeeping term | On the owner’s screens | Nederlands |
| --- | --- | --- |
| ledger account | category | categorie |
| VAT code | how VAT is counted | hoe de btw telt |
| suspense / Vraagposten / for the accountant | To sort out with your accountant | Uitzoeken met je accountant |
| Decide later hint | It waits in To do until you decide. | Het wacht in Te doen tot je kiest. |
| current account (owner ↔ BV) | money between you and {business} | geld tussen jou en {business} |
| current account (bank name placeholder) | Business account | Zakelijke rekening |
| opening balance | starting figures | beginstand |
| audit file (XAF) | your accountant’s export (auditfile) | export van je accountant (auditfile) |
| earlier returns | VAT returns already filed | al ingediende btw-aangiftes |
| Balances (trial balance) | Account totals | Saldi per categorie |
| draft (Whombat’s proposal) | suggestion | voorstel |
| Draft answer | Use this answer | Dit antwoord gebruiken |
| Quick answer… / Choose… | Something else… | Iets anders… |
| Not to book | Leave out of the books | Niet in de boeken |
| What gets booked | How Whombat books this | Zo boekt Whombat dit |
| reverse charge | VAT shifted to you | btw verlegd naar jou |
| Assessments | Tax bills | Aanslagen |
| BANK (a payment row’s chip; a bank link’s rows keep BANK) | PAYMENT | BETALING |
| box 5g | To pay / To claim back | Te betalen / Terug te krijgen |
| the owner’s accountant | your accountant | je accountant (never *boekhouder*) |
| KOR | the small-business scheme (KOR) | de kleineondernemersregeling (KOR) |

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
| Waiting for a business (picker, on To do and Documents) | Wacht op een bedrijf |
| Add | Toevoegen |
| Invoices or receipts | Facturen of bonnetjes |
| A bank statement | Een bankafschrift |
| Set up (while setup steps are open) | Instellen |
| Overview | Overzicht |
| To do | Te doen |
| Documents | Documenten |
| Bank | Bank |
| Reports | Rapporten |
| More (phone: Documents, Reports, Import) | Meer |
| Import | Importeren |

### 1 · Finance (Overview)

| English | Nederlands |
| --- | --- |
| {n} things wait for you (one: 1 thing waits for you) | Er wachten {n} dingen op je (één: Er wacht 1 ding op je) |
| {n} ready to book | {n} klaar om te boeken |
| {n} need a choice (one: 1 needs a choice) | {n} wachten op je keuze (één: 1 wacht op je keuze) |
| {n} need a look (one: 1 needs a look) | {n} om even naar te kijken (één: 1 om even naar te kijken) |
| {n} documents are still being read (one: 1 document is still being read) | {n} documenten worden nog gelezen (één: 1 document wordt nog gelezen) |
| Start | Beginnen |
| Nothing waits for you. | Er wacht niets op je. |
| KVK {number} · VAT per quarter | KVK {number} · btw per kwartaal |
| VAT per month · VAT per year | btw per maand · btw per jaar |
| In the bank | Op de bank |
| On {day} | Op {day} |
| · {n} accounts | · {n} rekeningen |
| From the books, no statement yet | Uit de boekhouding, nog geen afschrift |
| {amount} unexplained: a statement may be missing | {amount} onverklaard: misschien mist er een afschrift |
| No bank account yet (a link to Settings → Finance) | Nog geen bankrekening |
| Result this year | Resultaat dit jaar |
| {from} – {to} | {from} – {to} |
| · {amount} more than last year | · {amount} meer dan vorig jaar |
| · {amount} less than last year | · {amount} minder dan vorig jaar |
| VAT this quarter · VAT this month · VAT this year | Btw dit kwartaal · Btw deze maand · Btw dit jaar |
| To pay so far · due {day} | Tot nu toe te betalen · uiterlijk {day} |
| To claim back so far · due {day} | Tot nu toe terug te vragen · uiterlijk {day} |
| · {n} lines to decide (one: · 1 line to decide) | · {n} regels om over te beslissen (één: · 1 regel om over te beslissen) |
| Owed to you · you owe | Te ontvangen · te betalen |
| {n} customers · {m} suppliers (one: 1 customer · 1 supplier; a side with none is left out) | {n} klanten · {m} leveranciers (één: 1 klant · 1 leverancier) |
| Nothing open (nobody owes or is owed) | Niets open |
| Last closed month: {month} | Laatst afgesloten maand: {month} |
| No month closed yet | Nog geen maand afgesloten |
| Files officially: {filer} | Doet de officiële aangifte: {filer} |
| Your accountant | Je accountant |
| Where invoices arrive | Waar facturen binnenkomen |
| Read only: Whombat never sends, moves or marks mail | Alleen lezen: Whombat verstuurt, verplaatst of markeert nooit mail |
| Label {label} · both businesses | Label {label} · beide bedrijven |
| checked {n} min ago | {n} min geleden bekeken |
| Added by you | Door jou toegevoegd |
| Upload or drop on Documents | Uploaden of neerzetten bij Documenten |
| {n} today | {n} vandaag |
| Whombat keeps these books next to your accountant’s. It sends nothing to your bank, the tax office or anyone else. | Whombat houdt deze boekhouding bij naast die van je accountant. Er gaat niets naar je bank, de Belastingdienst of wie dan ook. |

### 2 · To do

| English | Nederlands |
| --- | --- |
| Ready to book | Klaar om te boeken |
| Checked and balanced. Book them one by one or all at once. | Gecontroleerd en in balans. Boek ze een voor een of allemaal tegelijk. |
| Book all {n} | Alle {n} boeken |
| Booked {k} of {n}. {name} couldn’t be booked: {reason} | {k} van {n} geboekt. {name} kon niet worden geboekt: {reason} |
| Book | Boeken |
| Paid {party} (bank line, money out) | Betaald aan {party} |
| From {party} (bank line, money in) | Van {party} |
| {day} · pays invoice {number} | {day} · betaalt factuur {number} |
| {day} · booked like this every month | {day} · elke maand zo geboekt |
| {day} · {description} | {day} · {description} |
| {party} · {number} | {party} · {number} |
| {account} · all checks pass · {business} | {account} · alle controles in orde · {business} |
| {day} · made by you · made by {assistant} · made by Whombat | {day} · door jou gemaakt · door {assistant} gemaakt · door Whombat gemaakt |
| Questions for you | Vragen voor jou |
| Answer each one in its row. | Beantwoord ze meteen in de rij. |
| Which business is this for? | Voor welk bedrijf is dit? |
| Probably {business}. | Waarschijnlijk {business}. |
| Choose… | Kiezen… |
| Same supplier, number and amount as one from {day}. A copy? | Zelfde leverancier, nummer en bedrag als die van {day}. Een kopie? |
| Yes, a copy | Ja, een kopie |
| No, keep both | Nee, allebei houden |
| Do the fields read from it look right? | Kloppen de velden die eruit gelezen zijn? |
| Looks right | Klopt |
| {day} · What was this for? No invoice fits it. | {day} · Waar was dit voor? Er past geen factuur bij. |
| Make a booking | Boeking maken |
| Not to book | Niet boeken |
| Needs a look | Even naar kijken |
| Open these when you have a minute. | Open deze als je even tijd hebt. |
| {day} · probably invoice {number}, which waits for you | {day} · waarschijnlijk factuur {number}, die op je wacht |
| Can’t be booked yet: {problem} | Kan nog niet worden geboekt: {problem} |
| {period} differs from your accountant’s | {period} wijkt af van die van je accountant |
| {what}: {difference} | {what}: {difference} |
| {what} in your books · {what} on your VAT return (the side a difference is on) | {what} in je boekhouding · {what} op je btw-aangifte |
| Open | Openen |
| INVOICE · CREDIT NOTE · RECEIPT · BANK · BOOKING · ACCOUNTANT · DOCUMENT (kinds) | FACTUUR · CREDITNOTA · BONNETJE · BANK · BOEKING · ACCOUNTANT · DOCUMENT |
| Show {n} more | Nog {n} tonen |
| Nothing waits for you. | Er wacht niets op je. |
| Show everything (when an Inbox item opened one reason) | Alles tonen |
| More answers (the walk’s menu) | Meer antwoorden |
| More answers for {row} (⋯, for screen readers) | Meer antwoorden voor {row} |
| What was this for? (a payment’s main button) | Waar was dit voor? |
| Pays invoice {number} | Betaalt factuur {number} |
| Coming up (the line’s label for screen readers) | Wat eraan komt |
| {n} things to set up | {n} dingen om in te stellen |
| {period} return due {day}, {n} things before it · nothing before it | aangifte {period} uiterlijk {day}, nog {n} dingen ervoor · niets meer ervoor |
| {business}: {period} return due {day} | {business}: aangifte {period} uiterlijk {day} |
| Show · Hide (a folded section) | Tonen · Verbergen |
| {n} suppliers · {n} invoices · {n} groups · {n} documents | {n} leveranciers · {n} facturen · {n} groepen · {n} documenten |
| Which business? (the groups’ section) | Voor welk bedrijf? |
| Show all {n} · Show fewer | Alle {n} tonen · Minder tonen |
| One at a time | Eén voor één |
| {i} of about {n} · about {m} minutes left | {i} van ongeveer {n} · nog ongeveer {m} minuten |
| Skip · Back · Back to the list | Overslaan · Terug · Terug naar de lijst |
| Getting your questions ready… | Je vragen worden klaargezet… |
| {n} ready to book · Checked and balanced. One press books them all. · and {n} more | {n} klaar om te boeken · Gecontroleerd en in balans. Met één druk boek je ze allemaal. · en nog {n} |
| All done for now · Nothing else needs you right now. | Alles gedaan voor nu · Verder heeft niets je nu nodig. |
| Left for later · You skipped {n}. · Go through the skipped ones | Voor later · Je hebt er {n} overgeslagen. · De overgeslagen doorlopen |
| {n} sales invoices wait for their payment. A later bank statement will show them. | {n} verkoopfacturen wachten op hun betaling. Een later bankafschrift laat ze zien. |
| {n} purchases wait while Whombat looks up when their emails came in. | {n} aankopen wachten terwijl Whombat opzoekt wanneer de mails binnenkwamen. |

A question’s row in Needs a look says its reason in the words below (title, then the line), with the values that
explain it (`lines {amount}, total {amount}` · `regels {amount}, totaal {amount}`; `like one from {date}` ·
`net als die van {date}`):

| English | Nederlands |
| --- | --- |
| Which business is this for? · Whombat can’t tell from the invoice. Choose the business and it carries on. | Voor welk bedrijf is dit? · Whombat kan het niet uit de factuur halen. Kies het bedrijf, dan gaat hij verder. |
| The amounts don’t add up · The lines and the total on the invoice differ. Check the numbers and correct them. | De bedragen kloppen niet · De regels en het totaal op de factuur verschillen. Controleer de bedragen en verbeter ze. |
| Is this a duplicate? · Same supplier, number and amount as an invoice that’s already here. | Is dit dubbel? · Zelfde leverancier, nummer en bedrag als een factuur die er al is. |
| This document can’t be read · There’s no text in the PDF. Fill in the fields yourself, or ask {assistant}. | Dit document is niet te lezen · Er staat geen tekst in de pdf. Vul de velden zelf in, of vraag het {assistant}. |
| Which VAT applies? · The invoice doesn’t say which VAT applies. Choose it. | Welke btw hoort hierbij? · De factuur zegt niet welke btw geldt. Kies die. |
| Check these fields · Whombat isn’t sure it read these right. Check them. | Controleer deze velden · Whombat weet niet zeker of het deze goed las. Controleer ze. |
| Paid by another business · {business} paid this. The invoice stays where it is. | Betaald door een ander bedrijf · {business} heeft dit betaald. De factuur blijft waar hij is. |

**A party’s waiting payments, the owner’s rules and money in** (from session minor 107; `PaymentGroups.tsx`). Each
group is a card in To do’s card slot, after the suppliers’ and businesses’ cards, with three of its payments, a tick
on each once opened, the party’s last answer as its one button and the answer dialog behind the other, and on a group
of money out “Also for new payments from {name}” (money in offers it in the dialog, beside an answer that can be one); the quiet
lines sit under the groups. A waiting payment’s row adds what Whombat knows to its line. The answer dialog has two
answers for money in.

| English | Nederlands |
| --- | --- |
| {name} · {n} payments · {total} · {months} | {name} · {n} betalingen · {total} · {months} |
| One answer for all of them. | Eén antwoord voor allemaal. |
| Untick the ones that are different. (only while the ticks show) | Vink uit wat anders is. |
| Show all {n} · Choose which · Close the list | Toon alle {n} · Kies welke · Lijst sluiten |
| What were these for? · Something else… | Waar waren deze voor? · Iets anders… |
| Also for new payments from {name} | Ook voor nieuwe betalingen van {name} |
| Whombat books them by itself. You see them on To do and can undo each one. | Whombat boekt ze dan zelf. Je ziet ze in Te doen en kunt ze een voor een terugdraaien. |
| {n} payments weren’t answered and stay in To do: | {n} betalingen zijn niet beantwoord en blijven in Te doen: |
| {shop} · card · {day} {time} | {shop} · pin · {day} {time} |
| Last time: {answer} | Vorige keer: {answer} |
| Probably a {name} invoice | Waarschijnlijk een factuur van {name} |
| No invoice from {name} for this payment yet | Nog geen factuur van {name} voor deze betaling |
| Add the invoice (main) · There is no invoice · To sort out with my accountant (under ⋯) | Factuur toevoegen · Er is geen factuur · Uitzoeken met mijn accountant |
| Your rule says {answer}, but this one is much larger | Je regel zegt {answer}, maar deze is veel hoger |
| Your rules booked {n} payments since {day} · See them | Je regels boekten {n} betalingen sinds {day} · Bekijken |
| {n} payments wait for their invoice | {n} betalingen wachten op hun factuur |
| Booked by your rules · Undo puts a payment back in To do. Your rule stays. | Geboekt door je regels · Terugdraaien zet een betaling terug in Te doen. Je regel blijft. |
| Undo · Taken back | Terugdraaien · Teruggedraaid |
| What was this for? · Use this answer | Waar was dit voor? · Dit antwoord gebruiken |
| A customer paid (the invoice isn’t in Whombat) · Booked as turnover. Choose the VAT on it. | Een klant betaalde (de factuur staat niet in Whombat) · Geboekt als omzet. Kies de btw erop. |
| 21 % · 9 % · 0 % · I don’t know · Your accountant sorts it out. | 21 % · 9 % · 0 % · Weet ik niet · Je accountant zoekt het uit. |
| A refund from a supplier · Booked back on a category, without VAT. Your accountant checks it. | Geld terug van een leverancier · Terug op een categorie, zonder btw. Je accountant kijkt het na. |

### 3 · Documents

| English | Nederlands |
| --- | --- |
| Drop invoices and receipts here | Zet facturen en bonnetjes hier neer |
| Add documents (the drop zone’s button) | Documenten toevoegen |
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

### 4 · Document (dossier)

| English | Nederlands |
| --- | --- |
| To do (back, when opened from To do) | Te doen |
| Documents (back) | Documenten |
| {i} of {n} | {i} van {n} |
| Previous in To do · Next in To do (button names) | Vorige in Te doen · Volgende in Te doen |
| Purchase invoice · e-invoice and PDF · {business} · came in by mail, {date} | Inkoopfactuur · e-factuur en pdf · {business} · per mail binnengekomen, {date} |
| Purchase invoice · came in by mail, {date} (no business yet) | Inkoopfactuur · per mail binnengekomen, {date} |
| Purchase invoice · {business} · added by you, {date} | Inkoopfactuur · {business} · door jou toegevoegd, {date} |
| Approve and book ↵ | Goedkeuren en boeken ↵ |
| Not an invoice | Geen factuur |
| Same as another… (under ⋯) | Zelfde als een andere… |
| More choices (⋯ button name) | Meer keuzes |
| {file} · page {n} of {m} | {file} · pagina {n} van {m} |
| Open original | Origineel openen |
| How Whombat books this | Zo boekt Whombat dit |
| Like {party}’s earlier invoices | Zoals de eerdere facturen van {party} |
| Proposed by {assistant} | Voorgesteld door {assistant} |
| Made by you | Door jou gemaakt |
| Proposed by Whombat | Voorgesteld door Whombat |
| Change | Wijzigen |
| To pay {party} | Te betalen aan {party} |
| To receive from {party} | Te ontvangen van {party} |
| Whombat makes the booking once the fields look right. | Whombat maakt de boeking zodra de velden kloppen. |
| Looks right | Klopt |
| Once you’ve chosen the business, Whombat suggests how to book it. (no Looks right while the business is asked) | Zodra je het bedrijf hebt gekozen, stelt Whombat voor hoe het geboekt wordt. |
| Read from the invoice · Read from the receipt (the checks before a booking exists) | Gelezen uit de factuur · Gelezen uit de bon |
| Change the booking (the plain form’s title) | Boeking wijzigen |
| Category · Choose a category | Categorie · Kies een categorie |
| How VAT is counted | Hoe de btw telt |
| 21 % VAT · 9 % VAT · 0 % VAT · No VAT · VAT shifted to you | 21 % btw · 9 % btw · 0 % btw · Geen btw · Btw verlegd naar jou |
| You pay the VAT here, not the supplier. | Jij draagt de btw hier af, niet de leverancier. |
| Date · Amount with VAT | Datum · Bedrag met btw |
| {net} plus {vat} VAT | {net} plus {vat} btw |
| Edit the booking lines | De boekingsregels wijzigen |
| Already paid on {day} | Al betaald op {day} |
| Paid on {day} | Betaald op {day} |
| {amount} from {iban} · matched when you approve | {amount} van {iban} · wordt gekoppeld als je goedkeurt |
| {amount} from {iban} · booked | {amount} van {iban} · geboekt |
| Totals add up | Totalen kloppen |
| VAT per rate is right | Btw per tarief klopt |
| Dates make sense | Datums kloppen |
| Nothing missing | Er ontbreekt niets |
| Say when it arrived (instead, while the page asks the day) | Zeg wanneer hij binnenkwam |
| Booking waits until you say when it arrived. | Boeken wacht tot je zegt wanneer hij binnenkwam. |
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

A failing check’s chip keeps the words the check uses today (`fin.dos.check.*` in the catalogs). Change opens
today’s draft editor, with its own words (Account · Description · Debit · Credit · VAT, Balanced).

Account names in the demo chart (template words, translated with the template): Office costs · Kantoorkosten; VAT to
claim back · Te vorderen btw; Suppliers to pay · Te betalen aan leveranciers; Customers to receive · Te ontvangen van
klanten; Bank · Bank; Bank costs · Bankkosten; Printing and paper · Drukwerk en papier; VAT to pay · Te betalen btw;
Share capital · Aandelenkapitaal; Retained profit · Ingehouden winst; Turnover · Omzet; Food and drinks · Eten en
drinken; Shares in {business} · Aandelen in {business}; Current account {business} · Rekening-courant {business}.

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
| {n} not booked yet | {n} nog niet geboekt |
| Payments not booked yet | Betalingen nog niet geboekt |
| Date · From or to · Amount · Whombat proposes · Business | Datum · Van of naar · Bedrag · Whombat stelt voor · Bedrijf |
| Paid {party} · {number} · From {party} · {number} (a bank line’s proposal) | Betaald aan {party} · {number} · Van {party} · {number} |
| Same amount and invoice number | Zelfde bedrag en factuurnummer |
| Bank costs ({account}) | Bankkosten ({account}) |
| Booked like this every month | Elke maand zo geboekt |
| Waits: that invoice has a question | Wacht: die factuur heeft een vraag |
| Waits: that invoice can’t be read | Wacht: die factuur is niet te lezen |
| No match yet | Nog niets gevonden |
| Probably invoice {number}, which waits for you | Waarschijnlijk factuur {number}, die op je wacht |
| Book · Choose… · Open | Boeken · Kiezen… · Openen |
| Transfer · Bank costs (bank line words) | Overboeking · Bankkosten |

### 6 · Reports

| English | Nederlands |
| --- | --- |
| Profit and loss | Winst en verlies |
| VAT return | Btw-aangifte |
| Open invoices | Openstaande facturen |
| Balances | Saldi |
| All bookings | Alle boekingen |
| With your accountant | Met je accountant |
| {date} – {date} · Q{n} {year} · {month} {year} · On {date} | {date} – {date} · K{n} {year} · {month} {year} · Op {date} |
| More (⋯: Export as CSV) | Meer |

Profit and loss:

| English | Nederlands |
| --- | --- |
| Account · Amount | Rekening · Bedrag |
| Revenue | Opbrengsten |
| Costs | Kosten |
| Profit | Winst |
| Loss | Verlies |
| Not every month of this period is closed yet, so these figures can still change. | Nog niet elke maand van deze periode is afgesloten, dus deze cijfers kunnen nog veranderen. |

VAT return:

| English | Nederlands |
| --- | --- |
| To pay · To claim back | Te betalen · Terug te vragen |
| Due {date} · your accountant files it | Uiterlijk {date} · je accountant doet de aangifte |
| Due {date} (when Whombat or someone else files) | Uiterlijk {date} |
| VAT on sales | Btw op verkopen |
| {amount} sold | {amount} verkocht |
| VAT to claim back | Terug te vragen btw |
| {n} lines to decide first (one: 1 line to decide first) | Eerst {n} regels om over te beslissen (één: Eerst 1 regel om over te beslissen) |
| The return isn’t complete until you’ve decided these | De aangifte is pas compleet als je hierover hebt beslist |
| No VAT on the invoice. Is it exempt, or missing? | Geen btw op de factuur. Is die vrijgesteld, of ontbreekt hij? |
| Car lease: part of it may be private use | Autolease: een deel kan privégebruik zijn |
| No VAT on it | Geen btw op |
| Open | Openen |
| Box · What · Turnover · VAT | Rubriek · Wat · Omzet · Btw |
| Show the {n} empty boxes | De {n} lege rubrieken tonen |
| Hide the empty boxes | Lege rubrieken verbergen |
| Whole euros, as on the return: what you owe rounded down, what you claim back rounded up. | Hele euro’s, zoals op de aangifte: wat je betaalt naar beneden afgerond, wat je terugvraagt naar boven. |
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

Open invoices, Balances and With your accountant:

| English | Nederlands |
| --- | --- |
| Customers owe you | Klanten moeten jou betalen |
| You owe | Jij moet betalen |
| Due {date} | Vervalt {date} |
| {n} days late | {n} dagen te laat |
| Part paid · {amount} of {amount} | Deels betaald · {amount} van {amount} |
| Account · Debit · Credit | Rekening · Debet · Credit |
| Balanced | In balans |
| Click an account to see its lines. Export as CSV from ⋯. | Klik op een rekening om de regels te zien. Exporteren als CSV via ⋯. |
| {n} differences to explain (one: 1 difference to explain). The accountant’s figures came from {file}, imported {date}. | {n} verschillen om uit te leggen (één: 1 verschil om uit te leggen). De cijfers van je accountant komen uit {file}, geïmporteerd op {date}. |
| Per box, whole euros | Per rubriek, hele euro’s |
| Accounts · Balance on {date} | Rekeningen · Saldo op {date} |
| Whombat · Accountant · Difference | Whombat · Accountant · Verschil |
| Explain | Uitleggen |
| Follows from {box} | Volgt uit {box} |
| Explained | Uitgelegd |

### 7 · All bookings (in Reports)

| English | Nederlands |
| --- | --- |
| {n} entries · {n} drafts wait (one: 1 draft waits) | {n} boekingen · {n} concepten wachten (één: 1 concept wacht) |
| New entry | Nieuwe boeking |
| Drafts | Concepten |
| Book · Change | Boeken · Wijzigen |
| Invoice from {party} · {number} | Factuur van {party} · {number} |
| Invoice to {party} · {number} | Factuur aan {party} · {number} |
| Credit note from {party} · {number} | Creditnota van {party} · {number} |
| Credit note to {party} · {number} | Creditnota aan {party} · {number} |
| Paid {party} · {number} | Betaald aan {party} · {number} |
| From {party} · {number} | Van {party} · {number} |
| No. · Date · Description and accounts · Debit · Credit | Nr. · Datum · Omschrijving en rekeningen · Debet · Credit |
| {customer} paid {invoice} | {customer} betaalde {invoice} |
| Bank costs {month} | Bankkosten {month} |
| Reverses {n} | Draait {n} terug |
| Reversed by {n} | Teruggedraaid door {n} |
| Why: {reason} | Waarom: {reason} |
| D · C (phone, after an amount) | D · C |

### 8 · Import (a page, not a tab)

| English | Nederlands |
| --- | --- |
| Finance (back) | Financiën |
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
| In this browser | In deze browser |
| Show account numbers | Grootboeknummers tonen |
| Shows your accountant’s number beside each category, like 4210. Only in this browser. | Toont het nummer van je accountant bij elke categorie, zoals 4210. Alleen in deze browser. |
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

*What Whombat does by itself* follows the bank link’s group (from session minor 107; `BankRulesSection.tsx`):

| English | Nederlands |
| --- | --- |
| What Whombat does by itself | Wat Whombat zelf doet |
| Payments Whombat books by itself, because you asked it to. Stopping a rule keeps what it booked. | Betalingen die Whombat zelf boekt, omdat jij dat vroeg. Stoppen laat staan wat al geboekt is. |
| {party} · {answer} | {party} · {answer} |
| {business} · Money out · Booked {n} payments · last on {day} | {business} · Geld eruit · {n} betalingen geboekt · laatst op {day} |
| Stopped on {day} · Stop | Gestopt op {day} · Stoppen |
| See what your rules booked (whenever they booked something) | Bekijk wat je regels boekten |
| Everything your rules booked, newest first. Undo puts a payment back in To do. Your rule stays. | Alles wat je regels boekten, nieuwste eerst. Terugdraaien zet een betaling terug in Te doen. Je regel blijft. |

### 10 · Inbox

One item per business (or “not chosen yet”) and reason. The body names the business when there is one; never an
amount, supplier, invoice number or account number. Open lands on To do showing only that reason, with “Show
everything”.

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
