import { startServer } from "../agent/src/server.ts";
import { createChatModel } from "../agent/src/llm.ts";

const url = new URL(process.env.AH_FAKE);
if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw Error("测试仅限本地假服务");
const model = createChatModel({
  OPENAI_API_KEY: "local-fake",
  OPENAI_BASE_URL: url.href,
  OPENAI_MODEL: "fake-gpt",
});
await startServer(Number(process.argv[2]), { model });
