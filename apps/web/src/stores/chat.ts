import { create } from "zustand";
import { AgentStreamEvent } from "@shared/index";
import type { Evidence, FlowerCardPayload } from "@shared/index";
import { streamAgentChat } from "@/services/agent";

/**
 * 对话 store（Zustand 分片）
 *
 * 一次回答 = 有序 segment 序列（thought[] → card → evidence[] → token[]），
 * 与 SSE 事件协议同构：流式事件到达即追加对应 segment，UI 只做投影。
 * 事件入 store 前过 AgentStreamEvent.parse——契约白名单，解析失败按协议错误处理。
 */

export type Segment =
  | { kind: "thought"; seq: number; text: string; final: boolean }
  | { kind: "card"; payload: FlowerCardPayload }
  | { kind: "evidence"; evidence: Evidence }
  | { kind: "token"; text: string };

export type StreamingPhase = "idle" | "thinking" | "answering" | "done" | "error";

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  /** agent 消息：流式段序列；user 消息：text */
  segments: Segment[];
  text?: string;
  error?: string;
  stopped?: boolean;
}

interface ChatState {
  draft: string;
  setDraft: (draft: string) => void;
  messages: ChatMessage[];
  phase: StreamingPhase;
  /** 会话标识：首次发送时生成，"清空"后重置；同一会话内多轮共享（WP5 多轮记忆） */
  threadId: string | null;
  /** 引用和已查看的依据都限定在同一条回答内。 */
  evidenceDrawer: { open: boolean; active: Evidence | null; history: Evidence[] };
  sendMessage: (text: string) => Promise<void>;
  abort: () => void;
  reset: () => void;
  openEvidence: (messageId: string, evidenceId: string) => void;
  closeEvidence: () => void;
}

let idCounter = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now()}-${++idCounter}`;

export const useChatStore = create<ChatState>((set, get) => {
  // "停止生成"控制器：store 闭包内的普通变量（单例）。
  // 注意不能用 useRef——这里不是 React 组件，Hooks 规则不允许（否则 Invalid hook call）。
  let abortRef: AbortController | null = null;

  // 合并 phase 与消息更新为单次 set，避免每个 token 触发两次 Zustand 通知
  const patchAgent = (
    agentId: string,
    patch: (m: ChatMessage) => ChatMessage,
    phase?: StreamingPhase,
  ) =>
    set((s) => ({
      ...(phase ? { phase } : null),
      messages: s.messages.map((m) => (m.id === agentId ? patch(m) : m)),
    }));

  const finish = (id: string, phase: "idle" | "done" | "error", error?: string) =>
    patchAgent(
      id,
      (message) => ({
        ...message,
        ...(phase === "idle" && { stopped: true }),
        ...(error && { error }),
        segments: message.segments.map((seg) =>
          seg.kind === "thought" && !seg.final ? { ...seg, final: true } : seg,
        ),
      }),
      phase,
    );

  const appendSegment = (agentId: string, segment: Segment, phase?: StreamingPhase) =>
    patchAgent(agentId, (m) => ({ ...m, segments: [...m.segments, segment] }), phase);

  const upsertThought = (agentId: string, seq: number, text: string, final: boolean) =>
    patchAgent(
      agentId,
      (m) => {
        // translate 只给最后一段发结束帧，新段开始时收起前面的思考。
        const idx = m.segments.findIndex((seg) => seg.kind === "thought" && seg.seq === seq);
        if (idx === -1) {
          const segments = m.segments.map((seg) =>
            seg.kind === "thought" && !seg.final ? { ...seg, final: true } : seg,
          );
          return { ...m, segments: [...segments, { kind: "thought", seq, text, final }] };
        }
        return {
          ...m,
          segments: m.segments.map((seg, i) =>
            i === idx && seg.kind === "thought" ? { ...seg, text: seg.text + text, final } : seg,
          ),
        };
      },
      "thinking",
    );

  return {
    draft: "",
    setDraft: (draft) => set({ draft }),
    messages: [],
    phase: "idle",
    threadId: null,
    evidenceDrawer: { open: false, active: null, history: [] },

    sendMessage: async (text) => {
      if (get().phase === "thinking" || get().phase === "answering") return;

      // 同一会话多轮共享 threadId；首次发送生成，"清空"后重新生成（ADR-0005）
      const threadId = get().threadId ?? crypto.randomUUID();
      const userMessage: ChatMessage = { id: nextId("u"), role: "user", segments: [], text };
      const agentId = nextId("a");
      const agentMessage: ChatMessage = { id: agentId, role: "agent", segments: [] };
      set((s) => ({
        draft: s.draft.trim() === text ? "" : s.draft,
        messages: [...s.messages, userMessage, agentMessage],
        phase: "thinking",
        threadId,
      }));

      abortRef?.abort();
      const controller = new AbortController();
      abortRef = controller;

      try {
        for await (const event of streamAgentChat(text, controller.signal, threadId)) {
          if (abortRef !== controller || controller.signal.aborted) return;
          const parsed = AgentStreamEvent.parse(event);
          switch (parsed.type) {
            case "thought":
              upsertThought(agentId, parsed.seq, parsed.text, parsed.final);
              break;
            case "card":
              appendSegment(agentId, { kind: "card", payload: parsed.payload }, "answering");
              break;
            case "evidence":
              appendSegment(agentId, { kind: "evidence", evidence: parsed.evidence });
              break;
            case "token":
              patchAgent(
                agentId,
                (m) => {
                  const last = m.segments.at(-1);
                  if (last?.kind === "token") {
                    const next = m.segments.slice();
                    next[next.length - 1] = { kind: "token", text: last.text + parsed.text };
                    return { ...m, segments: next };
                  }
                  return { ...m, segments: [...m.segments, { kind: "token", text: parsed.text }] };
                },
                "answering",
              );
              break;
            case "done":
              finish(agentId, "done");
              return;
            case "error":
              finish(agentId, "error", parsed.message || "回答失败，请重试");
              return;
          }
        }
        throw new Error("连接中断，回答可能不完整（未收到完成事件）");
      } catch (error) {
        if (abortRef !== controller || controller.signal.aborted) return;
        // 错误分级展示：契约违规不暴露原始 JSON 给用户，控制台保留细节
        const message =
          error instanceof Error && error.name === "ZodError"
            ? "智能体返回了契约之外的数据，已拦截展示"
            : error instanceof Error
              ? error.message
              : String(error);
        console.error("[agent] 流式事件异常:", error);
        finish(agentId, "error", message);
      } finally {
        if (abortRef === controller) {
          abortRef = null;
          controller.abort();
        }
      }
    },

    abort: () => {
      const last = get().messages.at(-1);
      if (!abortRef || last?.role !== "agent") return;
      abortRef.abort();
      abortRef = null;
      finish(last.id, "idle");
    },

    reset: () => {
      abortRef?.abort();
      abortRef = null;
      set({
        draft: "",
        messages: [],
        phase: "idle",
        threadId: null,
        evidenceDrawer: { open: false, active: null, history: [] },
      });
    },

    openEvidence: (messageId, evidenceId) => {
      const message = get().messages.find((m) => m.id === messageId);
      const evidence =
        message?.segments.flatMap((seg) => (seg.kind === "evidence" ? [seg.evidence] : [])) ?? [];
      const active = evidence.find((item) => item.id === evidenceId) ?? null;
      const history = get().evidenceDrawer.history.filter(
        (item) => item !== active && evidence.includes(item),
      );
      set({ evidenceDrawer: { open: true, active, history: active ? [...history, active] : [] } });
    },

    closeEvidence: () => set((s) => ({ evidenceDrawer: { ...s.evidenceDrawer, open: false } })),
  };
});
