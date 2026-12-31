-- The box connector contract (step 1 of the box connector design, Jordan
-- 24 November 2026). The console keeps two documents per box: what it
-- wants (box_wanted_state) and what the box last said it has
-- (box_reported_state). The box connector, an Arc Forge OpenClaw plugin on
-- the box, dials out to /api/connector/* (connector-api.ts), reads the
-- wanted state and reports back. The box's own OpenClaw config stays the
-- real store: these rows are the console's wish and the console's copy.
-- worker/connector/contract.ts holds the field list.
--
-- box_wanted_state: one row per box. version only goes up; each change in
-- the console writes the next version. fields is a JSON object of contract
-- fields; a field that is absent means "no opinion".
CREATE TABLE box_wanted_state (
  box_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  fields TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- box_reported_state: one row per box, the last report of its connector.
-- applied_version: the wanted version the connector last applied (0: none).
-- fields: the box's real value of each contract field. results: per field,
-- applied, kept (the user changed it in the box) or failed. status: the
-- heartbeat (OpenClaw version, update channel, automatic updates). Never a
-- secret, a message or a file.
CREATE TABLE box_reported_state (
  box_id TEXT PRIMARY KEY,
  applied_version INTEGER NOT NULL CHECK (applied_version >= 0),
  fields TEXT NOT NULL,
  results TEXT NOT NULL,
  status TEXT NOT NULL,
  reported_at INTEGER NOT NULL
);

-- Which connector service token belongs to which box. The token is a
-- Cloudflare Access service token on the connector Access app; the Worker
-- reads its client ID from the verified Access token and finds the box
-- here. No row: the token reaches nothing. Rows are written by the box
-- build (a later step), never by a person's route.
CREATE TABLE box_connectors (
  client_id TEXT PRIMARY KEY,
  box_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
