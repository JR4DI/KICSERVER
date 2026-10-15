# HTML GFX Broadcast Server

Run `start.bat` (or `node server.js`). No `npm install` is needed. All scenes are 1920x1080 (16:9). If the window is a different shape, they scale and letterbox to stay 16:9.

| What | URL |
|---|---|
| Control panel | http://localhost:3000/ |
| **All scenes in one output** (recommended: one 1920x1080 browser source in OBS/vMix) | http://localhost:3000/output |
| One scene only | http://localhost:3000/scenes/waiting/ (also `waiting-tvc`, `prizepool`, `format`, `ingame`) |
| Design preview (always visible) | add `?preview`, e.g. http://localhost:3000/scenes/prizepool/?preview |

## vMix
Every scene URL can be its own vMix input, and each one updates live when a button is pressed in Companion or in the panel.
1. In vMix: **Add Input → Web Browser**, paste a URL, and set the size to **1920 × 1080**.
2. Copy the URLs from the **Browser source URLs** box in the control panel:
   - `http://<this-pc-ip>:3000/scenes/waiting/`
   - `.../scenes/waiting-tvc/`
   - `.../scenes/prizepool/`
   - `.../scenes/format/`
   - `.../scenes/ingame/`
   - `.../output` for all scenes as one input.
3. Put the inputs on overlay channels, or straight on Program, and leave them there. The graphics animate in and out by themselves when triggered. When a scene is off air it's fully transparent.
4. If vMix runs on a different PC, use the network IP rather than `localhost`, and allow port 3000 through Windows Firewall on this PC.

For TVC sound in vMix, unmute the Waiting TVC browser input in the vMix audio mixer.

## Scenes
| Scene | Folder | Fields |
|---|---|---|
| Waiting + Timer | `scenes/waiting` | title, socials, waiting_kicker, subtitle, ticker |
| Waiting TVC + Timer | `scenes/waiting-tvc` | title, socials, subtitle, teamA, teamB, ticker |
| Prize Pool | `scenes/prizepool` | prize_total, prize_1 … prize_4, prize_mvp |
| Tournament Format | `scenes/format` | fmt_title, fmt_subtitle, fmt_N_name/date/desc, fmt_current (1–3 highlights a stage), fmt_note |
| In-Game Overlay | `scenes/ingame` | teamA, teamB, scoreA, scoreB, logoA, logoB, round, ticker |

All five are in group `main`, so taking one on air takes the others off.

**TVC:** put videos (.mp4/.webm) or stills (.png/.jpg, shown for 10 s each) in `scenes/waiting-tvc/assets/tvc/`. They play in filename order (`01_…`, `02_…`) and loop. The rotation continues where it left off each time the scene goes on air. In OBS, tick **Control audio via OBS** on the browser source to get TVC sound. The control-panel preview is always muted.

## Bitfocus Companion
1. In Companion, go to **Connections**, add **Generic: HTTP Requests**, and set the Base URL to `http://<this-pc-ip>:3000`. The control panel shows the IP.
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
- **Per scene:** edit `scenes/<name>/index.html`. Put scene-only files in `scenes/<name>/assets/`.
- **Text:** `<span data-field="teamA"></span>`. **Image:** `<img data-field-src="logoA">`. **Countdown:** `<span data-timer></span>`.
- **Animations:** add `class="anim"` (or `anim-fade`, `anim-left`, `anim-right`, `anim-pop`) with `style="--d:.3"` for a delay. You can also style against `.gfx-in` and `.gfx-out` on `<html>`.
- Every scene needs `<script src="/hub.js"></script><script src="/gfx.js"></script>`.
- **New scene:** copy a folder and edit its `scene.json` (`label`, `group`, `layer`, `order`, `color`). It shows up in the panel without a restart.
