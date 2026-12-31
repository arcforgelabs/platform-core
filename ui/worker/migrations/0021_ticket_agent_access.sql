-- What each box's agent may do with support tickets through the box
-- connector (Jordan, 24 Nov 2026). An Owner or Admin sets it in the console;
-- the plugin on the box can only narrow it. No row: the agent may open and
-- follow the tickets it opened, and nothing else (ticket-access.ts).
CREATE TABLE ticket_agent_access (
  box_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  -- JSON, ticket-access.ts parseAccess: {own, for, boxes, anyBox, account}.
  access TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
