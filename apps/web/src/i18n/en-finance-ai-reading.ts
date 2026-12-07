/**
 * Finance opt-in AI reading for receipt photos and unreadable PDFs (English source). Kept in its own file so
 * `en-finance.ts` stays under the line cap.
 */
export const EN_FINANCE_AI_READING = {
  // Field source marker
  'fin.src.ai': 'AI',
  'fin.srcTitle.ai': 'Read by AI — confirm before booking',

  // Settings → Finance section
  'fin.ai.title': 'Reading photos and scans with AI',
  'fin.ai.line':
    'Off by default for each business. When on, a receipt photo or unreadable PDF fills in its fields for you to confirm. Only that document is sent, never your other books.',
  'fin.ai.toggle': 'Read photos and scans with AI for {business}',
  'fin.ai.modelLabel': 'Model for {business}',
  'fin.ai.off': 'Off. Receipt photos and scanned PDFs wait for you to type.',
  'fin.ai.noModels': 'Set up a model in Settings → AI or a local model first.',
  'fin.ai.unlisted': 'Whombat hasn’t had a list of models from {providers} yet. They show here once it has.',
  'fin.ai.where.localHost': 'Uses {model} on your own network ({host}). Documents stay on your network.',
  'fin.ai.where.local': 'Uses {model} on your own network. Documents stay on your network.',
  'fin.ai.where.gateway':
    'Uses {model} in the cloud ({vendor} via {gateway}). Only that document leaves your Whombat.',
  'fin.ai.where.gatewayAt':
    'Uses {model} in the cloud ({vendor} via {gateway} at {address}). Only that document leaves your Whombat.',
  'fin.ai.where.cloud': 'Uses {model} in the cloud ({vendor}). Only that document leaves your Whombat.',
  'fin.ai.where.internet': 'Uses {model} at {host} on the internet. Only that document leaves your Whombat.',
  'fin.ai.where.unreachable': 'Whombat can’t reach {model} where it is set up, so nothing is sent.',
  'fin.ai.notReady': '{model} isn’t ready right now, so documents won’t be sent to another model.',
  'fin.ai.unavailable': '{model} isn’t on this Whombat any more. Nothing is sent until you pick a model.',
  'fin.ai.routeChanged': 'Where {model} runs has changed, so nothing is sent until you agree.',
  'fin.ai.routeAgree': 'Send there',
  'fin.ai.optionNotReady': '{label} (not ready)',
  'fin.ai.optionUnavailable': '{label} (unavailable)',
  'fin.ai.provider.claude': 'Claude',
  'fin.ai.provider.codex': 'ChatGPT',
  'fin.ai.provider.local': 'Local network',
  'fin.ai.provider.internet': 'Internet',
  'fin.ai.provider.own': 'Your own model',
  'fin.ai.pickAgree': 'Send documents to {model} from now on?',
  'fin.ai.pickCancel': 'Keep the current one',
  'fin.ai.notYet': 'AI reading starts after the next update.',
  'fin.ai.readWaitingBtn': {
    one: 'Read the waiting document now',
    other: 'Read the {count} waiting documents now',
  },
  'fin.ai.readWaitingBusy': 'Starting…',
  'fin.ai.readWaitingExplain':
    'Reads unreadable documents, documents missing required fields, and documents without a supplier. Nothing is booked until you confirm what AI read.',
  'fin.ai.wait.unreadable': {
    one: '1 unreadable',
    other: '{count} unreadable',
  },
  'fin.ai.wait.noSupplier': {
    one: '1 without a supplier',
    other: '{count} without a supplier',
  },
  'fin.ai.wait.missingFields': {
    one: '1 missing required fields',
    other: '{count} missing required fields',
  },
  'fin.ai.wait.missingOther': {
    one: '1 missing other fields',
    other: '{count} missing other fields',
  },
  'fin.ai.readWaitingStarted': {
    one: 'Started reading 1 waiting document.',
    other: 'Started reading {count} waiting documents.',
  },
  'fin.ai.readWaitingRemaining': {
    one: 'Started reading {started} documents. 1 more waits.',
    other: 'Started reading {started} documents. {count} more wait.',
  },
  'fin.ai.readWaitingNone': 'Nothing left to read right now.',
  'fin.ai.sharedOff': {
    one: '1 waiting document from a shared mail folder stays unread because AI reading is off for {businesses}.',
    other:
      '{count} waiting documents from a shared mail folder stay unread because AI reading is off for {businesses}.',
  },
  'fin.ai.sharedDiffers': {
    one: '1 waiting document from a shared mail folder stays unread because {businesses} use different AI models or places.',
    other:
      '{count} waiting documents from a shared mail folder stay unread because {businesses} use different AI models or places.',
  },
  'fin.ai.docSharedOff': 'AI reading is off for {businesses}, so this document wasn’t read with AI.',
  'fin.ai.docSharedDiffers':
    'The businesses this mail folder serves ({businesses}) use different AI models or places, so this document wasn’t read with AI. Choose a business, or set the same model in Settings.',
  'fin.ai.openSettings': 'Open Settings',
  'fin.ai.todoHintLead': 'AI reading could read this —',
  'fin.ai.todoHintLink': 'turn it on in Settings',
  'fin.ai.todoHintDismiss': 'Dismiss',

  // Dossier review screen & receipt form
  'fin.ai.reading': 'Reading this document with {model}…',
  'fin.ai.unconfirmed':
    'Read by AI ({model}). Check every marked field and confirm before Whombat suggests a booking.',
  'fin.ai.unconfirmedReceipt':
    'Read by AI ({model}). Check it in Type receipt before Whombat suggests a booking.',
  'fin.ai.totalsOff': 'The figures don’t add up — check the amounts before confirming.',
  'fin.ai.coverage': 'AI saw the first {pages} of {of} pages: check the rest yourself.',
  'fin.ai.coverageUnknown': 'AI may not have seen every page: check them yourself.',
  'fin.ai.confirmFields': 'Confirm fields',
  'fin.ai.confirmSave': 'Confirm and save',
  'fin.ai.confirmReceipt': 'Confirm and save receipt',
  'fin.ai.readNow': 'Read with AI',
  'fin.ai.readAgain': 'Try AI reading again',
  'fin.ai.waitsConfirm': 'Confirm the AI-read fields before Whombat suggests a booking.',
  'fin.ai.waitsReceipt': 'Check what AI read in Type receipt before Whombat suggests a booking.',
  'fin.ai.receiptReading': 'Reading this receipt with {model}…',
  'fin.ai.receiptNotice': 'Fields marked AI were read by {model}. Check each one before saving.',
  'fin.ai.failed.unreadable': 'AI couldn’t read this document. Type the fields yourself.',
  'fin.ai.failed.provider_not_ready':
    '{model} wasn’t ready, so this document wasn’t read with AI. Type the fields or try again once it is ready.',
  'fin.ai.failed.model_failed': 'AI reading stopped with an error. Type the fields or try again.',
  'fin.ai.failed.timed_out': 'AI reading took too long and stopped. Type the fields or try again.',
  'fin.ai.failed.no_report': 'AI didn’t return fields for this document. Type the fields or try again.',
  'fin.ai.failed.stopped':
    'AI reading stopped because the business’s AI setting or this document changed. Type the fields or try again.',
  'fin.ai.failed.route_changed':
    'Where {model} runs has changed, so this document wasn’t sent. Agree in Settings → Finance, or type the fields.',
  'fin.ai.failed.unsupported_file': 'This file can’t be given to an AI model. Type the fields yourself.',
  'fin.ai.failed.not_yet': 'AI reading starts after the next update, and reads this document then.',

  // Refusals
  'fin.err.ai_route_changed': 'This model now sends documents somewhere else. Check where and agree again.',
  'fin.err.ai_not_yet': 'AI reading starts after the next update.',
  'fin.f.netRate': 'Amount without VAT ({rate} %)',
  'fin.f.vatTotal': 'Total VAT',
  'fin.err.ai_unconfirmed': 'Check what AI read on the document’s page first.',
} as const;
