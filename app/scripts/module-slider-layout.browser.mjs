// With the app running, run from app/:
// node scripts/module-slider-layout.browser.mjs /path/to/playwright/index.mjs [app-url] [chromium|webkit]
import assert from "node:assert/strict";

const [playwright, url = "http://127.0.0.1:41748/", engine = "chromium"] = process.argv.slice(2);
assert(["chromium", "webkit"].includes(engine));
const { [engine]: browserType } = await import(playwright ?? "playwright");
const browser = await browserType.launch();

try {
  const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready);
  const sliderNamed = (name) => page.getByRole("slider", { name, exact: true });
  const speakerMute = page
    .locator('[data-slot="card"]', { has: sliderNamed("Audio Out Master Volume") })
    .getByRole("button");
  await speakerMute.click({ trial: true });
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.getByRole("menuitem", { name: "Melody + Drone", exact: true }).click();
  await page.getByRole("region", { name: "Sequencer", exact: true }).waitFor();

  // Cover the reported narrow layout as well as both sides of the rack breakpoints and width cap.
  const widths = [
    320, 369, 370, 371, 375, 448, 449, 450, 459, 460, 461, 543, 544, 545, 549, 550, 551, 591, 592,
    593, 639, 640, 641, 743, 744, 745, 897, 898, 899, 919, 920, 921, 1095, 1096, 1097, 1280,
  ];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    const rack = await page.locator("main").evaluate((main) => {
      const style = getComputedStyle(main);
      const contentWidth =
        main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const synth = main.querySelector('[data-slot="module-row"]').parentElement;
      const footer = main.querySelector("footer");
      return {
        contentWidth,
        contentLeft: main.getBoundingClientRect().left + parseFloat(style.paddingLeft),
        documentWidth: document.documentElement.scrollWidth,
        footer: footer.getBoundingClientRect().toJSON(),
        theme: footer.querySelector('[role="combobox"]').getBoundingClientRect().toJSON(),
        credit: footer.querySelector("a").getBoundingClientRect().toJSON(),
        panels: [...synth.children].slice(0, 2).map((panel) => panel.getBoundingClientRect().width),
        rows: [...synth.querySelectorAll('[data-slot="module-row"]')].map((row) => ({
          ...row.getBoundingClientRect().toJSON(),
          gap: parseFloat(getComputedStyle(row).columnGap),
          isOutput: row.dataset.kind === "output",
          overflow: row.scrollWidth > row.clientWidth,
          cards: [...row.children].map((card) => {
            const { width, top, left, right } = card.getBoundingClientRect();
            return {
              width,
              top,
              left,
              right,
              title: card.querySelector('[data-slot="card-title"]').textContent,
              overflow: card.scrollWidth > card.clientWidth,
              rails: [...card.querySelectorAll('[data-slot="slider-track"]')].map((rail) => {
                const { left, right } = rail.getBoundingClientRect();
                return { left, right };
              }),
            };
          }),
        })),
      };
    });
    assert.equal(rack.documentWidth, width, `Document overflow at ${width}px`);
    assert.deepEqual(rack.panels, [rack.contentWidth, rack.contentWidth]);
    assert.deepEqual(
      rack.rows.map(({ cards }) => cards.map(({ title }) => title)),
      [
        ["Oscillator 1", "Oscillator 2", "Oscillator 3", "Oscillator 4"],
        ["Filter 1", "Filter 2", "Distortion", "Delay", "Reverb", "Random"],
        ["LFO 1", "LFO 2", "LFO 3", "Envelope", "Ring Mod"],
        ["Amp", "Speaker"],
      ],
    );
    const lineCounts = rack.rows.map((row) => {
      if (!row.isOutput) assert.equal(row.width, rack.contentWidth);
      assert(!row.overflow, `Rack row overflow at ${width}px`);
      const lines = new Map();
      for (const [index, card] of row.cards.entries()) {
        assert(!card.overflow, `${card.title} overflow at ${width}px`);
        assert(card.left >= row.left && card.right <= row.right + 0.02);
        assert(
          card.width <= rack.contentWidth / 2 + 0.01,
          `${card.title} wider than half at ${width}px`,
        );
        const line = lines.get(card.top) ?? [];
        line.push(card.title);
        lines.set(card.top, line);
        if (index === 0) continue;
        const previous = row.cards[index - 1];
        assert(
          card.top > previous.top || (card.top === previous.top && card.left > previous.right),
          `${card.title} overlaps or is out of order at ${width}px`,
        );
      }
      for (const line of lines.values()) {
        assert(line.length >= 2, `${line.join(", ")} sits alone at ${width}px`);
      }
      return [...lines.values()].map((line) => line.length);
    });
    assert.deepEqual(
      lineCounts,
      [
        width < 744 ? [2, 2] : [4],
        width < 544 ? [2, 2, 2] : width < 1096 ? [3, 3] : [6],
        width < 920 ? [3, 2] : [5],
        [2],
      ],
      `Unexpected rack packing at ${width}px`,
    );
    const [previous, output] = rack.rows.slice(-2);
    const [amp, speaker] = output.cards;
    const cardWidth = Math.min(280, (rack.contentWidth - output.gap) / 2);
    assert(amp.top >= previous.bottom && speaker.top === amp.top, `Output row at ${width}px`);
    assert(
      output.gap > 0 && Math.abs(speaker.left - amp.right - output.gap) < 0.02,
      `Missing gap between Amp and Speaker at ${width}px`,
    );
    assert.deepEqual([amp.rails.length, speaker.rails.length], [1, 2]);
    for (const card of [amp, speaker]) {
      assert(Math.abs(card.width - cardWidth) < 0.02, `${card.title} width at ${width}px`);
      for (const rail of card.rails) {
        assert(
          card.left < rail.left && rail.left < rail.right && rail.right < card.right,
          `${card.title} slider rail escapes card at ${width}px`,
        );
      }
    }
    assert(
      Math.abs(amp.left + speaker.right - (2 * rack.contentLeft + rack.contentWidth)) < 0.02,
      `Output pair not centered in main at ${width}px`,
    );
    const { footer, theme, credit } = rack;
    assert.equal(credit.top - theme.bottom, 8, `Footer order or gap at ${width}px`);
    for (const item of [theme, credit]) {
      assert(
        Math.abs(item.left + item.right - footer.left - footer.right) < 0.02,
        `Footer item not centered at ${width}px`,
      );
    }
  }
  console.log(
    `PASS ${engine}: centered Amp/Speaker row (280px cap), gap and contained rails, stacked footer, rack order, half-width cap, wraps and full-width panels at 320–1280px`,
  );

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const shape = page.getByRole("combobox", { name: "LFO 3 Shape" });
    await shape.scrollIntoViewIfNeeded();
    await shape.focus();
    await page.keyboard.press("ArrowDown");
    const focused = page.locator(":focus");
    await page.getByRole("option", { selected: true }).and(focused).waitFor();
    for (const [key, name] of [
      ["Home", "Sine"],
      ["ArrowDown", "Square"],
      ["ArrowDown", "Sawtooth"],
    ]) {
      await page.keyboard.press(key);
      await page.getByRole("option", { name, exact: true }).and(focused).waitFor();
    }
    await page.keyboard.press("Enter");
    // Radix restores focus asynchronously after the options close.
    await shape.filter({ hasText: "Sawtooth" }).and(focused).waitFor();
    assert.equal(await shape.innerText(), "Sawtooth");
    assert(
      await shape.evaluate((el) => {
        const text = document.createRange();
        const value = el.querySelector('[data-slot="select-value"]');
        text.selectNodeContents(value);
        return text.getBoundingClientRect().right <= value.getBoundingClientRect().right;
      }),
      `LFO Shape label clips at ${width}px`,
    );

    const gate = page.getByRole("button", { name: "Hold Gate" });
    const focusOrder = [
      gate,
      ...["Attack", "Decay", "Sustain", "Release"].map((name) => sliderNamed(`Envelope ${name}`)),
      sliderNamed("Ring Mod Frequency"),
      sliderNamed("Ring Mod Mix"),
      sliderNamed("Amp Output Gain"),
      speakerMute,
      sliderNamed("Audio Out Master Volume"),
      sliderNamed("Audio Out Pan"),
      page.locator("footer").getByRole("combobox"),
      page.getByRole("link", { name: "Created by Derek Luciani" }),
    ];
    for (const control of focusOrder) {
      // In WebKit, Option+Tab opts into the full tab sequence including buttons.
      await page.keyboard.press(engine === "webkit" ? "Alt+Tab" : "Tab");
      assert(
        await control.evaluate(
          (el) => el === document.activeElement && el.matches(":focus-visible"),
        ),
        `Keyboard skipped ${await control.getAttribute("aria-label")} at ${width}px`,
      );
      if (control === gate) {
        await page.keyboard.down("Space");
        assert.equal(await gate.getAttribute("data-held"), "true");
        await page.keyboard.up("Space");
        assert.equal(await gate.getAttribute("data-held"), "false");
      }
    }
  }
  console.log(`PASS ${engine}: LFO Shape, Hold Gate, and keyboard order through the footer`);

  const controls = [
    "LFO 3 Rate",
    "LFO 3 Amount",
    "Ring Mod Frequency",
    "Ring Mod Mix",
    "Delay Time",
    "Delay Feedback",
    "Reverb Decay",
    "Reverb Mix",
    "Reverb Pre-delay",
    "Reverb Tone",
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
      const slider = sliderNamed(name);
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
            return { x: rect.x - x, y: rect.y - y, width: rect.width, height: rect.height };
          });
        });

      const initialLayout = await layout();
      const bounds = await track.boundingBox();
      assert(bounds && bounds.width >= 44, `${name} track is too narrow at ${width}px`);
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
  console.log(`PASS ${engine}: tested slider drags leave their rows unchanged`);
} finally {
  await browser.close();
}
