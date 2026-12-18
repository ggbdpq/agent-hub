import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentStreamEvent } from "./contracts.ts";
import { createSseParser, decodeUtf8Stream } from "./sse-decoder.ts";

test("跨 chunk 的多字节字符：中文被字节边界劈开也能完整解码", () => {
  const decoder = decodeUtf8Stream();
  // "花语" 的 UTF-8：花=E8 8A B1，语=E8 AF AD —— 故意从 8A 后劈开
  const bytes = new Uint8Array([0xe8, 0x8a, 0xb1, 0xe8, 0xaf, 0xad]);
  const first = decoder.push(bytes.slice(0, 2));
  const second = decoder.push(bytes.slice(2));
  const last = decoder.flush();
  assert.equal(first + second + last, "花语");
});

test("SSE 帧被 chunk 从中间劈开：行缓冲直到空行才派发", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push("event: token\nda"), []); // data 行未完整
  assert.deepEqual(parser.push('ta: {"type":"token","text":"玫瑰"}\n'), []); // 行完整但未见空行
  assert.deepEqual(parser.push("\n"), [{ event: "token", data: '{"type":"token","text":"玫瑰"}' }]);
});

test("一个 chunk 含多个完整帧：全部解析且顺序正确", () => {
  const parser = createSseParser();
  const frames = parser.push(
    'event: thought\ndata: {"seq":1}\n\nevent: token\ndata: {"text":"hi"}\n\n',
  );
  assert.deepEqual(frames, [
    { event: "thought", data: '{"seq":1}' },
    { event: "token", data: '{"text":"hi"}' },
  ]);
});

test("CRLF 兼容", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push('event: done\r\ndata: {"replyId":"r1"}\r\n\r\n'), [
    { event: "done", data: '{"replyId":"r1"}' },
  ]);
});

test("注释行与 data: 前空格规范", () => {
  const parser = createSseParser();
  const frames = parser.push(': heartbeat\n\nevent: token\ndata: {"text":"a b"}\n\n');
  assert.deepEqual(frames, [{ event: "token", data: '{"text":"a b"}' }]);
});

test("flush 冲出未以换行结尾的残帧", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push('event: done\ndata: {"replyId":"r2"}'), []);
  assert.deepEqual(parser.flush(), [{ event: "done", data: '{"replyId":"r2"}' }]);
  assert.deepEqual(parser.flush(), []); // 派发后缓冲清空
});

// 确定性 PRNG（零外部依赖的属性测试）
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("属性测试：任意字节边界切分 + CRLF/LF + 心跳注释，解码+解析+JSON.parse+Zod 严格无损", () => {
  const rand = mulberry32(20260914);
  const enc = new TextEncoder();
  const sampleTexts = ["花语🌹✨", "香槟玫瑰 9 支", "a\tb", "🎁送妈妈生日礼物", "ASCII-only"];

  for (let trial = 0; trial < 80; trial++) {
    const count = 1 + Math.floor(rand() * 8);
    const events: AgentStreamEvent[] = [];
    let wire = "";
    for (let i = 0; i < count; i++) {
      const eol = rand() < 0.5 ? "\r\n" : "\n";
      if (rand() < 0.3) wire += `: heartbeat-${trial}-${i}${eol}${eol}`;
      const text = sampleTexts[Math.floor(rand() * sampleTexts.length)];
      const ev: AgentStreamEvent =
        i === count - 1
          ? { type: "done", replyId: `r-${trial}` }
          : rand() < 0.5
            ? { type: "thought", seq: i + 1, text, final: rand() < 0.5 }
            : { type: "token", text };
      events.push(ev);
      const pad = rand() < 0.8 ? " " : "";
      wire += `event: ${ev.type}${eol}data:${pad}${JSON.stringify(ev)}${eol}${eol}`;
    }

    const bytes = enc.encode(wire);
    const decoder = decodeUtf8Stream();
    const parser = createSseParser();
    const out: AgentStreamEvent[] = [];

    let offset = 0;
    while (offset < bytes.length) {
      // 故意高概率 1-3 字节切分，命中多字节 UTF-8 与 \r\n 边界
      const step = rand() < 0.5 ? 1 + Math.floor(rand() * 3) : 1 + Math.floor(rand() * 25);
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + step));
      offset += chunk.length;
      for (const frame of parser.push(decoder.push(chunk))) {
        out.push(AgentStreamEvent.parse(JSON.parse(frame.data)));
      }
    }
    for (const frame of parser.push(decoder.flush())) {
      out.push(AgentStreamEvent.parse(JSON.parse(frame.data)));
    }
    for (const frame of parser.flush()) {
      out.push(AgentStreamEvent.parse(JSON.parse(frame.data)));
    }

    assert.deepEqual(out, events);
  }
});
