-- The rebuildable gateway: the order runner's own state lives here, not on
-- The gateway service, so a rebuilt gateway goes on with each order from its
-- last finished stage. Read and written only through /api/runner/*
-- (runner.ts) with the runner's service token.
--
-- progress: the runner's progress of one order (the box, the rendered
-- customer file, the Deploy record number, commits, done stages and their
-- times, a stop), as JSON signed by the runner. The console never reads
-- inside it and cannot change it: the runner checks the signature. It holds
-- no secret, and nothing that the repository, the Deploy record or the
-- order row does not already hold.
ALTER TABLE runner_orders ADD COLUMN progress TEXT;
-- The halt latch: at most one row. While it is here no order starts. The
-- runner sets it; only a reviewed resume that names the same tag clears it.
CREATE TABLE runner_halt (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  tag TEXT NOT NULL CHECK (tag IN ('console', 'orders', 'manual')),
  at INTEGER NOT NULL
);
