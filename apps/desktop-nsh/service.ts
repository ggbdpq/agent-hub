import { readStream } from "./state.ts";
import {
  ChatRequest,
  Evidence,
  Finding,
  RunRecord,
  InspectionRequest,
  TaskSnapshot,
  Order,
  type RunEvent,
  type AgentStreamEvent,
} from "../../packages/shared/src/contracts.ts";

export type Engine = "ts" | "go";
export type Service = Engine | "api";
export type Endpoint = { name: Service; port: number; instance: string };
const runSchema = RunRecord.extend({ input: InspectionRequest });
const esc = encodeURIComponent;
export const runPath = (id: string) => "/api/runs/" + esc(id);
export const observations = async (to: Endpoint, id: string) =>
  Finding.array().parse(await json(to, "/api/desktop/runs/" + esc(id) + "/observations"));
export async function exportReport(to: Endpoint, id: string): Promise<string> {
  const result = await json(to, "/api/desktop/runs/" + esc(id) + "/export", {
    instance: to.instance,
  });
  if (result?.runId !== id || typeof result.path !== "string" || !result.path)
    throw Error("导出回执不匹配");
  return result.path;
}
export const approvalPath = (id: string, ticket: string) =>
  runPath(id) + "/approvals/" + esc(ticket);

export async function request(to: Endpoint, path: string, options: RequestInit = {}) {
  const { port, name, instance } = to;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("端口无效");
  const timer = new AbortController();
  const timeout = options.signal ? null : setTimeout(() => timer.abort(), 8000);
  try {
    const response = await fetch("http://127.0.0.1:" + port + path, {
      signal: timer.signal,
      redirect: "error",
      ...options,
    });
    const incoming = response.headers.get("x-hub-instance");
    if (response.headers.get("x-hub-service") !== name + "-scripted-v1" || !incoming)
      throw Error("端口被占用或服务版本不符");
    if (instance && incoming !== instance) throw Error("服务已重启");
    return response;
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
}
export async function probe(name: Service, port: number) {
  const to = { name, port, instance: "" };
  const res = await request(to, name === "api" ? "/api/health" : "/healthz");
  if (
    !res.ok ||
    (name === "api" ? (await res.json()).service !== "agent-hub-api" : (await res.text()) !== "ok")
  )
    throw Error("服务探活失败");
  to.instance = res.headers.get("x-hub-instance")!;
  if (name !== "api" && (await evidence(to, "ev-purchase-01")).id !== "ev-purchase-01")
    throw Error("证据协议不兼容");
  return to;
}
function post(body: unknown, key?: string) {
  return {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
  };
}
export async function json(to: Endpoint, path: string, body?: unknown, key?: string) {
  const r = await request(to, path, body === undefined ? {} : post(body, key));
  if (!r.ok) throw Error("HTTP " + r.status);
  return r.json();
}
export const evidence = async (to: Endpoint, id: string) =>
  Evidence.parse(await json(to, "/api/evidence/" + esc(id)));
export const detail = async (to: Endpoint, id: string) => {
  const data = runSchema.parse(await json(to, runPath(id)));
  if (data.runId !== id) throw Error("巡检编号不匹配");
  return data;
};
export const create = async (to: Endpoint, job: { key: string; body: InspectionRequest }) =>
  runSchema.parse(await json(to, "/api/runs", InspectionRequest.parse(job.body), job.key));
export const task = async (to: Endpoint, id?: string, action?: string) =>
  TaskSnapshot.parse(
    await json(
      to,
      "/api/tasks" + (id ? "/" + esc(id) : "") + (action ? "/" + action : ""),
      !id || action ? {} : undefined,
    ),
  );
export const orders = async (to: Endpoint) => Order.array().parse(await json(to, "/api/orders"));
export async function subscribe(
  to: Endpoint,
  id: string,
  cursor: number,
  signal: AbortSignal,
  emit: (e: RunEvent) => void,
) {
  const r = await request(to, runPath(id) + "/events", {
    signal,
    headers: { "Last-Event-ID": String(cursor) },
  });
  await readStream(r, "run", emit);
}
export async function chat(
  to: Endpoint,
  body: ChatRequest,
  signal: AbortSignal,
  emit: (e: AgentStreamEvent) => void,
) {
  const r = await request(to, "/api/agent/chat", { ...post(ChatRequest.parse(body)), signal });
  await readStream(r, "chat", (e: AgentStreamEvent) => {
    if (!signal.aborted) emit(e);
  });
}
