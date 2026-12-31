-- An agent's own name, set by an Owner or Admin from the agent card (Jordan,
-- 25 Nov 2026). NULL: the name from the platform inventory (tofu/console).
ALTER TABLE agent_appearance ADD COLUMN label TEXT;
