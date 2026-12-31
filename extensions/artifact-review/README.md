# Artifact Review

A native OpenClaw plugin for static HTML and SVG review.
Save comments without sending them. Review a parallel copy without replacing the original artifact.

## Use

Ask your agent to call artifact_review_publish with a title, complete HTML and its SHA-256.
The tool saves the exact UTF-8 source and returns a native review launcher.
The signed-in viewer opens the review panel in that same session.

- Leave Inspect off to use normal static controls.
- Use Inspect to select HTML or SVG elements. Group adds targets on touch screens too.
- Use Focus document, then Up/Down and Enter, for keyboard selection. Escape clears it.
- Use Region and drag over the document. Check the nonblank preview.
- Enter a comment and select Save note. Save sends nothing.
- Edit note changes an Unsent note. Saved notes survive reload.
- Prepare chat handoff selects new Unsent notes, without sending them.

To send, select Review handoff under Plugins → Advanced → Customize UI → Composer.
Load review draft previews the notes without changing the chat composer.
Confirm review send submits that preview through the Gateway. Artifact Review
records admission for the exact session and handoff. Admission is not proof of
delivery. Losing the receipt keeps the notes locked against another send.
Existing pending or unknown handoffs still need a transcript check.

Notes are shared with current session writers, not private to one reviewer.
Read-only guests are not supported. Each source revision and conversation reset stays separate.

Agents can call artifact_review_read with the review ID for note metadata.
Add noteId to retrieve that note's region PNG. The host supplies the conversation identity.

## Compatible content

Use accessible static HTML, SVG, CSS, embedded PNG/JPEG/WebP, internal anchors and details/summary controls.
Respect reduced-motion settings. Optional data-review-id and data-review-label attributes improve target names.
Use space-separated data-review-for IDs to attach arrows or labels to related targets.
Structural HTML/SVG paths also work.

Authored scripts, event handlers, forms, frames, remote resources and external navigation are removed.
JavaScript applications, Canvas and WebGL need a different renderer.
This is not transparent inspection of arbitrary websites or existing widget frames.

## Security and limits

Generated markup stays in a sanitized opaque-origin frame, without same-origin access.
Only a shared, fixed inspector script runs there. The document cannot call Gateway RPC, save notes or send chat.
The native host owns user gestures, identity and current session permissions.
A public exact HTTP route serves only the content-hashed inspector code, never notes or source documents.
No core CSP relaxation is required.

The plugin stores source and notes in its Gateway state directory, under artifact-review.
Its backup declaration includes that directory. Use SQLite-aware backups, or stop the plugin before copying database files.
No credential or service connection is required. No arbitrary host paths are accepted.

Limits include 192 KiB source, 4,000 elements, 32 selected targets, 50 notes per revision,
2,000 characters per comment and 4 million capture pixels. Existing notes are never automatically evicted.
Oversized or blank captures fail instead of saving an empty preview.
Unsaved editor recovery is account-bound and tab-local; saved notes use SQLite.

## Installation and tool policy

Install through OpenClaw's native plugin manager after reviewing the package and its capabilities.
Built against OpenClaw 2026.12.6-beta.3 for authenticated, session-bound chat admission.
It adds native inline, panel and optional composer surfaces. Native plugin code runs with the signed-in viewer's authority.

Runtime ID: arcforgelabs-artifact-review.
Tool names: artifact_review_publish and artifact_review_read.
For a restricted tool profile, the compact tools.alsoAllow grant is the runtime ID.
Exact tool names are the least-privilege alternative. tools.sandbox.tools remains a separate gate.
Check policy in a fresh agent session after a change.

Check the installed review and handoff on the target Gateway after updating.
