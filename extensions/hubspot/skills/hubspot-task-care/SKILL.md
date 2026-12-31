---
name: hubspot-task-care
description: "Review and tidy HubSpot tasks in chat: what is a priority, what is stale or overdue, and close, reschedule, reassign or edit tasks on request."
---

# HubSpot task care

Use `hs_tasks` and `hs_owners`. Read the portal timezone with `hs_status`
before you talk about dates.

## Read the list

Search open tasks: `hs_task_status` NEQ `COMPLETED`, sorted by `hs_timestamp`
ascending, with properties `hs_task_subject`, `hs_task_body`,
`hs_task_priority`, `hs_task_status`, `hs_timestamp`, `hubspot_owner_id`,
`hs_lastmodifieddate`, `hs_createdate`. Default to the person's own tasks
(their owner id); include others only when asked.

## Answer "what is a priority"

Rank by: overdue first, then due in the next 2 business days, then `HIGH`
priority, then linked to an open deal. Show at most 10, one line each:
subject, due date, linked contact or deal, and why it is on the list.

## Answer "what is stale"

Stale means one of: overdue by more than 7 days; not modified for 21 days;
or linked to a deal that is closed won or closed lost. Group them by reason,
and propose one action for each: close, reschedule, or reassign.

## Change tasks

- Close: `hs_tasks` `action: "complete"`.
- Reschedule, re-prioritise, rename, reassign: `action: "update"` with only
  the changed properties.
- Delete only when the person says "delete"; otherwise close.
- For more than 5 tasks at once, list what will change and ask once before
  you write. For 5 or fewer, do it and report.

Writes are live. Report each change in one line after it is done.
