// A small scripted pilot for Red Foothold, to show how an agent plays through window.RedFoothold.
//
//   npm install playwright
//   python3 -m http.server 8080          (in the repository folder, in another terminal)
//   node agents/example.mjs http://localhost:8080/ medium 7
//
// The policy is deliberately simple: put drills and turrets up by day, shoot the nearest creature it can see by
// night. Replace `policy` with your own: it gets the observation and returns one action.

/** Decide one action from an observation. `mem` is a scratch object that lasts for the run. */
export function policy(obs, spec, mem) {
  const me = obs.player;
  const hubAt = obs.structures.find((s) => s.type === 'hub') || { x: 0, z: 0 };
  const count = (type) => obs.structures.filter((s) => s.type === type).length;

  if (obs.phase === 'day') {
    // What to put up next: one drill early, then turrets facing where the scanner says they will come from.
    let want = null;
    if (count('drill') < Math.min(2, obs.sol)) want = 'drill';
    else if (count('turret') < 2 + obs.sol * 2) want = 'turret';
    // Once a few turrets are up, a mark on the rifle every other sol keeps its bite as the creatures toughen.
    const rifle = obs.player.rifle;
    if (rifle.upgradeCost !== null && obs.ore >= rifle.upgradeCost && count('turret') >= 3 && rifle.level < Math.floor(obs.sol / 2)) return { upgrade: true, ticks: 1 };
    if (want && obs.ore >= obs.costs[want]) {
      mem.tries = mem.tries || 0;
      const n = count(want) + mem.tries;
      // Turrets fan out around the contact bearings; drills sit on the far side of the hub.
      const bearing = want === 'turret'
        ? obs.contacts[n % obs.contacts.length] + ((n % 5) - 2) * 0.28
        : obs.contacts[0] + Math.PI + (n % 3 - 1) * 0.5;
      const ring = want === 'turret' ? 11 + (n % 3) * 3.5 : 9 + (n % 2) * 4;
      const spot = [hubAt.x + Math.sin(bearing) * ring, hubAt.z - Math.cos(bearing) * ring];
      const away = Math.hypot(spot[0] - me.x, spot[1] - me.z);
      const size = spec.structures[want].r;
      if (away > spec.buildReach - 1) return { moveTo: spot, sprint: true };
      if (away < size + 1.2) return { moveTo: [hubAt.x + Math.sin(bearing) * (ring + 6), hubAt.z - Math.cos(bearing) * (ring + 6)] };
      mem.building = true;
      return { build: { type: want, x: spot[0], z: spot[1] }, ticks: 2 };
    }
    return { startNight: true }; // nothing left to buy: the seconds left in the day are banked as ore
  }

  // Night. Stand a little out from the hub toward the fight, so the hub is not in the line of fire.
  const seen = obs.enemies.filter((e) => e.emerged && e.inSight).sort((a, b) => a.distance - b.distance);
  const any = obs.enemies.slice().sort((a, b) => a.distance - b.distance)[0];
  const toward = any ? any.bearing : obs.contacts[0];
  const hurt = me.hp < me.maxHp * 0.4;
  const post = hurt
    ? [hubAt.x + Math.sin(toward + Math.PI) * 7, hubAt.z - Math.cos(toward + Math.PI) * 7] // behind the hub, inside its repair field
    : [hubAt.x + Math.sin(toward) * 8, hubAt.z - Math.cos(toward) * 8];
  if (seen.length) return { aim: seen[0].id, fire: true, moveTo: post, ticks: 4 };
  const ore = obs.pickups.map((p) => ({ p, d: Math.hypot(p.x - me.x, p.z - me.z) })).sort((a, b) => a.d - b.d)[0];
  if (ore && ore.d < 25 && !hurt && (!any || any.distance > 20)) return { moveTo: [ore.p.x, ore.p.z], sprint: true };
  return { moveTo: post, face: toward };
}

/** Play one run on a Playwright page that already has the game open. Returns a summary. */
export async function run(page, { difficulty = 'medium', seed = 0, maxSteps = 20000, render = false, log = () => {} } = {}) {
  await page.waitForFunction(() => window.RedFoothold);
  const spec = await page.evaluate(() => window.RedFoothold.spec());
  let obs = await page.evaluate((o) => window.RedFoothold.reset(o), { difficulty, seed, render });
  const mem = {};
  let total = 0, steps = 0, sol = obs.sol;
  while (!obs.done && steps < maxSteps) {
    const action = policy(obs, spec, mem);
    const r = await page.evaluate((a) => window.RedFoothold.step(a), action);
    if (mem.building) { mem.building = false; mem.tries = r.info.build && !r.info.build.ok ? mem.tries + 1 : 0; }
    obs = r.observation;
    total += r.reward;
    steps++;
    if (obs.sol !== sol) { sol = obs.sol; log(`sol ${sol}: kills ${obs.kills}, ore ${obs.ore}, structures ${obs.structures.length}, hub ${Math.round(obs.hub.hp)}`); }
  }
  return { difficulty, seed, solsHeld: obs.sol - 1, kills: obs.kills, built: obs.built, result: obs.result, steps, seconds: obs.time, reward: Math.round(total * 100) / 100 };
}

// Run from the command line: node agents/example.mjs [url] [difficulty] [seed]
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const [url = 'http://localhost:8080/', difficulty = 'medium', seed = '0'] = process.argv.slice(2);
  const { chromium } = await import('playwright');
  // A headless browser has no graphics card, so let it draw in software. The game logic does not need the picture.
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(url);
  console.log(await run(page, { difficulty, seed: Number(seed), log: console.log }));
  await browser.close();
}
