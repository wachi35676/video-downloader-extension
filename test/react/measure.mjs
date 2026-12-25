// Does src/page/react.js read what is on the page? Measured in the test
// browser with real React 17, 18 and 19 (test/react/page.js says how):
//
//   node test/react/measure.mjs [another react.js]

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { ROOT, start } from "../kit.mjs";
import { inReact } from "./versions.mjs";

const reader = path.resolve(process.argv[2] ?? path.join(ROOT, "src/page/react.js"));

// Some builds of React keep their keys in a map instead of on the elements
// (enableInternalInstanceMap). An accessor that catches the keys does the same
// to any build, and React goes on working with them.
const NO_KEYS = `
  const random = Math.random;
  Math.random = () => 0.123456789;
  for (const prefix of ["__reactFiber$", "__reactProps$"]) {
    const map = new WeakMap();
    Object.defineProperty(Node.prototype, prefix + Math.random().toString(36).slice(2), { get() { return map.get(this); }, set(value) { map.set(this, value); } });
  }
  addEventListener("DOMContentLoaded", () => (Math.random = random));`;

async function makePage(version) {
  const dir = path.join(ROOT, ".test", "react", version);
  const old = version.startsWith("17");
  await build({
    ...inReact(version),
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
        import { createElement } from "react";
        import * as DOM from "${old ? "react-dom" : "react-dom/client"}";
        import { renderToString } from "react-dom/server.browser";
        import { App, measure } from "./page.js";
        const root = document.querySelector("#root");
        const app = createElement(App);
        if (location.search.includes("server")) {
          root.innerHTML = renderToString(app);
          ${old ? "DOM.hydrate(app, root)" : "DOM.hydrateRoot(root, app)"};
        } else ${old ? "DOM.render(app, root)" : "DOM.createRoot(root).render(app)"};
        window.measure = measure;`,
    },
    bundle: true,
    outfile: path.join(dir, "page.js"),
    plugins: [{ name: "reader", setup: (b) => b.onResolve({ filter: /\/page\/react\.js$/ }, () => ({ path: reader })) }],
    logLevel: "error",
  });
  const file = path.join(dir, "page.html");
  fs.writeFileSync(file, `<!doctype html><div id="root"></div><aside></aside><script>if (location.search.includes("nokeys")) {${NO_KEYS}}</script><script src="page.js"></script>`);
  return pathToFileURL(file).href;
}

const pages = [];
for (const version of ["17.0.2", "18.3.1", "19.3.1"]) pages.push(await makePage(version));

const t = await start("react", { extension: null });
let failed = 0;
try {
  for (const page of pages) {
    for (const mode of ["", "?nokeys", "?server", "?server&nokeys"]) {
      await t.page.goto(page + mode);
      await t.wait(200);
      const { version, keys, cases, wrong } = await t.page.evaluate(() => window.measure());
      if (mode.includes("nokeys") !== (keys === 0)) throw new Error(`${keys} keys on the elements with ${mode}`);
      const count = Object.values(cases).reduce((a, b) => a + b);
      console.log(`React ${version}${mode.includes("server") ? ", drawn by a server" : ""}${keys ? "" : ", no keys on elements"}: ${wrong.length} wrong of ${count}`);
      for (const line of wrong.slice(0, 5)) console.log(`   ${line}`);
      if (page === pages.at(-1) && !mode) console.log(`   ${Object.entries(cases).map(([name, n]) => `${name} ${n}`).join(", ")}`);
      failed += wrong.length;
    }
  }
} finally {
  await t.close();
}
process.exitCode = failed ? 1 : 0;
