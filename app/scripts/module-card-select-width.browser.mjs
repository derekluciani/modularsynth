// With the app running, run from app/:
// node scripts/module-card-select-width.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41748/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);

  const waveforms = ["Sine", "Sawtooth", "Triangle", "Square"];
  const cases = {
    "Oscillator 1": waveforms,
    "LFO 1": waveforms,
    "Filter 1": ["Lowpass", "Bandpass", "Highpass"],
    Distortion: ["None", "2x", "4x"],
    Reverb: ["Room", "Hall", "Plate"],
  };

  for (const width of [1280, 650, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, options] of Object.entries(cases)) {
      const card = page.locator('[data-slot="card"]').filter({
        has: page.locator('[data-slot="card-title"]').getByText(name, { exact: true }),
      });
      const trigger = card.getByRole("combobox");
      const layout = () =>
        card.evaluate((el) => {
          const row = el.parentElement;
          const bounds = row.getBoundingClientRect();
          return {
            triggerWidth: el.querySelector('[role="combobox"]').getBoundingClientRect().width,
            cards: Array.from(row.children, (sibling) => {
              const { x, y, width } = sibling.getBoundingClientRect();
              return { x: x - bounds.x, y: y - bounds.y, width };
            }),
          };
        });

      await trigger.waitFor();
      const initialLayout = await layout();
      for (const option of options) {
        await trigger.click();
        await page.getByRole("option", { name: option, exact: true }).click();
        assert.equal(await trigger.innerText(), option);
        assert.deepEqual(
          await layout(),
          initialLayout,
          `${name}: ${option} shifted layout at ${width}px`,
        );
      }
    }
  }
  console.log("Module select triggers and card rows stay the same size across options.");
} finally {
  await browser.close();
}
