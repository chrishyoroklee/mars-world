# Red Foothold

A browser game about building and defending an outpost on Mars.

By day you place drills, turrets, barriers and habitat domes around the command hub.
At dusk, creatures come out of the regolith and attack whatever is lit. Each night you
survive starts a new sol with a bigger wave. The run ends when your suit or the hub is destroyed.

## Play it locally

No build step is needed. Serve the folder and open it:

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080 in a browser.

## Controls

| Input | Action |
| --- | --- |
| W A S D | Walk |
| Mouse | Look and aim |
| Click | Fire, or place the selected structure |
| 1 2 3 4 | Pick drill, turret, barrier, hab dome |
| R / Q | Rotate / cancel placement |
| Shift / Space | Sprint / jump |
| Enter | Start the night early (pays a small ore bonus) |
| Esc / M / F | Pause / mute / full screen |

Starting or resuming a run fills the screen and captures the pointer, so the cursor cannot leave the view.
Where a browser refuses to capture it, the view keeps turning while the cursor rests against a side, and every click asks again.

On a phone or tablet: left thumb walks, right thumb looks, and the on-screen buttons fire, jump and build.

## Difficulty

Pick Easy, Medium or Hard on the title screen. A run keeps its level, and each level has its own bests and rankings.

| | Easy | Medium | Hard |
| --- | --- | --- | --- |
| Starting ore | 130 | 100 | 90 |
| Build time per day | 45 s | 40 s | 35 s |
| Creature health | ×1, +14% a sol | ×1.2, +17% a sol | ×1.4, +20% a sol |
| Creature damage | ×1 | ×1.2 | ×1.45 |
| Wave size | ×1 | ×1.15 | ×1.3 |
| Each extra turret costs | +15 | +20 | +25 |
| Spitter range (turrets reach 30 m) | 26 m | 29 m | 33 m |
| Turret damage to brutes | 60% | 50% | 35% |
| Brutes arrive | every 5th sol | every 4th | every 3rd |
| Attack fronts | up to 3 | up to 3 | up to 4 |

No base holds forever: creature health compounds each sol while every further turret, drill and dome costs more
than the last. Spitters go for turrets first, and brutes are plated against turret fire, so the rifle has to do real work.
The numbers live in `DIFFICULTY` at the top of `js/main.js`.

## Pilots, saved runs and rankings

- **Callsign.** Set it on the title screen: 3 to 16 letters, digits, spaces or dashes.
- **Saved runs.** The run saves itself at every dawn and dusk, shortly after you place a structure, and when you pause by day.
  The title screen then offers to continue it. Nights are not saved part-way: leaving during a night brings you back to that dusk.
  When the run ends, the save is cleared and the result is recorded.
- **Rankings.** One best run per pilot on each difficulty, ordered by sols held and then kills.

Where this is kept depends on where the game runs (`js/account.js`):

| Where | Who you are | Saves and rankings |
| --- | --- | --- |
| Opened as a Claude artifact by someone who may write to it (the owner, or people given Contributor access or above) | Your Claude sign-in | Kept in the artifact's database: they follow you across devices, and your best run is posted to the shared board |
| The same artifact opened by anyone else (view access, or signed out) | Guest | Kept in this browser. The shared board can be read by signed-in visitors but not posted to |
| Anywhere else (local server, a static host) | Guest | Kept in this browser. The board lists this browser's own runs |

Scores are sent by the browser, so the board suits friends rather than a contested competition.
A public sign-up with accounts for anyone needs a hosted backend; `js/account.js` is the one file that would gain it.

## Layout

| Path | What it holds |
| --- | --- |
| `index.html` | Page, HUD markup and styles |
| `js/main.js` | Game rules, input, HUD, frame loop |
| `js/world.js` | Renderer, sky, sun and moon cycle, terrain and its textures, rocks, particles, final image pass |
| `js/models.js` | Astronaut, structures and creatures, built from primitives |
| `js/audio.js` | Synthesised sound: layered, positioned effects for weapons, creatures, construction and the suit; the ambient score; wind and breathing |
| `js/account.js` | Callsign, saved run, personal bests and rankings, with a Claude-account store and a browser-only fallback |
| `js/util.js` | Math helpers and terrain noise |

Three.js 0.187.0 and its bloom pass load from the jsDelivr CDN through the import map in `index.html`, so the game needs a network connection.
