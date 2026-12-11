// Start the app and install Chromium through Playwright, then run from app/:
// node scripts/oscillator-pitch-lock.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41748/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
try {
  const height = 900;
  const page = await browser.newPage({ viewport: { width: 1280, height } });
  page.setDefaultTimeout(5000);
  await page.goto(url);

  const cards = page.locator('[data-slot="card"]').filter({
    has: page.locator('[data-slot="card-title"]').getByText(/^Oscillator [1-4]$/),
  });
  const field = cards
    .first()
    .locator('[data-slot="card-content"] > div')
    .filter({ has: page.getByText("Pitch", { exact: true }) });
  const pitch = field.getByRole("slider", { name: "Oscillator 1 Pitch", exact: true });
  const level = page.getByRole("slider", { name: "Oscillator 1 Level", exact: true });
  const status = field.getByText("Sequencer controlled", { exact: true });
  const hz = field.getByText(/^\d+ Hz$/);
  const track = field.locator('[data-slot="slider-track"]');
  const range = field.locator('[data-slot="slider-range"]');
  const thumb = field.locator('[data-slot="slider-thumb"]');
  const source = page.getByRole("combobox", { name: "Source", exact: true });
  const cable = (name, port) =>
    page.getByRole("button", {
      name: `Remove cable from Sequencer → ${name} to osc-1 ${port}`,
      exact: true,
    });
  const pitchCable = cable("Pitch", "sequencePitch");
  const gateCable = cable("Gate", "gate");

  async function withPatchBay(action) {
    // Also support the Patch Bay when it lives in the optional Connect modules drawer.
    const openDrawer = !(await source.isVisible());
    if (openDrawer) await page.getByRole("button", { name: /connect modules/i }).click();
    await action();
    if (openDrawer) {
      await page.keyboard.press("Escape");
      await source.waitFor({ state: "hidden" });
    }
  }

  async function addCable(name, destination) {
    await withPatchBay(async () => {
      await source.click();
      await page
        .getByRole("option", { name: `sequencer → ${name.toLowerCase()}`, exact: true })
        .click();
      await page.getByRole("combobox", { name: "Destination", exact: true }).click();
      await page
        .getByRole("option", { name: `osc-1 ${destination.toLowerCase()}`, exact: true })
        .click();
      await page.getByRole("button", { name: "Add Patch", exact: true }).click();
    });
  }

  // Measure relative to the oscillator row: adding a track may legitimately move the whole row.
  const layout = () =>
    cards.evaluateAll((elements) =>
      elements.map((card) => {
        const rect = card.getBoundingClientRect();
        const row = card.parentElement.getBoundingClientRect();
        return { x: rect.x - row.x, y: rect.y - row.y, width: rect.width, height: rect.height };
      }),
    );

  await pitch.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await cards.count(), 4);
  // Find the first width that fits all four cards, instead of assuming fixed font metrics.
  let narrow = 375;
  let wide = 1280;
  while (wide - narrow > 1) {
    const width = Math.floor((narrow + wide) / 2);
    await page.setViewportSize({ width, height });
    if ((await layout()).every(({ y }) => y === 0)) wide = width;
    else narrow = width;
  }

  for (const width of [1280, wide, 375]) {
    await page.setViewportSize({ width, height });
    const initialLayout = await layout();
    const initialHz = await hz.innerText();
    await addCable("Gate", "Gate");
    assert.equal(await hz.innerText(), initialHz, "Gate alone leaves numeric Pitch visible");
    assert(!(await status.isVisible()));
    await level.focus();
    await page.keyboard.press("Shift+Tab");
    assert(await pitch.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("End");
    const maxHz = await hz.innerText();
    await page.keyboard.press("ArrowLeft");
    const manualValue = await pitch.getAttribute("aria-valuenow");
    const manualHz = await hz.innerText();
    assert.notEqual(manualHz, maxHz, "Gate alone leaves Pitch editable via keyboard");

    // At desktop check Pitch alone too; then leave Gate connected through unlock at every width.
    if (width === 1280) await withPatchBay(() => gateCable.click());
    await addCable("Pitch", "Sequence Pitch");
    await status.waitFor();
    const snapshot = await field.ariaSnapshot();
    assert.match(snapshot, /text: .*Pitch/);
    assert.match(snapshot, /text: .*Sequencer controlled/);
    assert.doesNotMatch(snapshot, /slider|\d+ Hz/);
    assert.equal(await field.getByText(/Unplug the Sequencer Pitch/).count(), 0);
    assert(await track.isVisible());
    assert.equal(await range.count(), 0);
    assert.equal(await thumb.count(), 0);
    assert.deepEqual(await layout(), initialLayout, `lock changed oscillator layout at ${width}px`);
    assert(
      await status.evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        const bounds = el.getBoundingClientRect();
        return Array.from(text.getClientRects()).every(
          (rect) => rect.left >= bounds.left && rect.right <= bounds.right,
        );
      }),
      "the entire status fits alongside Pitch",
    );
    assert(await level.isEnabled(), "Level remains an enabled slider");
    assert(
      await page.getByRole("slider", { name: "Oscillator 2 Pitch", exact: true }).isEnabled(),
      "Pitch remains editable on an unpatched oscillator",
    );
    await level.focus();
    await page.keyboard.press("Shift+Tab");
    assert(!(await field.evaluate((el) => el.contains(document.activeElement))));
    await track.scrollIntoViewIfNeeded();
    const box = await track.boundingBox();
    assert(box);
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    assert(!(await field.evaluate((el) => el.contains(document.activeElement))));
    await page.keyboard.press("ArrowLeft");

    if (width === 1280) await addCable("Gate", "Gate");
    await withPatchBay(async () => {
      await pitchCable.click();
      assert(await gateCable.isVisible(), "Gate remains when Pitch is unplugged");
    });
    await pitch.waitFor();
    assert(!(await status.isVisible()));
    assert.equal(await hz.innerText(), manualHz);
    assert.equal(await pitch.getAttribute("aria-valuenow"), manualValue);
    assert(await range.isVisible());
    assert(await thumb.isVisible());
    assert.deepEqual(
      await layout(),
      initialLayout,
      `unlock changed oscillator layout at ${width}px`,
    );
    await pitch.press("ArrowLeft");
    assert.notEqual(await hz.innerText(), manualHz, "restored Pitch responds to keyboard");
    await withPatchBay(() => gateCable.click());
    console.log(`PASS oscillator Pitch lock/unlock, Gate-only editing, and layout at ${width}px`);
  }
} finally {
  await browser.close();
}
