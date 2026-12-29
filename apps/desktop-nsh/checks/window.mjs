import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fixtures } from "./fixture.mjs";
import { plan, sizes } from "./cases.mjs";
const [program, output, only, branch] = process.argv.slice(2);
const dir = resolve(output);
mkdirSync(dir, { recursive: true });
const groups = sizes
  .filter(([w]) => !only || w === +only)
  .flatMap(([w, h]) => [plan(w, h, true), plan(w, h, false)])
  .filter((g) => !branch || g.id === branch);
if (!groups.length) throw Error("场景为空");
writeFileSync(dir + "/plan.json", JSON.stringify(groups, null, 2));
const profile = "test" + randomUUID().replaceAll("-", "");
const services = await fixtures(profile);
try {
  const child = spawn(
    "pwsh",
    [
      "-NoProfile",
      "-File",
      resolve(import.meta.dirname, "window.ps1"),
      resolve(program),
      dir,
      profile,
      String(services.api),
      String(services.ts),
      String(services.go),
    ],
    { stdio: "inherit", windowsHide: true },
  );
  process.exitCode = await new Promise((r) => child.on("exit", (v) => r(v ?? 1)));
} finally {
  services.close();
}
