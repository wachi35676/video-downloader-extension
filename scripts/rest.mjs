// The button's script in one file, but in two parts: src/button/door.js runs in
// every frame of every page. main.js, with all it needs, is one function in
// there. The browser steps over it until somebody calls it, and in most frames
// nobody ever does, because there is no video in them.
//
// (As a file of its own the service worker would have to bring it. That takes a
// while, can go wrong, and comes too late for what happens at the very start.)

import path from "node:path";
import * as esbuild from "esbuild";

/**
 * For `import { rest } from "button:rest"`: rest() runs main.js and returns what it exports.
 * @param options how to build it: `absWorkingDir`, `target`, `minify`, `plugins` …
 */
export const restPlugin = (options) => ({
  name: "rest",
  setup(build) {
    build.onResolve({ filter: /^button:rest$/ }, () => ({ path: "main.js", namespace: "button" }));
    build.onLoad({ filter: /.*/, namespace: "button" }, async () => {
      try {
        const { outputFiles, metafile } = await esbuild.build({ ...options, entryPoints: ["src/button/main.js"], bundle: true, format: "iife", globalName: "button", metafile: true, write: false, logLevel: "silent" });
        const watchFiles = Object.keys(metafile.inputs).map((file) => path.resolve(options.absWorkingDir, file));
        return { contents: `export const rest = () => { ${outputFiles[0].text} return button; };`, watchFiles };
      } catch (e) {
        return { errors: e.errors ?? [{ text: String(e) }] };
      }
    });
  },
});
