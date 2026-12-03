// With the app running, run from app/:
// node scripts/module-slider-layout.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41748/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);

  const controls = [
    "Delay Time",
    "Delay Feedback",
    "Random Rate",
    "Random Level",
    "Amp Output Gain",
    "Audio Out Master Volume",
    "Audio Out Pan",
  ];
  const failures = [];
  for (const width of [1280, 920, 650, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of controls) {
      const slider = page.getByRole("slider", { name, exact: true });
      const track = page
        .locator('[data-slot="slider"]', { has: slider })
        .locator('[data-slot="slider-track"]');
      await track.scrollIntoViewIfNeeded();
      const layout = () =>
        slider.evaluate((el) => {
          const row = el.closest('[data-slot="card"]').parentElement;
          const { x, y } = row.getBoundingClientRect();
          return Array.from(row.children, (card) => {
            const rect = card.getBoundingClientRect();
            return { x: rect.x - x, y: rect.y - y, width: rect.width };
          });
        });

      const initialLayout = await layout();
      const bounds = await track.boundingBox();
      assert(bounds && bounds.width > 0);
      const moveTo = (fraction) =>
        page.mouse.move(bounds.x + bounds.width * fraction, bounds.y + bounds.height / 2);
      await moveTo(0.02);
      await page.mouse.down();
      try {
        let previousValue = Number(await slider.getAttribute("aria-valuenow"));
        let previousFraction = 0.02;
        // Drag past both ends to exercise labels only shown at the limits, such as 100%.
        for (const fraction of [1.02, 0.25, 0.75, -0.02, 1.02, -0.02]) {
          await moveTo(fraction);
          const actual = await layout();
          if (JSON.stringify(actual) !== JSON.stringify(initialLayout)) {
            failures.push(`${name} at ${width}px (dragged to ${fraction * 100}% of the track)`);
            break;
          }
          const value = Number(await slider.getAttribute("aria-valuenow"));
          assert.equal(
            Math.sign(value - previousValue),
            Math.sign(fraction - previousFraction),
            `${name} did not move in the direction of the drag at ${width}px`,
          );
          if (fraction < 0 || fraction > 1) {
            const limit = fraction < 0 ? "aria-valuemin" : "aria-valuemax";
            assert.equal(
              value,
              Number(await slider.getAttribute(limit)),
              `${name} missed ${limit}`,
            );
          }
          previousValue = value;
          previousFraction = fraction;
        }
      } finally {
        await page.mouse.up();
      }
    }
  }
  assert.equal(failures.length, 0, `Dragging resized or moved cards:\n${failures.join("\n")}`);
  console.log("Delay, Random, Amp, and Speaker slider drags leave their card rows unchanged.");
} finally {
  await browser.close();
}
