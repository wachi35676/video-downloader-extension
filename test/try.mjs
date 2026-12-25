// node test/try.mjs <address…>   opens each page, saves its biggest video, prints what came out.
import { start } from "./kit.mjs";
const t = await start(process.env.VDL_PROFILE ?? "try");
try {
  for (const url of process.argv.slice(2)) {
    await t.open(url, 7000);
    console.log(url, "\n ", JSON.stringify(await t.save().catch((e) => ({ error: e.message }))));
  }
  if (t.logs.length) console.log(t.logs.join("\n"));
} finally {
  await t.close();
}
