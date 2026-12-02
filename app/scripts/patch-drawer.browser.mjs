// With the app running and Chromium installed by Playwright:
// node scripts/patch-drawer.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
const button = (root, name) => root.getByRole("button", { name, exact: true });
const trigger = (page) => button(page, "Connect modules");
const drawer = (page) => page.getByRole("dialog", { name: "Connect modules" });
const close = (page) => button(drawer(page), "Close Connect modules");
const focused = (page, control) => control.and(page.locator(":focus")).waitFor();

async function select(page, label, option) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await page.getByRole("listbox").waitFor({ state: "hidden" });
}

try {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 500 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    // Only the hardware boundary is stubbed; use the real MIDI Learn workflow.
    const port = { id: "test-midi", name: "Test MIDI", state: "connected", open: async () => {} };
    const access = Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    navigator.requestMIDIAccess = async () => access;
  });
  await page.goto(url);
  const header = page.locator("header").first();
  const sequencer = page.getByRole("region", { name: "Sequencer", exact: true });
  const level = page.getByRole("slider", { name: "Oscillator 1 Level", exact: true });
  const before = [await header.boundingBox(), await level.boundingBox()];
  assert.equal(await trigger(page).getAttribute("aria-expanded"), "false");
  assert.equal(await drawer(page).count(), 0);
  await trigger(page).press("Enter");
  await focused(page, close(page));
  assert.equal(await trigger(page).getAttribute("aria-expanded"), "true");
  assert.deepEqual([await header.boundingBox(), await level.boundingBox()], before);
  assert.deepEqual(await drawer(page).boundingBox(), { x: 1540, y: 0, width: 380, height: 500 });

  await page.keyboard.press("Shift+Tab");
  await focused(page, page.getByRole("combobox").filter({ hasText: "Theme:" }));
  await page.keyboard.press("Escape");
  assert(await drawer(page).isVisible(), "Escape outside must leave the drawer open");
  const initialLevel = await level.getAttribute("aria-valuenow");
  await level.click();
  await page.keyboard.press("ArrowRight");
  assert.notEqual(await level.getAttribute("aria-valuenow"), initialLevel);
  assert(await drawer(page).isVisible(), "uncovered controls must not dismiss the drawer");

  const source = drawer(page).getByRole("combobox", { name: "Source" });
  const destination = drawer(page).getByRole("combobox", { name: "Destination" });
  const add = button(drawer(page), "Add Patch");
  await source.press("Space");
  await page.getByRole("listbox").waitFor();
  await page.keyboard.press("Escape");
  await focused(page, source);
  assert(await drawer(page).isVisible());

  await select(page, "Source", "Sequencer → Gate");
  await select(page, "Destination", "osc-1 Gate");
  await select(page, "Source", "osc-1");
  assert.equal(await destination.textContent(), "Select...", "clear an incompatible destination");
  await select(page, "Source", "Sequencer → Gate");
  await select(page, "Destination", "osc-1 Gate");
  const scrollBeforeClose = await page.evaluate(() => window.scrollY);
  await close(page).click();
  await focused(page, trigger(page));
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeClose);
  await page.evaluate(() => window.scrollTo(0, 0));
  await trigger(page).press("Enter");
  assert.equal(await source.textContent(), "Sequencer → Gate");
  assert.equal(await destination.textContent(), "osc-1 Gate");
  await add.click();
  const remove = button(drawer(page), "Remove cable from Sequencer → Gate to osc-1 gate");
  const steps = sequencer.getByRole("group", { name: "Oscillator 1 steps" });
  await steps.waitFor();
  assert.equal(await source.textContent(), "Select...");
  assert.equal(await destination.textContent(), "Select...");
  await select(page, "Source", "Sequencer → Gate");
  await select(page, "Destination", "osc-1 Gate");
  await add.click();
  assert.equal(await source.textContent(), "Sequencer → Gate", "duplicate add keeps the draft");
  assert.equal(await destination.textContent(), "osc-1 Gate");
  assert.equal(await remove.count(), 1);
  await remove.click();
  await steps.waitFor({ state: "hidden" });

  await select(page, "Source", "osc-1");
  await select(page, "Destination", "amp");
  await add.click();
  const warning = page.getByRole("alertdialog", { name: "Warning" });
  await focused(page, button(warning, "Cancel"));
  await page.keyboard.press("Escape");
  await focused(page, add);
  assert.equal(await button(drawer(page), "Remove cable from osc-1 to amp input").count(), 0);
  await page.keyboard.press("Escape");
  await focused(page, trigger(page));
  assert.equal(await drawer(page).count(), 0);

  await page.evaluate(() => window.scrollTo(0, 0));
  await button(page, "Load").click();
  await page.getByRole("menuitem", { name: "On The Run", exact: true }).click();
  await button(page, "MIDI").click();
  await select(page, "MIDI input", "Test MIDI");
  await button(page, "Learn MIDI assignment").click();
  const learnState = page.getByRole("combobox", { name: "Synth target" });
  await learnState.waitFor();
  await trigger(page).click();
  assert(await learnState.isVisible());
  await drawer(page)
    .getByRole("button", { name: /^Remove cable from / })
    .first()
    .waitFor();
  const pageScroll = await page.evaluate(() => window.scrollY);
  await page.mouse.move(1800, 350);
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(
    () => document.getElementById("patch-source").getBoundingClientRect().top < 0,
  );
  assert.equal(await page.evaluate(() => window.scrollY), pageScroll);
  const fixed = [await drawer(page).boundingBox(), await close(page).boundingBox()];
  await page.mouse.move(200, 350);
  await page.mouse.wheel(0, 250);
  await page.waitForFunction((previous) => window.scrollY > previous, pageScroll);
  assert.deepEqual([await drawer(page).boundingBox(), await close(page).boundingBox()], fixed);

  await page.setViewportSize({ width: 390, height: 500 });
  await close(page).click();
  await focused(page, trigger(page));
  assert(await learnState.isVisible(), "MIDI Learn must stay in the same state behind the drawer");
  await button(page, "Close MIDI Learn").click();
  assert.equal(await learnState.count(), 0);
  await page.close();
  console.log(
    "PASS nonmodal layout, independent scroll, routing, Escape precedence, focus and MIDI Learn",
  );

  for (const width of [320, 380, 390]) {
    const narrow = await browser.newPage({
      viewport: { width, height: 500 },
      reducedMotion: "reduce",
    });
    narrow.setDefaultTimeout(5000);
    await narrow.goto(url);
    assert.equal(await button(narrow, "MIDI").count(), 0);
    await trigger(narrow).click();
    await focused(narrow, close(narrow));
    assert.deepEqual(await drawer(narrow).boundingBox(), {
      x: Math.max(width - 380, 0),
      y: 0,
      width: Math.min(width, 380),
      height: 500,
    });
    assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth), width);
    for (const key of ["Shift+Tab", "Tab", "Tab", "Tab", "Tab"]) {
      await narrow.keyboard.press(key);
      assert.equal(await drawer(narrow).locator(":focus").count(), 1, `${key} at ${width}px`);
    }
    await narrow.keyboard.press("Escape");
    await focused(narrow, trigger(narrow));
    assert.equal(await drawer(narrow).count(), 0);
    await narrow.close();
  }
  console.log(
    "PASS viewport geometry, overflow, clickable trigger and visible Tab focus at 320, 380 and 390px",
  );
} finally {
  await browser.close();
}
