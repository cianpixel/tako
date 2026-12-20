# Antigravity account behavior

This change aligns Tako's native AGY account management on Windows with the behavior inspected in the local Orca checkout. It covers the AGY account system discussed in this task, not Orca's other providers, WSL account-location UI, or its separate Chat UI authentication.

| Behavior | Implementation |
| --- | --- |
| Effective native login | Follow `AGY_UNIFIED_LOGIN` and the correct desktop/file-store session flag. Read only the selected legacy or unified slot. |
| Credential preservation | Retain the original JSON bytes, including unknown fields, project information, identity claims and unified metadata. Refuse oversized Windows keyring writes. |
| Switching | Preserve the outgoing login, compare the expected native credential before writing, stage cross-slot changes before publishing the session flag, and verify the resulting login before updating the selected account. |
| Conflicting changes | Reject a stale operation rather than restore a saved token over a newer login. Tako operations share an OS file lock. AGY itself does not participate in Tako's lock; native-store comparisons and readback detect observed external changes. |
| Saved credentials | Windows DPAPI protects account snapshots for the current Windows user. Other desktop platforms use AES-GCM with a key in the OS credential store. There is no plaintext fallback if protection fails. |
| Migration | Read and verify encrypted snapshots before removing legacy plaintext snapshots. A corrupt encrypted snapshot is preserved and reported, never replaced through a plaintext fallback. Old plaintext quota-probe recovery files are saved as encrypted accounts without changing the current native login. |
| New sign-in | Save the current login first. Run `agy login` with a private temporary home and forced file storage. Save the new credential before publishing it. Cancelling or failing leaves the native login intact. A conflicting external login leaves the new account saved for manual selection. |
| Sign-in cleanup | Stop the dedicated login terminal before deleting its temporary home; release the pending sign-in on terminal exit, completion or timeout. |
| Quota | Read each saved unified account through AI Code `fetchQuotaStatus`, using its own protected token. Parse the Gemini and Claude/GPT 5-hour and weekly groups. Legacy non-unified accounts retain the active-account CLI reader. |
| Token refresh | On an API 401, run the installed AGY 1.5.22+ CLI in a private temporary home with forced file storage. Verify the resulting identity, preserve the refreshed encrypted snapshot, and retry once. Never write the native login to refresh quota. |
| Repeated auth requests | Hold failed sign-in probes until credentials change or the user explicitly refreshes. Latch runtimes that turn a usage request into a model turn. |
| Inactive accounts on Windows | Fetch live quota for saved unified accounts without selecting them. If the API fails, return the last successful account-scoped reading with its original timestamp and a cached label. Never temporarily swap the machine's login to collect quota. |
| Actual versus selected account | Return `is_active` from the native credential separately from the saved default. Native-login changes invalidate account and usage views. |
| Removing an account | Refuse to remove the active native login; switch to another account first. Remove an inactive account's protected snapshot without changing AGY's native login. Background reconciliation does not reimport it. |

## Validation

Automated invariants cover slot selection, legacy/unified round trips, preservation of unknown credential fields, conflicting external writes, file-store flags, encrypted migration and corruption, cancelled login, backup failure, isolated sign-in publication, native-login preservation during removal, inactive quota identity isolation, version boundaries and stopping unsupported quota probes.

Opt-in host checks (`TAKO_AGY_LIVE_TEST=1`) exercise current-login sync into a temporary account database, real CLI quota parsing and a signed-out isolated `agy login --status`. They do not open a browser, change the real native login, or require a new OAuth consent.

A complete browser sign-in with a second real Google account remains an interactive validation. Cross-compilation checks do not prove native keychain behavior on macOS or Linux. This is behavioral alignment for the local Windows AGY workflow, not a claim that every Orca feature or platform path is identical.
