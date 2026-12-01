# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x (current) | Yes |
| Anything older or a fork | No - please reproduce on the latest release first |

The app has no server component, no accounts and no network access at runtime,
so the realistic attack surface is: a malicious pet pack, a malicious file in
the data folder, and the local webview shell.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Use GitHub's private reporting: on the repository, go to **Security -> Report a
vulnerability** (or "Advisories -> New draft security advisory"). If that is not
available, contact a maintainer listed on the repository profile and ask for a
private channel before sharing details.

Please include:

- what the problem is and which version/platform it affects;
- the smallest steps that reproduce it (a pet pack, a `state.json`, a command);
- the impact you believe it has (crash, local file read/write, code execution);
- any logs, with personal paths and the contents of `state.json` removed.

Never publish, attach or paste:

- the contents of your real `state.json` or data folder (paths, pet names,
  timestamps are personal);
- full home-directory paths, usernames, hostnames or machine identifiers;
- exploit code against another person's installation;
- anything from a machine you do not own.

## What to expect

- Acknowledgement within about a week.
- An assessment and a fix plan if the report is in scope.
- Credit in the release notes unless you ask to stay anonymous.

There is no bug bounty. This is a volunteer, MIT-licensed project.

## Scope

In scope:

- a pet pack that escapes its folder, reads or writes files it should not, or
  executes code (`pet.json` is data; it must never be evaluated);
- a crafted `state.json`, `ipc.json` or inbox file that crashes the app or
  escapes the data folder;
- renderer or webview issues reachable from a pet pack or from the app's own
  files (CSP bypass, arbitrary navigation, remote content loading);
- IPC input that is not validated and can crash or confuse the controller.

Out of scope:

- the app's own files being modified by someone with local write access;
- denial of service by running fifty pets on purpose;
- unsigned releases triggering Gatekeeper/SmartScreen warnings (known and
  documented in the README);
- issues in the Neutralino runtime itself - report those upstream, and tell us
  so we can pin or document the affected version.

## How the project already protects users

- pet packs are validated as data: field types, animation names, file names
  (no paths), PNG headers, frame counts, size and pixel limits;
- the renderer runs with a strict CSP (`script-src 'self'`), no remote origins,
  and no `nodeIntegration`;
- every action from a window is checked against an allowlist, and coordinates
  must be finite and in range;
- no telemetry, no analytics, no remote code and no network requests.
