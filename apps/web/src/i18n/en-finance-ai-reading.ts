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
  'fin.ai.where.localHost': 'Uses {model} on your own network ({host}). Documents stay on your network.',
  'fin.ai.where.local': 'Uses {model} on your own network. Documents stay on your network.',
  'fin.ai.where.gateway':
    'Uses {model} in the cloud ({vendor} via {gateway}). Only that document leaves your Whombat.',
  'fin.ai.where.cloud': 'Uses {model} in the cloud ({vendor}). Only that document leaves your Whombat.',
  'fin.ai.notReady': '{model} isn’t ready right now, so documents won’t be sent to another model.',
  'fin.ai.optionNotReady': '{label} (not ready)',
  'fin.ai.provider.claude': 'Claude',
  'fin.ai.provider.codex': 'ChatGPT',
  'fin.ai.provider.local': 'Local network',

  // Dossier review screen & receipt form
  'fin.ai.reading': 'Reading this document with {model}…',
  'fin.ai.unconfirmed':
    'Read by AI ({model}). Check every marked field and confirm before Whombat drafts a booking.',
  'fin.ai.totalsOff': 'The figures don’t add up — check the amounts before confirming.',
  'fin.ai.confirmFields': 'Confirm fields',
  'fin.ai.confirmSave': 'Confirm and save',
  'fin.ai.confirmReceipt': 'Confirm and save receipt',
  'fin.ai.readNow': 'Read with AI',
  'fin.ai.readAgain': 'Try AI reading again',
  'fin.ai.waitsConfirm': 'Confirm the AI-read fields before Whombat drafts a booking.',
  'fin.ai.receiptReading': 'Reading this receipt with {model}…',
  'fin.ai.receiptNotice': 'Fields marked AI were read by {model}. Check each one before saving.',
  'fin.ai.failed.unreadable': 'AI couldn’t read this document. Type the fields yourself.',
  'fin.ai.failed.provider_not_ready':
    '{model} wasn’t ready, so this document wasn’t read with AI. Type the fields or try again once it is ready.',
  'fin.ai.failed.model_failed': 'AI reading stopped with an error. Type the fields or try again.',
  'fin.ai.failed.timed_out': 'AI reading took too long and stopped. Type the fields or try again.',
  'fin.ai.failed.no_report': 'AI didn’t return fields for this document. Type the fields or try again.',
} as const;
