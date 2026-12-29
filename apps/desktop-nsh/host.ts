import process, { spawn, type ChildProcess } from "process";
import { probe, type Endpoint, type Service } from "./service.ts";

const env = process.env;
const ports = {
  api: Number(env.AH_API_PORT || 8808),
  ts: Number(env.AH_TS_PORT || 8809),
  go: Number(env.AH_GO_PORT || 8810),
};
export const profile = env.AH_PROFILE || "demo";
const owned = new Map<Service, ChildProcess>();
const starting = new Map<Service, Promise<Endpoint>>();
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function identify(name: Service) {
  const endpoint = await probe(name, ports[name]);
  if (name === "api" && !endpoint.instance.startsWith(profile + "."))
    throw Error("端口已被其他演示目录占用");
  return endpoint;
}
async function ensure(name: Service) {
  const port = ports[name];
  try {
    return await identify(name);
  } catch (e) {
    if (String(e).includes("端口") || String(e).includes("协议")) throw e;
  }
  if (!env.AH_ROOT) throw Error("请从 desktop.ps1 启动");
  if (!owned.has(name)) {
    const child =
      name === "api"
        ? spawn("python.exe", ["-I", env.AH_ROOT + "/api.py", String(port), env.AH_DATA, profile])
        : name === "go"
          ? spawn("agent-go.exe", ["-port", String(port)])
          : spawn("node.exe", [env.AH_ROOT + "/flora.mjs", String(port)]);
    owned.set(name, child);
    child.on("exit", () => {
      if (owned.get(name) === child) owned.delete(name);
    });
    console.log(name + " · 已启动 " + child.pid + " @ " + port);
  }
  for (let i = 0; i < 100; i++) {
    await wait(200);
    try {
      return await identify(name);
    } catch (e) {
      if (String(e).includes("端口") || String(e).includes("协议")) {
        stop(name);
        throw e;
      }
      if (!owned.has(name)) throw Error(name + " 服务未能启动，请检查运行环境和目录锁");
    }
  }
  stop(name);
  throw Error(name + " 启动超时");
}
export function connect(name: Service) {
  const pending = starting.get(name);
  if (pending) return pending;
  const p = ensure(name).finally(() => starting.delete(name));
  starting.set(name, p);
  return p;
}
export function stop(name: Service) {
  const child = owned.get(name);
  if (child) {
    owned.delete(name);
    child.kill();
  }
}
export function shutdown() {
  for (const name of owned.keys()) stop(name);
}
