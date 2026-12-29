# GFX Control · Broadcast Server

Run `start.bat` on Windows or `start.command` on Mac (or `node server.js`). No `npm install` is needed. All scenes are 1920x1080 (16:9). If the window is a different shape, they scale and letterbox to stay 16:9.

| What | URL |
|---|---|
| Control panel | http://localhost:5000/ |
| **All scenes in one output** (recommended: one 1920x1080 browser source in OBS/vMix) | http://localhost:5000/output |
| One scene only | http://localhost:5000/scenes/waiting/ (also `waiting-tvc`, `prizepool`, `format`, `ingame`) |
| Design preview (always visible) | add `?preview`, e.g. http://localhost:5000/scenes/prizepool/?preview |

## vMix
**For live shows, add the fail-safe files to vMix, not the URLs.** A URL that loads while the server is down puts the browser's error page on air and leaves it there. Open the control panel on the vMix PC, press **Fullscreen**, **L3** or **Ingame** above the Program monitor (or **vMix file** in **Setup → Browser sources**), then in vMix add the saved file as a Web Browser input (1920 × 1080). It stays fully transparent until the graphic has loaded, and keeps retrying. If the server drops mid-show, what is on air stays as it is and reconnects by itself (don't reload the input while the server is down). A server that comes back within 4 hours restores what was on air. Download it again if the server PC's address changes or another PC becomes the server: a file only accepts the server it came from.

If the server drops, read `server.log` to see when and why.

Every scene URL can be its own vMix input, and each one updates live when a button is pressed in Companion or in the panel.
1. In vMix: **Add Input → Web Browser**, paste a URL, and set the size to **1920 × 1080**.
2. Copy the URLs from the **Browser source URLs** box in the control panel:
   - `http://<this-pc-ip>:5000/scenes/waiting/`
   - `.../scenes/waiting-tvc/`
   - `.../scenes/prizepool/`
   - `.../scenes/format/`
   - `.../scenes/ingame/`
   - `.../output` for all scenes as one input.
3. Put the inputs on overlay channels, or straight on Program, and leave them there. The graphics animate in and out by themselves when triggered. When a scene is off air it's fully transparent.
4. If vMix runs on a different PC, use the network IP rather than `localhost`, and allow port 5000 through Windows Firewall on this PC.

For TVC sound in vMix, unmute the Waiting TVC browser input in the vMix audio mixer.

vMix's built-in browser runs an older Chromium than desktop Chrome, so the scenes avoid newer CSS such as `clip-path: path()` and flexbox `gap`. Transparent video windows (Post-Game, Instant Replay) are made of plain background strips around each window, written directly in the scene HTML. To see what vMix's browser supports, add `http://<this-pc-ip>:5000/check.html` as a Web Browser input.

## Scenes
| Scene | Folder | Fields |
|---|---|---|
| Waiting + Timer | `scenes/waiting` | title, socials, waiting_kicker, subtitle, ticker |
| Waiting TVC + Timer | `scenes/waiting-tvc` | waiting_label (shared with Waiting). TVC window x 578, y 178, 1264×712 plays `assets/tvc/`; see-through when that folder is empty. |
| Prize Pool | `scenes/prizepool` | prize_1 (champion), prize_2 (1st runner up), prize_3 (2nd runner up), prize_cons, prize_cons_note |
| Tournament Format (bracket) | `scenes/format` | fmt_title, fmt_subtitle, fmt_N_name / fmt_N_bo (N = 1–3), fmt_third / fmt_third_bo, fmt_current (NOW tag); br_team1–8, results br_q1–q4, br_s1–s2, br_f, br_t as "1-0". Winners advance automatically. |
| In-Game Overlay | `scenes/ingame` | teamA, teamB, scoreA, scoreB, game_bestof, game_winsA, game_winsB, game_stage, game_casters |
| Post-Game | `scenes/postgame` | teamA, teamB, post_scoreA, post_scoreB, game_bestof, game_winsA, game_winsB. Centre window (x 133–1786, y 252–954) is transparent for the game feed. |

| Instant Replay | `scenes/replay` | replay_title, replay_live. Transparent windows: replay x 85, y 77, 1264×711 and live x 1391, y 510, 504×283 (both 16:9). |

| Thank You / End Slate | `scenes/endslate` | endslate_text (THANK YOU FOR WATCHING) |
| Drafting | `scenes/draft` | teamA, teamB, game_bestof, game_winsA, game_winsB. Transparent slots (SVG mask): centre x 394, y 326, 1132×634; 5 ban circles Ø74 per team on y 76; 5 pick cards 326×164 per team at the left and right edges. |

All eight are in group `main`, so taking one on air takes the others off.

**TVC:** put videos (.mp4/.webm) or stills (.png/.jpg, shown for 10 s each) in `scenes/waiting-tvc/assets/tvc/`. They play in filename order (`01_…`, `02_…`) and loop. The rotation continues where it left off each time the scene goes on air. In OBS, tick **Control audio via OBS** on the browser source to get TVC sound. The control-panel preview is always muted.

## Control panel layout
The navbar at the top stays visible while you scroll. It jumps to Monitors, Scenes or Timer, opens a Show data tab directly (Match, Bracket, Prize Pool, Screens, Other), and opens the URL or Companion lists. It also has **CLEAR ALL**. The left column holds Preview/Program, the scene buttons and the URL/Companion lists; the right column holds the timer and Show data. On narrow screens the columns stack.

## Control panel: Preview / Program
- **PROGRAM** (red) shows exactly what is on air. Everything together: fullscreen, lower thirds and ingame. The outputs for vMix/OBS stay separate, each carries only its own kind of scene.
- **PREVIEW** (green) is only in your control panel. Press **PVW** on any scene card to check it there, with live data, without taking it on air. **↻ Replay** plays its intro again, and **TAKE ▶** puts the previewed scene on air (same as SHOW).

## Control panel: Show data
The **Show data** box has one tab per job:
- **Match** – Team A / Team B side by side: name, in-game score (− / +), series wins (click the markers), post-game score. Also best-of, stage label and casters, plus **Swap sides**, **Reset game scores** and **Reset series**.
- **Bracket** – type the 8 team names in the Elimination Round cards and enter results with − / +. Winners advance automatically, and the champion is shown under the final. **Load to match** copies a bracket match into the Match tab and links them, so changing series wins on either tab updates the other.
- **Prize Pool**, **Screens** (Waiting label, Instant Replay, End Slate, Waiting TVC) and **Other** (any extra or older fields).

Text boxes turn orange while you type. Press **Enter** (or **Send** on the bar at the bottom) to put them on air, or **Esc** to undo. Buttons and dropdowns go live straight away.

## Server report and alerts
The **Report** button in the control panel opens the server report. Its dot is green (all good), orange (something to check) or red (serious problem, or the server is down). It works on every PC that has the control panel open, also through `http://<server-ip>:5000`.

- **Log:** everything that happens, with the time and who did it (control panel or Companion, and the PC's IP address): show / hide, mode switches, edits (old and new value), countdown, connections, missing files, errors, start and stop. Filter, search, pick a day, or save it for Excel.
- **Activity** (under the scene list): the same log, live, newest first. It also shows previews, copied links and outputs that connect. Click its title to fold it away.
- **Health:** checked every 5 seconds: processor, memory, response time, free disk space, network, and every connected output.
- **Alerts** appear in the bottom left corner of the control panel, never on an output:
  - *Going down*: a countdown when the server is stopped on purpose. 10 seconds for **Restart server** and Ctrl+C (can be cancelled), 4 seconds when the window is closed (Windows does not allow more).
  - *Server is down*: how long, what stays on air and what to do. A crash or power cut can't be announced beforehand.
  - *Server is back*: what caused it and what is on air.
  - *Problems*: output disconnected, changes can't be saved, disk or memory full, no network, Companion not answering and so on, with what to do about it.
- **Start server** in the "server is down" alert opens `start.bat` / `start.command` on the server PC, from any PC with the panel open. A small hidden helper (`starter.js`, on the server's port + 1, normally 5001) waits for that button after the server window is closed. It starts together with the server and ends by itself after the server has been off for 12 hours. After the server PC itself restarts, open `start.bat` by hand once. To do without the helper, set `"starter": false` in `config.json`.
- **Sound:** every alert plays a soft warning chime; "going down" and "server is down" repeat it every 6 seconds until it is over or you press **Silence**. Turn the sound off per PC with **Sound on / off** in the report. Browsers allow sound only after the first click on the page.
- **Restart server** in the report works only when the server was started with `start.bat` / `start.command`, because those start it again.
- Files: `reports/<date>.jsonl`, kept for 30 days. The code is in `monitor.js` (server) and `public/report.js` (panel).

## Bitfocus Companion
1. In Companion, go to **Connections**, add **Generic: HTTP Requests**, and set the Base URL to `http://<this-pc-ip>:5000`. The control panel shows it under **Setup → Companion**, with a copy button.
2. On a button, add a **GET** action with a path:
   - Scenes: `/api/scenes/<name>/show` · `/hide` · `/toggle`, and `/api/hide-all`
   - Timer:
     - `/api/timer/start` (resume) or `/api/timer/start?min=5` (restart at 5:00)
     - `/api/timer/pause`, `/api/timer/toggle`, `/api/timer/reset`
     - `/api/timer/set?min=10` (sets it and stops)
     - `/api/timer/add?min=1` or `/api/timer/add?sec=-30`
   - Data:
     - `/api/data/set?teamA=ONIC&fmt_current=2`
     - `/api/data/increment/scoreA` (add `?by=-1` to subtract)

**Button lights and countdown on buttons (optional):** in Companion, create the custom variables `gfx_waiting`, `gfx_waiting-tvc`, `gfx_prizepool`, `gfx_format`, `gfx_ingame` and `gfx_timer`. Set `"companion": { "enabled": true, "host": "<companion-ip>" }` in `config.json` and restart.
- Scene variables are set to `1`/`0`. Add the feedback **Internal: Variable value** `$(internal:custom_gfx_waiting) = 1` to a button.
- `gfx_timer` holds the live countdown. Put `$(internal:custom_gfx_timer)` in a button's text.

## Adding your creatives' design
- **Shared look:** `public/theme.css` holds the colours, fonts and background for every scene.
- **Brand files:** `public/brand/logo.png`, `bg.png` and `bg.webm` are picked up automatically if they exist.
- **Night-arena background:** Waiting, Prize Pool and Format use `public/brand/bg-arena.webp` with a left-side shade (`.scene-shade`) and a left content column (`.col`), so the venue stays visible on the right.
- **Per scene:** edit `scenes/<name>/index.html`. Put scene-only files in `scenes/<name>/assets/`.
- **Text:** `<span data-field="teamA"></span>`. **Image:** `<img data-field-src="logoA">`. **Countdown:** `<span data-timer></span>`.
- **Animations:** add `class="anim"` (or `anim-fade`, `anim-left`, `anim-right`, `anim-pop`) with `style="--d:.3"` for a delay. You can also style against `.gfx-in` and `.gfx-out` on `<html>`.
- Every scene needs `<script src="/hub.js"></script><script src="/gfx.js"></script>`.
- **New scene:** copy a folder and edit its `scene.json` (`label`, `group`, `layer`, `order`, `color`). It shows up in the panel without a restart.

## Match lists and names: add or remove rows

- **Match-ups** (KIC and KWS) and **Tomorrow matches**: **+ Add match** (up to 8), ✕ removes one. The switch in front of a match shows or hides it; the graphics rearrange themselves around the matches that are on.
- A match added while its graphic is on air starts switched off: fill it in, then switch it on.
- **Today's Matches** shows the KIC Match-ups (teams, times and scores); there is nothing to type twice.
- **Lower thirds → Triple**: **+ Add name** (up to 6). An added name shows once it is filled in.
