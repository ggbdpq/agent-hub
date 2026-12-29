// 只操作本脚本启动的独立实例。运行库核对仅在测试进程执行。
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import * as svc from "../service.ts";
import { append, paySign, pendingApproval, dispatches } from "../state.ts";
import { InspectionReport } from "../../../packages/shared/src/contracts.ts";

const root = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "..");
const data = mkdtempSync(join(tmpdir(), "agenthub-smoke-"));
const python =
  process.env.AH_PYTHON || resolve(import.meta.dirname, "../../api/.venv/Scripts/python.exe");
const env = {
  AH_TEST_DELAY: "1",
  SystemRoot: process.env.SystemRoot,
  PATH: process.env.PATH,
  TEMP: tmpdir(),
  TMP: tmpdir(),
  NO_PROXY: "127.0.0.1",
  PYTHONUTF8: "1",
};
async function free(requested = 0) {
  const socket = createServer().listen(requested, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
const ports = { api: await free(), ts: await free() };
const children = new Map();
async function launch(name) {
  const port = ports[name];
  const p =
    name === "api"
      ? spawn(python, ["-I", join(root, "api.py"), String(port), data], { env, windowsHide: true })
      : spawn(process.execPath, [join(root, "flora.mjs"), String(port)], {
          env,
          windowsHide: true,
        });
  children.set(name, p);
  p.stderr.on("data", (chunk) => process.stderr.write(chunk));
  for (let n = 0; n < 200; n++) {
    if (p.exitCode != null) throw Error(name + " exited " + p.exitCode);
    await wait(200);
    try {
      const endpoint = await svc.probe(name, port);
      console.log(name, "ready", port, "pid", p.pid);
      return endpoint;
    } catch {}
  }
  throw Error(name + " launch timed out");
}
async function kill(name) {
  const p = children.get(name);
  if (!p || p.exitCode != null) return;
  const gone = once(p, "exit");
  try {
    execFileSync("taskkill.exe", ["/PID", String(p.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "pipe",
    });
  } catch (error) {
    // 子进程结束时 venv 启动器可能先自行退出。只有确认退出且端口已释放才继续。
    if (!(await Promise.race([gone.then(() => true), wait(1000).then(() => false)]))) throw error;
    await free(ports[name]);
    console.log(name, "launcher exited during shutdown, port released", ports[name]);
  }
  await gone;
  children.delete(name);
}
const input = {
  site: "SITE-A",
  deviceIds: ["INV-001", "INV-005", "INV-002"],
  goal: "例行巡检：遥测比对与异常判读",
};
let api;
async function scenario(approved, restart) {
  const job = { key: crypto.randomUUID(), body: input };
  const recoveries = [];
  const { runId } = await svc.create(api, job);
  assert.equal((await svc.create(api, job)).runId, runId);
  const log = [];
  async function follow(until) {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 120000);
    let found = false;
    try {
      await svc.subscribe(api, runId, log.at(-1)?.seq ?? 0, abort.signal, (e) => {
        if (!found && append(log, runId, e) && e.type === until) {
          found = true;
          abort.abort();
        }
      });
    } catch (e) {
      if (!found) throw e;
    } finally {
      clearTimeout(timeout);
    }
    assert.ok(found, until);
  }
  async function reboot() {
    const started = performance.now();
    await kill("api");
    api = await launch("api");
    assert.equal((await svc.detail(api, runId)).runId, runId);
    recoveries.push(Math.round(performance.now() - started));
  }
  if (restart === "running") {
    await follow("run.started");
    await reboot();
  }
  await follow("approval.required");
  const { approvalId, devices } = pendingApproval(log);
  const observed = await svc.observations(api, runId);
  assert.equal(observed.length, input.deviceIds.length);
  const hot = observed.find((f) => f.deviceId === devices[0]);
  assert.equal(hot.level, "critical");
  assert.ok(hot.metrics.points.some(([, value]) => value > hot.metrics.threshold));
  assert.ok(
    hot.evidenceChunkIds.length && hot.evidenceChunkIds.every((id) => hot.metrics.quotes[id]),
  );
  console.log("pending evidence verified", hot.deviceId, hot.metrics.points.length, "samples");
  assert.equal(hot.metrics.intervalMs, 3600000);
  await assert.rejects(svc.exportReport(api, runId), /409/);
  const path = svc.approvalPath(runId, approvalId);
  const head = async () => (await svc.request(api, path, { method: "HEAD" })).status;
  if (restart === "approval") await reboot();
  assert.equal(await head(), 204);
  if (restart === "timeout") {
    await follow("approval.resolved");
    assert.match(log.at(-1).payload.note, /超时/);
  } else {
    const attempts = await Promise.allSettled([
      svc.json(api, path, { approved }),
      svc.json(api, path, { approved }),
    ]);
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    assert.match(String(attempts.find((a) => a.status === "rejected").reason), /409/);
  }
  if (restart === "approval") await reboot();
  assert.equal(await head(), 200);
  await assert.rejects(svc.json(api, path, { approved: !approved }), /409/);
  await follow("run.completed");
  const record = await svc.detail(api, runId);
  const report = InspectionReport.parse(record.result);
  const file = await svc.exportReport(api, runId);
  assert.equal(resolve(file, ".."), join(data, "reports"));
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.runId, runId);
  assert.deepEqual(saved.result, record.result);
  assert.equal(saved.events.find((e) => e.type === "approval.resolved").payload.approved, approved);
  console.log("export verified", saved.status);
  assert.ok(report.workOrders.length);
  assert.equal(report.findings.length, input.deviceIds.length);
  for (const finding of report.findings) assert.ok(finding.evidenceChunkIds.length);
  assert.ok(
    log.some(
      (e) =>
        e.type === "approval.resolved" &&
        e.payload.approvalId === approvalId &&
        e.payload.approved === approved,
    ),
  );
  const targets = approved ? devices : [];
  assert.deepEqual(dispatches(log, approvalId), targets);
  assert.deepEqual(
    log
      .filter((e) => e.type === "tool.called" && e.payload.tool === "dispatch_drone")
      .map((e) => e.payload.args.device_id),
    targets,
  );
  if (recoveries.length) assert.ok(record.attempt >= 2);
  const rows = JSON.parse(
    execFileSync(
      python,
      [
        "-I",
        "-c",
        "import sqlite3,json,sys; db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True); print(json.dumps(db.execute('select key,status from tool_ledger where key like ?', (sys.argv[2]+':reporter:%',)).fetchall()))",
        join(data, "runs.sqlite"),
        runId,
      ],
      { env, encoding: "utf8", windowsHide: true },
    ),
  );
  assert.deepEqual(
    rows.sort(),
    [
      ...targets.map((id) => [runId + ":reporter:drone:" + id, "completed"]),
      ...report.workOrders.map((o) => [runId + ":reporter:wo:" + o.deviceId, "completed"]),
    ].sort(),
  );
  console.log(
    JSON.stringify({
      restart,
      recoveryMs: recoveries,
      approved,
      attempt: record.attempt,
      events: log.length,
      orders: report.workOrders.length,
      dispatched: targets.length,
      ledger: rows.length,
    }),
  );
}
try {
  api = await launch("api");
  const ts = await launch("ts");
  const threadId = crypto.randomUUID();
  let item;
  for (const message of ["送妈妈生日礼物", "预算再少一点"]) {
    const events = [];
    await svc.chat(ts, { message, threadId }, AbortSignal.timeout(30000), (e) => events.push(e));
    const card = events.find((e) => e.type === "card").payload;
    item = card.items[0];
    assert.equal(events.at(-1).type, "done");
    const id = card.evidenceRefs[0].evidenceId;
    assert.deepEqual(
      await svc.evidence(ts, id),
      events.find((e) => e.evidence?.id === id).evidence,
    );
  }
  const key = crypto.randomUUID();
  const order = () =>
    svc.json(
      api,
      "/api/orders",
      { flowerName: item.name, amountFen: item.priceFen, channel: "wechat" },
      key,
    );
  const { orderId, channel } = await order();
  assert.equal((await order()).orderId, orderId);
  const path = "/api/orders/" + orderId;
  await svc.json(api, path + "/cashier", {});
  for (const duplicate of [false, true])
    assert.equal(
      (
        await svc.json(api, path + "/notify", {
          orderId,
          channel,
          sign: await paySign(orderId, channel),
        })
      ).duplicate,
      duplicate,
    );
  assert.equal((await svc.orders(api)).length, 1);
  console.log("chat x2, evidence, order retry, duplicate notification OK");
  const stopped = await svc.task(api);
  assert.equal((await svc.task(api, stopped.taskId, "cancel")).status, "cancelled");
  let task = await svc.task(api);
  await wait(900);
  await kill("api");
  api = await launch("api");
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 25 && ["queued", "running"].includes(task.status); j++) {
      await wait(350);
      task = await svc.task(api, task.taskId);
    }
    if (task.status !== "failed") break;
    assert.ok(task.failReason);
    task = await svc.task(api);
  }
  assert.equal(task.status, "completed");
  assert.equal((await svc.task(api, task.taskId, "confirm")).status, "archived");
  console.log("care cancellation, restart and archive OK");
  await scenario(true, "approval");
  await scenario(false, "running");
  await kill("api");
  env.AH_TEST_FAST_TIMEOUT = "1";
  api = await launch("api");
  await scenario(false, "timeout");
} finally {
  for (const name of children.keys()) await kill(name);
}
