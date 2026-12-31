import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";

// The mounted plugin test surface has no ui.focus implementation.
const bundle = await build({ entryPoints: [join(import.meta.dirname, "../plugin/hooks/form-focus.ts")], bundle: true, format: "esm", write: false,
  plugins: [{ name: "pane", setup(builder) {
    builder.onResolve({ filter: /^\.\/(activity|model)$/ }, ({ path }) => ({ path, namespace: "mock" }));
    builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents:
      'export const place = ($, focus) => $.ui.open({ focus }), PANE = "shipgang";' }));
  } }],
});
const { focusField } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));

for (const deny of [undefined, "composer"]) test("role input targets only the new seat, focus " + (deny ?? "granted"), async () => {
  const moves = [], notices = [];
  const ui = {
    open: async ({ focus }) => ({ isPlaced: focus }),
    focus: async target => { moves.push(target); return deny ? { deny } : {}; },
    toast: text => notices.push(text),
  };
  await focusField({ ui }, "role-brief:copy");
  assert.deepEqual(moves, [{ requestId: "shipgang", key: "role-brief:copy" }]);
  assert.deepEqual(notices, deny ? ["Click the task text to type"] : []);
});
