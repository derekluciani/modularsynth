// With the app running, run from app/:
// node scripts/sequencer-octave-feedback.browser.mjs /path/to/playwright/index.mjs [app-url]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41748/"] = process.argv.slice(2);
const { chromium } = await import(playwright ?? "playwright");
const browser = await chromium.launch();

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(url);

  await page.getByRole("button", { name: "Connect modules" }).click();
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "sequencer → gate", exact: true }).click();
  await page.getByRole("combobox", { name: "Destination", exact: true }).click();
  await page.getByRole("option", { name: "osc-1 gate", exact: true }).click();
  await page.getByRole("button", { name: "Add Patch", exact: true }).click();
  await page.keyboard.press("Escape");

  const step = page.getByRole("button", { name: /^Step 1:/ });
  const dialog = page.getByRole("dialog", { name: "Oscillator 1, Step 1" });
  const octaves = dialog.getByRole("group", { name: "Select octave", exact: true });
  const radio = (octave) => octaves.getByRole("radio", { name: String(octave), exact: true });
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await step.click();
  await dialog.getByRole("button", { name: "C", exact: true }).click();
  assert(await save.isDisabled(), "a note still needs an octave before it can be saved");

  async function selectAndCheck(octave, action, { hovered, keyboard }) {
    const input = radio(octave);
    // Sample the first frame after the native change event, not the settled style after automation.
    await input.evaluate((el) => {
      window.octaveFrame = null;
      el.addEventListener(
        "change",
        () => {
          requestAnimationFrame(() => {
            const face = el.nextElementSibling;
            const style = getComputedStyle(face);
            const colors = [style.backgroundColor, style.color];
            const expected = document.createElement("span");
            expected.style.cssText =
              "background-color: var(--color-zinc-200); color: var(--color-zinc-900)";
            face.parentElement.append(expected);
            const expectedStyle = getComputedStyle(expected);
            const expectedColors = [expectedStyle.backgroundColor, expectedStyle.color];
            expected.remove();
            window.octaveFrame = {
              checked: el.checked,
              hovered: face.matches(":hover"),
              colors,
              expectedColors,
              weight: style.fontWeight,
              outline: style.outlineStyle,
            };
          });
        },
        { once: true },
      );
    });
    await action();
    const frame = await (await page.waitForFunction(() => window.octaveFrame)).jsonValue();
    assert(frame.checked);
    assert.equal(frame.hovered, hovered);
    assert.deepEqual(
      frame.colors,
      frame.expectedColors,
      "selected colors must appear on the first frame",
    );
    assert.equal(frame.weight, "600");
    if (keyboard) assert.equal(frame.outline, "solid", "keyboard focus remains visible");
  }

  await selectAndCheck(3, () => octaves.getByText("3", { exact: true }).click(), {
    hovered: true,
  });
  assert(await save.isEnabled());
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await selectAndCheck(4, () => page.keyboard.press("ArrowRight"), {
    hovered: false,
    keyboard: true,
  });
  assert(!(await radio(3).isChecked()), "only one octave can be selected");
  const dialogElement = page.locator("dialog.sequencer-step-dialog");
  await save.click();
  await dialogElement.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Step 1: C4", exact: true }).waitFor();

  await step.click();
  assert(await radio(4).isChecked(), "the saved octave is restored when editing again");
  await octaves.getByText("5", { exact: true }).click();
  await page.keyboard.press("Escape");
  await dialogElement.waitFor({ state: "detached" });
  assert.equal(await step.getAttribute("aria-label"), "Step 1: C4", "Escape discards the draft");
  console.log(
    "Octave selection is immediately visible with mouse and keyboard; Save and Escape still work.",
  );
} finally {
  await browser.close();
}
