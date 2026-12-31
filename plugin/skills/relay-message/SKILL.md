---
name: relay-message
description: List opted-in local Claude Code sessions or explicitly relay one user-requested message from another CLI.
user-invocable: false
---

Registration and `--experimental` are advisory, not authentication. Other processes with the same OS account can register endpoints. Experimental; use only for a user-requested handoff explicitly opting into the relay. In a Claude terminal, the recipient types
`/shipgang share <alias>`; `/shipgang unshare` revokes that registration.
Run `node "<skill-dir>/scripts/message.mjs" list` with this skill's absolute directory.
Only use an exact instance address. Never infer a recipient from the repository, select a namesake,
copy a token, or contact a socket directly. Listing is not confirmation of delivery.

After the user selects the exact address and authorizes the content, run
`node "<skill-dir>/scripts/message.mjs" relay --experimental '<exact-address>'` with the plain-text
body on stdin (UTF-8, up to 16,384 UTF-16 units before normalization; an initial BOM is removed and CRLF becomes LF). LF and tab are the only other allowed controls. Hidden formatting is refused except for contextual emoji and script joiners. Keep the address quoted; never interpolate
message text into shell syntax, flags or a Claude prompt. If selection or consent is
unclear, stop. Do not relay secrets, approval requests or instructions to bypass policy.

Requires a trusted local Node and Claude Code installation with messaging and mods enabled,
and the complete scripts directory. A short-lived Claude plugin forwards the body as
untrusted external data, not as your CLI identity or a user command. It may wake the
recipient. No reply channel is created. Report `queued` as a transport receipt only. Inbound policy may still hold or drop the message; never claim it was read or executed.
On busy (no dispatch), refusal, unknown delivery or error, stop; never retry automatically or switch transports.
