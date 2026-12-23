# Known security problems in what you run (SEC-01…SEC-19)

John, 2026-12-23: “I want Whombat to automatically check for the latest security issues. For example, today I found
this myself, and I think Whombat should find it for me: CVE-2026-157312 … so we always have the latest security reports
and it can check if it is applicable to our situation.” He agreed to the design in that thread and to building both
parts: what the person runs (this file) and what Whombat itself ships
([sbom.md](../../appliance/docs/release/sbom.md)).

The example shows what was missing. Whombat saw an ordinary update waiting on a Proxmox server at most: Proxmox doesn't
mark a fix as a security update, updates start off in What Whombat watches, and nothing read the public lists. The
public record of that problem named the package and the fixed version within hours.

| ID | Decision | Reason |
|---|---|---|
| SEC-01 | **Whole public lists, read every hour by the box itself**: what changed in the CVE list since midnight (its own hourly releases on GitHub; a finished day whole, the last 30 days the first time), CISA's list of problems attackers already use, and Debian's advisories (DSA and DLA). Nothing goes through Whombat's own services. | Everyone who reads a list asks for the same file, so nobody who serves one learns what runs here. No service of ours to keep running, and no box waits for one. |
| SEC-02 | **Primary lists only.** Sites that summarize CVEs (cve.now among them) read the same list, and an AI writes their words. | One source fewer to trust, and as early. |
| SEC-03 | **Matching is by rule, not by AI** (`security/match.ts`): hundreds to a thousand new records a day come down to the few that name software that runs here in a version that runs here. A version or a record that can't be read is “can't tell”, never “safe” and never a match. | Cheap, the same every time, and testable. |
| SEC-04 | **What is known to match is a list** (`security/software.ts`): how each maker names its product in the records, taken from the records of 2024 to 2026, with the connection's kind, the images and the maker's own packages that are it. Proxmox's packages match by their own name. Raising `SOFTWARE_REVISION` with a new entry reads the last 30 days again. | Makers write names in their own way (“F5 / NGINX Open Source”, “home-assistant / core”); guessing from words matches “Vidplex” with Plex. |
| SEC-05 | **A distribution's packages are compared with the distribution's own advisories**, by source package and in its own version order. Debian (and Proxmox's Debian packages) now; any other Linux shows the security updates its package manager says are waiting, without a severity. | Debian puts a fix into the version it already ships: the maker's version numbers would call every server vulnerable. |
| SEC-06 | **The servers' helper lists what is installed** (hosts HS-513): name, version, source package and its maker's domain, read from the package manager's own files, only on request. An older helper says so on the page until it updated itself. | The waiting updates alone miss a fix the server hasn't heard of, and name no source package. |
| SEC-07 | **One finding per piece of software**, with every problem in it and every place it runs. A connection and its own container count once. | One update fixes them together, and it is what a person does about it. |
| SEC-08 | **The assistant judges only what is serious** (high, critical, or used in attacks): one quiet turn (trigger `security`) for up to 8 findings, at most 6 a day, between 08:00 and 22:00 unless attackers already use one. It says per finding whether it affects the person, whether it can wait, and why, in plain words. The rest waits under For later. | Whether a hole matters here depends on who can reach it; that is a judgement, and it costs AI. |
| SEC-09 | **That turn gets facts and one tool.** Whombat gives it the advisory, the versions, the place's system, what of it the internet reaches and whether Whombat can update it; it can only call `security_report`. Its words are kept without links or markup. | Strangers write advisories. A turn that can do nothing else can't be talked into anything. |
| SEC-10 | **Told once, with the updates as one plan**: one message in the person's Chat and one push for everything urgent in that check. The plan is the look's card and Go ahead (`look_researches`, key `security:…`), its steps are Whombat's words. Another serious finding that affects a server in the plan goes along in the same step. No line on a server's page, no dot. | One message to act on instead of one per server; Go ahead already knows how to carry out a plan and say how it went. |
| SEC-11 | **Nothing installs without a yes**, however serious. | John: “Whombat would always ask before installing a fix.” An update can break something too. |
| SEC-12 | **On from the start** (`security.known`): it meets both conditions of WD-01, a security opening Whombat can act on, and only what affects the person and can't wait reaches them. | `watch-defaults.md`. |
| SEC-13 | **The Security page** (`/security`, in the Servers place beside Open to the internet; `things.security`, session minor 147): Update now, For later, Doesn’t affect you, Ignored, and where Whombat looked, with what it can't compare and that an empty list is no guarantee. A finding nobody judged yet is under Update now only when it is critical or used in attacks. | What was judged harmless should be easy to check; a page that looks complete when it isn't is worse than none. |
| SEC-14 | **A verdict and an Ignore cover what was known then.** A new serious problem in the same software, or one that attackers start to use, opens it again; a new place asks for a new verdict but doesn't end an Ignore. | Ignoring one hole must not hide the next. |
| SEC-15 | **Not answering fixes nothing**: a server that can't be read keeps its findings. A finding goes when the fixed version runs there; a plan whose problems went ends by itself. | A server that is off isn't safe. |
| SEC-16 | **Without an AI Whombat still tells what is critical or used in attacks**, after two turns without a verdict or a day without an AI, in its own words with the same plan. | A hole someone can use must not wait for a sign-in to an AI. |
| SEC-17 | **`security_check`** lets the assistant read the page and look up one CVE the person names (“does this affect us?”), by its id, from the public list. | The question John asked; only an id he gave himself leaves the box. |
| SEC-18 | **The lists live in files, not the database** (`$WHOMBAT_HOME/security`, about a megabyte): records that name known software, the scores of others for 90 days, the last copy of each other list. A list that fails keeps its last copy; after six hours the page says so. The database keeps only the findings and the last pass; the signed events carry counts. | They are public and can be read again: no weight in the person's backups. |
| SEC-19 | **Support tries it without the owner** (remote-help.md RH-19): the root socket's `/security` shows the page and how far each finding is, `{compare: true}` compares now, `/security/cve/<id>` looks one up. It installs and ignores nothing. | Test it on the box, not through John. |

## Left out

- Macs and Windows PCs (they install their own security updates; the page says Whombat doesn't compare them), what
  runs inside machines without Whombat's helper, UniFi devices' firmware, and the programs inside a container's image.
- Ubuntu's, Red Hat's and Alpine's advisories: their waiting security updates show without a severity (SEC-05).
- Whether a new kernel is only installed or already runs.
- Installing serious fixes by itself: John can ask for it (SEC-11).
