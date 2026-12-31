-- One pixel mascot per agent, picked at random by the Worker when the agent
-- is first listed. Existing agents get one lazily on their next listing.
ALTER TABLE agent_appearance ADD COLUMN mascot TEXT;
CREATE INDEX agent_appearance_mascot ON agent_appearance (account_id, mascot);
