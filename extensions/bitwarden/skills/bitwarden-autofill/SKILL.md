---
name: bitwarden-autofill
description: Sign in to a website with the owner's Bitwarden login without seeing the password. Use when a page asks for a username and password.
---

# Bitwarden autofill

1. Open the sign-in page in the managed browser. Make sure only the sign-in tab is open, or note its tab id.
2. Call `bitwarden_autofill` with `site` set to the site you expect, for example `example.com`. Add `targetId` when more than one tab is open.
3. If the result is `filled`, press the sign-in button. If the result is `refused`, read `message` and tell the person. Do not retry a `denied` result without asking.
4. Never ask the person for a password in chat, and never type one yourself.
5. Do not take a page snapshot of the filled form. Take it after the sign-in.
6. When the field is not found, call again with `usernameSelector` or `passwordSelector`.

With Agent Access, the owner approves each request on their computer. The tool can wait up to two minutes for that approval.
