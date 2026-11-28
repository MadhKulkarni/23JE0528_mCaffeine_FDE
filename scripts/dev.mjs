import "./build.mjs";
import { runWrangler } from "./wrangler.mjs";

const args = process.argv.slice(2).filter(arg => arg !== "--strictPort").map(arg => arg === "--host" ? "--ip" : arg);
await runWrangler(["dev", ...args]);
