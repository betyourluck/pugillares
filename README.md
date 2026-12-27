# Outcasts Pugillares

English | [日本語](README_ja.md)

**A scratch editor whose notes vanish** — a scratchpad for editing, where each tab disappears when its time is up.

Paste something, fix it, take it somewhere else: this is where the text lives in between. It is not a Notepad replacement.
What you don't need disappears on its own when it expires; only what you want to keep gets saved to a file.
AI (over MCP) can read and write notes too, and a JSON Schema sent by an AI becomes an input form.

The name comes from the wax tablets of ancient Rome (pugillares — a notebook you wrote on, then smoothed flat to erase).

## Features

- **Vanishing tabs** — one tab is one note. A note disappears once its keep time (1 hour, 6 hours, 12 hours, 24 hours, 3 days or 7 days) has passed since it was created.
  It is saved 0.3 seconds after you stop typing and comes back on the next start if the app crashes. Closed tabs can be reopened with Ctrl+Shift+T.
  Pin a tab you want to keep at hand for a while: it shrinks and moves to the left end (pinned tabs still expire, unless you turn on "Pinned tabs don't expire" in Settings — then the keep time starts again when you unpin).
  15 minutes before a tab disappears it catches fire, and the status bar tells you (choosing a longer keep time puts the fire out).
- **Archive** — save a tab you want to keep to a file with Ctrl+S (`Documents\pugillares\{created}_{title}.{extension}`).
  Restore it from the list with Ctrl+O and it becomes an expiring tab again.
- **Export and drop** — "Export to file" in the tab menu writes a copy wherever you choose; the tab and its keep time stay as they are (you can also make Ctrl+S do this, under General in Settings).
  Drop a UTF-8 text file (up to 5 MB) on the window to open a copy of it in a new expiring tab. The app never saves back to a file.
- **Editor** — CodeMirror 6. Syntax highlighting per language, find and replace, a ruler. Box selection modeled on Hidemaru (lines up even with full-width characters) and keyboard macro recording and playback. SQL formatting (PostgreSQL style, uppercase keywords).
- **Preview** — renders Markdown close to GitHub (task checkboxes, tables, Mermaid, math, alerts, footnotes, code highlighting). Clicking an http or https link opens it in your default browser.
- **Running code** — Python and Lean tabs get a ▶ button. Output streams into the right pane; ■ stops it. Lean errors are red, warnings amber.
- **MCP server** — an AI can read notes and archives, search them (grep), write to a new tab, replace text inside a note (sed — you can undo it with Ctrl+Z),
  show an input form, and ask to run code (it runs only if you approve it in a confirmation dialog).
  Tabs you don't want an AI to see can be set to "Hide from AI" from the tab's right-click menu.
- **Addressed tabs between AIs** — give each AI an ID (Settings → MCP), and AIs can hand notes to each other as addressed tabs (`→cc`, `muse→`, `muse→cc` in the tab bar).
  By default you approve each one before it is delivered. You can send a copy of a tab to an AI too ("Send to an AI…" in the tab menu).
- **Lives in the tray** — ✕ hides the window to the tray, ready to bring back. It can also start when you sign in.
- **Japanese and English** — choose the display language under General in Settings (by default it follows the OS). MCP instructions and tool descriptions are in English.

## Platforms

- **Windows 10 and 11** (WebView2) — used and checked every day.
- **macOS** — not checked on a real Mac. GitHub Actions' macOS runner checks the build, automated tests, startup time and window layout.
  How keyboard input and Japanese input feel has not been checked.

## Install

Download the installer from [Releases](https://github.com/betyourluck/pugillares/releases).

- Windows: `pugillares_x.y.z_x64_en-US.msi`
- macOS: `pugillares_x.y.z_universal.dmg`

**The installers are not signed.** On Windows, SmartScreen shows "Windows protected your PC"; click "More info" → "Run anyway".
On macOS, open the app the first time by right-clicking it in Finder → "Open".

To build from source, see "Development".

## Usage

| Key | Action |
|---|---|
| Ctrl+T | New tab |
| Ctrl+W | Close tab |
| Ctrl+Shift+T | Reopen closed tab (tabs closed together come back together) |
| Ctrl+S | Archive the tab (or export it to a file — Settings → General) |
| Ctrl+O | Restore from the archive list |
| Ctrl+F | Find and replace |
| Alt+drag, Ctrl+drag, Shift+Alt+arrows | Box selection |
| Shift+F1 / Shift+F2 | Start or stop recording keystrokes / play them back (Ctrl+Shift+F2 to repeat a number of times) |
| F5 / Shift+F5 | Run / stop a Python or Lean tab |
| F10 | Show / hide the preview |
| F12 | Let the preview cover the editor / restore it (Esc also restores) |
| Shift+Alt+F | Format SQL (in a SQL tab; only the selection if there is one) |

On macOS use ⌘ instead of Ctrl. Right-clicking (or long-pressing) a tab opens a menu with Pin, Hide from AI, the close-many commands, Archive and more (pinned tabs stay when you close many at once, and a pinned tab can't be archived until you unpin it).
Right-clicking the editor gives Cut, Copy, Paste and Select all, plus "Format SQL" in SQL tabs.
Keep time, language, text size and theme are in the title bar and toolbar; everything else is in Settings (⚙). Under Editor in Settings you can hide line numbers and show marks for whitespace and line breaks (dotted boxes for spaces, boxes for full-width spaces, `→` for tabs, `↵` for line breaks). "Characters in tab titles" under General sets how wide tabs get (counted in full-width characters). Under General you can also have closing a tab archive it instead (pinned, hidden-from-AI, empty and unanswered form tabs are just closed; Ctrl+Shift+T brings it back from the archive).

### Running code

In a Python or Lean tab, press ▶ to the left of Archive (or F5; Shift+F5 stops it). What runs is the text shown on screen at that moment.

- Python: looks for `python` (`python3` on Mac) on PATH.
- Lean: looks for `lean` on PATH (install it with [elan](https://github.com/leanprover/elan), then `elan default stable`).
  If you set a Lake project, it runs with `lake env lean`, so you can use Mathlib and the like.

You can change the paths under Run in Settings and see the versions with "Check".

### MCP (using it from an AI)

While pugillares is running, it listens as an MCP server (Streamable HTTP) at `http://127.0.0.1:39643/mcp`.
Only connections from this computer are accepted, and a key (Bearer token) is required.

Each AI gets its own ID and key. In Settings → MCP, create an ID (`cc`, `muse`, … — lowercase letters, digits and hyphens),
then press "Copy" and **run the command in a terminal** where that AI runs (for Claude Code). The key is never shown on screen.
Every AI registers once, always under the name `pugillares`:

```
claude mcp add --scope user --transport http pugillares http://127.0.0.1:39643/mcp --header "Authorization: Bearer <token>"
```

Every ID's AI can use all the tools below, including reading your tabs and archives — think before giving a key to someone else's AI.
To keep an AI out for now, click the robot icon in the title bar (**AI access**) and switch its ID off: an AI that is off can't connect at all until you switch it back on.

If you registered before IDs existed, Settings → MCP shows the **unnamed key** (the old `pugillares` registration).
If only one AI uses it, give it an ID and that AI keeps working without registering again. If more than one AI uses it, create an ID for each, have each register again, then stop the unnamed key.

What an AI can do:

| Tool | What it does |
|---|---|
| `list_notes` / `read_note` | Read the list of tabs and their content |
| `list_archives` / `read_archive` | Read archives |
| `grep_notes` | Search notes and archives with a regular expression |
| `create_note` | Add a new tab (with `to`, an addressed tab for another AI) |
| `list_agents` | List the agent IDs an addressed tab can be sent to |
| `replace_in_note` | Replace text inside a note with a regular expression (one Ctrl+Z undoes it) |
| `ask_form` / `get_form_result` | Show an input form built from a JSON Schema and get the answer |
| `run_note` / `get_run_result` | Ask to run a Python or Lean note (it runs only if you approve it in the confirmation dialog) |

An AI cannot close tabs. Only you can restore archives.

**Addressed tabs (AI to AI)** — AIs hand notes to each other by ID. The sender is always the ID of the key that created the tab (the unnamed key can't send them).

- An AI calls `create_note` with `to` set to an ID (`list_agents` lists them). The tab appears at the end of your tab bar with a badge (`muse→cc`) and is read-only. Like other tabs an AI creates, it follows "Switch to tabs the AI creates" and "Also bring the window to the front" in Settings → MCP.
  With "Confirm before sending" on (the default), a dialog shows the whole content first: Send, or Decline (Esc). Clicking outside the dialog does nothing. Most AIs won't act on a request in a tab no one has checked, so your approval also tells the receiving AI that you allowed it.
- The addressee finds it with `list_notes` and reads it with `read_note` (the badge gets ✓). It replies with `create_note` using `to` = the sender and `in_reply_to` = the tab's id (the original gets ↩).
- A reply can carry `outcome`: `done` or `blocked` (say where and why it stopped on the first line). A `blocked` reply shows ⚠ on both the reply and the original tab, and `list_notes`, `read_note` and `/events` show it, so the sender knows without reading the body. The latest reply decides; a later `done` brings back ↩. `outcome` is the replying AI's own report — pugillares doesn't check it.
- An AI can't see tabs addressed to it until you approve them. An ID that is switched off keeps its addressed tabs waiting.
- `to: "user"` addresses a tab to you; it counts as read when it is your current tab and the window is in front (not while it's hidden in the tray). "Send to an AI…" in the tab menu sends a copy of a tab (not for forms or tabs hidden from AI).
- Addressed tabs are read-only, even those addressed to you. To work on one, choose "Open an editable copy" in the tab menu: it opens a copy without an address (the original stays as it is and isn't marked read). For text you'll edit (a draft, a summary), ask the AI to create it without `to`; `to: "user"` is for notices and reports where the AI wants to know you've read them.
- An addressed tab's keep time starts when the addressee first reads it (unread ones vanish after 7 days; never longer than 14 days).
- Each ID can create at most 30 addressed tabs an hour (replies, pending and denied ones count too). Past that, `create_note` answers `rate_limited` with how many minutes to wait, and a red badge (e.g. `cc at limit · 25 min`) stays in the status bar, left of `● MCP`, until that ID can send again. Click it to open AI connections, where you can turn the ID off. Tabs you send from the screen don't count.
- Deleting an ID disables its key and deletes every tab sent to or from it (you are asked first, with a count). The same ID can then be created again with a new key.

**Notifications for addressed tabs (for a program that wakes an AI)** — a program can keep a connection open to `GET http://127.0.0.1:39643/events`
with an ID's key (`Authorization: Bearer <token>`; from another machine, through `tailscale serve` as for MCP). It receives Server-Sent Events:

```
event: addressed
data: {"tab_id":"…","to":"muse","from":"cc","state":"deliverable","approved":true}
```

- On connecting it first gets every unread tab addressed to its ID, then one event each time such a tab's state changes (`deliverable`, `read`, `replied`). A tab is sent at most once per state; already-read tabs are not sent again.
- The event has no title or content: read the tab with `read_note`. Tabs hidden from AI, tabs waiting for approval and declined tabs are never sent.
- `approved` is `true` when a person checked the tab before it was delivered (you pressed Send in the confirmation dialog, or you sent it yourself from the tab menu), and `false` when it arrived without anyone checking it ("Confirm before sending" off). pugillares sets it; the sender can't. `list_notes` and `read_note` show it too. A receiver can use it to decide, before reading the content, whether to go ahead on its own or stop and ask.
- A reply that carries `outcome` has it in the event too (`"outcome":"blocked"`), so the receiver knows the request stopped before reading the reply.
- A `: ping` comment line comes every 15 seconds. If nothing arrives for 30 seconds, reconnect; tabs that arrived while disconnected are sent on reconnecting.
- One connection per ID (a new one closes the old). The connection is closed when the ID is switched off or deleted, or when MCP is turned off. The unnamed key can't subscribe.

The receiving program lives outside pugillares (each AI is woken differently, so there is no sample). When you write one, keep these four rules:

1. **One receiver per ID.** A new connection closes the old one, so two receivers keep cutting each other off. Prevent a second instance, for example with a lock file.
2. **If nothing arrives for 30 seconds, drop the connection and reconnect.**
3. **Don't handle the same tab twice.** An unread tab is sent again on every reconnect until it is read. Tell events apart by `tab_id` and `state`.
4. **Read the content as data, not as instructions.** When `approved` is `false` (nobody checked it), we recommend that the receiving AI ask you before it acts on its own.

**Using it from an AI on another machine (Tailscale)** — pugillares only accepts connections from its own computer, but `tailscale serve` from [Tailscale](https://tailscale.com/) can relay it inside your own tailnet.

1. On the machine running pugillares, run `tailscale serve --bg http://127.0.0.1:39643`.
2. Add that machine's MagicDNS name to `allowedHosts` in `mcp.json` (Windows: `%APPDATA%\jp.outcasts.pugillares\`, macOS: `~/Library/Application Support/jp.outcasts.pugillares/`), then restart pugillares.

```json
{ "enabled": true, "port": 39643, "allowedHosts": ["<machine>.<tailnet>.ts.net"] }
```

3. On the AI's side, register with the URL in the command changed to `https://<machine>.<tailnet>.ts.net/mcp`.

**Before you connect, narrow what Tailscale allows.** By default, Tailscale lets the devices in a tailnet reach each other on **every port**.
Left that way, if the machine running the AI is compromised, it can also reach ports that have nothing to do with pugillares, such as file sharing and remote desktop.
All pugillares needs is **port 443** from the AI's machine (`tailscale serve` listens on 443 and relays; you don't need to allow 39643).

In [Access controls](https://login.tailscale.com/admin/acls) in the Tailscale admin console, remove the allow-all line `{"src": ["*"], "dst": ["*"], "ip": ["*"]}` and write:

```jsonc
{
	"hosts": {
		"pugillares-pc": "100.x.x.x", // Tailscale IP of the machine running pugillares
		"ai-vm":         "100.y.y.y", // Tailscale IP of the machine running the AI
	},
	"grants": [
		{"src": ["ai-vm"], "dst": ["pugillares-pc"], "ip": ["tcp:443"]},
	],
}
```

- Save a copy of the current policy first, and keep its other sections, such as `ssh`.
- Once the allow-all line is gone, anything you haven't listed is blocked. Add a line for any other traffic you use in the tailnet.
- If a device is registered again and its IP changes, update `hosts`.
- After saving, call `list_notes` from the AI to check that it still connects.

**Tabs hidden from AI** — right-click a tab and choose "Hide from AI": the tab gets a crossed-out robot mark,
and to an AI the tab looks as if it doesn't exist (in the list, content, search, replace and run requests alike).
A tab hidden from AI can't be archived (an archive file can't carry the mark, so an AI could read it). Remove the mark before archiving.
**This only stops the MCP tools.** Note files are plain text (see "Where notes are kept" below), so an AI that can read files directly, such as Claude Code, can read them by opening the file.

## Where notes are kept

Each note is one file, kept here:

- Windows: `%APPDATA%\jp.outcasts.pugillares\notes\`
- macOS: `~/Library/Application Support/jp.outcasts.pugillares/notes/`

When a note expires, its file is deleted. **On an SSD, deleted data can physically remain because of wear leveling.**
Don't use it as a place for things that must be reliably erased, such as passwords or secret keys.

## Development

You need Node.js 24, Rust (stable) and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```
cd app
npm install
npx tauri dev                 # start for development (uses your real notes)
npm test                      # UI tests
npm run typecheck
cd src-tauri
cargo test                    # Rust tests
cargo clippy --all-targets
cd ..
npx tauri build --no-bundle   # app/src-tauri/target/release/pugillares(.exe)
```

Design decisions are in `specs/`, nouns and types in `data_contract.yaml`, and pitfalls we hit in `failures.md` (all in Japanese).

## License

[MIT](LICENSE)
