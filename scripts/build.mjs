import { build } from "esbuild";
import { cp, mkdir, readFile } from "node:fs/promises";

await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await build({
  entryPoints: ["worker/index.js"],
  outfile: "dist/server/index.js",
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  loader: { ".html": "text", ".css": "text", ".pdf": "binary" },
  plugins: [{
    name: "browser-script",
    setup(build) {
      build.onLoad({ filter: /[/\\]ui[/\\]app\.js$/ }, async ({ path }) => ({ contents: await readFile(path, "utf8"), loader: "text" }));
    },
  }],
});
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
