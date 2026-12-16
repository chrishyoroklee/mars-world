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
| 5 or U | Rebuild the rifle to its next mark, for ore |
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
| Creature health | ×1 | ×1.2 | ×1.4 |
| Creature damage | ×1 | ×1.2 | ×1.45 |
| Army size | ×1 | ×1.15 | ×1.3 |
| The horde swells each sol by | 18% | 20% | 22% |
| On the field at once | 30, +5 a sol | 36, +5 a sol | 42, +6 a sol |
| Pause between waves | 8 s | 6 s | 4.5 s |
| Waves a night | 2, then 3 | 2 to 4 | 2 to 5 |
| How they come | Straight on, one side at a time | A probe, then siege lines, pincers and spearheads | Runners first, brutes early, two sides at once |
| Rifle marks cost | 50, then ×1.5 each | 60, then ×1.55 each | 80, then ×1.6 each |
| Each extra turret costs | +15 | +20 | +25 |
| Ore for a kill (crawler / spitter / brute) | 5 / 10 / 60 | 5 / 9 / 54 | 4 / 8 / 48 |
| Spitter range (turrets reach 30 m) | 26 m | 29 m | 33 m |
| Turret damage to brutes | 80% | 70% | 55% |
| Brutes arrive | every 5th sol | every 4th | every 3rd |
| Attack fronts | up to 3 | up to 3 | up to 4 |

A creature is exactly as tough, as fast and as dangerous on sol 30 as on sol 1. What grows is the horde: every sol
brings more of them than the last and lets more be on the field at once (never more than 80), with more brutes among
them. Every kill pays ore at once, so a bigger night pays more.
No base holds forever: the horde compounds, every further turret, drill and dome costs more than the last (past a
couple of dozen of one kind, 10% more each time), and each rifle mark costs half as much again as the one before. Spitters go for turrets first, and brutes are plated against turret fire, so the rifle has to do real work.
The numbers live in `DIFFICULTY` at the top of `js/main.js`.

### How a night goes

The night's army comes in waves, each bigger than the one before. When you have cut a wave down to under a third,
the survivors run back out of turret range and wait there, and after a short pause the next wave joins them. Brutes
never retreat. If the last few of the final wave hang back, they are driven in. The HUD shows the wave number, its
formation, where it is coming from, and the countdown to the next one.

Every wave is made of the same three creatures. What changes is the formation, and each difficulty has its own playbook:

| Formation | What it is |
| --- | --- |
| Swarm | Crawlers only, from one side |
| Skirmish line | Crawlers in front, a few spitters behind them |
| Siege line | Half of it spitters, which surface first and work on your turrets from range |
| Pincer | Two sides at once |
| Spearhead | A brute leads and the pack follows it in |
| Runners | Crawlers a third faster than usual, which never fall back |
| All fronts | Everything that is left, from every side |

- **Easy** alternates swarms and skirmish lines from one side at a time, and ends on a spearhead on a brute night.
- **Medium** opens with a swarm to probe, follows with siege lines, pincers or a spearhead, and ends on all fronts.
- **Hard** opens with runners, sends a spearhead second on a brute night, alternates pincers and siege lines, and ends on all fronts.

### The rifle

The rifle starts at 12 damage a round. Press **5** or **U** to rebuild it to its next mark for ore. Each of the nine
marks adds more than the one before it: 12, 20, 30, 42, 56, 72, 90, 110, 132 and finally 156 damage a round. Each mark
costs more than the last. The rifle keeps its mark for the whole run, and a saved run remembers it.

Because creatures never get tougher, every mark is a lasting gain: a crawler that took three rounds takes one. A round
also carries what it did not need into the next creature behind, through up to six of them, so a rebuilt rifle
cuts a lane through a pack.

A round that lands tells you so: a mark flashes on the sight, the damage floats up from the creature, its name and
remaining health show under the sight, and a knock sounds at your ear that climbs in pitch as the creature weakens
and rings on a kill. Phones that can vibrate, do. The round also shoves the creature back, harder the bigger the share
of its health it took, so a rebuilt rifle can hold a brute off.

### The score

The music follows the fight. It is a slow pulse during a pause, a march with a ticking hat as a wave closes in, and a
full drive with a backbeat, bass, a running figure and strings when the creatures reach the base. At the height of a
fight a theme comes in over the top. A build-up lands as each wave arrives, with a longer one over the last seconds of
daylight, and each wave of a night plays a step higher than the one before.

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
| The public site (GitHub Pages, or any other host that is not your own machine) | One pilot per browser, signed in anonymously to Supabase | Kept in the Supabase project: the callsign, the run in progress and the best run on each level, with a board shared by everyone who plays there |
| A local server, or the public site when Supabase cannot be reached or refuses the sign-in | Guest | Kept in this browser. The board lists this browser's own runs (or the shared board, read-only, if it can be read) |

Scores are sent by the browser, so the board suits friends rather than a contested competition.
The database refuses values that cannot be right (a malformed callsign, more than 500 sols, a kill count no run could reach), and nobody can write another pilot's rows.

### The Supabase back end

The public site talks to one Supabase project. Three things make it up:

- `js/config.js` holds the project URL and its **publishable** key. Both are public by design: the key lets a browser act as one signed-in player and nothing more. No secret key belongs in this repository.
- `supabase/migrations/` holds the database: tables `scores`, `profiles` and `saves`, each with row-level security, so a pilot reads and writes only their own rows while everyone may read the rankings.
- `js/supabase.js` signs the browser in anonymously and maps the game's reads and writes onto those tables.

To point the game at a project of your own:

1. Create a project at supabase.com, and in **Authentication → Sign In / Providers** switch on **Allow anonymous sign-ins**.
2. Run the SQL in `supabase/migrations/` once, either pasted into the dashboard's **SQL Editor** or with the CLI:

   ```bash
   npx supabase link --project-ref <your-project-ref>
   ```

   ```bash
   npx supabase db push
   ```

3. Put the project URL and publishable key (**Settings → API Keys**) in `js/config.js`, and deploy.

An anonymous pilot belongs to one browser: clearing its site data, or playing on another device, starts a new pilot.
A copy served from `localhost` stays in the browser so that development does not fill the shared board;
set `window.__rfOnline = true` before the page loads to make a local copy use the project.
The agent step mode never uses it.

#### Rebuilding the Supabase client

`js/vendor/supabase-js-2.120.1.mjs` is `@supabase/supabase-js` at that exact version, bundled into one file so the
site loads nothing extra from a CDN. To move to another version, in an empty folder:

```bash
npm install --save-exact @supabase/supabase-js@<version> esbuild
```

```bash
echo "export { createClient } from '@supabase/supabase-js';" > entry.mjs && npx esbuild entry.mjs --bundle --format=esm --platform=browser --target=es2020 --minify --legal-comments=none --outfile=supabase-js-<version>.mjs
```

Copy the result into `js/vendor/` and update the `client` path in `js/config.js`.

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
| `fire` | `true` to hold the trigger (7.5 shots a second, 12 damage each at mark I) |
| `upgrade` | `true` to buy the next rifle mark. `info.upgrade` says whether it worked, and why not |
| `build: { type, x, z, yaw }` | Put up a `drill`, `turret`, `wall` or `dome` within 18 m of the pilot. `info.build` says whether it worked, and why not |
| `startNight` | `true` to end the day now. The seconds left are banked as ore |
| `ticks` | How long to hold the action, 1 to 600 |

**An observation** holds `tick`, `time`, `seed`, `difficulty`, `done`, `result` (`'hub'` or `'suit'` once it is over),
`sol`, `phase` (`'day'` or `'night'`), `duskIn`, `hostilesLeft` (everything still to kill tonight, later waves
included), `ore`, `kills`, `built`, `contacts` (the bearings tonight's army comes from), `costs` (what each structure
costs right now), `wave` (by night: `number`, `of`, `stage` which is `'attack'` or `'lull'`, `kind` which is the
formation (`swarm`, `line`, `siege`, `pincer`, `spear`, `runners` or `all`), `from`, `nextKind`, and in a lull `nextIn`
seconds and `nextFrom`; `null` by day), and:

- `player`: `x y z heading pitch hp maxHp grounded canFire`, and `rifle`: `level damage upgradeCost` (`upgradeCost` is `null` at the last mark)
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

- `agents/example.mjs`: a small scripted pilot in Node with Playwright. It builds by day, buys a rifle mark every other sol and
  shoots by night. In testing it held 14 sols on Easy, 11 on Medium and anything from 2 to 8 on Hard, at roughly 35
  times real speed.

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

Pick a difficulty and press **Deploy in step mode · (level)**. The view never goes full screen and never captures the pointer,
and the picture holds still until the next action. A panel on the left gives the pilot's position and heading, the
three nearest creatures with their distance and how far left or right they are, and what the last action did.

| Input | One step |
| --- | --- |
| W A S D | Walk for 0.2 s (hold Shift to run) |
| Arrow keys | Turn 15° left or right, look 7.5° up or down |
| Click a creature or a spot | Turn to it and fire for 0.2 s |
| Shift + click | Turn to it without firing |
| 1 2 3 4, then click the ground | Place that structure there (R rotates, Q or right click cancels) |
| 5 or U | Buy the next rifle mark (takes no time) |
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
| `js/account.js` | Callsign, saved run, personal bests and rankings, with a Claude-account store, a Supabase store and a browser-only fallback |
| `js/supabase.js`, `js/config.js` | The Supabase store for the public site, and the project it points at (public values only) |
| `js/vendor/` | The pinned Supabase client build |
| `supabase/` | The database as migrations, and the Supabase CLI's project settings |
| `js/util.js` | Math helpers, terrain noise and the seeded dice |
| `agents/` | An example scripted pilot (Node) and a Python environment class, both driving `window.RedFoothold` |

Three.js 0.187.0 and its bloom pass load from the jsDelivr CDN through the import map in `index.html`, so the game needs a network connection.
