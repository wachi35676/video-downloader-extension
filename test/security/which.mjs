// Which copy is tested: this one, or the folder named in VDL_ROOT. So the same
// tests run against another branch before it is merged:
//
//   VDL_ROOT=../engine node --test test/security/engine.test.mjs

import path from "node:path";
import { pathToFileURL } from "node:url";

export const root = path.resolve(process.env.VDL_ROOT ?? path.join(import.meta.dirname, "../.."));
export const load = (file) => import(pathToFileURL(path.join(root, file)).href);

let ending;
/** Ends a test in Edge that hangs with the browser open. (Waiting for a free one does not count: call this after start().) */
export function endAfter(minutes) {
  clearTimeout(ending);
  ending = setTimeout(() => {
    console.log(`(stopped after ${minutes} minutes)`);
    process.exit(1);
  }, minutes * 60_000).unref();
}
