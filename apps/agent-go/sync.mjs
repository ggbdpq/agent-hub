import { readFileSync, writeFileSync } from "node:fs";
import { HumanMessage, ToolMessage } from "../agent/node_modules/@langchain/core/messages.js";
import { z } from "../agent/node_modules/zod/index.js";
import { SYSTEM_PROMPT } from "../agent/src/agent.ts";
import { TOOLS } from "../agent/src/tools.ts";
import { CATALOG, EVIDENCE } from "../agent/src/data.ts";
import { floraPolicy } from "../agent/src/scripts.ts";

// 只提取脚本的场景参数，运行期仍须执行本轮检索、关联校验和翻译。
const plans = {};
for (const text of ["自用", "生日", "慰问"]) {
  const messages = [new HumanMessage(text)];
  const reasoning = floraPolicy(messages).reasoning;
  for (const name of ["search_evidence", "search_catalog"])
    messages.push(new ToolMessage({ name, tool_call_id: name, content: "" }));
  const args = floraPolicy(messages).toolCalls[0].args;
  messages.push(
    new ToolMessage({ name: "present_recommendation", tool_call_id: "present", content: "" }),
  );
  plans[args.scene] = { args, reasoning, answer: floraPolicy(messages).text };
}
const tools = TOOLS.map(({ name, description, schema }) => {
  const { $schema, ...parameters } = z.toJSONSchema(schema);
  return { type: "function", function: { name, description, parameters } };
});
const file = new URL("data.json", import.meta.url);
const raw =
  JSON.stringify(
    { system: SYSTEM_PROMPT, tools, evidence: Object.values(EVIDENCE), catalog: CATALOG, plans },
    null,
    2,
  ) + "\n";
if (process.argv.includes("--write")) writeFileSync(file, raw);
else if (readFileSync(file, "utf8").replaceAll("\r\n", "\n") !== raw)
  throw Error("花语数据已变化，请核对 TS 来源再运行 sync.mjs --write");
