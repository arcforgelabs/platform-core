-- One appearance per agent, shared by all its users and browsers.
-- Assign legacy agents lazily when an authorized person first lists them.
CREATE TABLE agent_appearance (
  box_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  palette TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT 'lobster' CHECK (style IN ('lobster', 'pixel'))
);
CREATE INDEX agent_appearance_account ON agent_appearance (account_id, palette);
