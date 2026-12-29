import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { assertSequence } from "../agent/src/sequence.ts";
import { startFakeOpenAI } from "../agent/test/fake-openai.ts";
import { readStream } from "../desktop-nsh/state.ts";
import { EVIDENCE, CATALOG } from "../agent/src/data.ts";

const output = process.env.AH_CONTRACT_LOG;

async function start(engine, url) {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const ts = engine === "ts";
  const child = spawn(
    ts ? process.execPath : resolve(import.meta.dirname, "agent-go.exe"),
    ts
      ? [
          resolve(import.meta.dirname, url ? "model-test.mjs" : "../desktop-nsh/flora.mjs"),
          String(port),
        ]
      : ["-port", String(port), ...(url ? ["-model-url", url, "-model", "fake-gpt"] : [])],
    {
      windowsHide: true,
      env: {
        PATH: ts ? process.env.PATH : "",
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        NO_PROXY: "127.0.0.1",
        AH_FAKE: url ?? "",
        AGENT_MAX_THREADS: "2",
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  let failed;
  child.on("error", (err) => (failed = err));
  for (let i = 0; i < 180; i++) {
    if (failed) throw failed;
    if (child.exitCode !== null) throw Error(engine + " exited " + child.exitCode);
    try {
      if ((await (await fetch(base + "/healthz")).text()) === "ok") return { base, child };
    } catch {}
    await sleep(150);
  }
  child.kill();
  throw Error(engine + " health timeout");
}

const normalize = (events) =>
  events.map((e) => (e.type === "done" ? { ...e, replyId: "<id>" } : e));
function validate(events) {
  assertSequence(events);
  for (const card of events.filter((e) => e.type === "card")) {
    for (const item of card.payload.items) {
      const { scenes, ...actual } = CATALOG.find((x) => x.id === item.id);
      assert.deepEqual(actual, item);
    }
    for (const ref of card.payload.evidenceRefs)
      assert.deepEqual(
        events.find((e) => e.evidence?.id === ref.evidenceId)?.evidence,
        EVIDENCE[ref.evidenceId],
      );
  }
}
assert.throws(() =>
  validate([
    { type: "card", payload: { items: [], evidenceRefs: [{ evidenceId: "missing" }] } },
    { type: "done", replyId: "x" },
  ]),
);
assert.throws(() => validate([{ type: "done" }, { type: "error" }]));
const inputs = [
  "日常自用",
  "妈妈生日礼物",
  "送花去探望朋友",
  "不想送礼，给自己",
  "不是慰问，是送礼",
  "预算更低一点",
];
async function exercise(engine, mode) {
  const fake = mode ? await startFakeOpenAI(mode) : null;
  let launched;
  try {
    launched = await start(engine, fake?.url);
    const { base } = launched;
    const post = (body) =>
      fetch(base + "/api/agent/chat", {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    const ask = async (body) => {
      const started = performance.now(),
        prior = fake?.requests.length;
      const r = await post(body);
      assert.equal(r.status, 200);
      assert.match(r.headers.get("content-type"), /text\/event-stream/);
      const events = [];
      const times = {};
      await readStream(r, "chat", (e) => {
        if (e.type !== "token" || e.text.trim()) times[e.type] ??= performance.now() - started;
        events.push(e);
      });
      validate(events);
      if (output)
        appendFileSync(
          output,
          JSON.stringify({
            engine,
            mode: mode ?? "scripted",
            requests: fake ? fake.requests.length - prior : 0,
            ms: times,
          }) + "\n",
        );
      return normalize(events);
    };
    if (mode) {
      const events = await ask({ message: "送礼", threadId: "session1" });
      if (mode === "agent-loop") {
        assert.equal(fake.requests.length, 4);
        assert.equal(events.filter((e) => e.type === "card").length, 1);
        assert.ok(
          fake.requests[3].messages.some(
            (m) => m.role === "tool" && m.content.includes("[fl-101]"),
          ),
        );
      } else if (mode === "reasoning") {
        assert.equal(
          events
            .filter((e) => e.type === "token")
            .map((e) => e.text)
            .join(""),
          "推荐礼盒，心意到位。",
        );
        await ask({ message: "追问", threadId: "session1" });
        assert.equal(fake.requests.at(-1).messages.filter((m) => m.role === "user").length, 2);
        for (const id of [undefined, "session2", "session1"]) {
          await ask({ message: "单轮", threadId: id });
          assert.equal(fake.requests.at(-1).messages.filter((m) => m.role === "user").length, 1);
        }
      } else if (mode === "long-preamble") {
        assert.equal(events.at(-1).type, "done");
        assert.ok(
          events.findIndex((e) => e.type === "token") < events.findIndex((e) => e.type === "card"),
        );
      } else {
        assert.equal(events.at(-1).type, "error");
        assert.equal(fake.requests.length, 2);
      }
      console.log(engine, mode, "requests", fake.requests.length);
      return events;
    }
    for (const body of [
      "{",
      {},
      null,
      { message: " " },
      { message: "x", threadId: "short" },
      { message: "🌹".repeat(2001) },
      { message: "a", threadId: null },
      { message: "a", threadId: "x".repeat(65) },
    ])
      assert.equal((await post(body)).status, 422);
    for (const path of ["/not-found", "/api/evidence/missing", "/api/evidence/abc/xyz"])
      assert.equal((await fetch(base + path)).status, 404);
    for (const [id, ev] of Object.entries(EVIDENCE))
      assert.deepEqual(await (await fetch(base + "/api/evidence/" + id)).json(), ev);
    const result = [];
    for (const message of inputs) {
      const events = await ask({ message, threadId: "session1" });
      assert.equal(events.at(-1).type, "done");
      assert.equal(events.filter((e) => e.type === "card").length, 1);
      result.push(events);
    }
    result.push(
      ...(await Promise.all(
        [{ message: "🌹".repeat(2000) }, { message: "慰问", threadId: "session2" }].map(ask),
      )),
    );
    console.log(
      engine,
      "scripted",
      result.length,
      "rounds",
      result[0].map((e) => e.type).join(","),
    );
    return result;
  } finally {
    if (launched && launched.child.exitCode === null) {
      const stopped = once(launched.child, "exit");
      launched.child.kill();
      await stopped;
    }
    fake?.close();
  }
}
for (const mode of [
  null,
  "agent-loop",
  "reasoning",
  "long-preamble",
  "http500",
  "mid-stream-drop",
]) {
  const expected = await exercise("ts", mode);
  if (!process.argv.includes("--ts-only")) assert.deepEqual(await exercise("go", mode), expected);
}
