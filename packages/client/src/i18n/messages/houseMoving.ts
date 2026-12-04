import { treeCatalogs } from '../tree';

/**
 * Moving devices off Home Assistant (`../../house-moving`): House settings' “Moving from Home Assistant” section, the
 * Home Assistant source's page, a move's preview and its steps, what stops a move and what the owner can do about it,
 * Home Assistant's own automations during a move, every refusal of a move op (`houseMoveRefusal` gives the code), and,
 * for an integration whose parts move one by one (KNX), how many move and why the others stay (`houseMoveStayingGroups`).
 */
export const HOUSE_MOVING_WORDS = treeCatalogs(
  'houseMoving',
  {
    section: {
      title: 'Moving from Home Assistant',
      devices: 'Devices',
      devicesCan: { one: '{count} can move to Whombat', other: '{count} can move to Whombat' },
      devicesNone: 'None can move to Whombat yet',
      moving: { one: '{count} move in progress', other: '{count} moves in progress' },
      automations: 'Home Assistant automations',
      automationsNotRead: 'Not read yet',
      open: 'Open',
    },
    source: {
      title: 'Move to Whombat',
      lead: 'Whombat can talk to these devices itself, without Home Assistant in between. Nothing changes until you switch.',
      moving: 'Moving now',
      canMove: 'Can move to Whombat',
      canMoveNone:
        'Nothing can move yet. Set up a device’s integration in Whombat first, then it shows up here.',
      through: 'Through {integration}',
      network: {
        one: 'The whole {integration} network moves together · {count} device',
        other: 'The whole {integration} network moves together · {count} devices',
      },
      move: 'Move',
      moveAll: 'Move all',
      moveAllMatched: 'Move all matched',
      matchedGroup: {
        one: '{count} matched device through {integration}',
        other: '{count} matched devices through {integration}',
      },
      open: 'Open',
      notYet: 'Not yet',
      ambiguous: 'Whombat found more than one match, so it won’t guess.',
      unmatched: {
        one: '{count} other device has no match in Whombat yet.',
        other: '{count} other devices have no match in Whombat yet.',
      },
      moved: 'Moved',
      automations: 'Bring Home Assistant’s automations over so Whombat runs them.',
      looking: 'Looking at what can move…',
      failed: 'Whombat couldn’t look at what can move. Try again.',
      tryAgain: 'Try again',
    },
    native: {
      title: 'From Home Assistant',
      line: 'These still go through Home Assistant. Whombat can talk to them through {integration} itself.',
    },
    preview: {
      device: 'Move {name} to Whombat',
      integration: 'Move {integration} to Whombat',
      matched: 'Move matched {integration} devices to Whombat',
      lead: 'Whombat will talk to it through {integration} itself, instead of through Home Assistant.',
      leadMatched: {
        one: 'Whombat moves 1 matched {integration} device over from Home Assistant. Everything else stays as it is.',
        other:
          'Whombat moves {count} matched {integration} devices over from Home Assistant. Everything else stays as it is.',
      },
      leadNetwork:
        'Whombat takes the whole {integration} network over from Home Assistant. Home Assistant stops running it.',
      leadNetworkStaying: {
        one: 'Whombat takes over what it can of the {integration} network. Home Assistant keeps running {integration} for the one part that stays.',
        other:
          'Whombat takes over what it can of the {integration} network. Home Assistant keeps running {integration} for the {count} parts that stay.',
      },
      looking: 'Looking at what moves…',
      blocked: 'What stops it',
      whatMoves: 'What moves',
      proof: 'Same device: {proofs}',
      parts: { one: '{count} part keeps working', other: '{count} parts keep working' },
      newParts: 'New on Whombat',
      leftOut: 'What Whombat leaves out',
      leftOutLine: 'Whombat can’t read these itself yet, so House stops showing them.',
      rewritten: 'Whombat automations it updates',
      rewrittenLine: 'They keep doing the same, now through {integration}.',
      haKeeps: 'What Home Assistant keeps',
      haKeepsShared: 'Home Assistant keeps the device. Nothing in Home Assistant changes.',
      haKeepsNetwork:
        'Home Assistant stops running {integration}. What it does there with these devices stops working.',
      haKeepsNetworkStaying: {
        one: 'Home Assistant keeps running {integration} for the one part that stays in it.',
        other: 'Home Assistant keeps running {integration} for the {count} parts that stay in it.',
      },
      haAutomations: 'Its Home Assistant automations',
      haAutomationsLine:
        'They keep running in Home Assistant. Bring them over and turn them on, then switch Home Assistant’s off.',
      alsoUses: 'Home Assistant also uses it in: {names}',
      appleHome: 'Apple Home sees it through Home Assistant: {names}',
      forYou: { one: 'It stays on {count} For you page.', other: 'It stays on {count} For you pages.' },
      screens: 'It stays on these room screens: {names}',
      noAccess: 'Home Assistant didn’t let Whombat see what else uses it.',
      storedList:
        'Home Assistant took too long to answer, so this list is what Whombat read from it earlier.',
      prepare: 'Get it ready',
      prepareLine: 'Nothing changes yet. You switch on the next step.',
      preparing: 'Getting it ready…',
      alreadyMoving: 'This one is being moved already.',
      openMove: 'Open the move',
      stayingDevices: {
        one: '1 {integration} device stays in Home Assistant',
        other: '{count} {integration} devices stay in Home Assistant',
      },
      stayingDeviceReason: {
        unmatched: 'No clear match in Whombat yet.',
        ambiguous: 'More than one match, so Whombat won’t guess.',
        moving: 'Already being moved.',
        other_source: 'Matched to another hub in Whombat.',
        needs_attention: 'Needs a look on its own before moving.',
      },
      ownerConfirm: {
        title: 'Confirm it’s the same heat pump',
        body: {
          one: 'Whombat matched 1 register ({coils}) between Home Assistant’s {haName} and Whombat’s {nativeName}.',
          other:
            'Whombat matched {count} registers ({coils}) between Home Assistant’s {haName} and Whombat’s {nativeName}.',
        },
        checkbox: 'Yes, {haName} and {nativeName} are the same heat pump',
      },
      handover: {
        title: 'NibeGW handover',
        stepNote:
          '1. Note where your NibeGW sends data now (Home Assistant’s address) so you know where to point it back if needed.',
        previousTargetLabel: 'Home Assistant’s address (for moving back)',
        previousTargetPlaceholder: '10.100.0.10',
        stepPoint:
          '2. Point your NibeGW gateway at Whombat ({address}, target port {listenPort}, read port {readPort}, write port {writePort}).',
        stepPointNoAddress:
          '2. Point your NibeGW gateway at this Whombat box (target port {listenPort}, read port {readPort}, write port {writePort}).',
        activeTarget:
          'Point your NibeGW gateway at Whombat ({address}, target port {listenPort}, read port {readPort}, write port {writePort}).',
        activeTargetNoAddress:
          'Point your NibeGW gateway at this Whombat box (target port {listenPort}, read port {readPort}, write port {writePort}).',
        rollbackNote: 'To move back later, point NibeGW back to {target} first.',
        stepVerify: '3. Check that Whombat receives live readings before switching.',
        liveReadOk: 'Live read confirmed · {readings} of {totalReadings} readings answering.',
        liveReadWaiting: 'Waiting for a live reading from NibeGW.',
        checkConnection: 'Check connection',
        relayActive:
          'Side-by-side relay active to {target}. Change Home Assistant’s Nibe integration gateway address to {address} and leave only Whombat in NibeGW’s allowed sources so Whombat alone writes.',
        relayActiveNoAddress:
          'Side-by-side relay active to {target}. Change Home Assistant’s Nibe integration gateway address to this Whombat box’s address and leave only Whombat in NibeGW’s allowed sources so Whombat alone writes.',
        relayNote:
          'Want Home Assistant to keep reading alongside Whombat? Turn on the relay on Nibe’s integration page, change Home Assistant’s Nibe integration gateway address to {address}, and leave only Whombat in NibeGW’s allowed sources.',
        relayNoteNoAddress:
          'Want Home Assistant to keep reading alongside Whombat? Turn on the relay on Nibe’s integration page, change Home Assistant’s Nibe integration gateway address to this Whombat box’s address, and leave only Whombat in NibeGW’s allowed sources.',
      },
      proofs: {
        mac: 'its network address',
        serial: 'its serial number',
        hue_id: 'its Hue id',
        matter_uid: 'its Matter id',
        zigbee_ieee: 'its Zigbee address',
        zwave_node: 'its Z-Wave node',
        integration_uid: 'its own id',
        coil_address: 'its heat pump registers',
        owner_confirm: 'your confirmation',
      },
    },
    move: {
      title: 'Moving {name}',
      titleMany: { one: 'Moving {count} device', other: 'Moving {count} devices' },
      steps: {
        prepare: 'Ready',
        switch: 'Switch',
        check: 'Check',
        confirm: 'Say it works',
      },
      stepLines: {
        prepare: 'The plan is saved. Nothing changed yet.',
        switch: 'Whombat takes over, and Home Assistant’s copy is hidden.',
        check: 'Whombat checks that every part answers.',
        confirm: 'Once you say it works, it stays this way.',
      },
      stepState: {
        done: 'Done',
        current: 'Next',
        waiting: 'Later',
        undone: 'Undone',
        cancelled: 'Cancelled',
      },
      switchNow: 'Switch to Whombat',
      switching: 'Switching…',
      checkNow: 'Check it',
      checking: 'Checking…',
      confirmNow: 'It works',
      confirming: 'Saving…',
      checkedAt: 'Checked {time}',
      answers: 'Answers',
      answersSplit: 'Answers · {readings}/{totalReadings} readings, {settings}/{totalSettings} settings',
      answersPartly: 'Partly answers · {live} of {total} controls',
      silent: 'Doesn’t answer',
      notAnswering: '{integration} didn’t answer.',
      allAnswer: 'Everything answers. Try it once yourself, then say it works.',
      notAll: 'Not everything answers yet. Check again in a moment.',
      confirmed: 'Moved. Whombat runs it now.',
      rolledBack: 'Moved back. Home Assistant runs it again.',
      moveBack: 'Move back',
      movingBack: 'Moving back…',
      moveBackTitle: 'Move {name} back?',
      moveBackBody:
        'Home Assistant runs it again, and the Whombat automations this move updated go back to how they were. One you changed since keeps your change.',
      moveBackNetwork:
        'First turn {integration} back on in Home Assistant, so Home Assistant answers for these devices again.',
      moveBackGateway:
        'First point your NibeGW gateway back to {target} so Home Assistant answers for the heat pump again.',
      moveBackGatewayUnknown:
        'First point your NibeGW gateway back to Home Assistant so it answers for the heat pump again.',
      keep: 'Keep it',
      cancel: 'Cancel this move',
      cancelling: 'Cancelling…',
      cancelTitle: 'Cancel moving {name}?',
      cancelBody: 'Nothing has changed yet, so Home Assistant just keeps running it.',
      cancelled: 'Cancelled. Nothing changed.',
      noMoveBack: 'You said it works, so it stays with Whombat.',
      notSure:
        'Whombat didn’t answer in time, so this may have happened. Look at the move before you try again.',
      lookAgain: 'Look again',
      states: {
        prepared: 'Ready to switch',
        switched: 'Switched · check it',
        checked: 'Checked · say it works',
        confirmed: 'Moved',
        rolled_back: 'Moved back',
        cancelled: 'Cancelled',
      },
      updated: {
        one: '{count} Whombat automation now uses it directly.',
        other: '{count} Whombat automations now use it directly.',
      },
    },
    handoff: {
      title: 'Home Assistant automations',
      status: {
        waiting_replacement: 'Still runs in Home Assistant. Bring it over and turn it on first.',
        offer_turn_off: 'Whombat’s copy is on. Switch off the one in Home Assistant?',
        turning_off:
          'Whombat didn’t hear back from Home Assistant, so it may be off already. Switch it off again, or say you did it there.',
        turned_off: 'Off in Home Assistant.',
        manual_required: 'Switch it off in Home Assistant yourself, then tell Whombat.',
        manual_done: 'You switched it off in Home Assistant.',
      },
      bringOver: 'Bring it over',
      switchOff: 'Switch it off',
      switchedByHand: 'I switched it off there',
      errors: {
        source_unavailable: 'Home Assistant didn’t answer. Try again in a moment.',
        replacement_not_ready: 'Bring it over and turn Whombat’s copy on first, so something still runs it.',
        move_invalid_state: 'That isn’t waiting to be switched off any more. Look at the move again.',
        invalid_target: 'That automation isn’t part of this move any more. Look at the move again.',
      },
    },
    needsWord: {
      title: 'Needs a word from you',
      line: 'Moving from Home Assistant',
      check: 'Check that {name} answers through Whombat.',
      confirm: 'Does {name} work? Say so, or move it back.',
      switchOff: 'Switch off “{name}” in Home Assistant: Whombat’s copy runs it now.',
      manual: 'Switch off “{name}” in Home Assistant yourself, then tell Whombat.',
      turningOff: 'Whombat didn’t hear back from Home Assistant about “{name}”. Check that it’s off there.',
      bothOn: {
        one: '{count} automation runs twice: in Whombat and in Home Assistant.',
        other: '{count} automations run twice: in Whombat and in Home Assistant.',
      },
      open: 'Open',
    },
    blocks: {
      no_device_match: 'Whombat can’t find this device by itself yet.',
      ambiguous_device_match: 'Whombat found more than one device that could be {device}, so it won’t guess.',
      house_automations_required:
        'Moving a whole network needs house automations, and this Whombat can’t run them yet.',
      apple_home_bridge_required:
        'Apple Home sees {device} through Home Assistant, and Whombat’s own Apple Home isn’t on yet.',
      automation_cannot_rewrite: '“{automation}” uses this device in a way Whombat can’t update.',
      native_source_not_answering: '{integration} isn’t answering Whombat right now.',
      ha_source_not_found: 'Whombat can’t find this Home Assistant any more.',
      native_source_not_found: 'Whombat can’t find the integration any more.',
      move_already_in_progress: '{device} is being moved already.',
      device_already_moved: '{device} goes through Whombat already.',
      no_devices_to_move: 'There’s nothing here to move.',
      release_gate_closed: 'This Whombat needs an update before it can move devices.',
      ambiguous_capability_match: 'Whombat can’t tell yet which of {device}’s switches is which.',
      integration_device_unmatched: '{device} is on this network, but Whombat can’t find it yet.',
      move_would_loosen_access: 'Members would get more of {device} on Whombat than they have now.',
      move_unmatched_control: 'Whombat can’t control {part} itself yet, so moving would take it away.',
      unmatched_capability_in_use: 'Something in Whombat uses {part}, and Whombat can’t read it itself yet.',
      owner_confirmation_required: 'Confirm {device} is the same device before moving it.',
    },
    fixes: {
      no_device_match: 'Set up its integration in Whombat first.',
      ambiguous_device_match:
        'Remove the device that isn’t there any more from the integration, then look again.',
      house_automations_required: 'Update Whombat, then look again.',
      apple_home_bridge_required: 'Turn on Apple Home in House settings first.',
      automation_cannot_rewrite: 'Change that automation or turn it off, then look again.',
      native_source_not_answering: 'Check that it’s on and connected, then look again.',
      native_source_not_found: 'Set the integration up again in House settings.',
      move_already_in_progress: 'Open that move to go on.',
      release_gate_closed: 'Update Whombat, then look again.',
      ambiguous_capability_match: 'Keep it in Home Assistant for now.',
      integration_device_unmatched: 'Make sure it’s on and in reach, then look again.',
      move_would_loosen_access: 'Check how {device} is marked in House settings first.',
      move_unmatched_control: 'Keep it in Home Assistant for now.',
      unmatched_capability_in_use: 'Take it off For you, or out of the automation, first.',
      owner_confirmation_required: 'Tick the confirmation box above once you have checked the registers.',
    },
    rewrite: {
      unmatched_entity: 'It uses a part Whombat can’t read itself yet.',
      ha_scene_or_script: 'It starts a Home Assistant scene or script.',
      action_not_allowed: 'It does something Whombat never does by itself.',
      trigger_state_unsupported: 'It waits for a state Whombat can’t follow.',
      ha_template_reference: 'It uses a Home Assistant template.',
      unsupported_direct_target: 'It talks to Home Assistant directly.',
      names_native_copy: 'It uses Whombat’s own copy of this device.',
    },
    errors: {
      ambiguous_capability_match:
        'Whombat can’t tell yet which of this device’s switches is which, so it can’t move it safely.',
      integration_device_unmatched:
        'Whombat can’t find every device of this integration yet, so it can’t take the whole network over.',
      move_plan_stale: 'The device changed since you got this move ready.',
      move_would_loosen_access: 'Members would get more of this device on Whombat than they have now.',
      move_check_failed: 'Not every part of the device answered through Whombat. Check again.',
      move_in_progress: 'This device is being moved. Finish the move or move it back first.',
      move_unmatched_control:
        'Whombat can’t control this part of the device itself yet, so moving it would take that away.',
      unmatched_capability_in_use:
        'Something in Whombat uses a part of this device Whombat can’t read itself yet.',
      native_source_not_answering: 'The device isn’t answering Whombat right now.',
      ha_not_answering_for_device:
        'Home Assistant doesn’t answer for this device yet. Turn its integration back on in Home Assistant first.',
      move_not_found: 'That move is gone. Look again.',
      move_invalid_state: 'That step isn’t next any more. Look at the move again.',
      move_already_confirmed: 'You said it works already, so it can’t move back.',
      move_already_in_progress: 'This device is being moved already.',
      native_device_missing: 'The device is gone from its integration.',
      device_already_moved: 'This device goes through Whombat already.',
      no_device_match: 'Whombat can’t find this device by itself yet.',
      ambiguous_device_match: 'Whombat found more than one device that could be this one, so it won’t guess.',
      house_automations_required:
        'Moving a whole network needs house automations, and this Whombat can’t run them yet.',
      apple_home_bridge_required:
        'Apple Home sees this device through Home Assistant, and Whombat’s own Apple Home isn’t on yet.',
      automation_cannot_rewrite: 'A Whombat automation uses this device in a way Whombat can’t update.',
      release_gate_closed: 'This Whombat needs an update before it can move devices.',
      native_instance_not_found: 'Whombat can’t find the integration any more.',
      no_ha_source: 'This house has no Home Assistant.',
      source_unavailable:
        'Home Assistant or the integration is off or gone in House settings, so Whombat can’t switch.',
      replacement_not_ready: 'Turn Whombat’s copy on first, so something still runs it.',
      manual_turn_off_required: 'Switch it off in Home Assistant yourself, then tell Whombat.',
      no_devices_to_move: 'There’s nothing here to move.',
      owner_confirmation_required: 'Confirm this is the same device before moving it.',
      invalid_relay_target:
        'Enter a valid IPv4 address for Home Assistant on your network, not the gateway itself.',
    },
    next: {
      move_plan_stale: 'Cancel this move, then get it ready again.',
      native_device_missing: 'Cancel this move, then get it ready again.',
      source_unavailable: 'Turn it back on in House settings, or cancel this move.',
      move_would_loosen_access: 'Check how it’s marked in House settings first.',
      integration_device_unmatched: 'Make sure all its devices are on and in reach, then look again.',
      native_instance_not_found: 'Set the integration up again in House settings.',
    },
    theIntegration: 'The integration',
    moveBack: {
      until_confirmed: 'You can move it back until you say it works.',
      needs_home_assistant: 'To move it back later, Home Assistant has to be running this integration.',
    },
    entities: {
      moving: {
        one: '1 of {total} parts moves to Whombat.',
        other: '{count} of {total} parts move to Whombat.',
      },
      staying: {
        one: '1 stays in Home Assistant and works only while Home Assistant runs {integration}',
        other: '{count} stay in Home Assistant and work only while Home Assistant runs {integration}',
      },
      why: {
        made_in_ha_ui: 'Made in Home Assistant’s screens, so Whombat can’t see which addresses they use.',
        own_unique_id: 'Given an id of your own in Home Assistant, so Whombat can’t match them.',
        not_in_project: 'Not in the project file you gave Whombat.',
        read_differently: 'Whombat reads their address as another kind of part.',
        ha_connection: 'Home Assistant’s own readings about its connection.',
        with_its_device: 'Part of a device whose other parts stay, so the whole device stays.',
        setpoint_shift: 'Sets its temperature by moving a base value up or down, which Whombat can’t do yet.',
        setpoint_differs:
          'Home Assistant reads or sets its temperature on other addresses than Whombat does.',
        unclear: 'Whombat can’t tell which part in the project file it is.',
      },
    },
    takeover: {
      title: 'Let Whombat take over',
      lead: 'Whombat found hubs on your network that you use through Home Assistant. Move what matches over — Home Assistant stays running side by side.',
      setupAndMove: 'Take over',
      moveMatched: 'Review and move',
      foundOnNetwork: {
        one: 'Found on your network · 1 device in Home Assistant',
        other: 'Found on your network · {count} devices in Home Assistant',
      },
      foundWithHost: {
        one: '{host} · 1 device in Home Assistant',
        other: '{host} · {count} devices in Home Assistant',
      },
      readyToMove: {
        one: 'Ready · 1 matched device in Home Assistant',
        other: 'Ready · {count} matched devices in Home Assistant',
      },
      readyToConnect: {
        one: 'Set up on Whombat · 1 device in Home Assistant',
        other: 'Set up on Whombat · {count} devices in Home Assistant',
      },
      flowTitle: 'Let Whombat take over {name}',
      step1Title: 'Step 1 of 2 · Connect {name}',
      step1Lead:
        'Connect {name} to Whombat first. Home Assistant keeps running alongside it and nothing moves yet.',
      step2Title: 'Step 2 of 2 · Move matched devices',
      connecting: 'Adding {name} to House…',
      noMatchesTitle: 'Connected to Whombat',
      noMatchesBody:
        '{name} is connected, but none of your Home Assistant devices matched it yet. Nothing was moved and Home Assistant keeps running as before.',
      close: 'Done',
      retryAttach: 'Try again',
    },
  },
  {
    section: {
      title: 'Verhuizen vanuit Home Assistant',
      devices: 'Apparaten',
      devicesCan: { one: '{count} kan naar Whombat', other: '{count} kunnen naar Whombat' },
      devicesNone: 'Nog niets kan naar Whombat',
      moving: { one: '{count} verhuizing bezig', other: '{count} verhuizingen bezig' },
      automations: 'Home Assistant-automatiseringen',
      automationsNotRead: 'Nog niet gelezen',
      open: 'Openen',
    },
    source: {
      title: 'Naar Whombat verhuizen',
      lead: 'Whombat kan zelf met deze apparaten praten, zonder Home Assistant ertussen. Er verandert niets tot jij omschakelt.',
      moving: 'Nu bezig',
      canMove: 'Kan naar Whombat',
      canMoveNone:
        'Nog niets kan verhuizen. Zet eerst de integratie van een apparaat op in Whombat, dan staat het hier.',
      through: 'Via {integration}',
      network: {
        one: 'Het hele {integration}-netwerk verhuist samen · {count} apparaat',
        other: 'Het hele {integration}-netwerk verhuist samen · {count} apparaten',
      },
      move: 'Verhuizen',
      moveAll: 'Alles verhuizen',
      moveAllMatched: 'Alle gekoppelde verhuizen',
      matchedGroup: {
        one: '{count} gekoppeld apparaat via {integration}',
        other: '{count} gekoppelde apparaten via {integration}',
      },
      open: 'Openen',
      notYet: 'Nog niet',
      ambiguous: 'Whombat vond meer dan één apparaat dat het kan zijn, dus het gokt niet.',
      unmatched: {
        one: 'Voor nog {count} apparaat heeft Whombat geen match.',
        other: 'Voor nog {count} apparaten heeft Whombat geen match.',
      },
      moved: 'Verhuisd',
      automations: 'Zet de automatiseringen van Home Assistant over, zodat Whombat ze doet.',
      looking: 'Kijken wat kan verhuizen…',
      failed: 'Whombat kon niet kijken wat kan verhuizen. Probeer het opnieuw.',
      tryAgain: 'Opnieuw proberen',
    },
    native: {
      title: 'Vanuit Home Assistant',
      line: 'Deze gaan nog via Home Assistant. Whombat kan zelf met ze praten via {integration}.',
    },
    preview: {
      device: '{name} naar Whombat verhuizen',
      integration: '{integration} naar Whombat verhuizen',
      matched: 'Gekoppelde {integration}-apparaten naar Whombat verhuizen',
      lead: 'Whombat praat er dan zelf mee via {integration}, niet meer via Home Assistant.',
      leadMatched: {
        one: 'Whombat verhuist 1 gekoppeld {integration}-apparaat vanuit Home Assistant. De rest blijft zoals het is.',
        other:
          'Whombat verhuist {count} gekoppelde {integration}-apparaten vanuit Home Assistant. De rest blijft zoals het is.',
      },
      leadNetwork:
        'Whombat neemt het hele {integration}-netwerk over van Home Assistant. Home Assistant stopt ermee.',
      leadNetworkStaying: {
        one: 'Whombat neemt van het {integration}-netwerk over wat het kan. Home Assistant blijft {integration} draaien voor het ene onderdeel dat blijft.',
        other:
          'Whombat neemt van het {integration}-netwerk over wat het kan. Home Assistant blijft {integration} draaien voor de {count} onderdelen die blijven.',
      },
      looking: 'Kijken wat er verhuist…',
      blocked: 'Wat het tegenhoudt',
      whatMoves: 'Wat er verhuist',
      proof: 'Hetzelfde apparaat: {proofs}',
      parts: { one: '{count} onderdeel blijft werken', other: '{count} onderdelen blijven werken' },
      newParts: 'Nieuw in Whombat',
      leftOut: 'Wat Whombat weglaat',
      leftOutLine: 'Whombat kan deze nog niet zelf lezen, dus House laat ze niet meer zien.',
      rewritten: 'Whombat-automatiseringen die het bijwerkt',
      rewrittenLine: 'Ze doen hetzelfde, nu via {integration}.',
      haKeeps: 'Wat Home Assistant houdt',
      haKeepsShared: 'Home Assistant houdt het apparaat. In Home Assistant verandert niets.',
      haKeepsNetwork:
        'Home Assistant stopt met {integration}. Wat het daar met deze apparaten doet, werkt dan niet meer.',
      haKeepsNetworkStaying: {
        one: 'Home Assistant blijft {integration} draaien voor het ene onderdeel dat er blijft.',
        other: 'Home Assistant blijft {integration} draaien voor de {count} onderdelen die er blijven.',
      },
      haAutomations: 'De Home Assistant-automatiseringen ervan',
      haAutomationsLine:
        'Die blijven in Home Assistant draaien. Zet ze over en zet ze aan, en zet dan die van Home Assistant uit.',
      alsoUses: 'Home Assistant gebruikt het ook in: {names}',
      appleHome: 'Apple Home ziet het via Home Assistant: {names}',
      forYou: {
        one: 'Het blijft op {count} Voor jou-pagina staan.',
        other: 'Het blijft op {count} Voor jou-pagina’s staan.',
      },
      screens: 'Het blijft op deze kamerschermen: {names}',
      noAccess: 'Home Assistant liet Whombat niet zien wat het verder nog gebruikt.',
      storedList: 'Home Assistant deed er te lang over, dus deze lijst is wat Whombat er eerder uit las.',
      prepare: 'Klaarzetten',
      prepareLine: 'Er verandert nog niets. Je schakelt pas bij de volgende stap om.',
      preparing: 'Klaarzetten…',
      alreadyMoving: 'Deze wordt al verhuisd.',
      openMove: 'Verhuizing openen',
      stayingDevices: {
        one: '1 {integration}-apparaat blijft in Home Assistant',
        other: '{count} {integration}-apparaten blijven in Home Assistant',
      },
      stayingDeviceReason: {
        unmatched: 'Nog geen duidelijke match in Whombat.',
        ambiguous: 'Meer dan één match, dus Whombat gokt niet.',
        moving: 'Wordt al verhuisd.',
        other_source: 'Gekoppeld aan een andere hub in Whombat.',
        needs_attention: 'Vraagt eerst even aandacht voordat het mee kan.',
      },
      ownerConfirm: {
        title: 'Bevestig dat dit dezelfde warmtepomp is',
        body: {
          one: 'Whombat koppelde 1 register ({coils}) tussen {haName} in Home Assistant en {nativeName} in Whombat.',
          other:
            'Whombat koppelde {count} registers ({coils}) tussen {haName} in Home Assistant en {nativeName} in Whombat.',
        },
        checkbox: 'Ja, {haName} en {nativeName} zijn dezelfde warmtepomp',
      },
      handover: {
        title: 'NibeGW overzetten',
        stepNote:
          '1. Noteer waar je NibeGW nu naartoe stuurt (het adres van Home Assistant), zodat je hem zo nodig kunt terugzetten.',
        previousTargetLabel: 'Adres van Home Assistant (voor terugzetten)',
        previousTargetPlaceholder: '10.100.0.10',
        stepPoint:
          '2. Richt je NibeGW-gateway op Whombat ({address}, doelpoort {listenPort}, leespoort {readPort}, schrijfpoort {writePort}).',
        stepPointNoAddress:
          '2. Richt je NibeGW-gateway op deze Whombat (doelpoort {listenPort}, leespoort {readPort}, schrijfpoort {writePort}).',
        activeTarget:
          'Richt je NibeGW-gateway op Whombat ({address}, doelpoort {listenPort}, leespoort {readPort}, schrijfpoort {writePort}).',
        activeTargetNoAddress:
          'Richt je NibeGW-gateway op deze Whombat (doelpoort {listenPort}, leespoort {readPort}, schrijfpoort {writePort}).',
        rollbackNote: 'Om later terug te verhuizen, richt je NibeGW eerst weer op {target}.',
        stepVerify: '3. Controleer of Whombat live metingen ontvangt voordat je omschakelt.',
        liveReadOk: 'Live meting bevestigd · {readings} van {totalReadings} metingen antwoorden.',
        liveReadWaiting: 'Wachten op een live meting van NibeGW.',
        checkConnection: 'Verbinding controleren',
        relayActive:
          'Relay actief naar {target}. Zet het gateway-adres van de Nibe-integratie in Home Assistant op {address} en laat alleen Whombat bij de toegestane bronnen van NibeGW staan, zodat alleen Whombat schrijft.',
        relayActiveNoAddress:
          'Relay actief naar {target}. Zet het gateway-adres van de Nibe-integratie in Home Assistant op het adres van deze Whombat en laat alleen Whombat bij de toegestane bronnen van NibeGW staan, zodat alleen Whombat schrijft.',
        relayNote:
          'Wil je dat Home Assistant blijft meelezen naast Whombat? Zet de relay aan op de Nibe-integratiepagina, zet het gateway-adres van de Nibe-integratie in Home Assistant op {address} en laat alleen Whombat bij de toegestane bronnen van NibeGW staan.',
        relayNoteNoAddress:
          'Wil je dat Home Assistant blijft meelezen naast Whombat? Zet de relay aan op de Nibe-integratiepagina, zet het gateway-adres van de Nibe-integratie in Home Assistant op het adres van deze Whombat en laat alleen Whombat bij de toegestane bronnen van NibeGW staan.',
      },
      proofs: {
        mac: 'het netwerkadres',
        serial: 'het serienummer',
        hue_id: 'het Hue-id',
        matter_uid: 'het Matter-id',
        zigbee_ieee: 'het Zigbee-adres',
        zwave_node: 'de Z-Wave-node',
        integration_uid: 'het eigen id',
        coil_address: 'de warmtepompregisters',
        owner_confirm: 'jouw bevestiging',
      },
    },
    move: {
      title: '{name} verhuizen',
      titleMany: { one: '{count} apparaat verhuizen', other: '{count} apparaten verhuizen' },
      steps: {
        prepare: 'Klaar',
        switch: 'Omschakelen',
        check: 'Controleren',
        confirm: 'Zeggen dat het werkt',
      },
      stepLines: {
        prepare: 'Het plan staat klaar. Er is nog niets veranderd.',
        switch: 'Whombat neemt het over, en de kopie van Home Assistant wordt verborgen.',
        check: 'Whombat controleert of elk onderdeel antwoordt.',
        confirm: 'Zodra je zegt dat het werkt, blijft het zo.',
      },
      stepState: {
        done: 'Gedaan',
        current: 'Nu',
        waiting: 'Straks',
        undone: 'Teruggedraaid',
        cancelled: 'Geannuleerd',
      },
      switchNow: 'Omschakelen naar Whombat',
      switching: 'Omschakelen…',
      checkNow: 'Controleren',
      checking: 'Controleren…',
      confirmNow: 'Het werkt',
      confirming: 'Opslaan…',
      checkedAt: 'Gecontroleerd {time}',
      answers: 'Antwoordt',
      answersSplit:
        'Antwoordt · {readings}/{totalReadings} metingen, {settings}/{totalSettings} instellingen',
      answersPartly: 'Antwoordt deels · {live} van {total} bedieningen',
      silent: 'Antwoordt niet',
      notAnswering: '{integration} antwoordde niet.',
      allAnswer: 'Alles antwoordt. Probeer het zelf één keer, en zeg dan dat het werkt.',
      notAll: 'Nog niet alles antwoordt. Controleer het zo nog een keer.',
      confirmed: 'Verhuisd. Whombat doet het nu.',
      rolledBack: 'Teruggezet. Home Assistant doet het weer.',
      moveBack: 'Terugzetten',
      movingBack: 'Terugzetten…',
      moveBackTitle: '{name} terugzetten?',
      moveBackBody:
        'Home Assistant doet het weer, en de Whombat-automatiseringen die deze verhuizing bijwerkte, worden weer zoals ze waren. Een die je sindsdien hebt aangepast, houdt jouw aanpassing.',
      moveBackNetwork:
        'Zet {integration} eerst weer aan in Home Assistant, zodat Home Assistant weer voor deze apparaten antwoordt.',
      moveBackGateway:
        'Richt je NibeGW-gateway eerst weer op {target}, zodat Home Assistant weer voor de warmtepomp antwoordt.',
      moveBackGatewayUnknown:
        'Richt je NibeGW-gateway eerst weer op Home Assistant, zodat die weer voor de warmtepomp antwoordt.',
      keep: 'Laten staan',
      cancel: 'Deze verhuizing annuleren',
      cancelling: 'Annuleren…',
      cancelTitle: 'Verhuizing van {name} annuleren?',
      cancelBody: 'Er is nog niets veranderd, dus Home Assistant blijft het gewoon doen.',
      cancelled: 'Geannuleerd. Er is niets veranderd.',
      noMoveBack: 'Je zei dat het werkt, dus het blijft bij Whombat.',
      notSure:
        'Whombat antwoordde niet op tijd, dus dit is misschien gebeurd. Kijk eerst naar de verhuizing voor je het opnieuw probeert.',
      lookAgain: 'Opnieuw kijken',
      states: {
        prepared: 'Klaar om om te schakelen',
        switched: 'Omgeschakeld · controleer het',
        checked: 'Gecontroleerd · zeg of het werkt',
        confirmed: 'Verhuisd',
        rolled_back: 'Teruggezet',
        cancelled: 'Geannuleerd',
      },
      updated: {
        one: '{count} Whombat-automatisering gebruikt het nu direct.',
        other: '{count} Whombat-automatiseringen gebruiken het nu direct.',
      },
    },
    handoff: {
      title: 'Home Assistant-automatiseringen',
      status: {
        waiting_replacement: 'Draait nog in Home Assistant. Zet hem eerst over en zet hem aan.',
        offer_turn_off: 'De kopie in Whombat staat aan. Die in Home Assistant uitzetten?',
        turning_off:
          'Whombat hoorde niets terug van Home Assistant, dus hij staat misschien al uit. Zet hem opnieuw uit, of laat weten dat je het daar hebt gedaan.',
        turned_off: 'Uit in Home Assistant.',
        manual_required: 'Zet hem zelf uit in Home Assistant, en laat het Whombat dan weten.',
        manual_done: 'Je hebt hem uitgezet in Home Assistant.',
      },
      bringOver: 'Overzetten',
      switchOff: 'Uitzetten',
      switchedByHand: 'Ik heb hem daar uitgezet',
      errors: {
        source_unavailable: 'Home Assistant antwoordde niet. Probeer het zo opnieuw.',
        replacement_not_ready:
          'Zet hem eerst over en zet de kopie in Whombat aan, zodat iets het blijft doen.',
        move_invalid_state: 'Die wacht niet meer op uitzetten. Kijk opnieuw naar de verhuizing.',
        invalid_target:
          'Die automatisering hoort niet meer bij deze verhuizing. Kijk opnieuw naar de verhuizing.',
      },
    },
    needsWord: {
      title: 'Heeft jouw keuze nodig',
      line: 'Verhuizen vanuit Home Assistant',
      check: 'Controleer of {name} via Whombat antwoordt.',
      confirm: 'Werkt {name}? Zeg het, of zet hem terug.',
      switchOff: 'Zet “{name}” uit in Home Assistant: de kopie in Whombat doet het nu.',
      manual: 'Zet “{name}” zelf uit in Home Assistant, en laat het Whombat dan weten.',
      turningOff: 'Whombat hoorde niets terug van Home Assistant over “{name}”. Kijk of hij daar uit staat.',
      bothOn: {
        one: '{count} automatisering gaat dubbel: in Whombat en in Home Assistant.',
        other: '{count} automatiseringen gaan dubbel: in Whombat en in Home Assistant.',
      },
      open: 'Openen',
    },
    blocks: {
      no_device_match: 'Whombat kan dit apparaat nog niet zelf vinden.',
      ambiguous_device_match: 'Whombat vond meer dan één apparaat dat {device} kan zijn, dus het gokt niet.',
      house_automations_required:
        'Een heel netwerk verhuizen vraagt om huisautomatiseringen, en deze Whombat kan die nog niet doen.',
      apple_home_bridge_required:
        'Apple Home ziet {device} via Home Assistant, en de eigen Apple Home van Whombat staat nog niet aan.',
      automation_cannot_rewrite:
        '“{automation}” gebruikt dit apparaat op een manier die Whombat niet kan bijwerken.',
      native_source_not_answering: '{integration} antwoordt Whombat nu niet.',
      ha_source_not_found: 'Whombat kan deze Home Assistant niet meer vinden.',
      native_source_not_found: 'Whombat kan de integratie niet meer vinden.',
      move_already_in_progress: '{device} wordt al verhuisd.',
      device_already_moved: '{device} gaat al via Whombat.',
      no_devices_to_move: 'Hier valt niets te verhuizen.',
      release_gate_closed: 'Deze Whombat heeft een update nodig voor hij apparaten kan verhuizen.',
      ambiguous_capability_match: 'Whombat ziet nog niet welke schakelaar van {device} welke is.',
      integration_device_unmatched: '{device} zit op dit netwerk, maar Whombat vindt hem nog niet.',
      move_would_loosen_access: 'Leden zouden op Whombat meer met {device} kunnen dan nu.',
      move_unmatched_control:
        'Whombat kan {part} nog niet zelf bedienen, dus met de verhuizing raak je dat kwijt.',
      unmatched_capability_in_use: 'Iets in Whombat gebruikt {part}, en Whombat kan dat nog niet zelf lezen.',
      owner_confirmation_required:
        'Bevestig eerst dat {device} hetzelfde apparaat is voordat je het verhuist.',
    },
    fixes: {
      no_device_match: 'Zet eerst de integratie ervan op in Whombat.',
      ambiguous_device_match: 'Haal het apparaat dat er niet meer is uit de integratie, en kijk dan opnieuw.',
      house_automations_required: 'Werk Whombat bij en kijk dan opnieuw.',
      apple_home_bridge_required: 'Zet eerst Apple Home aan in de huisinstellingen.',
      automation_cannot_rewrite: 'Pas die automatisering aan of zet hem uit, en kijk dan opnieuw.',
      native_source_not_answering: 'Kijk of het aan staat en verbonden is, en kijk dan opnieuw.',
      native_source_not_found: 'Zet de integratie opnieuw op in de huisinstellingen.',
      move_already_in_progress: 'Open die verhuizing om verder te gaan.',
      release_gate_closed: 'Werk Whombat bij en kijk dan opnieuw.',
      ambiguous_capability_match: 'Laat het voorlopig in Home Assistant.',
      integration_device_unmatched: 'Zorg dat hij aan staat en binnen bereik is, en kijk dan opnieuw.',
      move_would_loosen_access: 'Kijk eerst hoe {device} gemarkeerd is in de huisinstellingen.',
      move_unmatched_control: 'Laat het voorlopig in Home Assistant.',
      unmatched_capability_in_use: 'Haal het eerst van Voor jou of uit de automatisering.',
      owner_confirmation_required:
        'Vink het bevestigingsvakje hierboven aan zodra je de registers hebt gecontroleerd.',
    },
    rewrite: {
      unmatched_entity: 'Hij gebruikt een onderdeel dat Whombat nog niet zelf kan lezen.',
      ha_scene_or_script: 'Hij start een scène of script van Home Assistant.',
      action_not_allowed: 'Hij doet iets wat Whombat nooit uit zichzelf doet.',
      trigger_state_unsupported: 'Hij wacht op een stand die Whombat niet kan volgen.',
      ha_template_reference: 'Hij gebruikt een template van Home Assistant.',
      unsupported_direct_target: 'Hij praat rechtstreeks met Home Assistant.',
      names_native_copy: 'Hij gebruikt de eigen kopie van dit apparaat in Whombat.',
    },
    errors: {
      ambiguous_capability_match:
        'Whombat kan nog niet zien welke schakelaar van dit apparaat welke is, dus het kan hem niet veilig verhuizen.',
      integration_device_unmatched:
        'Whombat vindt nog niet elk apparaat van deze integratie, dus het kan het hele netwerk niet overnemen.',
      move_plan_stale: 'Het apparaat is veranderd sinds je deze verhuizing klaarzette.',
      move_would_loosen_access: 'Leden zouden op Whombat meer met dit apparaat kunnen dan nu.',
      move_check_failed:
        'Niet elk onderdeel van het apparaat antwoordde via Whombat. Controleer het opnieuw.',
      move_in_progress: 'Dit apparaat wordt verhuisd. Rond de verhuizing af of zet hem eerst terug.',
      move_unmatched_control:
        'Whombat kan dit onderdeel van het apparaat nog niet zelf bedienen, dus met de verhuizing raak je het kwijt.',
      unmatched_capability_in_use:
        'Iets in Whombat gebruikt een onderdeel van dit apparaat dat Whombat nog niet zelf kan lezen.',
      native_source_not_answering: 'Het apparaat antwoordt Whombat nu niet.',
      ha_not_answering_for_device:
        'Home Assistant antwoordt nog niet voor dit apparaat. Zet de integratie eerst weer aan in Home Assistant.',
      move_not_found: 'Die verhuizing is er niet meer. Kijk opnieuw.',
      move_invalid_state: 'Die stap is niet meer aan de beurt. Kijk opnieuw naar de verhuizing.',
      move_already_confirmed: 'Je zei al dat het werkt, dus het kan niet meer terug.',
      move_already_in_progress: 'Dit apparaat wordt al verhuisd.',
      native_device_missing: 'Het apparaat is weg uit de integratie.',
      device_already_moved: 'Dit apparaat gaat al via Whombat.',
      no_device_match: 'Whombat kan dit apparaat nog niet zelf vinden.',
      ambiguous_device_match: 'Whombat vond meer dan één apparaat dat dit kan zijn, dus het gokt niet.',
      house_automations_required:
        'Een heel netwerk verhuizen vraagt om huisautomatiseringen, en deze Whombat kan die nog niet doen.',
      apple_home_bridge_required:
        'Apple Home ziet dit apparaat via Home Assistant, en de eigen Apple Home van Whombat staat nog niet aan.',
      automation_cannot_rewrite:
        'Een Whombat-automatisering gebruikt dit apparaat op een manier die Whombat niet kan bijwerken.',
      release_gate_closed: 'Deze Whombat heeft een update nodig voor hij apparaten kan verhuizen.',
      native_instance_not_found: 'Whombat kan de integratie niet meer vinden.',
      no_ha_source: 'Dit huis heeft geen Home Assistant.',
      source_unavailable:
        'Home Assistant of de integratie staat uit of is weg in de huisinstellingen, dus Whombat kan niet omschakelen.',
      replacement_not_ready: 'Zet eerst de kopie in Whombat aan, zodat iets het blijft doen.',
      manual_turn_off_required: 'Zet hem zelf uit in Home Assistant, en laat het Whombat dan weten.',
      no_devices_to_move: 'Hier valt niets te verhuizen.',
      owner_confirmation_required: 'Bevestig eerst dat dit hetzelfde apparaat is voordat je het verhuist.',
      invalid_relay_target:
        'Vul een geldig IPv4-adres van Home Assistant op je netwerk in, niet dat van de gateway zelf.',
    },
    next: {
      move_plan_stale: 'Annuleer deze verhuizing en zet hem dan opnieuw klaar.',
      native_device_missing: 'Annuleer deze verhuizing en zet hem dan opnieuw klaar.',
      source_unavailable: 'Zet hem weer aan in de huisinstellingen, of annuleer deze verhuizing.',
      move_would_loosen_access: 'Kijk eerst hoe het gemarkeerd is in de huisinstellingen.',
      integration_device_unmatched:
        'Zorg dat al zijn apparaten aan staan en binnen bereik zijn, en kijk dan opnieuw.',
      native_instance_not_found: 'Zet de integratie opnieuw op in de huisinstellingen.',
    },
    theIntegration: 'De integratie',
    moveBack: {
      until_confirmed: 'Je kunt hem terugzetten tot je zegt dat het werkt.',
      needs_home_assistant: 'Om hem later terug te zetten, moet Home Assistant deze integratie draaien.',
    },
    entities: {
      moving: {
        one: '1 van {total} onderdelen gaat naar Whombat.',
        other: '{count} van {total} onderdelen gaan naar Whombat.',
      },
      staying: {
        one: '1 blijft in Home Assistant en werkt alleen zolang Home Assistant {integration} draait',
        other:
          '{count} blijven in Home Assistant en werken alleen zolang Home Assistant {integration} draait',
      },
      why: {
        made_in_ha_ui:
          'Gemaakt in de schermen van Home Assistant, dus Whombat ziet niet welke adressen ze gebruiken.',
        own_unique_id: 'Je gaf ze in Home Assistant een eigen id, dus Whombat kan ze niet koppelen.',
        not_in_project: 'Staan niet in het projectbestand dat je Whombat gaf.',
        read_differently: 'Whombat leest hun adres als een ander soort onderdeel.',
        ha_connection: 'De eigen metingen van Home Assistant over zijn verbinding.',
        with_its_device:
          'Hoort bij een apparaat waarvan andere onderdelen blijven, dus het hele apparaat blijft.',
        setpoint_shift:
          'Zet de temperatuur door een basiswaarde hoger of lager te schuiven, en dat kan Whombat nog niet.',
        setpoint_differs: 'Home Assistant leest of zet de temperatuur op andere adressen dan Whombat.',
        unclear: 'Whombat kan niet zien welk onderdeel uit het projectbestand het is.',
      },
    },
    takeover: {
      title: 'Laat Whombat het overnemen',
      lead: 'Whombat vond hubs op je netwerk die je via Home Assistant gebruikt. Verhuis wat overeenkomt — Home Assistant blijft ernaast draaien.',
      setupAndMove: 'Overnemen',
      moveMatched: 'Bekijken en verhuizen',
      foundOnNetwork: {
        one: 'Gevonden op je netwerk · 1 apparaat in Home Assistant',
        other: 'Gevonden op je netwerk · {count} apparaten in Home Assistant',
      },
      foundWithHost: {
        one: '{host} · 1 apparaat in Home Assistant',
        other: '{host} · {count} apparaten in Home Assistant',
      },
      readyToMove: {
        one: 'Klaar · 1 gekoppeld apparaat in Home Assistant',
        other: 'Klaar · {count} gekoppelde apparaten in Home Assistant',
      },
      readyToConnect: {
        one: 'Ingesteld op Whombat · 1 apparaat in Home Assistant',
        other: 'Ingesteld op Whombat · {count} apparaten in Home Assistant',
      },
      flowTitle: 'Laat Whombat {name} overnemen',
      step1Title: 'Stap 1 van 2 · {name} verbinden',
      step1Lead:
        'Verbind {name} eerst met Whombat. Home Assistant blijft ernaast draaien en er verhuist nog niets.',
      step2Title: 'Stap 2 van 2 · Gekoppelde apparaten verhuizen',
      connecting: '{name} toevoegen aan Huis…',
      noMatchesTitle: 'Verbonden met Whombat',
      noMatchesBody:
        '{name} is verbonden, maar geen van je apparaten in Home Assistant kwam er al mee overeen. Er is niets verhuisd en Home Assistant draait gewoon door.',
      close: 'Klaar',
      retryAttach: 'Opnieuw proberen',
    },
  },
);
