import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

const aliases: Record<string, string> = {
  "@shared/index": new URL("../../../packages/shared/src/index.ts", import.meta.url).href,
  "@/services/agent": new URL("../src/services/agent.ts", import.meta.url).href,
};
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(aliases[specifier] ?? specifier, context),
});
const { useChatStore } = await import("../src/stores/chat.ts");

function controlledHttp(t: TestContext) {
  useChatStore.getState().reset();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => streams.push(controller),
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  });
  t.mock.method(console, "error", () => {});
  t.after(async () => {
    useChatStore.getState().reset();
    for (const stream of streams) {
      try {
        stream.close();
      } catch {
        /* 已关闭或报错的流无需再次收尾。 */
      }
    }
    await setImmediate();
  });
  return streams;
}

function emit(stream: ReadableStreamDefaultController<Uint8Array>, event: Record<string, unknown>) {
  stream.enqueue(
    new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
  );
}

test("停止后立即重发：旧请求的延迟异常不影响新回答", async (t) => {
  const streams = controlledHttp(t);
  const old = useChatStore.getState().sendMessage("旧问题");
  await setImmediate();
  useChatStore.getState().abort();
  const current = useChatStore.getState().sendMessage("新问题");
  await setImmediate();
  streams[0].error(new DOMException("旧请求已停止", "AbortError"));
  await old;
  assert.equal(useChatStore.getState().phase, "thinking");
  assert.ok(useChatStore.getState().messages.every((message) => message.error === undefined));

  emit(streams[1], { type: "token", text: "新回复" });
  emit(streams[1], { type: "done", replyId: "current" });
  streams[1].close();
  await current;
  assert.equal(useChatStore.getState().phase, "done");
  assert.deepEqual(useChatStore.getState().messages.at(-1)?.segments, [
    { kind: "token", text: "新回复" },
  ]);
});

test("停止后立即重发：旧流的延迟事件不改消息或新流状态", async (t) => {
  const streams = controlledHttp(t);
  const old = useChatStore.getState().sendMessage("旧问题");
  await setImmediate();
  useChatStore.getState().abort();
  const current = useChatStore.getState().sendMessage("新问题");
  await setImmediate();
  emit(streams[1], { type: "token", text: "新回复" });
  await setImmediate();
  emit(streams[0], { type: "token", text: "已停止的旧回复" });
  emit(streams[0], { type: "done", replyId: "old" });
  streams[0].close();
  await old;
  assert.equal(useChatStore.getState().phase, "answering");
  assert.deepEqual(useChatStore.getState().messages[1].segments, []);
  assert.deepEqual(useChatStore.getState().messages.at(-1)?.segments, [
    { kind: "token", text: "新回复" },
  ]);
  emit(streams[1], { type: "done", replyId: "current" });
  streams[1].close();
  await current;
  assert.equal(useChatStore.getState().phase, "done");
});

test("停止后立即重发：旧流的空 EOF 不结束新回答", async (t) => {
  const streams = controlledHttp(t);
  const old = useChatStore.getState().sendMessage("旧问题");
  await setImmediate();
  useChatStore.getState().abort();
  const current = useChatStore.getState().sendMessage("新问题");
  await setImmediate();
  streams[0].close();
  await old;
  assert.equal(useChatStore.getState().phase, "thinking");
  emit(streams[1], { type: "done", replyId: "current" });
  streams[1].close();
  await current;
  assert.equal(useChatStore.getState().phase, "done");
});

test("当前回答未收到 done 就 EOF：保留部分回复并明确显示截断", async (t) => {
  const streams = controlledHttp(t);
  const current = useChatStore.getState().sendMessage("问题");
  await setImmediate();
  emit(streams[0], { type: "token", text: "部分回复" });
  streams[0].close();
  await current;
  const state = useChatStore.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.messages.at(-1)?.error, "连接中断，回答可能不完整（未收到完成事件）");
  assert.deepEqual(state.messages.at(-1)?.segments, [{ kind: "token", text: "部分回复" }]);
});

test("仅末段收到结束帧时，前面的思考段也已结束", async (t) => {
  const streams = controlledHttp(t);
  const current = useChatStore.getState().sendMessage("推荐");
  await setImmediate();
  for (const seq of [1, 2]) {
    emit(streams[0], { type: "thought", seq, text: "分析", final: false });
  }
  emit(streams[0], { type: "thought", seq: 2, text: "", final: true });
  emit(streams[0], { type: "done", replyId: "current" });
  await current;
  const segments = useChatStore.getState().messages.at(-1)?.segments;
  assert.deepEqual(
    segments?.map((s) => s.kind === "thought" && s.final),
    [true, true],
  );
});

test("停止后保留正文并收起思考，旧流后到的错误不能覆盖新回答", async (t) => {
  const streams = controlledHttp(t);
  const old = useChatStore.getState().sendMessage("原问题");
  await setImmediate();
  emit(streams[0], { type: "thought", seq: 1, text: "检查", final: false });
  emit(streams[0], { type: "token", text: "已有正文" });
  await setImmediate();
  useChatStore.getState().abort();
  const stopped = useChatStore.getState().messages[1];
  assert.equal(stopped.stopped, true);
  assert.deepEqual(stopped.segments, [
    { kind: "thought", seq: 1, text: "检查", final: true },
    { kind: "token", text: "已有正文" },
  ]);
  const next = useChatStore.getState().sendMessage("追问");
  await setImmediate();
  emit(streams[0], { type: "error", code: "server", message: "旧消息" });
  streams[0].close();
  await old;
  emit(streams[1], { type: "done", replyId: "next" });
  await next;
  assert.equal(useChatStore.getState().messages[1], stopped);
  assert.equal(useChatStore.getState().phase, "done");
});

test("断流、服务端错误和正常 done 均结束尚未收尾的思考", async (t) => {
  const streams = controlledHttp(t);
  for (const type of ["eof", "error", "done"]) {
    const reply = useChatStore.getState().sendMessage(type);
    await setImmediate();
    const stream = streams.at(-1)!;
    emit(stream, { type: "thought", seq: 1, text: "检查", final: false });
    if (type === "done") emit(stream, { type, replyId: "ok" });
    if (type === "error") emit(stream, { type, code: "server", message: "服务不可用" });
    stream.close();
    await reply;
    const msg = useChatStore.getState().messages.at(-1)!;
    assert.equal(!!msg.error, type !== "done");
    assert.equal(msg.stopped, undefined);
    assert.deepEqual(msg.segments, [{ kind: "thought", seq: 1, text: "检查", final: true }]);
  }
});

test("依据按本条回答查找，同名引用、缺失、清空都不串轮", async (t) => {
  const streams = controlledHttp(t);
  const state = useChatStore.getState;
  for (const source of ["来源一", "来源二"]) {
    const current = state().sendMessage(source);
    await setImmediate();
    const stream = streams.at(-1)!;
    emit(stream, {
      type: "evidence",
      evidence: {
        id: "相同:id",
        source,
        sourceKind: "care_record",
        credibility: 85,
        quote: source,
        analyzedAt: "今天",
      },
    });
    emit(stream, { type: "done", replyId: source });
    await current;
    state().openEvidence(state().messages.at(-1)!.id, "相同:id");
    assert.equal(state().evidenceDrawer.active?.source, source);
    assert.equal(state().evidenceDrawer.history.length, 1);
    state().closeEvidence();
  }
  state().openEvidence(state().messages[1].id, "缺失");
  assert.equal(state().evidenceDrawer.active, null);
  assert.deepEqual(state().evidenceDrawer.history, []);
  state().openEvidence(state().messages[1].id, "相同:id");
  assert.equal(state().evidenceDrawer.active?.source, "来源一");
  state().reset();
  assert.deepEqual(state().evidenceDrawer, { open: false, active: null, history: [] });
});

test("未发送草稿属于当前会话，发送其他问题不丢失，清空时移除", async (t) => {
  const streams = controlledHttp(t);
  const chat = useChatStore.getState;
  chat().setDraft("  核对完金额再发 ");
  const quick = chat().sendMessage("日常自用来点花");
  await setImmediate();
  emit(streams[0], { type: "done", replyId: "quick" });
  await quick;
  assert.equal(chat().draft, "  核对完金额再发 ");
  const typed = chat().sendMessage("核对完金额再发");
  await setImmediate();
  emit(streams[1], { type: "done", replyId: "typed" });
  await typed;
  assert.equal(chat().draft, "");
  chat().setDraft("未发送");
  chat().reset();
  assert.equal(chat().draft, "");
});
