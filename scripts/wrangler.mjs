import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export function runWrangler(args) {
  const state = resolve(".wrangler");
  mkdirSync(state, { recursive: true });
  const child = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], {
    stdio: "inherit",
    env: {
      ...process.env,
      XDG_CONFIG_HOME: state,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_PATH: resolve(state, "wrangler.log"),
    },
  });
  const interrupt = () => child.kill("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      if (code === 0 || signal === "SIGTERM") resolve();
      else reject(new Error("Wrangler exited with code " + code));
    });
  });
}
