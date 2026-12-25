// React for tests, from npm on first use, into .test/react: the project itself
// does not depend on it.

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../kit.mjs";

/** esbuild options with which `import "react"` means this version. */
export function inReact(version) {
  const dir = path.join(ROOT, ".test", "react", version);
  const packages = path.join(dir, "node_modules");
  if (!fs.existsSync(path.join(packages, "react-dom"))) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), '{ "private": true }');
    execSync(`npm install --ignore-scripts --no-audit --no-fund react@${version} react-dom@${version}`, { cwd: dir, stdio: "inherit" });
  }
  return { alias: { react: path.join(packages, "react"), "react-dom": path.join(packages, "react-dom") }, define: { "process.env.NODE_ENV": '"production"' } };
}
