"""Red Foothold as a Python environment.

The game runs in a headless browser; this class drives it through ``window.RedFoothold`` and gives it the
familiar reset/step shape (the Gymnasium five-value step), with plain dicts for observations and actions.

    pip install playwright && playwright install chromium
    python3 -m http.server 8080                # in the repository folder, in another terminal
    python3 agents/red_foothold_env.py         # plays one short demo run

See the README ("Playing it with an agent") for what is in an observation and what an action can hold.
"""

from __future__ import annotations

import base64
from typing import Any, Callable, Optional

from playwright.sync_api import sync_playwright

# A headless browser has no graphics card: let it draw in software. The game logic does not need the picture.
SOFTWARE_GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]


class RedFootholdEnv:
    def __init__(
        self,
        url: str = "http://localhost:8080/",
        difficulty: str = "medium",
        render: bool = False,
        headless: bool = True,
        max_steps: Optional[int] = None,
        executable_path: Optional[str] = None,
        on_page: Optional[Callable[[Any], None]] = None,
    ):
        """``render=False`` skips drawing between steps, which is faster; ``screenshot()`` still works.
        ``max_steps`` ends an episode as truncated after that many steps. ``on_page`` is called with the
        Playwright page before the game loads, for anyone who wants to add logging or routes."""
        self.difficulty = difficulty
        self.render = render
        self.max_steps = max_steps
        self._steps = 0
        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch(headless=headless, args=SOFTWARE_GL, executable_path=executable_path)
        self.page = self._browser.new_page(viewport={"width": 1280, "height": 720})
        if on_page:
            on_page(self.page)
        self.page.goto(url)
        self.page.wait_for_function("() => window.RedFoothold")
        self.spec = self.page.evaluate("() => window.RedFoothold.spec()")

    def reset(self, seed: Optional[int] = None, options: Optional[dict] = None):
        """Start a run. The same seed gives the same run for the same actions. Returns (observation, info)."""
        opts = {"difficulty": self.difficulty, "render": self.render}
        if seed is not None:
            opts["seed"] = int(seed)
        opts.update(options or {})
        self._steps = 0
        obs = self.page.evaluate("(o) => window.RedFoothold.reset(o)", opts)
        return obs, {"seed": obs["seed"]}

    def step(self, action: Optional[dict] = None):
        """Hold one action for its ticks. Returns (observation, reward, terminated, truncated, info)."""
        r = self.page.evaluate("(a) => window.RedFoothold.step(a)", action or {})
        self._steps += 1
        truncated = bool(self.max_steps and self._steps >= self.max_steps and not r["done"])
        return r["observation"], r["reward"], r["done"], truncated, r["info"]

    def observe(self) -> dict:
        return self.page.evaluate("() => window.RedFoothold.observe()")

    def screenshot(self) -> bytes:
        """The 3D view of the current state, as JPEG bytes."""
        url = self.page.evaluate("() => window.RedFoothold.screenshot()")
        return base64.b64decode(url.split(",", 1)[1])

    def close(self):
        self._browser.close()
        self._pw.stop()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def shoot_what_you_see(obs: dict) -> dict:
    """The smallest policy that does something: start the night, then fire at the nearest creature in sight."""
    if obs["phase"] == "day":
        return {"startNight": True}
    seen = sorted((e for e in obs["enemies"] if e["emerged"] and e["inSight"]), key=lambda e: e["distance"])
    return {"aim": seen[0]["id"], "fire": True} if seen else {}


if __name__ == "__main__":
    import sys

    with RedFootholdEnv(url=sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8080/", difficulty="easy") as env:
        obs, info = env.reset(seed=7)
        total, done = 0.0, False
        while not done:
            obs, reward, done, truncated, info = env.step(shoot_what_you_see(obs))
            total += reward
        print(f"seed {obs['seed']}: held {obs['sol'] - 1} sols, {obs['kills']} kills, reward {total:.2f}, ended by {obs['result']}")
