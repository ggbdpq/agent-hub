// Windows 复验入口。保留原 spec 及断言，隔离端口、缓存与 Python 环境。
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { probe } from "../service.ts";
import { createServer as vite } from "../../web/node_modules/vite/dist/node/index.js";

const root = resolve(import.meta.dirname, "../../..");
mkdirSync(resolve(import.meta.dirname, "../.nsh"), { recursive: true });
const dest = mkdtempSync(resolve(import.meta.dirname, "../.nsh/web-"));
const python = process.env.AH_PYTHON;
if (!python) throw Error("请在 PowerShell 指定 AH_PYTHON");
const [base, packages] = JSON.parse(
  execFileSync(
    python,
    [
      "-c",
      "import json,sys,sysconfig; print(json.dumps([sys._base_executable,sysconfig.get_path('purelib')]))",
    ],
    { encoding: "utf8" },
  ),
);

async function port() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const p = socket.address().port;
  await new Promise((f) => socket.close(f));
  return p;
}
const [apiPort, tsPort, webPort, restartPort, restartWeb] = await Promise.all(
  Array.from({ length: 5 }, port),
);
const url = (p) => "http://127.0.0.1:" + p;
const proxy = (p) => ({ target: url(p), changeOrigin: true });
const env = {
  ...process.env,
  PYTHONPATH: packages + ";" + resolve(root, "apps/api"),
  PYTHONUTF8: "1",
  AGENT_HUB_LLM: "scripted",
  AGENT_HUB_SNAPSHOT_DIR: join(dest, "tasks"),
  OPENAI_API_KEY: "",
  NO_PROXY: "localhost,127.0.0.1",
  no_proxy: "localhost,127.0.0.1",
};
const e2e = join(dest, "e2e"),
  scripts = join(dest, "scripts/e2e-restart");
mkdirSync(scripts, { recursive: true });
mkdirSync(e2e);
for (const file of ["agent-hub.spec.ts", "inspection-restart.spec.ts"])
  copyFileSync(join(root, "e2e", file), join(e2e, file));
// Windows venv 的 python.exe 是转发进程。重启用实际解释器，确保 SIGKILL 命中服务本身。
const stack = readFileSync(join(root, "scripts/e2e-restart/stack.mjs"), "utf8")
  .replace(/export const ROOT = .*?;/, "export const ROOT = " + JSON.stringify(root) + ";")
  .replace(
    /const venvPython = resolve\([\s\S]*?\);/,
    "const venvPython = " + JSON.stringify(base) + ";",
  )
  .replace("API_PORT = 8818", "API_PORT = " + restartPort)
  .replace("WEB_PORT = 8890", "WEB_PORT = " + restartWeb)
  .replace(
    'resolve(ROOT, "apps/web/node_modules/.vite-e2e-restart")',
    JSON.stringify(join(dest, "restart-cache")),
  );
writeFileSync(join(scripts, "stack.mjs"), stack);
const config = join(dest, "playwright.config.mjs");
writeFileSync(
  config,
  "export default " +
    JSON.stringify({
      testDir: "./e2e",
      outputDir: join(dest, "results"),
      testMatch: process.argv.includes("--restart")
        ? "**/inspection-restart.spec.ts"
        : "**/agent-hub.spec.ts",
      timeout: 45000,
      use: { baseURL: url(webPort) },
      workers: 1,
    }),
);
const children = [];
let server;
try {
  if (!process.argv.includes("--restart")) {
    for (const [service, program, args, p] of [
      ["api", base, [resolve(import.meta.dirname, "../api.py"), String(apiPort), dest], apiPort],
      [
        "ts",
        process.execPath,
        [resolve(import.meta.dirname, "../flora.mjs"), String(tsPort)],
        tsPort,
      ],
    ]) {
      const child = spawn(program, args, { env, windowsHide: true, stdio: "inherit" });
      children.push(child);
      let ok = false;
      for (let i = 0; i < 150 && child.exitCode === null; i++) {
        await sleep(200);
        try {
          await probe(service, p);
          ok = true;
          break;
        } catch {}
      }
      if (!ok) throw Error(service + " 未就绪");
    }
    server = await vite({
      root: resolve(root, "apps/web"),
      configFile: resolve(root, "apps/web/vite.config.ts"),
      cacheDir: join(dest, "web-cache"),
      server: {
        host: "127.0.0.1",
        port: webPort,
        strictPort: true,
        proxy: {
          "/api/agent": proxy(tsPort),
          "/api/evidence": proxy(tsPort),
          "/api": proxy(apiPort),
        },
      },
    });
    await server.listen();
  }
  const script = process.argv.includes("--restart")
    ? ["scripts/e2e-restart/run.mjs"]
    : ["node_modules/@playwright/test/cli.js", "test"];
  const cmd = spawn(process.execPath, [...script, "--config", config], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: "inherit",
  });
  const [code] = await once(cmd, "exit");
  process.exitCode = code ?? 1;
} finally {
  await server?.close();
  for (const child of children) if (child.exitCode === null) child.kill();
}
