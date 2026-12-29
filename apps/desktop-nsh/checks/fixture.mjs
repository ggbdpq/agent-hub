// 仅供验收的回环服务。每次启动使用独立端口，真实界面仍经 HTTP 和 SSE 交互。
import { createServer } from "node:http";
import { once } from "node:events";
import {
  record,
  runId,
  approvalId,
  log,
  end,
  rows,
  workOrders,
  findings,
  evidence,
  preference,
  chat,
  ts,
} from "./scene.mjs";

export async function fixtures(profile) {
  let state;
  function reset() {
    state = {
      runs: new Map(),
      streams: new Set(),
      writes: 0,
      replays: 0,
      dispatches: 0,
      orders: [],
      calls: [],
      decided: false,
    };
  }
  reset();
  const servers = [];
  async function listen(kind) {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1"),
        p = url.pathname,
        post = req.method === "POST";
      const s = state;
      const name = kind === "api" ? profile + ".test" : kind + ".test";
      res.setHeader("X-Hub-Service", kind + "-scripted-v1");
      res.setHeader("X-Hub-Instance", name);
      const send = (v, code = 200) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(v));
      };
      const stream = () =>
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      if (kind !== "api") {
        if (p === "/healthz") return res.end("ok");
        if (p === "/api/agent/chat" && post) {
          s.calls.push(p);
          stream();
          return res.end(chat);
        }
        if (p === "/api/evidence/" + evidence.id) return send(evidence);
        if (p === "/api/evidence/" + preference.id) return send(preference);
        return send({}, 404);
      }
      if (p === "/_begin" && post) {
        reset();
        return send({});
      }
      if (p === "/_audit")
        return send({
          writes: s.writes,
          replays: s.replays,
          dispatches: s.dispatches,
          approved: s.approved,
          calls: s.calls,
        });
      if (p === "/_finish" && post) {
        if (s.decided || s.approved === undefined) return send({}, 409);
        s.decided = true;
        const suffix = s.approved
          ? end
          : end
              .trim()
              .split("\n\n")
              .filter((t) => !t.includes("dispatch_drone"))
              .map((t, i) => {
                const ev = JSON.parse(t.split("data: ")[1]);
                if (!i) ev.payload.approved = false;
                else ev.seq -= 2;
                return "event: " + ev.type + "\ndata: " + JSON.stringify(ev) + "\n\n";
              })
              .join("");
        // 统计实际发出的成对调用和成功结果。重放只读历史帧，不增加派工次数。
        const events = suffix
          .trim()
          .split("\n\n")
          .map((t) => JSON.parse(t.split("data: ")[1]));
        for (const [i, ev] of events.entries()) {
          if (ev.type !== "tool.called" || ev.payload.tool !== "dispatch_drone") continue;
          const result = events[i + 1];
          if (
            ev.payload.args.approval_id !== approvalId ||
            result?.type !== "tool.result" ||
            result.payload.tool !== ev.payload.tool ||
            !result.payload.ok
          )
            return send({}, 422);
          s.dispatches++;
        }
        s.suffix = suffix;
        for (const r of s.streams) r.end(suffix);
        return send({});
      }
      if (p === "/api/health") return send({ ok: true, service: "agent-hub-api" });
      if (post) s.calls.push(p);
      if (p === "/api/runs" && post) {
        const id = "RUN-" + (125 + s.runs.size);
        const stamps = ["昨天", "08:15", "11:20", "14:32"];
        const stamp = stamps[s.runs.size];
        const input = body;
        const r = {
          ...record,
          input,
          runId: id,
          createdAt:
            stamp === "昨天"
              ? new Date(Date.parse(ts.replace("14:32", "18:00")) - 86400000).toISOString()
              : ts.replace("14:32", stamp),
        };
        if (id !== runId) {
          r.status = "completed";
          r.result = { status: "completed", coverage: 1, workOrders: [], findings: [] };
        }
        s.runs.set(id, r);
        return send(r);
      }
      if (p.startsWith("/api/desktop/runs/") && p.endsWith("/observations"))
        return send(p.includes(runId) ? rows : []);
      const [, id, op] = p.match(/^\/api\/runs\/([^/]+)(.*)$/) ?? [];
      if (id && s.runs.has(id)) {
        if (!op)
          return send(
            id === runId && s.decided
              ? {
                  ...s.runs.get(id),
                  status: "completed",
                  result: { status: "completed", coverage: 1, workOrders, findings },
                }
              : s.runs.get(id),
          );
        if (op === "/events") {
          stream();
          if (id !== runId)
            return res.end(
              "event: run.completed\ndata: " +
                JSON.stringify({
                  runId: id,
                  type: "run.completed",
                  attempt: 1,
                  seq: 1,
                  ts,
                  payload: {},
                }) +
                "\n\n",
            );
          const text = log + (s.suffix ?? "");
          const cursor = Number(req.headers["last-event-id"] ?? 0);
          res.write(text.split("\n\n").slice(cursor).join("\n\n"));
          if (s.decided) {
            s.replays++;
            return res.end();
          }
          s.streams.add(res);
          res.on("close", () => s.streams.delete(res));
          return;
        }
        if (decodeURIComponent(op) === "/approvals/" + approvalId) {
          if (req.method === "HEAD") return send({}, s.writes ? 200 : 204);
          if (post && ++s.writes === 1) {
            s.approved = body.approved;
            return send({ ok: true, approval_id: approvalId, approved: s.approved });
          }
          return send({}, 409);
        }
      }
      if (p === "/api/orders" && !post) return send(s.orders);
      if (p === "/api/orders" && post) {
        const order = { ...body, orderId: "1", orderNo: "1001", status: "created" };
        s.orders = [order];
        return send(order);
      }
      if (post && p === "/api/orders/1/cashier") {
        s.orders[0].status = "paying";
        return send(s.orders[0]);
      }
      if (post && p === "/api/orders/1/notify") {
        const duplicate = s.orders[0].status === "paid";
        s.orders[0].status = "paid";
        return send({ ...s.orders[0], duplicate });
      }
      if (p === "/api/tasks" && post) {
        s.task = {
          taskNo: "YH1001",
          taskId: "care",
          kind: "care_plan",
          status: "completed",
          progress: 100,
          result: {
            title: "晨雾郁金香",
            sections: ["拆掉包装，修剪花茎", "清洗花瓶，加入清水", "放在通风阴凉处，定期换水"].map(
              (body, i) => ({ heading: ["第一步", "第二步", "第三步"][i], body }),
            ),
          },
        };
        return send(s.task);
      }
      if (p === "/api/tasks/care/confirm") {
        s.task.status = "archived";
        return send(s.task);
      }
      if (p === "/api/tasks/care") return send(s.task);
      return send({}, 404);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
    return server.address().port;
  }
  return {
    api: await listen("api"),
    ts: await listen("ts"),
    go: await listen("go"),
    close() {
      for (const s of servers) {
        s.close();
        s.closeAllConnections();
      }
    },
  };
}
