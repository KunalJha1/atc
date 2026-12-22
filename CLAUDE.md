# ATC agent notes

ATC is Kunal's terminal for running many coding agents at once: a stripped-down fork of
[cmux](https://github.com/manaflow-ai/cmux) for Mac, plus its own Windows app. The
[README](README.md) says what it does for the people who use it; this file is for the
agents that change it.

## Where things are

| Path | What it is |
| :--- | :--- |
| `kunal/` | Everything ATC adds on top of cmux: build and install scripts, settings, the sidebar, the Windows app. [kunal/README.md](kunal/README.md) lists each piece. |
| `kunal/sidebars/atc.js` | The sidebar. Its test is `kunal/sidebars/test/sidebar.mjs`. |
| `kunal/desktop/` | The Windows app (Electron). |
| `Sources/`, `CLI/`, `Packages/macOS/`, `Packages/Shared/` | The Mac app and its `cmux` command, from cmux. |
| `Resources/bin/cmux-claude-wrapper` | Starts Claude Code inside ATC with its hooks. |
| `markdown-editor/` | The editor that renders and edits `.md` files. |
| `ghostty/`, `vendor/` | Submodules the app is built on. |

Work lands on `kunal/setup`, the default branch. The repository starts from one snapshot
of cmux; to take a newer cmux, replay ATC's commits on it as
[kunal/README.md](kunal/README.md#updating-from-cmux) describes, never merge.

## Never touch the running ATC

The ATC in `/Applications/ATC.app` (bundle `com.cmuxterm.app.staging.atc`) holds the
user's live agents, and this session most likely runs inside it. Never quit, kill,
relaunch or replace it: quitting it ends your own session. `kunal/build.sh` builds the
new app, then waits for the user to quit ATC before swapping it in. Start it with
`nohup` so it survives that quit, and tell the user when it says it is ready.

The same goes for the stock cmux (`/Applications/cmux.app`, `com.cmuxterm.app`) if it is
installed.

## Build and verify

Pick the checks that cover what you changed, run them, and say what you ran:

| Changed | Run |
| :--- | :--- |
| The sidebar | `node kunal/sidebars/test/sidebar.mjs` |
| A Swift package | `swift test` in that package, filtered to the suite you touched |
| App or CLI Swift | `kunal/build.sh --dev --build-only`, a compile check that installs nothing |
| The Claude wrapper | `python3 tests/test_claude_wrapper_hooks.py` |
| The Markdown editor | `npm run typecheck && npm test` in `markdown-editor/` |
| The Windows app | `npm test` in `kunal/desktop/` |
| Anything the Mac release ships | `kunal/build.sh --package <zip>`, the full release build without installing |

- `kunal/build.sh --dev` makes a separate dev copy, `cmux DEV kunal`. Its `--launch`
  needs team credentials this fork doesn't have, so open the built app yourself, then
  drive it with `CMUX_TAG=kunal scripts/cmux-debug-cli.sh`.
- A full build takes 30 minutes or more. Run it in the background and check its log.
- Use the `cmux-capture` skill to see the app: `scripts/cmux-debug-cli.sh shot` takes a
  screenshot of the dev copy without touching the user's ATC.
- For a bug fix, write the failing test first and show it failing, then fixed.

## Rules for the code

- App-linked Swift (`Sources/`, `CLI/` and their packages) must stay
  [Swift 6.0 compatible](skills/cmux-architecture/references/swift-6-0-compatibility.md).
- User-facing text goes through `Resources/Localizable.xcstrings`; see the
  `cmux-localization` skill.
- A Claude hook belongs in both `CLI/CMUXCLI+ClaudeHookSettings.swift` and the standard
  copy in `Resources/bin/cmux-claude-wrapper`; the wrapper tests check that they match.
- Don't bring back the parts of cmux that ATC removed: the account, cloud, iOS, website,
  update and upgrade extras.
- Keep files small and in the folder they belong to; read the matching skill in
  [skills/](skills/README.md) before changing an area.

## Shipping

Branch from `kunal/setup`, open a pull request into it, and merge it once the checks
above pass. A push that changes `kunal/desktop/` builds, tests and publishes the Windows
installer. The Mac release is the manual **Mac app** workflow, with **publish** on to
update `mac-latest`.

Write commit messages, pull requests and docs in plain, short sentences; see
[STYLE.md](STYLE.md).
