// kuromoji の辞書（gzip）を、サイトで配信できる base64 テキストにして public/dict に置く
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "fs";
const src = "node_modules/kuromoji/dict";
mkdirSync("public/dict", { recursive: true });
for (const f of readdirSync(src).filter((f) => f.endsWith(".gz")))
  writeFileSync(`public/dict/${f.replace(/\.gz$/, ".b64.txt")}`, readFileSync(`${src}/${f}`).toString("base64"));
