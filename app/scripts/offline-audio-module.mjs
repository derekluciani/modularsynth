import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { rolldown } from "vite/rolldown";

// Serve the real OfflineAudioContext test code to this test page, without serving
// TypeScript from production or shipping the regressions in the app bundle.
export async function serveOfflineAudioModule(page, entry) {
  const path = `/__audio-regression/${entry}.js`;
  const bundle = await rolldown({
    input: fileURLToPath(new URL(`../src/audio/${entry}.ts`, import.meta.url)),
  });
  try {
    const { output } = await bundle.generate({ format: "esm", codeSplitting: false });
    assert.equal(output.length, 1, `Expected one browser module for ${entry}`);
    const [module] = output;
    assert.equal(module.type, "chunk");
    await page.route(`**${path}`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: module.code }),
    );
    return path;
  } finally {
    await bundle.close();
  }
}
