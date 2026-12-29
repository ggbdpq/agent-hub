import test from "node:test";
import assert from "node:assert/strict";
import { append, receipt, dispatches, readStream, canSend, intent, paySign } from "../state.ts";

const event = (seq, type, payload = {}, attempt = 1) => ({
  seq,
  type,
  payload,
  runId: "r",
  attempt,
  ts: "now",
});
test("只接收连续事件，接管不清空，终态吸收", () => {
  const log = [];
  const push = (e) => append(log, "r", e);
  assert.ok(push(event(1, "run.started")));
  assert.ok(!push(event(1, "run.started")));
  assert.throws(() => push(event(3, "run.completed")));
  assert.throws(() => push({ ...event(2, "run.started"), runId: "x" }));
  assert.ok(push(event(2, "run.resumed", {}, 2)));
  assert.ok(push(event(3, "run.partial", {}, 2)));
  assert.ok(!push(event(4, "run.started")));
  assert.equal(log.length, 3);
});
test("受理不等于批准，重放申请、迟到响应与只读回看不解锁", () => {
  const log = [event(1, "approval.required", { approvalId: "a", devices: ["d"] })];
  assert.equal(receipt(log, "a", 200, false), "accepted");
  assert.equal(receipt(log, "a", 204, false), "open");
  for (const status of [409, 404, 500]) assert.equal(receipt(log, "a", status, false), "unknown");
  assert.equal(receipt(log, "a", 204, true), "locked");
  log.push(event(2, "approval.resolved", { approvalId: "a", approved: false }), log[0]);
  assert.equal(receipt(log, "a", 204, false), "locked");
  assert.equal(receipt(log, "b", 200, false), "locked");
});
test("派工按同一审批、同一 attempt 的成功工具结果认定", () => {
  const call = event(1, "tool.called", {
    tool: "dispatch_drone",
    args: { device_id: "d", approval_id: "a" },
  });
  const ok = event(2, "tool.result", { tool: "dispatch_drone", ok: true });
  assert.deepEqual(dispatches([call, ok], "a"), ["d"]);
  assert.deepEqual(dispatches([call, ok], "b"), []);
  assert.deepEqual(dispatches([call, { ...ok, attempt: 2 }], "a"), []);
  assert.deepEqual(
    dispatches([call, event(2, "tool.result", { tool: "dispatch_drone", ok: false })], "a"),
    [],
  );
});
test("UTF-8 逐字节多行，巡检和花语分别白名单校验，拒绝断尾", async () => {
  const read = async (s, kind = "chat") => {
    const list = [];
    const body = new ReadableStream({
      start(c) {
        for (const byte of new TextEncoder().encode(s)) c.enqueue(Uint8Array.of(byte));
        c.close();
      },
    });
    await readStream(new Response(body), kind, (e) => list.push(e));
    return list;
  };
  const token = 'event: token\r\ndata: {"type":"token",\r\ndata: "text":"花"}\r\n\r\n';
  const done = 'event: done\ndata: {"type":"done","replyId":"x"}\n\n';
  assert.equal((await read(token + done))[0].text, "花");
  for (const bad of [
    token,
    done + done,
    token.replace("花", "x").replace("text", "bad") + done,
    done.replace("event: done", "event: error"),
  ])
    await assert.rejects(read(bad));
  await assert.rejects(read(done, "run"));
});
test("发送、幂等键和沙箱签名", async () => {
  assert.equal(canSend("  ", false, false), false);
  assert.equal(canSend("好", true, false), false);
  assert.equal(canSend("好", false, true), false);
  assert.ok(canSend("好", false, false));
  assert.ok(canSend("🌹".repeat(2000), false, false));
  assert.equal(canSend("🌹".repeat(2001), false, false), false);
  const a = intent(null, { message: "A" });
  assert.equal(intent(a, { message: "A" }).key, a.key);
  assert.notEqual(intent(null, { message: "A" }).key, a.key);
  assert.throws(() => intent(a, { message: "B" }));
  assert.equal((await paySign("123", "wechat")).length, 16);
});

test("按最高风险排序且不改报告，执行记录保留原始序号", async () => {
  const { byRisk, timeline } = await import("../state.ts");
  const source = ["normal", "critical", "warning"].map((level) => ({ level }));
  assert.deepEqual(
    byRisk(source).map((f) => f.level),
    ["critical", "warning", "normal"],
  );
  assert.equal(source[0].level, "normal");
  const log = [event(1, "run.started"), event(2, "tool.called"), event(3, "run.resumed", {}, 2)];
  assert.deepEqual(
    timeline(log, false).map((x) => x.seq),
    [1, 3],
  );
  assert.equal(timeline(log, true).length, 3);
});

test("现场等级按设备去重，不推测未完成的设备，报告优先", async () => {
  const { observations } = await import("../state.ts");
  const eventFor = (id, level) => ({
    ...event(1, "node.completed", { device_id: id, level }),
    node: "inspector",
  });
  const log = [
    eventFor("a", "warning"),
    eventFor("a", "critical"),
    eventFor("b", "???"),
    eventFor("x", "normal"),
  ];
  const rows = observations(["a", "b"], log, [], null);
  assert.deepEqual(
    rows.map((f) => [f.deviceId, f.level]),
    [["a", "critical"]],
  );
  assert.deepEqual(observations(["a", "b"], log, rows, { findings: [] }), []);
});

test("最近巡检按记录的 UTC 日期分日，跨年保留昨天，更早记录显示月日", async () => {
  const { recentStamp } = await import("../state.ts");
  const today = new Date("2027-01-01T00:05:00Z");
  assert.equal(recentStamp("2027-01-01T00:03:00Z", today), "00:03");
  assert.equal(recentStamp("2026-12-31T18:00:00Z", today), "昨天");
  assert.equal(recentStamp("2026-12-30T23:55:00Z", today), "12/30");
  assert.equal(recentStamp("invalid", today), "—");
});

test("规程保留缺失引用和原文，已有读数的遥测来源可单独核对", async () => {
  const { procedureRefs } = await import("../state.ts");
  const item = {
    evidenceChunkIds: ["遥测记录", "规程#1", "规程#2"],
    metrics: {
      telemetrySource: "遥测记录",
      points: [["2026-12-01T00:00:00Z", 1]],
      quotes: { "规程#1": "核对读数" },
    },
  };
  assert.deepEqual(procedureRefs(item), [
    { id: "规程#1", quote: "核对读数" },
    { id: "规程#2", quote: null },
  ]);
  item.metrics.points = [];
  assert.equal(procedureRefs(item)[0].id, "遥测记录");
  item.metrics.quotes["遥测记录"] = "采样原文";
  assert.equal(procedureRefs(item)[0].quote, "采样原文");
});

test("温度横轴按时间等分，不因采样密度变化挤到最后一小时", async () => {
  const { samples, timeTicks } = await import("../state.ts");
  const points = ["22:00", "22:10", "22:20", "22:30", "23:50"].map((t) => [
    "2026-12-01T" + t + ":00Z",
    50,
  ]);
  points.push(["2026-12-02T02:00:00Z", null], ["2026-12-02T04:00:00Z", 72]);
  const series = samples({ points }, 6);
  assert.deepEqual(timeTicks(series), ["22:00", "23:12", "00:24", "01:36", "02:48", "04:00"]);
  assert.deepEqual(timeTicks([]), []);
  assert.deepEqual(timeTicks(series.slice(-1)), ["04:00"]);
  assert.deepEqual(timeTicks([series[0], series[0]]), ["22:00"]);
  assert.equal(series.at(-2).value, null);
});

test("无采样不连线，窗口按时间截取，缺点和不可信读数不能被插值", async () => {
  const { samples } = await import("../state.ts");
  const values = [
    ["2026-12-01T00:00:00Z", 11],
    ["2026-12-01T04:00:00Z", 21],
    ["2026-12-01T05:00:00Z", null],
    ["2026-12-01T06:00:00Z", 22],
  ];
  assert.deepEqual(samples({}, 1), []);
  assert.deepEqual(
    samples({ points: values }, 1).map((p) => p.value),
    [null, 22],
  );
  assert.deepEqual(
    samples({ points: values }, 6).map((p) => p.value),
    [11, 21, null, 22],
  );
  assert.equal(samples({ points: values, intervalMs: 3600000 }, 6)[1].breakBefore, true);
  assert.equal(samples({ points: values, intervalMs: 3600000 }, 1)[0].breakBefore, false);
  assert.deepEqual(
    samples(
      {
        points: [
          ["bad", 1],
          [null, "22"],
        ],
      },
      24,
    ),
    [],
  );
});
test("只展示本次审批的决定和实际执行结果", async () => {
  const { decision } = await import("../state.ts");
  const log = [
    event(1, "approval.required", { approvalId: "new" }),
    event(2, "approval.resolved", { approvalId: "old", approved: true }),
  ];
  assert.equal(decision(log).approved, null);
  log.push(event(3, "approval.resolved", { approvalId: "new", approved: true }));
  assert.deepEqual(decision(log).executed, []);
  log.push(
    event(4, "tool.called", {
      tool: "dispatch_drone",
      args: { device_id: "x", approval_id: "new" },
    }),
    event(5, "tool.result", { tool: "dispatch_drone", ok: true }),
  );
  assert.deepEqual(decision(log).executed, ["x"]);
  log.push(
    event(6, "approval.required", { approvalId: "next" }),
    event(7, "approval.resolved", { approvalId: "next", approved: false }),
  );
  assert.deepEqual(decision(log).executed, []);
});
