import { expect, open, test } from "nsh/test";
import { Storage } from "nsh";
import { paySign } from "./state.ts";

test("离线窗口可切页，输入法选词不会自动发送", async () => {
  const app = await open("./App.tsx", { width: 1160, height: 740 });
  expect(app.texts()).toContain("设备巡检");
  await app.press("花语");
  await app.press("日常自用");
  await app.compose("draft", "拼音");
  await app.keyboard.press("Enter");
  expect(app.shows("发送")).toBe(true);
  expect(app.value("draft")?.includes("日常自用")).toBe(true);
  await app.press("订单");
  expect(app.texts()).toContain("生成养护方案");
  expect(app.texts()).toContain("沙箱订单");
});
test("本地存储与沙箱签名", async () => {
  await Storage.setItem("test-only", "ok");
  expect(await Storage.getItem("test-only")).toBe("ok");
  await Storage.removeItem("test-only");
  expect((await paySign("123", "wechat")).length).toBe(16);
});

const response = (engine: string, body: unknown, instance = engine) => ({
  headers: {
    "x-hub-service": engine + "-scripted-v1",
    "x-hub-instance": instance,
    "content-type": "application/json",
  },
  body,
});
const ev = {
  id: "ev-purchase-01",
  source: "演示",
  sourceKind: "purchase_history",
  credibility: 90,
  quote: "演示",
  analyzedAt: "today",
};
const network = {
  "http://127.0.0.1:8809/healthz": response("ts", "ok"),
  "http://127.0.0.1:8809/api/evidence/*": response("ts", ev),
  "http://127.0.0.1:8810/healthz": response("go", "ok"),
  "http://127.0.0.1:8810/api/evidence/*": response("go", ev),
};
test("三次往返，草稿分引擎，确认后再切换", async () => {
  const app = await open("./App.tsx", { width: 1160, network });
  await app.press("花语");
  await app.waitUntil(() => app.enabled("engine") && app.shows("TypeScript"));
  await app.type("draft", "礼物");
  for (let n = 0; n < 3; n++) {
    await app.press("engine");
    await app.press("切换到 Go");
    await app.press("确认");
    await app.waitUntil(() => app.enabled("engine") && app.shows("Go"));
    if (!n) await app.type("draft", "自用");
    expect(app.value("draft")).toBe("自用");
    await app.press("engine");
    await app.press("切换到 TypeScript");
    await app.press("确认");
    await app.waitUntil(() => app.enabled("engine") && app.shows("TypeScript"));
    expect(app.value("draft")).toBe("礼物");
  }
});
test("错误版本保留原服务和草稿，升级保留原偏好", async () => {
  const app = await open("./App.tsx", {
    width: 1160,
    storage: { "demo:engine": "go" },
    network: {
      ...network,
      "http://127.0.0.1:8809/healthz": response("bad", "ok"),
    },
  });
  await app.press("花语");
  await app.waitUntil(() => app.enabled("engine") && app.shows("Go"));
  await app.type("draft", "再便宜些");
  await app.press("engine");
  await app.press("切换到 TypeScript");
  await app.press("确认");
  await app.waitUntil(() => app.enabled("engine") && app.shows("Go"));
  expect(app.texts()).toContain("Go");
  expect(app.value("draft")).toBe("再便宜些");
});
const current = {
  runId: "same",
  kind: "inspection",
  status: "running",
  input: { site: "SITE-A", deviceIds: ["INV-005"] },
  attempt: 1,
  fencingToken: 1,
  cancelRequested: false,
  createdAt: "now",
  updatedAt: "now",
};
const api = (body: unknown, status = 200) => ({ ...response("api", body, "demo.1"), status });
test("沙箱支付后重放不重复入账，查看计划后只归档一次", async () => {
  let notices = 0,
    archives = 0;
  const task = {
    taskId: "care",
    taskNo: "YH1001",
    kind: "care_plan",
    progress: 100,
    result: { title: "郁金香", sections: [{ heading: "换水", body: "清洗花瓶" }] },
  };
  const order = {
    orderId: "order",
    orderNo: "DD1001",
    channel: "wechat",
    flowerName: "郁金香",
    amountFen: 19800,
  };
  const app = await open("./App.tsx", {
    width: 1102,
    height: 812,
    network: {
      ...network,
      "http://127.0.0.1:8808/api/health": api({ ok: true, service: "agent-hub-api" }),
      "http://127.0.0.1:8808/api/orders": () =>
        api([{ ...order, status: notices ? "paid" : "paying" }]),
      "POST http://127.0.0.1:8808/api/orders/order/notify": () =>
        api({ ...order, status: "paid", duplicate: ++notices > 1 }),
      "POST http://127.0.0.1:8808/api/tasks": api({ ...task, status: "completed" }),
      "POST http://127.0.0.1:8808/api/tasks/care/confirm": () => {
        archives++;
        return api({ ...task, status: "archived" });
      },
    },
  });
  await app.press("订单");
  await app.waitFor("模拟支付");
  await app.press("模拟支付");
  await app.waitFor("模拟已支付");
  await app.press("重放沙箱回调");
  await app.waitFor("重复回调，未重复入账");
  expect(notices).toBe(2);
  expect(app.count("模拟已支付")).toBe(1);
  await app.press("生成养护方案");
  await app.waitFor("查看计划");
  await app.press("查看计划");
  expect(app.shows("清洗花瓶")).toBe(true);
  await app.press("确认归档");
  await app.waitFor("已保存 · 查看");
  await app.press("已保存 · 查看");
  expect(app.shows("清洗花瓶")).toBe(true);
  expect(app.shows("确认归档")).toBe(false);
  expect(archives).toBe(1);
});
const approval = {
  runId: "same",
  type: "approval.required",
  payload: { approvalId: "server-ticket", devices: ["INV-005"] },
  seq: 1,
  attempt: 1,
  ts: "now",
};
const frame = (e: typeof approval) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n";
test("缺帧后从连续序号恢复，保留巡检草稿，文字不会派工，拒绝须二次确认", async () => {
  const cursors: string[] = [],
    writes: boolean[] = [];
  const first = frame({ ...approval, type: "run.started" });
  const last = frame({ ...approval, seq: 3 });
  const app = await open("./App.tsx", {
    width: 1102,
    height: 812,
    storage: { "demo:inspection": JSON.stringify({ id: "same" }) },
    network: {
      ...network,
      "http://127.0.0.1:8808/api/health": api({ ok: true, service: "agent-hub-api" }),
      "http://127.0.0.1:8808/api/runs/same": api(current),
      "http://127.0.0.1:8808/api/runs/same/events": (req) => {
        cursors.push(
          Object.entries(req.headers).find(([k]) => k.toLowerCase() === "last-event-id")?.[1] ?? "",
        );
        return cursors.length === 1
          ? api(first + last)
          : {
              ...api(first + frame({ ...approval, type: "node.started", seq: 2 }) + last),
              open: true,
            };
      },
      "HEAD http://127.0.0.1:8808/api/runs/same/approvals/server-ticket": api("", 204),
      "POST *": (req) => {
        writes.push(JSON.parse(req.body || "{}").approved);
        return api({ ok: true, approval_id: "server-ticket", approved: false });
      },
    },
  });
  await app.waitFor("批准", { timeout: 8000 });
  expect(cursors.join(",")).toBe("0,1");
  await app.type("draft", "批准派工");
  await app.keyboard.press("Shift+Enter");
  expect(app.value("draft")?.includes("\n")).toBe(true);
  await app.press("轨迹");
  expect(app.shows("已获取 1 台设备清单")).toBe(true);
  expect(app.texts().some((t) => t.includes("node.started"))).toBe(false);
  await app.press("展开工具");
  expect(app.texts().some((t) => t.includes("node.started"))).toBe(true);
  await app.press("对话");
  expect(app.value("draft")?.trim()).toBe("批准派工");
  await app.press("发送");
  expect(app.texts().some((t) => t.includes("聊天不会直接派工"))).toBe(true);
  await app.press("拒绝");
  expect(app.shows("拒绝本次复检？")).toBe(true);
  expect(writes.length).toBe(0);
  await app.press("确认");
  await app.waitFor("审批已受理");
  expect(JSON.stringify(writes)).toBe("[false]");
  expect(app.shows("批准")).toBe(false);
  expect(app.shows("核对回执")).toBe(true);
  await app.press("核对回执");
  await app.waitUntil(() => app.enabled("核对回执"));
  expect(app.shows("审批已受理")).toBe(true);
  expect(app.shows("批准")).toBe(false);
  expect(app.shows("已派工")).toBe(false);
}, 15000);

test("恢复只读，已受理不能重发，回看无写入", async () => {
  let writes = 0;
  const app = await open("./App.tsx", {
    width: 1160,
    storage: { "demo:inspection": JSON.stringify({ id: "same" }) },
    network: {
      ...network,
      "http://127.0.0.1:8808/api/health": api({ ok: true, service: "agent-hub-api" }),
      "http://127.0.0.1:8808/api/runs/same": api({ ...current, status: "partial" }),
      "http://127.0.0.1:8808/api/runs/same/events": api(
        frame(approval) + frame({ ...approval, seq: 2, type: "run.partial" }),
      ),
      "POST *": () => {
        writes++;
        return api({}, 409);
      },
    },
  });
  await app.waitFor("部分完成");
  await app.press("最近完成");
  await app.waitFor("设备巡检 · 只读");
  expect(app.shows("巡检详情")).toBe(true);
  expect(app.shows("批准")).toBe(false);
  expect(app.shows("取消巡检")).toBe(false);
  expect(writes).toBe(0);
});

for (const conflict of [false, true])
  test("审批 " + (conflict ? "409" : "丢回包") + " 后只查原单 HEAD", async () => {
    let submitted = 0,
      checks = 0;
    const app = await open("./App.tsx", {
      width: 1160,
      storage: { "demo:inspection": JSON.stringify({ id: "same" }) },
      network: {
        ...network,
        "http://127.0.0.1:8808/api/health": api({ ok: true, service: "agent-hub-api" }),
        "http://127.0.0.1:8808/api/runs/same": api(current),
        "http://127.0.0.1:8808/api/runs/same/events": { ...api(frame(approval)), open: true },
        "HEAD http://127.0.0.1:8808/api/runs/same/approvals/server-ticket": () => {
          checks++;
          return api("", submitted ? 200 : 204);
        },
        "POST http://127.0.0.1:8808/api/runs/same/approvals/server-ticket": () => {
          submitted++;
          return conflict ? api({}, 409) : { error: "lost" };
        },
      },
    });
    await app.waitFor("INV-005 · 仅本次模拟任务");
    await app.waitFor("批准");
    await app.press("批准");
    expect(app.shows("确认派出无人机？")).toBe(true);
    expect(app.shows("复检目标")).toBe(true);
    await app.press("确认");
    await app.waitFor("审批已受理");
    expect(app.shows("批准")).toBe(false);
    expect(submitted).toBe(1);
    expect(checks).toBe(2);
  });

test("停止后丢弃迟到 SSE，清空后换线程，不重发", async () => {
  const threadIds: string[] = [];
  const app = await open("./App.tsx", {
    width: 1160,
    network: {
      ...network,
      "POST http://127.0.0.1:8809/api/agent/chat": (r) => {
        const body = JSON.parse(r.body || "{}");
        threadIds.push(body.threadId);
        const first = threadIds.length === 1;
        return {
          ...response("ts", ""),
          parts: [
            {
              delay: first ? 500 : 10,
              body:
                'event: token\ndata: {"type":"token","text":"' +
                (first ? "旧回答" : "新回答") +
                '"}\n\nevent: done\ndata: {"type":"done","replyId":"a"}\n\n',
            },
          ],
        };
      },
    },
  });
  await app.press("花语");
  await app.waitUntil(() => app.enabled("engine") && app.shows("TypeScript"));
  await app.type("draft", "生日");
  await app.press("发送");
  await app.waitUntil(() => threadIds.length === 1);
  await app.press("停止生成");
  await app.waitFor("发送");
  await app.press("更多操作");
  await app.press("清空对话");
  await app.type("draft", "慰问");
  await app.press("发送");
  await app.waitFor("新回答");
  await app.wait(550);
  expect(app.shows("旧回答")).toBe(false);
  expect(threadIds.length).toBe(2);
  expect(threadIds[0] === threadIds[1]).toBe(false);
});

test("创建丢回包后重开，表单只显示原意图并复用原键", async () => {
  let requests = 0;
  const body = { site: "SITE-X", deviceIds: ["INV-007"], goal: "重试前核实" };
  const job = { key: "same-job", body };
  const app = await open("./App.tsx", {
    width: 1160,
    storage: { "demo:inspection": JSON.stringify(job) },
    network: {
      ...network,
      "http://127.0.0.1:8808/api/health": api({ ok: true, service: "agent-hub-api" }),
      "POST http://127.0.0.1:8808/api/runs": (r) => {
        requests++;
        expect(JSON.parse(r.body || "{}").site).toBe(body.site);
        expect(
          Object.entries(r.headers).some(
            ([k, v]) => k.toLowerCase() === "idempotency-key" && v === job.key,
          ),
        ).toBe(true);
        return { error: "lost" };
      },
    },
  });
  await app.waitFor("按原请求核实");
  expect(app.value("site")).toBe("SITE-X");
  expect(app.value("devices")).toBe("INV-007");
  expect(app.value("goal")).toBe("重试前核实");
  expect(requests).toBe(0);
  await app.press("按原请求核实");
  await app.waitUntil(() => requests === 1);
  await app.waitUntil(() => app.enabled("按原请求核实"));
  await app.press("按原请求核实");
  await app.waitUntil(() => requests === 2);
  expect(JSON.parse(app.storage()["demo:inspection"]).key).toBe(job.key);
});

test("同端口重启后先提示新对话，保留草稿且不发出请求", async () => {
  let instance = "ts",
    count = 0;
  const app = await open("./App.tsx", {
    width: 1160,
    network: {
      ...network,
      "http://127.0.0.1:8809/healthz": () => response("ts", "ok", instance),
      "http://127.0.0.1:8809/api/evidence/*": () => response("ts", ev, instance),
      "POST http://127.0.0.1:8809/api/agent/chat": () => {
        count++;
        return { error: "unexpected" };
      },
    },
  });
  await app.press("花语");
  await app.waitUntil(() => app.enabled("engine") && app.shows("TypeScript"));
  await app.type("draft", "换一束");
  instance = "new-ts";
  await app.press("发送");
  await app.waitFor("服务已重启，已开始新对话。请确认草稿后再发送。");
  expect(count).toBe(0);
  expect(app.value("draft")).toBe("换一束");
});
