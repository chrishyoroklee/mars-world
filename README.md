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
| Esc / M | Pause / mute |

On a phone or tablet: left thumb walks, right thumb looks, and the on-screen buttons fire, jump and build.

## Layout

| Path | What it holds |
| --- | --- |
| `index.html` | Page, HUD markup and styles |
| `js/main.js` | Game rules, input, HUD, frame loop |
| `js/world.js` | Renderer, sky, sun and moon cycle, terrain and its textures, rocks, particles, final image pass |
| `js/models.js` | Astronaut, structures and creatures, built from primitives |
| `js/audio.js` | Synthesised sound effects, ambient score, wind and suit breathing |
| `js/util.js` | Math helpers and terrain noise |

Three.js 0.187.0 and its bloom pass load from the jsDelivr CDN through the import map in `index.html`, so the game needs a network connection.
