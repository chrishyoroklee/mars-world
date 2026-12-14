# Red Foothold

A browser game about building and defending an outpost on Mars.

By day you place drills, turrets, barriers and habitat domes around the command hub.
At dusk, creatures come out of the regolith and attack whatever is lit. A night comes in waves:
they charge, fall back to regroup when you break them, and come again from another side. Each night you
survive starts a new sol with a bigger army. The run ends when your suit or the hub is destroyed.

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
| Creature health | ×1, +16.5% a sol | ×1.2, +21% a sol | ×1.4, +22% a sol |
| Creature damage | ×1 | ×1.2 | ×1.45 |
| Army size | ×1 | ×1.15 | ×1.3 |
| Pause between waves | 8 s | 6 s | 4.5 s |
| Each extra turret costs | +15 | +20 | +25 |
| Spitter range (turrets reach 30 m) | 26 m | 29 m | 33 m |
| Turret damage to brutes | 60% | 50% | 35% |
| Brutes arrive | every 5th sol | every 4th | every 3rd |
| Attack fronts | up to 3 | up to 3 | up to 4 |

No base holds forever: creature health compounds each sol while every further turret, drill and dome costs more
than the last. Spitters go for turrets first, and brutes are plated against turret fire, so the rifle has to do real work.
The numbers live in `DIFFICULTY` at the top of `js/main.js`.

### How a night goes

The night's army is split into two waves on the first sols, three from sol 3 and four from sol 6, each bigger than
the one before. A wave comes from one side. When you have cut it down to under a third, the survivors run back out of
turret range and wait there, and after a short pause the next wave joins them from another side. Brutes never retreat.
The final wave comes from every front at once, and if its last few hang back they are driven in. The HUD shows the wave
number, where it is coming from, and the countdown to the next one.

The score follows the fight. It is a slow pulse during a pause, a march as a wave closes in and a full drive when the
creatures reach the base, with a build-up that lands as each wave arrives and a longer one over the last seconds of
daylight.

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

## Playing it with an agent

The game doubles as an environment. There are two ways in, and in both of them **time only moves when the agent acts**,
nothing is saved, and nothing is posted to the rankings.

### 1. From a script: `window.RedFoothold`

Any page with the game open carries this object. Drive it from the browser console, Playwright, Puppeteer or Selenium.

```js
const R = window.RedFoothold;
let obs = R.reset({ difficulty: 'medium', seed: 7 });          // start a run
let { observation, reward, done, info } = R.step({ startNight: true });
({ observation, reward, done, info } = R.step({ aim: observation.enemies[0]?.id, fire: true, ticks: 6 }));
```

| Call | What it does |
| --- | --- |
| `spec()` | The fixed rules: tick length, structure and creature stats, the difficulty table, boulder positions, the action list |
| `reset({ difficulty, seed, render })` | Starts a run and returns the first observation. `render: false` skips drawing between steps |
| `step(action)` | Holds one action for `ticks` ticks (30 ticks = 1 s, default 6) and returns `{ observation, reward, done, info }` |
| `observe()` | The current observation, without advancing |
| `screenshot()` | The 3D view of the current state as a JPEG data URL |
| `frame()` | A promise that resolves once the current state is on screen, for anything that captures the page |
| `close()` | Ends the run and goes back to the title screen |

**Same seed, same actions, same run.** Everything that decides a run (where creatures surface, their speed, when they
strike) draws from the seed, and the rocks never move. Dust and sparks are not seeded, because they change nothing.

**Coordinates.** `x` runs east and `z` runs south, so north is `-z`. The hub is at the origin. Headings and bearings are
radians, clockwise from north. Distances are metres.

**An action** is an object. Every field is optional, and they combine:

| Field | Meaning |
| --- | --- |
| `move: [right, forward]` | Walk, each from -1 to 1, relative to where the pilot faces |
| `moveTo: [x, z]` | Walk toward a spot and stop on it |
| `sprint`, `jump` | `true` to run, `true` to jump |
| `turn`, `tilt` | Radians to turn right, radians to look up (negative for left and down) |
| `face`, `pitch` | Absolute heading, absolute look angle (-1.05 to 0.62) |
| `aim` | A creature's `id`, `[x, z]` or `[x, y, z]`: the crosshair stays on it for the whole step |
| `fire` | `true` to hold the trigger (7.5 shots a second, 12 damage each) |
| `build: { type, x, z, yaw }` | Put up a `drill`, `turret`, `wall` or `dome` within 18 m of the pilot. `info.build` says whether it worked, and why not |
| `startNight` | `true` to end the day now. The seconds left are banked as ore |
| `ticks` | How long to hold the action, 1 to 600 |

**An observation** holds `tick`, `time`, `seed`, `difficulty`, `done`, `result` (`'hub'` or `'suit'` once it is over),
`sol`, `phase` (`'day'` or `'night'`), `duskIn`, `hostilesLeft` (everything still to kill tonight, later waves
included), `ore`, `kills`, `built`, `contacts` (the bearings tonight's army comes from), `costs` (what each structure
costs right now), `wave` (by night: `number`, `of`, `stage` which is `'attack'` or `'lull'`, `from`, and in a lull
`nextIn` seconds and `nextFrom`; `null` by day), and:

- `player`: `x y z heading pitch hp maxHp grounded canFire`
- `hub`: `hp maxHp`
- `structures[]`: `id type x z yaw hp maxHp ready`
- `enemies[]`: `id kind x y z hp maxHp distance bearing emerged inSight fleeing target`. `fleeing` is true while it is
  falling back between waves. `inSight` is true when a shot aimed
  at it now would land: no ground and none of your own structures in the way
- `pickups[]`: `x z value` (ore left by the dead; walk over it)
- `spits[]`: `x y z vx vy vz` (spitter shots in the air)

**Reward** is a suggestion: `kills + 20 per night held - 0.05 per hub point lost - 0.05 per suit point lost - 25 when
the run ends`. The parts are in `info` (`kills`, `nightsHeld`, `hubDamage`, `suitDamage`, `shots`, `hits`,
`shotsBlocked`, `oreDelta`, `structuresLost`), so you can build your own.

Two ready-made drivers are in `agents/`:

- `agents/example.mjs`: a small scripted pilot in Node with Playwright. It builds by day and shoots by night, and in
  testing held 13 to 14 sols on Easy, 9 on Medium and 5 on Hard, at roughly 35 times real speed.

  ```bash
  node agents/example.mjs http://localhost:8080/ medium 7
  ```

- `agents/red_foothold_env.py`: a Python class with the Gymnasium shape, `reset(seed)` and
  `step(action) -> (observation, reward, terminated, truncated, info)`, over plain dicts.

  ```bash
  python3 agents/red_foothold_env.py http://localhost:8080/
  ```

### 2. From the screen: step mode

For an agent that looks at screenshots and uses the keyboard and mouse, add `#agent` to the address
(`#agent-123` fixes the seed to 123):

```
http://localhost:8080/#agent
```

Pick a difficulty and press **Deploy in step mode**. The view never goes full screen and never captures the pointer,
and the picture holds still until the next action. A panel on the left gives the pilot's position and heading, the
three nearest creatures with their distance and how far left or right they are, and what the last action did.

| Input | One step |
| --- | --- |
| W A S D | Walk for 0.2 s (hold Shift to run) |
| Arrow keys | Turn 15° left or right, look 7.5° up or down |
| Click a creature or a spot | Turn to it and fire for 0.2 s |
| Shift + click | Turn to it without firing |
| 1 2 3 4, then click the ground | Place that structure there (R rotates, Q or right click cancels) |
| Space | Jump |
| Enter | Start the night |
| Period | Wait 0.5 s |
| P | Pause, for the way back to the menu |

Holding a key repeats the step. A script and step mode are the same machinery, so `window.RedFoothold.observe()` works
here too.

## Layout

| Path | What it holds |
| --- | --- |
| `index.html` | Page, HUD markup and styles |
| `js/main.js` | Game rules, input, HUD, frame loop |
| `js/world.js` | Renderer, sky, sun and moon cycle, terrain and its textures, rocks, particles, final image pass |
| `js/models.js` | Astronaut, structures and creatures, built from primitives |
| `js/audio.js` | Synthesised sound: layered, positioned effects for weapons, creatures, construction and the suit; the ambient score; wind and breathing |
| `js/account.js` | Callsign, saved run, personal bests and rankings, with a Claude-account store and a browser-only fallback |
| `js/util.js` | Math helpers, terrain noise and the seeded dice |
| `agents/` | An example scripted pilot (Node) and a Python environment class, both driving `window.RedFoothold` |

Three.js 0.187.0 and its bloom pass load from the jsDelivr CDN through the import map in `index.html`, so the game needs a network connection.
