// 沿用 Vite 已安装的 Rolldown，只在构建机使用。
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
const require = createRequire(
  realpathSync(new URL("../web/node_modules/vite/package.json", import.meta.url)),
);
const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")));
const build = await rolldown({
  input: fileURLToPath(new URL("flora.mjs", import.meta.url)),
  platform: "node",
  transform: { define: { "import.meta.main": "false" } },
});
await build.write({
  file: process.argv[2],
  format: "esm",
  codeSplitting: false,
  banner:
    'import { createRequire as hubRequire } from "node:module";const require=hubRequire(import.meta.url);',
});
await build.close();
