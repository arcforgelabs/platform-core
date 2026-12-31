-- Staff intake only. A request is not permission to spend or apply a plan.
CREATE TABLE staff_box_build_requests (
  id TEXT PRIMARY KEY NOT NULL,
  account TEXT NOT NULL,
  recipient TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL
);
CREATE INDEX staff_box_build_requests_recent ON staff_box_build_requests (requested_at, id);
CREATE TABLE staff_box_build_results (
  request_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_box_build_requests(id),
  box_id TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('building', 'needs_attention', 'ready'))
);
