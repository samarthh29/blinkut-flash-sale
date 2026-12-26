-- Finds recent reservations for the restock suggestions. A normal index would make every reserve
-- slower. This kind (BRIN) only notes the earliest and latest time per block of the table, which
-- is enough here because new rows are added in order of time. "autosummarize" lets Postgres note
-- new blocks in the background. Blocks not noted yet are simply read, so no row is ever missed.
CREATE INDEX reservations_by_time ON inventory.reservations USING brin (created_at)
  WITH (autosummarize = on);
