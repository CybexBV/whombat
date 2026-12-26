import { treeCatalogs } from '../tree';

export const HOME_MIGRATION_READINESS_WORDS = treeCatalogs(
  'homeMigrationReadiness',
  {
    open: 'Check automations and essential tasks',
    things: 'Without Home Assistant',
    missing: 'Home couldn’t check the full import. Use Bring in again and check what the preview includes.',
    noDevices: 'There are no devices in this import to check.',
    impact: '{stops} would stop · {partly} would lose control · {keeps} would keep working',
    routines: 'Routines still with Home Assistant · {count}',
    review: 'Open Brought in and check the guesses against the rooms and devices.',
    suggestions: 'Compare the suggestions from Home’s AI with the original automations.',
    noLive: 'Bring in had no live readings. Check the connection to Home Assistant.',
    noFiles: 'Bring in had no configuration files. Check the folder for missing automations and scripts.',
    check: 'Check the waiting routines against what actually happened.',
    control: 'Home hasn’t taken over control. Check who runs each room.',
    attention: 'Check the items Home couldn’t use or match.',
    unknown: 'Home couldn’t confirm what would keep working.',
    noBlockers: 'Home found no issues in these checks. Check essential tasks and anything the import missed.',
    capped: 'This list may be cut short. Check the original list in Home Assistant too.',
    staysUnknown: 'Home has no list of what stayed in Home Assistant.',
    stops: 'Would stop',
    partly: 'Reading only',
    inspect: 'Needs a check',
    used: 'Home routines {routines} · Visible dashboards {dashboards}',
    device: {
      safety:
        'Home can’t operate safety controls through Home Assistant. Keep the existing controls in place.',
      unavailable: 'Home couldn’t reach it. Check its status in Home Assistant, then bring it in again.',
      differs: 'Compare the two readings for the same device at the same time.',
      review: 'Check the device and room in Brought in.',
      native: 'Home found a possible match. Check the device in Connectors against the one in this room.',
      cloud: 'This uses a cloud service. Check whether Home can reach it directly.',
      missing: 'Look for a direct connection to this device in Connectors.',
    },
    next: 'What to check first',
    counting: 'Checking every page of automations, groups and tasks…',
    incomplete: 'Home couldn’t check the whole list together. Refresh the list to see what to check first.',
    limited: 'Some reasons or task links are missing. These counts cover only the links Home could show.',
    caution:
      'The target covers this fixed list only. Each original counts once, even if it’s off or split into routines. Every essential task must pass.',
    verified: 'Proven means all trials matched. To count, Home must also run it alone with the original off.',
    noBaseline:
      'There’s no fixed list to measure yet. Check that Bring in included the automations and their definitions.',
    noOriginals:
      'The fixed list has no automations. Check the connection and configuration folder in Bring in.',
    need: {
      one: '1 more original automation must run on Home alone.',
      other: '{count} more original automations must run on Home alone.',
    },
    blocked: {
      one: '1 automation on the current list still needs Home Assistant.',
      other: '{count} automations on the current list still need Home Assistant.',
    },
    unproven: 'Home still needs proof for {count} more.',
    choose:
      'The owner needs to choose at least one essential task. Include anything the household can’t do without.',
    results: 'Essential tasks · Failed {failed} · Out of date {stale} · Untested {untested}',
    task: {
      failed: 'Check what went wrong and repeat the check after the fix.',
      stale: 'Check it again against the changed setup.',
      untested: 'Check the expected result and what happens if a device fails.',
    },
    byKind: {
      switch: 'Check the wall switch and the actual light or device it controls.',
      dashboard: 'Compare the dashboard reading with the device and check when it last changed.',
      scene: 'Compare the final state of every device in the scene.',
      routine: 'Check the trigger, each condition and the result on every device.',
      protection: 'Keep protection in place. Check its readings and what happens if a sensor fails.',
      access: 'Keep existing access in place. Check who can get in and how backup access works.',
      alert: 'Check the event, the delay and who actually receives the alert.',
      other: 'Compare what the household expects with what actually happens.',
    },
    proof: 'Only checks recorded by the Home box count. Choosing a task doesn’t test it.',
    rank: 'Checks affecting the most automations come first. One automation can need several fixes.',
    together:
      'Check the shared devices and helpers together. Make sure only one system controls each device.',
    shared: 'Shared part · {reason}',
    mixed: 'Shared part with several issues',
    trace: 'Open each automation and check the shared script, scene or helper under Why.',
    similar: 'Same type of check · {reason}',
    examples: '{first} and {count} more',
    more: 'Show all checks',
    less: 'Show fewer checks',
    checks: {
      source:
        'Check the original definition and its scripts for missing or duplicate entries. Include the configuration folder in Bring in again.',
      change: 'Compare the versions in Changes. The owner can accept the new version and restart its trials.',
      cycle: 'Follow the scripts and helpers until you find the step that calls an earlier one again.',
      binding:
        'Match each input and output to the right device and channel. Check that the readings are fresh and the output can be controlled.',
      device:
        'Check Connectors for a direct way to reach this device. Keep it on Home Assistant if none is available.',
      writer:
        'Check which system controls each device. A command sent through Home Assistant still needs it.',
      trial:
        'Compare the expected and observed results when it should run, when it should stay off and when something fails.',
      messages: 'Check who should receive the alert and whether Home can reach every recipient.',
      outside: 'Check how Home would receive the same event or reading without Home Assistant.',
      logic:
        'Compare the original with the Home routine step by step, including conditions, waits and everything it controls.',
      unknown: 'Open the automation and compare its source, effects and trials before changing anything.',
    },
  },
  {
    open: 'Automatiseringen en onmisbare taken bekijken',
    things: 'Zonder Home Assistant',
    missing:
      'Thuis kon de import niet helemaal controleren. Kies Opnieuw binnenhalen en controleer wat er in het voorbeeld staat.',
    noDevices: 'Er staan geen apparaten in deze import om te controleren.',
    impact: '{stops} vallen uit · {partly} verliezen de bediening · {keeps} blijven werken',
    routines: 'Routines die Home Assistant nog uitvoert · {count}',
    review: 'Open Binnengehaald en controleer of de kamers en apparaten kloppen.',
    suggestions: 'Vergelijk de voorstellen van de AI van Thuis met de oorspronkelijke automatiseringen.',
    noLive:
      'Bij het binnenhalen waren er geen actuele metingen. Controleer de verbinding met Home Assistant.',
    noFiles:
      'Er zijn geen configuratiebestanden binnengehaald. Controleer de map op ontbrekende automatiseringen en scripts.',
    check: 'Vergelijk de wachtende routines met wat er echt gebeurde.',
    control: 'Thuis heeft de bediening niet overgenomen. Controleer wie elke kamer aanstuurt.',
    attention: 'Controleer wat Thuis niet kon gebruiken of koppelen.',
    unknown: 'Thuis kon niet bevestigen wat er blijft werken.',
    noBlockers:
      'Thuis vond bij deze controles geen problemen. Controleer onmisbare taken en wat de import heeft gemist.',
    capped: 'De lijst is mogelijk ingekort. Controleer ook de oorspronkelijke lijst in Home Assistant.',
    staysUnknown: 'Thuis heeft geen lijst van wat er in Home Assistant is gebleven.',
    stops: 'Valt uit',
    partly: 'Alleen uitlezen',
    inspect: 'Nog controleren',
    used: 'Routines in Thuis {routines} · Zichtbare dashboards {dashboards}',
    device: {
      safety:
        'Thuis kan de beveiliging niet bedienen via Home Assistant. Laat de bestaande beveiliging actief.',
      unavailable:
        'Thuis kon dit niet bereiken. Controleer de status in Home Assistant en haal het opnieuw binnen.',
      differs: 'Vergelijk beide metingen van hetzelfde apparaat op hetzelfde moment.',
      review: 'Controleer het apparaat en de kamer in Binnengehaald.',
      native:
        'Thuis vond een mogelijk passend apparaat. Controleer bij Connectors of het in deze kamer staat.',
      cloud: 'Dit gebruikt een clouddienst. Controleer of Thuis die rechtstreeks kan bereiken.',
      missing: 'Zoek bij Connectors naar een rechtstreekse verbinding met dit apparaat.',
    },
    next: 'Wat je het beste eerst kunt controleren',
    counting: 'Alle pagina’s met automatiseringen, groepen en taken worden gecontroleerd…',
    incomplete:
      'Thuis kon de hele lijst niet tegelijk controleren. Vernieuw de lijst om te zien wat je het beste eerst kunt controleren.',
    limited:
      'Sommige redenen of koppelingen met taken ontbreken. Alleen de zichtbare koppelingen tellen hier mee.',
    caution:
      'Het doel geldt alleen voor deze vaste lijst. Elk origineel telt één keer, ook als het uitstaat of over routines is verdeeld. Elke onmisbare taak moet slagen.',
    verified:
      'Bewezen betekent dat alle proeven klopten. Om mee te tellen moet Thuis het ook alleen doen met het origineel uit.',
    noBaseline:
      'Er is nog geen vaste lijst om te meten. Controleer of alle automatiseringen en hun definities zijn binnengehaald.',
    noOriginals:
      'De vaste lijst bevat geen automatiseringen. Controleer bij Binnenhalen de verbinding en de configuratiemap.',
    need: {
      one: 'Nog 1 oorspronkelijke automatisering moet alleen op Thuis draaien.',
      other: 'Nog {count} oorspronkelijke automatiseringen moeten alleen op Thuis draaien.',
    },
    blocked: {
      one: '1 automatisering op de huidige lijst heeft Home Assistant nog nodig.',
      other: '{count} automatiseringen op de huidige lijst hebben Home Assistant nog nodig.',
    },
    unproven: 'Voor nog {count} ontbreekt het bewijs dat Thuis het alleen kan.',
    choose:
      'De eigenaar moet minstens één onmisbare taak kiezen. Neem alles op waar je thuis niet zonder kunt.',
    results: 'Onmisbare taken · Mislukt {failed} · Verouderd {stale} · Niet getest {untested}',
    task: {
      failed: 'Controleer wat er misging en herhaal de controle na de oplossing.',
      stale: 'Controleer dit opnieuw met de gewijzigde instellingen.',
      untested: 'Controleer het verwachte resultaat en wat er gebeurt als een apparaat uitvalt.',
    },
    byKind: {
      switch: 'Controleer de wandschakelaar en het licht of apparaat dat die bedient.',
      dashboard:
        'Vergelijk de meting op het dashboard met het apparaat en kijk wanneer de waarde veranderde.',
      scene: 'Vergelijk de eindstand van elk apparaat in de scène.',
      routine: 'Controleer de aanleiding, elke voorwaarde en het resultaat op elk apparaat.',
      protection:
        'Laat de beveiliging actief. Controleer de metingen en wat er gebeurt als een sensor uitvalt.',
      access:
        'Houd de bestaande toegang in stand. Controleer wie naar binnen kan en hoe de noodtoegang werkt.',
      alert: 'Controleer de gebeurtenis, de vertraging en wie de melding echt ontvangt.',
      other: 'Vergelijk wat je thuis verwacht met wat er echt gebeurt.',
    },
    proof: 'Alleen controles die de Home-box vastlegt tellen mee. Een taak kiezen is geen test.',
    rank: 'Eerst wat de meeste automatiseringen raakt. Eén automatisering kan meerdere oplossingen nodig hebben.',
    together:
      'Controleer de gedeelde apparaten en helpers samen. Zorg dat één systeem elk apparaat aanstuurt.',
    shared: 'Gedeeld onderdeel · {reason}',
    mixed: 'Gedeeld onderdeel met meerdere problemen',
    trace: 'Open elke automatisering en controleer bij Waarom het gedeelde script, de scène of de helper.',
    similar: 'Zelfde soort controle · {reason}',
    examples: '{first} en nog {count}',
    more: 'Alle controles tonen',
    less: 'Minder controles tonen',
    checks: {
      source:
        'Controleer de oorspronkelijke definitie en scripts op ontbrekende of dubbele vermeldingen. Kies Opnieuw binnenhalen met de configuratiemap.',
      change:
        'Vergelijk de versies bij Wijzigingen. De eigenaar kan de nieuwe versie accepteren en de proeven opnieuw starten.',
      cycle: 'Volg de scripts en helpers tot je de stap vindt die een eerdere stap opnieuw aanroept.',
      binding:
        'Koppel elke invoer en uitvoer aan het juiste apparaat en kanaal. Controleer of de metingen recent zijn en de uitvoer te bedienen is.',
      device:
        'Zoek bij Connectors naar een rechtstreekse verbinding met dit apparaat. Laat het bij Home Assistant als dat niet kan.',
      writer:
        'Controleer welk systeem elk apparaat aanstuurt. Een opdracht via Home Assistant blijft daarvan afhankelijk.',
      trial:
        'Vergelijk het verwachte en het werkelijke resultaat als de routine moet starten, als die uit moet blijven en als er iets misgaat.',
      messages: 'Controleer wie de melding moet krijgen en of Thuis iedereen kan bereiken.',
      outside: 'Controleer hoe Thuis dezelfde gebeurtenis of meting zonder Home Assistant zou ontvangen.',
      logic:
        'Vergelijk het origineel stap voor stap met de routine in Thuis, ook de voorwaarden, wachttijden en alles wat die aanstuurt.',
      unknown:
        'Open de automatisering en vergelijk de bron, de gevolgen en de proeven voordat je iets wijzigt.',
    },
  },
);
