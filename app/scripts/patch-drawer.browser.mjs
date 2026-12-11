// With the app running and Chromium installed by Playwright:
// node scripts/patch-drawer.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41738/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();
const button = (root, name) => root.getByRole("button", { name, exact: true });
const trigger = (page) => button(page, "Connect modules");
const drawer = (page) => page.getByRole("dialog", { name: "Connect modules" });
const content = (page) => page.locator('[data-slot="drawer-content"]');
const close = (page) => button(drawer(page), "Close Connect modules");
const focused = (page, control) => control.and(page.locator(":focus")).waitFor();

async function assertCloseStyle(control, checkFocus = false) {
  const style = await control.evaluate((element) => {
    element.getBoundingClientRect(); // Flush styles before finishing the focus transition.
    element.getAnimations().forEach((animation) => animation.finish());
    const { borderWidth, color, backgroundColor, width, height, outline, outlineOffset } =
      getComputedStyle(element);
    const svg = element.querySelector('svg[aria-hidden="true"]');
    const icon = svg.getBoundingClientRect();
    return {
      borderWidth,
      color,
      backgroundColor,
      width,
      height,
      outline,
      outlineOffset,
      iconSize: [icon.width, icon.height],
    };
  });
  assert.equal(style.borderWidth, "0px", "close button must be borderless");
  assert.equal(style.color, "oklch(0.705 0.015 286.067)", "zinc-400 icon");
  assert.equal(style.backgroundColor, "oklch(0.21 0.006 285.885)", "zinc-900 fill");
  assert.deepEqual([style.width, style.height, ...style.iconSize], ["32px", "32px", 16, 16]);
  if (checkFocus) {
    assert.equal(style.outline, "2px solid oklch(0.871 0.006 286.286)", "keyboard focus outline");
    assert.equal(style.outlineOffset, "2px");
  }
  await control.hover();
  assert.equal(
    await control.evaluate((element) => {
      element.getBoundingClientRect();
      element.getAnimations().forEach((animation) => animation.finish());
      return getComputedStyle(element).backgroundColor;
    }),
    "oklch(0.274 0.006 286.033)",
    "zinc-800 hover fill",
  );
}

async function sampleSlide(panel) {
  return panel.evaluate((element) => {
    const [slide] = element.getAnimations();
    const samples = [0, 50, 100, 150, 199].map((time) => {
      slide.currentTime = time;
      return [element.getBoundingClientRect().x, document.documentElement.scrollWidth];
    });
    return { name: slide.animationName, duration: slide.effect.getTiming().duration, samples };
  });
}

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
  assert.deepEqual(
    await close(page).evaluate((element) => [
      getComputedStyle(element.parentElement).borderBottomWidth,
      getComputedStyle(element.closest('[role="dialog"]')).borderLeftWidth,
    ]),
    ["0px", "1px"],
    "remove only the drawer header divider",
  );
  assert.equal(
    await content(page).evaluate((element) => getComputedStyle(element).animationName),
    "none",
  );
  await assertCloseStyle(close(page), true);

  const footer = page.locator("main > footer");
  await page.keyboard.press("Shift+Tab");
  await focused(page, footer.getByRole("link", { name: "Created by Derek Luciani", exact: true }));
  await page.keyboard.press("Shift+Tab");
  await focused(page, footer.getByRole("combobox"));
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
  const sources = await page.getByRole("option").allTextContents();
  assert.deepEqual(
    sources,
    sources.map((label) => label.toLowerCase()),
  );
  for (const label of [
    "reverb",
    "ring",
    "envelope → envelope out",
    "sequencer → oscillator 1 gate",
  ])
    assert(sources.includes(label));
  await page.keyboard.press("Escape");
  await focused(page, source);
  assert(await drawer(page).isVisible());

  await select(page, "Source", "reverb");
  assert.equal(await source.textContent(), "reverb");
  await select(page, "Source", "ring");
  assert.equal(await source.textContent(), "ring");
  await destination.click();
  const destinations = await page.getByRole("option").allTextContents();
  assert.deepEqual(
    destinations,
    destinations.map((label) => label.toLowerCase()),
  );
  await page.keyboard.press("Escape");
  await select(page, "Source", "sequencer → gate");
  await select(page, "Destination", "osc-1 gate");
  await select(page, "Source", "osc-1");
  assert.equal(await destination.textContent(), "Select...", "clear an incompatible destination");
  await select(page, "Source", "sequencer → gate");
  await select(page, "Destination", "osc-1 gate");
  const scrollBeforeClose = await page.evaluate(() => window.scrollY);
  await close(page).click();
  await focused(page, trigger(page));
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeClose);
  assert.equal(
    await content(page).count(),
    0,
    "reduced motion must not keep an exiting drawer mounted",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await trigger(page).press("Enter");
  assert.equal(await source.textContent(), "sequencer → gate");
  assert.equal(await destination.textContent(), "osc-1 gate");
  await add.click();
  const remove = button(drawer(page), "Remove cable from Sequencer → Gate to osc-1 gate");
  const steps = sequencer.getByRole("group", { name: "Oscillator 1 steps" });
  await steps.waitFor();
  assert.equal(await source.textContent(), "Select...");
  assert.equal(await destination.textContent(), "Select...");
  await select(page, "Source", "sequencer → gate");
  await select(page, "Destination", "osc-1 gate");
  await add.click();
  assert.equal(await source.textContent(), "sequencer → gate", "duplicate add keeps the draft");
  assert.equal(await destination.textContent(), "osc-1 gate");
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
  await assertCloseStyle(button(page, "Close MIDI Learn"));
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

  const motion = await browser.newPage({
    viewport: { width: 380, height: 500 },
    reducedMotion: "no-preference",
  });
  motion.setDefaultTimeout(5000);
  await motion.goto(url);
  // Pause the CSS animation so geometry and interaction can be checked mid-slide.
  await motion.addStyleTag({
    content: '[data-slot="drawer-content"] { animation-play-state: paused; }',
  });
  const panel = content(motion);
  const finishSlide = () => panel.evaluate((element) => element.getAnimations()[0].finish());
  await trigger(motion).press("Enter");
  await focused(motion, close(motion));
  const entry = await sampleSlide(panel);
  await finishSlide();
  await motion.keyboard.press("Escape");
  await focused(motion, trigger(motion));
  assert.equal(await panel.getAttribute("inert"), "", "the exiting panel must be inert");
  const exit = await sampleSlide(panel);
  assert.notEqual(exit.name, entry.name, "Radix Presence needs different animation names");
  assert.equal(entry.duration, 200);
  assert.equal(exit.duration, entry.duration);
  assert.equal(entry.samples[0][0], 380, "entry must start just beyond the right edge");
  assert.equal(exit.samples[0][0], 0, "exit must start at the fully open position");
  assert(exit.samples[4][0] > 375, "exit must slide almost fully beyond the right edge by 199 ms");
  for (let i = 1; i <= 3; i++) {
    assert(Math.abs(exit.samples[i][0] - entry.samples[4 - i][0]) < 1, "exit must mirror entry");
  }
  for (const [, width] of [...entry.samples, ...exit.samples]) assert.equal(width, 380);
  // At the start of exit the trigger is visually covered, but must be clickable.
  await panel.evaluate((element) => (element.getAnimations()[0].currentTime = 0));
  await trigger(motion).click();
  await focused(motion, close(motion));
  assert.equal(await panel.getAttribute("data-state"), "open");
  await finishSlide();
  await motion.keyboard.press("Escape");
  await focused(motion, trigger(motion));
  await motion.keyboard.press("Tab");
  await motion.locator("main :focus").waitFor();
  const nextFocus = await motion.locator(":focus").elementHandle();
  await finishSlide();
  await panel.waitFor({ state: "detached" });
  await nextFocus.waitForElementState("stable");
  assert(await nextFocus.evaluate((element) => element === document.activeElement));
  console.log("PASS mirrored 200 ms slide, inert exit, rapid reopen and focus restoration");

  await trigger(motion).press("Enter");
  await focused(motion, close(motion));
  await finishSlide();
  await motion.keyboard.press("Escape");
  await focused(motion, trigger(motion));
  assert.equal(
    await panel.evaluate((element) => {
      const [slide] = element.getAnimations();
      slide.currentTime = 100;
      return element.getBoundingClientRect().x;
    }),
    exit.samples[2][0],
    "the drawer must be midway through exit before changing the motion preference",
  );
  await motion.emulateMedia({ reducedMotion: "reduce" });
  await panel.waitFor({ state: "detached" });
  await focused(motion, trigger(motion));
  await motion.close();
  console.log("PASS switching to reduced motion mid-exit unmounts the drawer without losing focus");

  const adaptive = await browser.newPage({
    viewport: { width: 1024, height: 650 },
    reducedMotion: "reduce",
  });
  adaptive.setDefaultTimeout(5000);
  await adaptive.goto(url);
  const actions = adaptive.locator("header").first();
  const save = button(actions, "Save");
  const exportButton = actions.getByRole("button", {
    name: "Export",
    exact: true,
    includeHidden: true,
  });
  const importInput = actions.locator('input[type="file"]');
  const importButton = button(actions, "Import");
  const knob = adaptive.getByRole("slider", { name: "Oscillator 1 Level", exact: true });
  // MIDI is covered at 1024px, but this inert state does not belong to the drawer.
  await button(actions, "MIDI").evaluate((element) => (element.inert = true));
  await trigger(adaptive).click();
  const panelBox = await drawer(adaptive).boundingBox();
  const saveBox = await save.boundingBox();
  const exportBox = await exportButton.boundingBox();
  assert(saveBox.x + saveBox.width < panelBox.x && exportBox.x >= panelBox.x);
  await save.focus();
  await adaptive.keyboard.press("Tab");
  await focused(adaptive, importInput);
  await adaptive.keyboard.press("Tab");
  await focused(adaptive, importButton);
  await adaptive.keyboard.press("Tab");
  assert.equal(await exportButton.and(adaptive.locator(":focus")).count(), 0);
  assert.equal(await exportButton.getAttribute("inert"), "");
  let downloads = 0;
  adaptive.on("download", () => downloads++);
  await adaptive.keyboard.press("Enter");
  assert(await drawer(adaptive).isVisible());
  assert.equal(downloads, 0, "covered Export must not download");

  await adaptive.setViewportSize({ width: 1920, height: 650 });
  await exportButton.and(adaptive.locator(":not([inert])")).waitFor();
  await exportButton.focus();
  await adaptive.setViewportSize({ width: 1024, height: 650 });
  await focused(adaptive, close(adaptive));
  await adaptive.keyboard.press("Escape");
  await focused(adaptive, trigger(adaptive));
  assert.equal(await actions.locator("button[inert]").textContent(), "MIDI");
  await save.focus();
  for (let i = 0; i < 3; i++) await adaptive.keyboard.press("Tab");
  await focused(adaptive, exportButton);
  await Promise.all([adaptive.waitForEvent("download"), adaptive.keyboard.press("Enter")]);
  assert.equal(downloads, 1, "Export must work again with the drawer closed");
  console.log("PASS 1024x650 Save → Tab skips covered Export; resize and close restore access");

  await adaptive.setViewportSize({ width: 390, height: 650 });
  await trigger(adaptive).click();
  const adaptiveSource = drawer(adaptive).getByRole("combobox", { name: "Source" });
  await adaptiveSource.focus();
  await adaptive.mouse.click(5, 100);
  await focused(adaptive, adaptiveSource);
  await adaptive.keyboard.press("Escape");
  await focused(adaptive, trigger(adaptive));
  assert.equal(await drawer(adaptive).count(), 0);

  await adaptive.setViewportSize({ width: 1920, height: 650 });
  await trigger(adaptive).click();
  await knob.click();
  await focused(adaptive, knob);
  await adaptive.keyboard.press("Escape");
  assert(await drawer(adaptive).isVisible(), "Escape on the wide knob must leave the drawer open");
  await adaptive.setViewportSize({ width: 390, height: 650 });
  await focused(adaptive, close(adaptive));
  await adaptiveSource.press("Space");
  await adaptive.getByRole("listbox").waitFor();
  await adaptive.keyboard.press("Escape");
  await focused(adaptive, adaptiveSource);
  assert(await drawer(adaptive).isVisible(), "Select handles Escape before the narrow drawer");
  await adaptive.keyboard.press("Escape");
  await focused(adaptive, trigger(adaptive));
  assert.equal(await drawer(adaptive).count(), 0);
  console.log(
    "PASS 390px gutter retains focus and Escape; wide knob → 390px restores drawer focus",
  );

  await adaptive.setViewportSize({ width: 380, height: 230 });
  await adaptive.evaluate(() => window.scrollTo(0, 0));
  await trigger(adaptive).click();
  await select(adaptive, "Source", "osc-1");
  await select(adaptive, "Destination", "amp");
  const adaptiveAdd = button(drawer(adaptive), "Add Patch");
  const adaptiveWarning = adaptive.getByRole("alertdialog", { name: "Warning" });
  await adaptive.evaluate(() => window.scrollTo(0, 120));
  const pageScrollBeforeWarning = await adaptive.evaluate(() => window.scrollY);
  await adaptiveAdd.click();
  await focused(adaptive, button(adaptiveWarning, "Cancel"));
  await adaptive.keyboard.press("Escape");
  await focused(adaptive, adaptiveAdd);
  assert(await drawer(adaptive).isVisible(), "Warning handles Escape before the narrow drawer");
  await adaptiveAdd.click();
  await focused(adaptive, button(adaptiveWarning, "Cancel"));
  const body = adaptive.locator('[data-slot="patch-bay-body"]');
  const bodyScrollBeforeConfirm = await body.evaluate((element) => element.scrollTop);
  const bodyBox = await body.boundingBox();
  assert(
    (await body.locator("#patch-source").boundingBox()).y < bodyBox.y,
    "opening the warning at 380x230 must leave Source clipped",
  );
  await button(adaptiveWarning, "Add Patch").click();
  await focused(adaptive, adaptiveSource);
  await button(drawer(adaptive), "Remove cable from osc-1 to amp input").waitFor();
  const sourceBox = await adaptiveSource.boundingBox();
  assert(sourceBox.y >= bodyBox.y && sourceBox.y + sourceBox.height <= bodyBox.y + bodyBox.height);
  assert((await body.evaluate((element) => element.scrollTop)) < bodyScrollBeforeConfirm);
  assert.equal(await adaptive.evaluate(() => window.scrollY), pageScrollBeforeWarning);
  console.log(
    "PASS 380x230 osc-1 → amp confirm focuses visible Source; only the drawer body scrolls",
  );
  await adaptive.close();
} finally {
  await browser.close();
}
