-- Turns recorded what was hidden from who asked while a member who sees every channel could still search the owner's
-- past sessions (and so remember what only the owner reads). Those records count as unknown again: a member's turn
-- starts fresh rather than carry on one of their sessions, as it does for a turn from before the column.
UPDATE "dispatches" SET "hidden_channels" = NULL WHERE "hidden_channels" IS NOT NULL;
