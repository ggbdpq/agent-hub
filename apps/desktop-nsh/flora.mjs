// 直接调用导出函数，不运行 server.ts 的 import.meta.main 和 loadEnv。
import { randomUUID } from "node:crypto";
import { startServer } from "../agent/src/server.ts";
import { ScriptedChatModel } from "../agent/src/scripted-model.ts";
import { floraPolicy } from "../agent/src/scripts.ts";

process.env.OPENAI_API_KEY = "";
delete process.env.AGENT_SUMMARY_MODEL;
const instance = randomUUID();
const server = await startServer(Number(process.argv[2] ?? 8809), {
  model: new ScriptedChatModel(floraPolicy, { delayMs: 40 }),
});
server.prependListener("request", (_, res) => {
  res.setHeader("X-Hub-Service", "ts-scripted-v1");
  res.setHeader("X-Hub-Instance", instance);
});
console.log("花语 TypeScript · 离线就绪");
