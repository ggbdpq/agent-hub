import {
  mount,
  View,
  Text,
  Scroll,
  signal,
  computed,
  cleanup,
  setColorScheme,
  type ScrollRef,
  type JSX,
} from "nsh";
import { Input, Dialog } from "nsh/base";
import { Window, Application } from "nsh/desktop";
import * as run from "./inspection.ts";
import * as flora from "./flora.ts";
import { shutdown } from "./host.ts";
import { exportReport } from "./service.ts";
import {
  pendingApproval,
  terminal,
  timeline,
  observations,
  samples,
  recentStamp,
  procedureRefs,
  decision,
  canSend,
} from "./state.ts";
import { deviceSummary, missingDevices } from "../web/src/features/runs/run-state.ts";
import { WorkOrder, type Finding } from "../../packages/shared/src/contracts.ts";
import { Chart } from "./Chart.tsx";
import {
  Action,
  Bouquet,
  Icon,
  Label,
  Segment,
  Space,
  box,
  c,
  center,
  dark,
  font,
  input,
  row,
  wrap,
} from "./ui.tsx";

const page = signal<"新巡检" | "巡检" | "花语" | "订单">("新巡检");
const width = signal(1366),
  height = signal(900),
  closed = signal(false),
  details = signal(true),
  trace = signal(0),
  showTools = signal(false);
const narrow = () => width() <= 900,
  wide = () => width() >= 1150,
  short = () => height() <= 780;
const railWidth = () => (narrow() ? 242 : width() <= 1210 ? 207 : width() >= 1450 ? 248 : 225);
const sideWidth = () => (width() <= 1210 ? 255 : width() >= 1450 ? 314 : 282);
const column = () =>
  ({
    alignSelf: "center",
    width: "100%",
    maxWidth: width() >= 1450 ? 800 : width() <= 1210 ? 776 : 766,
  }) as const;
const gutter = () => (width() <= 700 ? 15 : width() <= 1210 ? 24 : width() >= 1450 ? 50 : 37);
const padTop = () => (height() >= 840 ? 34 : short() ? 20 : 27);
const flip = () => setColorScheme(dark() ? "light" : "dark");
const site = signal("SITE-A"),
  devices = signal("INV-001, INV-005, INV-002"),
  goal = signal("例行巡检：遥测比对与异常判读");
const pending = computed(() => pendingApproval(run.events()));
const resolved = computed(() => decision(run.events()));
const current = () => run.record()?.input;
const ids = () => current()?.deviceIds ?? [];
const findings = computed(() => observations(ids(), run.events(), run.extra(), run.report()));
const missing = computed(() => missingDevices(ids(), findings(), run.events()));
const main = () => findings()[0];
const forSite = () => current()?.site ?? "读取中";
const title = () => current()?.goal || "设备巡检";
const key = () => run.record()?.runId ?? run.active();
const time = (ts: string) => ts.slice(11, 16);
const status: Record<string, string> = {
  running: "进行中",
  queued: "排队中",
  completed: "已完成",
  failed: "执行失败",
  cancelled: "已取消",
  partial: "部分完成",
  archived: "已归档",
  created: "待结算",
  paying: "待支付",
  paid: "已支付",
  closed: "已关闭",
  critical: "高风险",
  warning: "关注",
  normal: "正常",
  draft: "草拟",
  approved: "已批准",
  rejected: "已拒绝",
  executed: "已执行",
};

const price = (fen: number) => "¥" + (fen / 100).toFixed(fen % 100 ? 2 : 0);
const levelColor = (level: string) =>
  level === "normal" ? c().green : level === "critical" ? c().red : c().amber;
const count = (level: string) => findings().filter((f) => f.level === level).length;
const coverage = () => findings().length + " / " + ids().length;
const waitForDecision = () =>
  !!pending() && !!run.active() && !run.readonly() && !terminal(run.events());
const accepted = () => run.received() === "accepted";
function phase() {
  if (waitForDecision()) return accepted() ? "审批已受理" : "等待审批";
  const state = resolved();
  if (state?.executed.length) return "已派工";
  if (state?.approved === false) return "已拒绝复检";
  if (state?.approved === true) return "决定已确认 · 批准";
  return status[run.record()?.status ?? ""] ?? "正在读取";
}
const modal = signal<
  | ""
  | "导航"
  | "搜索巡检"
  | "工作台设置"
  | "巡检详情"
  | "设备清单"
  | "遥测记录"
  | "巡检规程"
  | "巡检报告"
  | "推荐依据"
  | "快捷操作"
  | "选择助手"
  | "花语引擎"
  | "养护计划"
  | "新建巡检"
>("");
const confirm = signal<{
  title?: string;
  text: string;
  act: () => void;
  targets?: string[];
  yes?: string;
} | null>(null);
const selected = signal("");
const target = () => findings().find((f) => f.deviceId === selected()) ?? main();
const query = signal("");
function hide() {
  modal.set("");
  confirm.set(null);
  Application.cancelQuitRequest();
}
function go(to: ReturnType<typeof page>) {
  hide();
  page.set(to);
  if (to === "订单") void flora.checkout("list");
  if (to === "花语" && !flora.switching() && !flora.busy()) void flora.refresh();
}
function newRun() {
  if (run.active() || run.creating()) {
    go("巡检");
    return;
  }
  if (page() === "巡检" && run.record()) modal.set("新建巡检");
  else go("新巡检");
}
function selectRun(id: string) {
  if (run.active() && run.active() !== id) return;
  trace.set(0);
  go("巡检");
  if (!run.active()) void run.watch(id, true);
}
function evidence(id: string, procedure = false) {
  selected.set(id);
  modal.set(procedure ? "巡检规程" : "遥测记录");
}
function toggleDetails() {
  if (wide()) details.set(!details());
  else modal.set("巡检详情");
}
function search() {
  query.set("");
  modal.set("搜索巡检");
}
const recent = computed(() => {
  const r = run.record();
  return r && r.runId === run.active() ? [r, ...run.recent()] : run.recent();
});
function Recents(p: { search?: boolean }) {
  const rows = () =>
    recent().filter(
      (r) =>
        !p.search ||
        [r.input.site, r.input.goal, r.runId]
          .join(" ")
          .toLowerCase()
          .includes(query().trim().toLowerCase()),
    );
  return (
    <View style={{ gap: 3 }}>
      {!rows().length && (
        <View style={{ padding: 10 }}>
          <Label size={12} text={p.search ? "未找到相关巡检" : "暂无巡检记录"} color={c().sub} />
        </View>
      )}
      {rows().map((r) => (
        <Action
          text={r.input.goal || r.input.site}
          id={
            r.runId === run.active()
              ? "当前任务"
              : r.runId === run.recent()[0]?.runId
                ? "最近完成"
                : undefined
          }
          act={() => selectRun(r.runId)}
          disabled={!!run.active() && r.runId !== run.active()}
          plain
          style={{ height: p.search ? 54 : 37, paddingHorizontal: 11, gap: 10, opacity: 1 }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              marginHorizontal: 4,
              backgroundColor:
                r.runId === run.active()
                  ? c().amber
                  : r.status === "completed"
                    ? c().green
                    : c().sub,
            }}
          />
          <View style={{ flex: 1 }}>
            <Label
              size={13}
              cut
              text={r.input.goal || r.input.site}
              strong={page() === "巡检" && r.runId === key()}
              color={page() === "巡检" && r.runId === key() ? c().accent : c().muted}
            />
            {p.search && (
              <Label text={r.input.site + " · " + r.runId} size={11} cut color={c().sub} />
            )}
          </View>
          <View style={{ paddingBottom: 2 }}>
            <Label text={recentStamp(r.createdAt)} size={11} color={c().sub} />
          </View>
        </Action>
      ))}
    </View>
  );
}
function Rail() {
  const taskCount = () => flora.orderList().length + Number(!!flora.taskId());
  const nav = (
    name: string,
    icon: "inspect" | "bag" | "leaf",
    to: ReturnType<typeof page>,
    id: string,
    badge: number,
  ) => {
    const active = () => page() === to;
    return (
      <Action
        plain
        text={name}
        id={id}
        act={() => go(to)}
        style={{
          height: 37,
          marginBottom: 3,
          paddingHorizontal: 11,
          gap: 10,
          backgroundColor: active() ? c().pick : "transparent",
        }}
      >
        <Icon name={icon} color={active() ? c().ink : c().muted} />
        <Label
          grow
          text={name}
          size={13.5}
          color={active() ? c().ink : c().muted}
          strong={active()}
        />
        {badge > 0 && (
          <View
            style={{
              paddingHorizontal: icon === "inspect" ? 6 : 0,
              borderRadius: 6,
              backgroundColor: icon === "inspect" ? c().amberBg : "transparent",
            }}
          >
            <Label
              text={String(badge)}
              size={11}
              color={icon === "inspect" ? c().amber : c().sub}
            />
          </View>
        )}
      </Action>
    );
  };
  return (
    <View
      role="navigation"
      accessibilityLabel="工作台导航"
      testID="rail"
      style={{
        width: railWidth(),
        height: "100%",
        paddingHorizontal: 13,
        backgroundColor: c().rail,
        borderRightWidth: 1,
        borderColor: c().line,
      }}
    >
      <View style={{ ...row, height: 65, paddingLeft: 10, paddingRight: 4 }}>
        <Icon name="brand" size={28} />
        <Text
          style={{
            fontFamily: font,
            fontWeight: 660,
            fontSize: 17,
            letterSpacing: -0.6,
            color: c().ink,
            flex: 1,
          }}
        >
          Agent Hub
        </Text>
        <Action
          plain
          only
          icon="panel"
          text="收起侧栏"
          act={() => (narrow() ? hide() : closed.set(true))}
        />
      </View>
      <Scroll style={{ flex: 1 }}>
        <View style={{ padding: 1 }}>
          <Action
            text="新建巡检"
            id="＋  新巡检"
            act={newRun}
            disabled={!!run.active() || run.creating()}
            style={{
              height: 38,
              paddingHorizontal: 11,
              marginTop: 3,
              marginBottom: 9,
              backgroundColor: c().paper,
              gap: 10,
            }}
          >
            <Icon name="add" color={c().ink} />
            <Label text="新建巡检" grow size={13.5} />
            <Label text="＋" size={11} color={c().sub} />
          </Action>
          <Action
            plain
            text="搜索巡检"
            act={search}
            style={{ height: 37, paddingHorizontal: 11, gap: 10, marginBottom: 3 }}
          >
            <Icon name="search" />
            <Label text="搜索巡检" grow size={13.5} color={c().muted} />
            <Label text="Ctrl K" color={c().sub} size={11} />
          </Action>
          <View style={{ paddingTop: 20, paddingBottom: 9, paddingLeft: 10 }}>
            <Label text="工作台" color={c().sub} size={12} />
          </View>
          {nav(
            "设备巡检",
            "inspect",
            run.record() || run.active() ? "巡检" : "新巡检",
            "inspection",
            Number(waitForDecision()),
          )}
          {nav("花语助手", "leaf", "花语", "花语", 0)}
          {nav("任务与订单", "bag", "订单", "订单", taskCount())}
          <View style={{ paddingTop: 20, paddingBottom: 8, paddingLeft: 10 }}>
            <Label text="最近巡检" color={c().sub} size={12} />
          </View>
          <Recents />
        </View>
      </Scroll>
      <View
        style={{
          paddingTop: 11,
          paddingBottom: 13,
          borderTopWidth: 1,
          borderColor: c().line,
          marginTop: 8,
        }}
      >
        <View style={{ ...row, paddingHorizontal: 11, marginBottom: 8 }}>
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: run.online() ? c().green : c().sub,
            }}
          />
          <Label text="本地演示" grow size={12} color={c().muted} />
          <Label text="离线" size={12} color={c().muted} />
        </View>
        <Action
          text="工作台设置"
          plain
          act={() => modal.set("工作台设置")}
          style={{ height: 37, paddingHorizontal: 11, gap: 10 }}
          after="next"
        >
          <Icon name="sliders" />
          <Label text="工作台设置" color={c().muted} grow size={13.5} />
        </Action>
      </View>
    </View>
  );
}
function Engine(p: { top?: boolean }) {
  return (
    <Action
      id={p.top ? "engine" : undefined}
      text={flora.switching() ? "连接中" : flora.title()}
      plain
      after="down"
      act={() => modal.set("花语引擎")}
      disabled={flora.busy() || flora.switching()}
    />
  );
}
function Top() {
  return (
    <View
      role="toolbar"
      accessibilityLabel="工作台工具栏"
      testID="top"
      style={{
        ...row,
        height: 55,
        borderBottomWidth: 1,
        borderColor: c().line,
        gap: width() <= 1080 ? 8 : 10,
        paddingHorizontal: width() <= 700 ? 11 : width() <= 1080 ? 16 : 22,
      }}
    >
      {(narrow() || closed()) && (
        <Action
          text="导航"
          plain
          icon="panel"
          only
          act={() => (narrow() ? modal.set("导航") : closed.set(false))}
        />
      )}
      {width() > 650 && (
        <>
          <View style={{ maxWidth: "27%" }}>
            <Label
              size={13}
              cut
              color={c().muted}
              text={page() === "巡检" ? forSite() : "工作台"}
            />
          </View>
          <Label text="/" color={c().sub} size={13} />
        </>
      )}
      <Label
        text={
          page() === "巡检"
            ? title() + (run.readonly() ? " · 只读" : "")
            : page() === "花语"
              ? "花语助手"
              : page() === "订单"
                ? "任务与订单"
                : "新建巡检"
        }
        cut
        grow
        strong
        size={13.5}
        spacing={-0.2}
      />
      {page() === "巡检" ? (
        <Segment items={["对话", "轨迹"]} index={trace()} pick={trace.set} />
      ) : (
        <>
          {waitForDecision() && <Action text={phase()} color={c().amber} act={() => go("巡检")} />}
          {page() === "花语" && <Engine top />}
        </>
      )}
      <Action plain only icon={dark() ? "sun" : "moon"} text="切换明暗主题" act={flip} />
      {page() === "巡检" && (
        <View style={{ paddingLeft: 10, borderLeftWidth: 1, borderColor: c().line }}>
          <Action plain only icon="panel" id="审批与工单" text="巡检详情" act={toggleDetails} />
        </View>
      )}
    </View>
  );
}
function NewRun() {
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 14 }}>
        <Label text="设备巡检" size={22} strong />
        <Label text="核对设备遥测和告警，生成带依据的结论与工单。" color={c().muted} />
        <View style={{ ...box(), padding: 18, gap: 10 }}>
          <Label text="站点" strong />
          <Input
            style={input()}
            testID="site"
            value={run.retry()?.body.site ?? site()}
            readonly={!!run.retry()}
            onChange={(e) => site.set(e.value)}
          />
          <Label text="设备编号  ·  以逗号分隔" strong />
          <Input
            style={input()}
            testID="devices"
            value={run.retry()?.body.deviceIds.join(", ") ?? devices()}
            readonly={!!run.retry()}
            onChange={(e) => devices.set(e.value)}
          />
          <Label text="巡检目标" strong />
          <Input
            style={input()}
            testID="goal"
            value={run.retry() ? (run.retry()?.body.goal ?? "") : goal()}
            readonly={!!run.retry()}
            onChange={(e) => goal.set(e.value)}
          />
          <Label
            text="示例数据来自 SITE-A。高危设备需人工审批，仅模拟无人机复核。"
            color={c().muted}
          />
          {!!run.issue() && <Label text={run.issue()} color={c().red} />}
          {run.active() ? (
            <Action text="返回进行中的巡检" act={() => go("巡检")} />
          ) : (
            <Action
              primary
              text={run.retry() ? "按原请求核实" : "发起巡检"}
              disabled={
                !run.ready() ||
                run.creating() ||
                (!run.retry() && (!site().trim() || !devices().match(/[^,，\s]/)))
              }
              act={async () => {
                await run.start(
                  run.retry()?.body ?? {
                    site: site().trim(),
                    deviceIds: devices()
                      .split(/[,，\s]+/)
                      .filter(Boolean),
                    goal: goal().trim(),
                  },
                );
                if (run.active() || (run.record() && !run.retry())) {
                  trace.set(0);
                  go("巡检");
                }
              }}
            />
          )}
        </View>
      </View>
    </View>
  );
}

const deviceName = (f: Finding) =>
  f.deviceId + (typeof f.metrics.label === "string" ? " " + f.metrics.label : "");
const limits = (f: Finding) =>
  typeof f.metrics.threshold === "number" ? f.metrics.threshold : null;
function describe(f: Finding) {
  const points = samples(f.metrics, 1),
    last = points.at(-1)?.value,
    limit = limits(f);
  const sensor = String(f.metrics.sensor ?? "温度");
  if (last != null && limit !== null && last > limit) {
    const first = points[0];
    const period =
      points.at(-1)!.time - first.time === 3600000 && first.value !== null
        ? "过去一小时，" + sensor + "从 " + first.value + " °C 升至 "
        : sensor + "最新读数为 ";
    return (
      period +
      last +
      " °C，已超过 " +
      limit +
      " °C 的复检阈值。" +
      (pending()?.devices.includes(f.deviceId)
        ? thermal([f.deviceId])
          ? "建议优先安排无人机热成像复检。"
          : "建议优先安排无人机复检。"
        : "请核对本次复检记录。")
    );
  }
  const summary = deviceSummary(f.deviceId, f.summary, findings());
  if (summary) return summary;
  return (
    deviceName(f) +
    " · " +
    status[f.level] +
    "。" +
    (last == null ? "暂未提供温度采样。" : "最新" + sensor + "为 " + last + " °C。") +
    (f.level === "normal" ? "" : "请结合本次遥测记录和规程复核。")
  );
}
function overheated(f: Finding) {
  const value = samples(f.metrics, 1).at(-1)?.value;
  const limit = limits(f);
  return value != null && limit !== null && value > limit;
}
function headline(f: Finding) {
  return deviceName(f) + (overheated(f) ? "温度过高" : " · " + status[f.level]);
}
const ticket = () => run.events().findLast((e) => e.type === "approval.required")?.payload;
const orders = computed(
  () => run.report()?.workOrders ?? WorkOrder.array().safeParse(ticket()?.workOrders).data ?? [],
);
const thermal = (devices: string[]) =>
  devices.length > 0 &&
  devices.every((id) => orders().some((o) => o.deviceId === id && o.action.includes("热成像")));
const canDecide = () =>
  waitForDecision() &&
  run.received() === "open" &&
  !run.sending() &&
  !run.checking() &&
  !!pending()?.devices.length &&
  !!forSite() &&
  pending()!.devices.every((id) => ids().includes(id));
function ask(yes: boolean) {
  const item = pending();
  if (!item || !canDecide()) return;
  confirm.set({
    title: yes ? "确认派出无人机？" : "拒绝本次复检？",
    text: yes
      ? item.devices.length === 1
        ? "批准后将生成一条模拟派工记录。只对当前设备生效，不连接实体设备。"
        : "批准后将为下列设备生成模拟派工记录。仅在本次巡检生效，不连接实体设备。"
      : item.devices.length === 1 &&
          findings().some((f) => f.deviceId === item.devices[0] && overheated(f))
        ? "拒绝后保留超温记录，报告将标注未派工。"
        : "拒绝后保留异常记录，不会派出无人机。",
    targets: item.devices.map((id) => {
      const f = findings().find((f) => f.deviceId === id);
      return f ? deviceName(f) : id;
    }),
    yes: yes ? "确认批准" : "确认拒绝",
    act: () => void run.decide(item.approvalId, yes),
  });
}
function Review() {
  const devices = () =>
    pending()
      ?.devices.map((id) => {
        const f = findings().find((f) => f.deviceId === id);
        return f ? deviceName(f) : id;
      })
      .join("、");
  const acceptedText = () =>
    accepted()
      ? "审批已受理"
      : run.sending()
        ? "正在提交决定"
        : run.checking()
          ? "正在核对回执…"
          : canDecide()
            ? "允许派出无人机复检？"
            : "审批状态待核实";
  const result = () =>
    resolved()?.executed.length
      ? "决定已确认 · 模拟派工已执行 " + resolved()!.executed.join("、")
      : resolved()?.approved === false
        ? "决定已确认 · 拒绝，未派工"
        : resolved()?.approved === true
          ? "决定已确认 · 暂无成功派工记录"
          : "已有结论 " + coverage();
  return (
    <View
      role="group"
      accessibilityLabel="审批与回执"
      testID="review"
      style={{
        ...row,
        height: short() ? 63 : 69,
        gap: 12,
        paddingHorizontal: short() ? 13 : 14,
        marginBottom: short() ? 9 : 12,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: c().line,
        backgroundColor: c().canvas,
      }}
    >
      <View
        style={{
          ...center,
          width: 35,
          height: 35,
          borderRadius: 10,
          backgroundColor: waitForDecision() ? c().amberBg : c().greenBg,
        }}
      >
        <Icon
          name={waitForDecision() ? "drone" : "ok"}
          color={waitForDecision() ? c().amber : c().green}
          size={20}
        />
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Label
          text={waitForDecision() ? acceptedText() : phase()}
          size={13.5}
          spacing={-0.2}
          strong
          cut
        />
        <Label
          text={waitForDecision() ? devices() + " · 仅本次模拟任务" : result()}
          size={12}
          cut
          color={c().muted}
        />
      </View>
      {canDecide() ? (
        <View style={{ ...row, gap: 7 }}>
          <Action text="拒绝" style={{ minWidth: 54 }} act={() => ask(false)} />
          <Action
            text="批准复检"
            primary
            id="批准"
            style={{ minWidth: 78 }}
            act={() => ask(true)}
          />
        </View>
      ) : waitForDecision() ? (
        <Action
          plain={accepted()}
          text="核对回执"
          disabled={run.checking() || run.sending()}
          act={() => void run.verify()}
        />
      ) : (
        <Action
          text="查看报告"
          after="next"
          style={{ minWidth: 101 }}
          act={() => modal.set("巡检报告")}
        />
      )}
    </View>
  );
}
function Devices(p: { all?: boolean }) {
  const shown = () => (p.all ? findings() : findings().slice(0, 3));
  return (
    <View style={{ gap: 3 }}>
      {shown().map((f, i) => {
        const last = samples(f.metrics, 1).at(-1)?.value;
        return (
          <Action
            text={f.deviceId + " · 依据 " + f.evidenceChunkIds.length}
            plain
            act={() => evidence(f.deviceId)}
            style={{
              height: 58.75,
              paddingHorizontal: 9,
              gap: 9,
              backgroundColor: i === 0 ? c().tint : "transparent",
            }}
          >
            <View
              style={{
                ...center,
                width: 32,
                height: 32,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c().line,
                backgroundColor: c().paper,
              }}
            >
              <Icon name={f.metrics.label === "变压器" ? "bolt" : "box"} size={16} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Label text={deviceName(f)} size={13} cut />
              <Label text={f.summary || status[f.level]} cut size={11.5} color={c().muted} />
            </View>
            <Label
              text={last != null ? last + " °C" : String(f.metrics.reading ?? status[f.level])}
              size={12}
              color={levelColor(f.level)}
            />
          </Action>
        );
      })}
      {p.all &&
        missing().map((d) => (
          <Label
            text={
              d.id +
              " · " +
              d.label +
              " " +
              String(
                run
                  .events()
                  .findLast((e) => e.type === "node.failed" && e.payload.device_id === d.id)
                  ?.payload.reason ?? "",
              )
            }
            color={c().muted}
          />
        ))}
    </View>
  );
}
function Steps(p: { detail?: boolean; trace?: boolean }) {
  const steps = computed(() => {
    const log = run.events(),
      state = resolved();
    const end = terminal(log) ? log.at(-1) : null;
    const request = log.findLast((e) => e.type === "approval.required");
    const answer =
      state?.approved != null
        ? log.findLast(
            (e) =>
              e.type === "approval.resolved" &&
              (e.payload.approvalId ?? e.payload.approval_id) === state.id,
          )
        : null;
    const anomaly = count("critical") + count("warning");
    const warnings = count("warning");
    const summary =
      count("critical") === 1
        ? deviceName(main()) +
          (overheated(main()) ? "超温" : "高风险") +
          (warnings ? "，另有 " + warnings + " 台需关注" : "")
        : "高风险 " + count("critical") + " 台，关注 " + warnings + " 台";
    const dispatched = state?.executed.length;
    return [
      ["创建巡检", log[0], "已获取 " + ids().length + " 台设备清单"],
      [
        "采集与分析",
        log.find((e) => e.type === "plan.created"),
        !missing().length &&
        findings().some(
          (f) => samples(f.metrics, 1).length && procedureRefs(f).some((r) => r.quote),
        )
          ? "完成遥测检查和规程检索"
          : findings().length
            ? "已检查 " + findings().length + " 台设备，查阅 " + refs() + " 份资料"
            : "已创建检查计划",
      ],
      [
        anomaly ? "识别异常" : "判读设备",
        log.findLast((e) => e.type === "node.completed" && e.node === "inspector"),
        summary,
      ],
      [
        "请求审批",
        request,
        thermal(pending()?.devices ?? orders().map((o) => o.deviceId))
          ? "只允许本轮热成像复检"
          : "请求本轮无人机复检",
      ],
      // HTTP 受理没有独立的服务端时间，不把决定时间冒充为受理时间。
      ["审批已受理", accepted() || !!answer, "已记录本次决定"],
      [state?.approved ? "已确认批准" : "已确认拒绝", answer, "本次审批已结束"],
      [
        "模拟派工完成",
        dispatched
          ? log.findLast(
              (e) =>
                e.type === "tool.result" &&
                e.payload.tool === "dispatch_drone" &&
                e.payload.ok === true,
            )
          : null,
        run.report() && end?.type === "run.completed"
          ? "已生成报告"
          : (state?.executed.join("、") ?? ""),
      ],
      [
        state?.approved === false ? "未派工" : "巡检结束",
        dispatched && end?.type === "run.completed" ? null : end,
        run.report() ? "已生成报告" : phase(),
      ],
    ].flatMap(([name, event, note]) =>
      event && typeof event !== "string"
        ? [{ name: String(name), note: String(note), time: event === true ? "" : time(event.ts) }]
        : [],
    );
  });
  return (
    <View>
      {steps().map((s, i) => (
        <View style={{ ...row, gap: 11, paddingBottom: 21, alignItems: "flex-start" }}>
          {i < steps().length - 1 && (
            <View
              style={{
                position: "absolute",
                top: 18,
                left: 8,
                bottom: 0,
                width: 1,
                backgroundColor: c().line,
              }}
            />
          )}
          <View style={{ marginTop: 2 }}>
            <Icon
              name={s.name === "请求审批" && waitForDecision() ? "clock" : "ok"}
              color={s.name === "请求审批" && waitForDecision() ? c().amber : c().green}
              size={17}
            />
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Label text={s.name} size={13} line={p.trace ? 23.4 : 20.15} spacing={-0.195} strong />
            {p.detail && (
              <Label text={s.note} size={12} line={p.trace ? 22.2 : 21} color={c().muted} />
            )}
          </View>
          {!!s.time && <Label text={s.time} size={11} line={p.trace ? 19.8 : 17} color={c().sub} />}
        </View>
      ))}
    </View>
  );
}
function Detail(p: { sheet?: boolean }) {
  return (
    <View style={{ gap: 0 }}>
      {!p.sheet && (
        <View style={{ ...row, marginBottom: 19 }}>
          <Label text="巡检详情" grow strong />
          <Action text="收起详情" plain only icon="close" act={toggleDetails} />
        </View>
      )}
      <View style={row}>
        <Label text={key()} size={12} cut grow color={c().sub} />
        <View
          style={{
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: 6,
            backgroundColor: waitForDecision() ? c().amberBg : c().tint,
          }}
        >
          <Label size={12} text={phase()} color={waitForDecision() ? c().amber : c().muted} />
        </View>
      </View>
      <View
        style={{ paddingTop: 14, paddingBottom: 18, borderBottomWidth: 1, borderColor: c().line }}
      >
        <View style={row}>
          <Label text={coverage()} line={32.5} size={25} grow strong />
          <Label size={12} text="设备已检查" color={c().muted} />
        </View>
        <View style={{ ...row, gap: 4, marginTop: 11, marginBottom: 10 }}>
          {[...findings().map((f) => f.level), ...missing().map(() => "")].map((l) => (
            <View
              style={{
                height: 7,
                flex: 1,
                borderRadius: 2,
                backgroundColor:
                  l === "normal"
                    ? "#5ab790"
                    : l === "critical"
                      ? c().heat
                      : l === "warning"
                        ? "#e4b560"
                        : c().line,
              }}
            />
          ))}
        </View>
        <View style={{ ...row, justifyContent: "space-between", gap: 2 }}>
          {["critical", "warning", "normal"].map((l) => (
            <View style={{ ...row, gap: 5 }}>
              <View
                style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: levelColor(l) }}
              />
              <Label size={11.5} text={status[l] + " " + count(l)} color={c().muted} />
            </View>
          ))}
        </View>
        {!!missing().length && (
          <Label size={12} text={"暂无结论 " + missing().length} color={c().muted} />
        )}
      </View>
      <View style={{ ...row, marginTop: 15, marginBottom: p.sheet ? 5 : 20 }}>
        <Label
          text={count("critical") + count("warning") >= 3 ? "异常设备" : "重点设备"}
          grow
          strong
        />
        <Action
          plain
          text="查看全部"
          size={12}
          style={{ gap: 5, paddingHorizontal: 5 }}
          after="next"
          act={() => modal.set("设备清单")}
        />
      </View>
      <Devices />
      <View style={{ height: 1, backgroundColor: c().line, marginTop: 17, marginBottom: 17 }} />
      <View style={{ ...row, marginBottom: p.sheet ? 20 : 19 }}>
        <Label text="执行进度" grow strong />
        <Action
          text="详情"
          plain
          size={12}
          act={() => {
            hide();
            trace.set(1);
          }}
        />
      </View>
      <Steps />
      {!!orders().length && (
        <Action plain text={"工单 · " + orders().length} act={() => modal.set("巡检报告")} />
      )}
      {!!run.active() && !run.readonly() && !terminal(run.events()) && (
        <Action
          text="取消巡检"
          disabled={run.sending()}
          act={() =>
            confirm.set({
              text: "向服务提交取消请求？已执行的操作会保留。",
              act: () => void run.cancel(),
            })
          }
        />
      )}
    </View>
  );
}
function Trace() {
  return (
    <View>
      <View style={row}>
        <Label
          grow
          text="执行轨迹"
          size={short() ? 20 : 21}
          spacing={short() ? -0.6 : -0.63}
          line={short() ? 28 : 29.4}
          strong
        />
        <Label text={key()} size={12} color={c().muted} />
      </View>
      <View style={{ marginTop: 14 }}>
        <Label
          text={forSite() + "，第 " + run.record()?.attempt + " 次执行"}
          size={13}
          line={24.05}
          color={c().muted}
        />
      </View>
      <View style={{ marginTop: 20 }}>
        <Steps detail trace />
      </View>
      <View style={row}>
        <Action
          text="返回对话"
          size={14.5}
          style={{ paddingHorizontal: 10, height: 35.75 }}
          act={() => trace.set(0)}
        />
        <Action
          text={showTools() ? "折叠工具" : "展开工具"}
          act={() => showTools.set(!showTools())}
        />
      </View>
      {showTools() &&
        timeline(run.events(), true).map((e) => (
          <View style={{ gap: 4 }}>
            <Label
              text={
                "#" +
                e.seq +
                "    第 " +
                e.attempt +
                " 次执行    " +
                (e.node ?? "运行") +
                "    " +
                e.type +
                "    " +
                String(e.payload.device_id ?? e.payload.tool ?? "")
              }
              size={13}
              color={c().muted}
            />
            {e.type.startsWith("tool.") && <Label text={JSON.stringify(e.payload)} size={12} />}
          </View>
        ))}
    </View>
  );
}

function Bubble(p: { text: string }) {
  return (
    <View
      style={{
        alignSelf: "flex-end",
        maxWidth: "86%",
        paddingHorizontal: 17,
        paddingVertical: 11,
        borderRadius: 17,
        borderBottomRightRadius: 5,
        backgroundColor: c().tint,
        marginBottom: short() ? 17 : 23,
      }}
    >
      <Label text={p.text} line={25} />
    </View>
  );
}
function Speaker(p: { flora?: boolean }) {
  return (
    <View style={{ ...row, height: 25, gap: 8, marginBottom: 9, paddingBottom: 2 }}>
      <Icon name={p.flora ? "leaf" : "brand"} size={21} color={c().green} />
      <Label strong spacing={-0.21} text={p.flora ? "花语助手" : "巡检助手"} />
    </View>
  );
}
const replies = signal<Record<string, { q: string; a: string }[]>>({}),
  drafts = signal<Record<string, string>>({});
const runDraft = () => drafts()[key()] ?? "";
const fill = (s: string) => drafts.set({ ...drafts(), [key()]: s });
function followup() {
  const q = runDraft().trim(),
    f = main();
  if (!q || !run.record()) return;
  if (/新建|重新巡检/.test(q) && !run.active()) {
    newRun();
    return;
  }
  const a = /批准|拒绝|审批|派工/.test(q)
    ? phase() + "。请在审批区核实决定，聊天不会直接派工。"
    : /温度|复检|依据|风险/.test(q) && f
      ? describe(f)
      : "已有结论 " +
        coverage() +
        "，高风险 " +
        count("critical") +
        " 台，关注 " +
        count("warning") +
        " 台。" +
        phase() +
        "。";
  replies.set({ ...replies(), [key()]: [...(replies()[key()] ?? []), { q, a }] });
  fill("");
  trace.set(0);
}
const refs = () => new Set(findings().flatMap((f) => f.evidenceChunkIds)).size;
function Conversation() {
  const open = (procedure = false) => {
    if (main()) evidence(main().deviceId, procedure);
  };
  return (
    <View>
      <Bubble
        text={"检查" + forSite() + "的 " + ids().length + " 台设备，标出需要优先处理的异常。"}
      />
      <Speaker />
      <Action
        plain
        text={"已检查 " + findings().length + " 台设备，查阅 " + refs() + " 份资料"}
        act={() => trace.set(1)}
        style={{
          alignSelf: "flex-start",
          height: 21,
          marginBottom: short() ? 8 : 11,
          paddingHorizontal: 1,
          paddingTop: 2,
        }}
      >
        <Icon name="ok" color={c().green} size={15} />
        <Label
          text={"已检查 " + findings().length + " 台设备，查阅 " + refs() + " 份资料"}
          size={12.5}
          color={c().muted}
        />
        <Icon name="next" size={13} />
      </Action>
      {main() ? (
        <>
          <View style={{ marginBottom: short() ? 6 : 7 }}>
            <Label
              text={headline(main())}
              size={short() ? 20 : 21}
              spacing={short() ? -0.6 : -0.63}
              strong
              line={short() ? 28 : 29.4}
            />
          </View>
          <View style={{ ...row, flexWrap: "wrap", gap: 4 }}>
            <View style={{ maxWidth: "100%" }}>
              <Label text={describe(main())} line={26.825} size={14.5} />
            </View>
            {["1", "2"].map((n, i) => (
              <Action
                text={n}
                size={11}
                plain
                color={c().accent}
                style={{
                  width: 16,
                  height: 18,
                  paddingHorizontal: 0,
                  borderRadius: 5,
                  backgroundColor: c().soft,
                }}
                act={() => open(i === 1)}
              />
            ))}
          </View>
          <Chart item={main()} height={height()} />
          <View style={{ ...row, gap: 6, marginLeft: -6, paddingBottom: 2 }}>
            <Action
              plain
              text="遥测记录"
              style={{ paddingHorizontal: 7 }}
              icon="pulse"
              iconSize={14}
              size={12}
              act={() => open()}
            />
            <Action
              plain
              text={String(main()?.metrics.procedure ?? "巡检规程")}
              style={{ paddingHorizontal: 7 }}
              icon="file"
              iconSize={14}
              size={12}
              act={() => open(true)}
            />
            <Space />
            <Action
              plain
              text="全部设备"
              style={{ paddingHorizontal: 7 }}
              after="next"
              size={12}
              act={() => modal.set("设备清单")}
            />
          </View>
        </>
      ) : (
        <Label
          text={
            terminal(run.events())
              ? "本次没有可用的设备结论，请查看执行轨迹。"
              : "正在读取设备遥测数据，核对温度和负载记录…"
          }
          color={c().muted}
        />
      )}
      {!!run.evidenceError() && (
        <Action text={run.evidenceError() + " · 重试"} act={() => void run.loadEvidence()} />
      )}
      {(replies()[key()] ?? []).map((t) => (
        <View style={{ marginTop: 20 }}>
          <Bubble text={t.q} />
          <Speaker />
          <Label text={t.a} line={27} />
        </View>
      ))}
    </View>
  );
}
const offsets = new Map<string, number>();
let scroll: ScrollRef | undefined,
  follow = true;
function Feed(p: { id: string; children: JSX.Element }) {
  const name = p.id,
    y = offsets.get(name) ?? 0;
  follow = y === 0;
  return (
    <Scroll
      testID="messages"
      style={{ flex: 1 }}
      ref={(el) => {
        scroll = el;
      }}
      contentOffset={{ y }}
      onScroll={(e) => {
        offsets.set(name, e.offset.y);
        follow = e.offset.y + e.size.height >= e.contentSize.height - 36;
      }}
    >
      <View
        style={{ paddingHorizontal: gutter(), paddingTop: padTop(), paddingBottom: 22 }}
        onLayout={() => {
          if (follow && flora.busy() && page() === "花语") scroll?.scrollToEnd({ animated: false });
        }}
      >
        <View style={column()}>{p.children}</View>
      </View>
    </Scroll>
  );
}
function Composer(p: { chat?: boolean }) {
  let composing = false;
  const h = signal(0);
  const value = () => (p.chat ? flora.draft() : runDraft());
  const busy = () => (p.chat ? flora.busy() || flora.switching() : !run.record());
  const send = () => {
    if (!canSend(value(), composing, busy())) return;
    follow = true;
    if (p.chat) void flora.send(false);
    else followup();
    setTimeout(() => scroll?.scrollToEnd({ animated: false }), 40);
  };
  return (
    <View
      style={{
        paddingHorizontal: gutter(),
        paddingTop: short() ? 5 : 7,
        paddingBottom: short() ? 12 : height() >= 840 ? 22 : 17,
      }}
    >
      <View style={column()}>
        {!p.chat &&
          (waitForDecision() || terminal(run.events()) || resolved()?.approved != null) && (
            <Review />
          )}
        {p.chat && !!flora.message() && (
          <View style={row}>
            <Label text={flora.message()} size={12} grow color={c().muted} />
            {!flora.connected() && <Action text="重新连接" act={() => void flora.refresh()} />}
          </View>
        )}
        <View
          role="group"
          accessibilityLabel="输入区"
          testID="ask"
          style={{
            ...box(),
            borderRadius: 18,
            paddingTop: short() ? 10 : 12,
            paddingHorizontal: short() ? 10 : 12,
            paddingBottom: 10,
            boxShadow: "0 3px 13px #2730570c",
          }}
          focusWithinStyle={{ borderColor: c().sub }}
        >
          <Input
            multiline
            submitBehavior="submit"
            testID="draft"
            maxLength={2000}
            placeholder={p.chat ? "告诉我场合、预算和偏好…" : "追问巡检结果，或输入新的检查要求…"}
            style={{
              ...input(),
              borderWidth: 0,
              paddingHorizontal: 5,
              paddingVertical: 0,
              height: Math.max(short() ? 34 : 39, Math.min(h() + 4, 105)),
              lineHeight: 22,
            }}
            value={value()}
            onChange={(e) => (p.chat ? flora.draft.set(e.value) : fill(e.value))}
            onCompositionChange={(e) => {
              composing = e.composing;
            }}
            onContentSizeChange={(e) => h.set(e.size.height)}
            onSubmit={send}
          />
          <View style={{ ...row, gap: 5 }}>
            <Action
              text="更多操作"
              icon="plus"
              only
              act={() => modal.set("快捷操作")}
              style={{ width: 28, height: 28, borderRadius: 14 }}
            />
            <Action
              text={p.chat ? "花语助手" : "巡检助手"}
              size={12}
              plain
              icon={p.chat ? "leaf" : "inspect"}
              iconSize={15}
              after="down"
              act={() => modal.set("选择助手")}
            />
            <Space />
            {p.chat ? (
              <Engine />
            ) : (
              <Action
                text={forSite()}
                plain
                size={12}
                icon="box"
                after="down"
                iconSize={14}
                style={{ maxWidth: "38%" }}
                act={() => modal.set("设备清单")}
              />
            )}
            {p.chat && flora.busy() ? (
              <Action text="停止生成" primary only icon="stop" act={flora.stopChat} />
            ) : (
              <Action
                text="发送"
                primary
                only
                icon="up"
                iconSize={19}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  backgroundColor: value().trim() ? c().ctrl : c().muted,
                }}
                disabled={!value().trim() || busy()}
                act={send}
              />
            )}
          </View>
        </View>
      </View>
    </View>
  );
}
function Inspection() {
  return (
    <View style={{ flex: 1, flexDirection: "row" }}>
      <View role="group" accessibilityLabel="对话区" testID="talk" style={{ flex: 1, minWidth: 0 }}>
        {!!run.issue() && <Label text={run.issue()} color={c().red} />}
        {!!run.record()?.error && <Label text={run.record()?.error ?? ""} color={c().red} />}
        {run.record() ? (
          trace() ? (
            <Feed id={key() + ":trace"}>
              <Trace />
            </Feed>
          ) : (
            <Feed id={key()}>
              <Conversation />
            </Feed>
          )
        ) : (
          <View style={{ flex: 1, ...center }}>
            <Label text="正在核对巡检记录…" />
            {!run.active() && <Action text="返回新建巡检" act={() => go("新巡检")} />}
          </View>
        )}
        <Composer />
      </View>
      {wide() && details() && (
        <Scroll
          role="group"
          accessibilityLabel="巡检详情栏"
          testID="sideinfo"
          style={{ width: sideWidth(), borderLeftWidth: 1, borderColor: c().line }}
        >
          <View
            style={{
              paddingHorizontal: width() <= 1210 ? 15 : 19,
              paddingTop: 21,
              paddingBottom: 25,
            }}
          >
            <Detail />
          </View>
        </Scroll>
      )}
    </View>
  );
}
function Chat() {
  return (
    <View role="group" accessibilityLabel="对话区" testID="talk" style={{ flex: 1 }}>
      <Feed id={"flora-" + flora.engine()}>
        {!flora.turns().length && (
          <View style={{ gap: 13 }}>
            <Speaker flora />
            <Label text="这束花，想送给谁？" size={22} strong />
            <Label text="离线剧本按本轮用途推荐。服务重启会清空对话记忆。" color={c().muted} />
            <View style={wrap}>
              {["想给妈妈送生日礼物", "日常自用", "探望朋友"].map((q) => (
                <Action text={q} act={() => flora.draft.set(q)} />
              ))}
            </View>
          </View>
        )}
        {flora.turns().map((t, k) => (
          <View style={{ marginTop: k ? 20 : 0 }}>
            <Bubble text={t.question} />
            <Speaker flora />
            {!!t.thought && !t.text && !t.cards.length && (
              <Label text={t.thought} color={c().muted} />
            )}
            <Label text={t.text || t.cards[0]?.reason || ""} line={27} size={14.5} />
            {t.cards.map((card) => (
              <View
                role="group"
                accessibilityLabel="花束推荐"
                testID="flowerCard"
                style={{
                  marginTop: 19,
                  marginBottom: 14,
                  borderRadius: 15,
                  overflow: "hidden",
                  borderColor: c().line,
                  borderWidth: 1,
                }}
              >
                {card.items.map((item, i) => (
                  <View
                    style={{
                      flexDirection: "row",
                      borderTopWidth: i ? 1 : 0,
                      borderColor: c().line,
                    }}
                  >
                    {i === 0 && <Bouquet />}
                    <View style={{ flex: 1, paddingHorizontal: 18, paddingVertical: 16, gap: 6 }}>
                      <Label text={item.name} size={17} strong />
                      <Label text={item.typeLabel} size={13} color={c().muted} />
                      {i === 0 && <Label text={card.reason} size={13} color={c().muted} />}
                      <View style={{ ...wrap, marginTop: 7 }}>
                        <Label text={price(item.priceFen)} strong />
                        <Space />
                        {i === 0 && (
                          <Action
                            plain
                            text="推荐依据"
                            size={12}
                            disabled={!t.refs.length}
                            act={() => {
                              refTurn.set(k);
                              flora.source.set(null);
                              modal.set("推荐依据");
                            }}
                          />
                        )}
                        <Action
                          primary
                          text="模拟下单"
                          id="下单"
                          size={12}
                          style={{ minWidth: 68, height: 30, paddingHorizontal: 10, paddingTop: 2 }}
                          disabled={!!flora.purchase() || flora.orderBusy()}
                          act={() => {
                            flora.selection.set(item);
                            go("订单");
                          }}
                        />
                      </View>
                    </View>
                  </View>
                ))}
              </View>
            ))}
            {t.error && (
              <View style={wrap}>
                <Label text={t.error} color={c().red} />
                <Action text="放回输入框" act={() => flora.draft.set(t.question)} />
              </View>
            )}
          </View>
        ))}
        {!!flora.turns().length && (
          <View style={wrap}>
            <Action
              text="预算再低一点"
              size={12}
              style={{ borderRadius: 16 }}
              act={() => flora.draft.set("预算再低一点，150 元以内。")}
            />
            <Action text="创建养护计划" size={12} style={{ borderRadius: 16 }} act={carePlan} />
          </View>
        )}
      </Feed>
      <Composer chat />
    </View>
  );
}
const refTurn = signal(0);
function carePlan() {
  go("订单");
  if (!flora.taskId()) void flora.updateCare("new");
}
const shopRow = () => ({
  ...row,
  gap: 15,
  paddingTop: 18,
  paddingBottom: 20,
  borderBottomWidth: 1,
  borderColor: c().line,
});
function Stamp(p: { icon: "leaf" | "bag" }) {
  return (
    <View
      style={{ ...center, width: 35, height: 35, borderRadius: 10, backgroundColor: c().greenBg }}
    >
      <Icon name={p.icon} color={c().green} />
    </View>
  );
}
function Care() {
  const task = flora.care;
  const running = () => ["running", "queued"].includes(task()?.status ?? "");
  return (
    <View style={{ gap: 3 }}>
      <Label text="养护任务" size={17} spacing={-0.255} line={24.65} strong />
      {task() ? (
        <View style={shopRow()}>
          <Stamp icon="leaf" />
          <View style={{ flex: 1, gap: 6 }}>
            <Label
              text={task()?.result?.title || task()?.taskNo || "养护方案"}
              strong
              spacing={-0.21}
              line={21.7}
            />
            <Label
              text={
                task()?.status === "completed" && task()?.result
                  ? "示例计划共 " + task()!.result!.sections.length + " 步"
                  : status[task()!.status] +
                    " · " +
                    task()!.progress +
                    "%" +
                    (task()?.result ? " · 共 " + task()!.result!.sections.length + " 步" : "")
              }
              color={c().muted}
              size={12}
            />
            {!!task()?.failReason && <Label text={task()?.failReason ?? ""} color={c().red} />}
          </View>
          {task()?.result && (
            <Action
              text={task()?.status === "archived" ? "已保存 · 查看" : "查看计划"}
              size={14}
              style={{ height: 35, paddingHorizontal: 10 }}
              act={() => modal.set("养护计划")}
            />
          )}
          {running() ? (
            <Action
              text="取消任务"
              disabled={flora.careBusy()}
              act={() => void flora.updateCare("cancel")}
            />
          ) : (
            task()?.status !== "completed" && (
              <Action
                text="生成养护方案"
                disabled={flora.careBusy()}
                act={() => void flora.updateCare("new")}
              />
            )
          )}
        </View>
      ) : (
        <View
          style={{
            ...row,
            backgroundColor: c().tint,
            borderRadius: 10,
            paddingHorizontal: 15,
            paddingVertical: 10,
          }}
        >
          <Label
            text="暂无任务。可从花语推荐卡创建一份养护计划。"
            color={c().muted}
            size={13}
            grow
          />
          <Action
            plain
            id="生成养护方案"
            text={narrow() ? "生成方案" : "生成养护方案"}
            size={12}
            disabled={flora.careBusy() || !!flora.taskId()}
            act={() => void flora.updateCare("new")}
          />
        </View>
      )}
      {!!flora.taskError() && <Label text={flora.taskError()} color={c().red} />}
      {!!flora.taskId() && (!task() || running() || !!flora.taskError()) && (
        <Action
          text="恢复进度"
          disabled={flora.careBusy()}
          act={() => void flora.updateCare("get")}
        />
      )}
    </View>
  );
}
function Plan() {
  const task = flora.care;
  return (
    <View style={{ gap: 12 }} selectable>
      <Label
        text={(task()?.taskNo ?? "") + " · " + (status[task()?.status ?? ""] ?? "")}
        color={c().muted}
      />
      {task()?.result?.sections.map((s) => (
        <DataRow label={s.heading} value={s.body} />
      ))}
      {!!flora.taskError() && <Label text={flora.taskError()} color={c().red} />}
      {task()?.status === "completed" && (
        <Action
          text="确认归档"
          primary
          disabled={flora.careBusy()}
          act={async () => {
            await flora.updateCare("confirm");
            if (modal() === "养护计划" && task()?.status === "archived") hide();
          }}
        />
      )}
    </View>
  );
}
function Orders() {
  return (
    <>
      <View style={{ gap: 3 }}>
        <View style={{ ...row, height: 24.65 }}>
          <Label text="沙箱订单" strong size={17} spacing={-0.255} line={24.65} grow />
          <Action
            plain
            only
            icon={flora.orderBusy() ? "clock" : "refresh"}
            disabled={flora.orderBusy()}
            text={flora.orderBusy() ? "读取中" : "刷新"}
            act={() => void flora.checkout("list")}
          />
        </View>
        {flora.selection() && (
          <View style={{ ...box(), padding: 16, gap: 10 }}>
            <Label
              text={flora.selection()!.name + "  " + price(flora.selection()!.priceFen)}
              strong
            />
            <View style={wrap}>
              {flora.purchase() ? (
                <Action
                  text="重试同一订单"
                  primary
                  disabled={flora.orderBusy()}
                  act={() => void flora.checkout("buy", undefined, flora.purchase()!.body.channel)}
                />
              ) : (
                (["wechat", "alipay"] as const).map((c) => (
                  <Action
                    primary
                    disabled={flora.orderBusy()}
                    text={c === "wechat" ? "微信下单" : "支付宝下单"}
                    act={() => void flora.checkout("buy", undefined, c)}
                  />
                ))
              )}
              <Action
                text="放弃本次下单"
                disabled={flora.orderBusy()}
                act={() => {
                  flora.selection.set(null);
                  flora.purchase.set(null);
                }}
              />
            </View>
          </View>
        )}
        {!flora.orderBusy() && !flora.orderList().length && !flora.selection() && (
          <Label text="可从花语推荐卡选择商品。" />
        )}
        {flora.orderList().map((o) => (
          <View style={shopRow()}>
            <Stamp icon="bag" />
            <View style={{ flex: 1, gap: 6 }}>
              <Label text={o.flowerName} strong spacing={-0.21} line={21.7} />
              <Label
                text={
                  "订单 #" +
                  o.orderNo +
                  " · " +
                  price(o.amountFen) +
                  (o.status === "closed" ? " · 已关闭" : "")
                }
                size={12}
                color={c().muted}
              />
            </View>
            <View style={wrap}>
              {o.status === "created" && (
                <Action
                  text="进入收银台"
                  disabled={flora.orderBusy()}
                  act={() => void flora.checkout("cashier", o)}
                />
              )}
              {o.status === "paid" && (
                <>
                  <Action
                    plain
                    only
                    icon="replay"
                    text="重放沙箱回调"
                    disabled={flora.orderBusy()}
                    act={() => void flora.checkout("notify", o)}
                  />
                  <View
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 1,
                      borderRadius: 6,
                      backgroundColor: c().greenBg,
                    }}
                  >
                    <Label text="模拟已支付" size={12} line={19.8} color={c().green} />
                  </View>
                </>
              )}
              {(o.status === "created" || o.status === "paying") && (
                <Action
                  plain
                  text="关闭订单"
                  disabled={flora.orderBusy()}
                  act={() => void flora.checkout("close", o)}
                />
              )}
              {o.status === "paying" && (
                <Action
                  text="模拟支付"
                  primary
                  size={14}
                  style={{ minWidth: 76, height: 33, paddingHorizontal: 10 }}
                  disabled={flora.orderBusy()}
                  act={() => void flora.checkout("notify", o)}
                />
              )}
            </View>
          </View>
        ))}
        {!!flora.orderInfo() && flora.orderInfo() !== "沙箱支付成功" && (
          <Label
            text={flora.orderInfo()}
            color={flora.orderInfo().startsWith("重复回调") ? c().green : c().red}
          />
        )}
        {(!!flora.selection() || !flora.orderList().length) && (
          <Label
            text="模拟收银，不产生实际扣款。服务重启后订单和下单去重记录会丢失。"
            color={c().muted}
            size={13}
          />
        )}
      </View>
    </>
  );
}

function DataRow(p: { label: string; value: string }) {
  return (
    <View
      style={{ ...row, paddingVertical: 11, borderBottomWidth: 1, borderColor: c().line, gap: 14 }}
    >
      <Label text={p.label} size={13} line={20.15} color={c().muted} />
      <Text
        style={{
          fontFamily: font,
          fontSize: 13,
          lineHeight: 20.15,
          textAlign: "right",
          flex: 1,
          color: c().ink,
        }}
      >
        {p.value}
      </Text>
    </View>
  );
}
function Evidence() {
  const f = target();
  if (!f) return <Label text="暂无结论" />;
  const points = samples(f.metrics, 1),
    last = points.at(-1)?.value,
    limit = limits(f);
  const refs = procedureRefs(f);
  const expanded = signal(false);
  const telemetry = () => modal() === "遥测记录";
  return (
    <View selectable>
      <Label
        text={
          telemetry()
            ? "本地模拟采样 · " + forSite() + " " + f.deviceId
            : "本地演示规程 · " + (f.metrics.procedureTitle ?? deviceName(f))
        }
        color={c().muted}
        size={13.5}
        line={23.625}
      />
      <View style={{ marginTop: 23, marginBottom: 7 }}>
        <Label
          text={telemetry() ? "关键读数" : thermal([f.deviceId]) ? "热成像复检条件" : "规程依据"}
          strong
          line={21.7}
        />
      </View>
      {telemetry() ? (
        <View>
          {points.length >= 2 &&
            points.at(-1)!.time - points[0].time === 3600000 &&
            points[0].value !== null && (
              <DataRow label="一小时前" value={points[0].value.toFixed(1) + " °C"} />
            )}
          <DataRow
            label="最新读数"
            value={last != null ? last + " °C" : String(f.metrics.reading ?? "无采样")}
          />
          {limit != null && last != null && last > limit && (
            <DataRow label="超出阈值" value={Number((last - limit).toFixed(2)) + " °C"} />
          )}
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          {!refs.length && <Label text="未引用规程" />}
          {refs.map(({ id, quote }) => (
            <View
              style={{
                paddingVertical: 13,
                paddingHorizontal: 15,
                borderRadius: 10,
                backgroundColor: c().tint,
              }}
            >
              {id !== f.metrics.procedure && <Label text={id.split("#").join(" / ")} strong />}
              <Label text={quote ?? "暂未提供原文"} size={13} line={22.1} color={c().muted} />
            </View>
          ))}
        </View>
      )}
      <View style={{ marginTop: 23, gap: 7 }}>
        <Label text="引用位置" strong line={21.7} />
        <Label text={key() + " · " + headline(f)} color={c().muted} size={13.5} line={23.625} />
        <Action
          style={{
            justifyContent: "space-between",
            height: 46,
            marginTop: 2,
            borderRadius: 10,
            borderColor: c().line,
          }}
          size={13.5}
          strong
          text={telemetry() ? "查看规程依据" : "核对原始读数"}
          after="next"
          act={() => evidence(f.deviceId, telemetry())}
        />
        {telemetry() && (
          <Action
            plain
            style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
            size={12}
            text={expanded() ? "收起采样详情" : "采样详情"}
            after={expanded() ? "down" : "next"}
            act={() => expanded.set(!expanded())}
          />
        )}
        {telemetry() && expanded() && limit != null && (
          <DataRow label="阈值" value={limit + " °C"} />
        )}
        {telemetry() && expanded() && <Label text={describe(f)} />}
        {telemetry() &&
          Array.isArray(f.metrics.anomalies) &&
          f.metrics.anomalies.map(
            (a) =>
              typeof a?.detail === "string" && (
                <Label text={a.detail} size={13} color={c().muted} />
              ),
          )}
        {telemetry() &&
          expanded() &&
          run
            .events()
            .filter((e) => e.type === "evidence.attached" && e.payload.device_id === f.deviceId)
            .map((e) => (
              <Label
                text={"事件 #" + e.seq + " · 第 " + e.attempt + " 次执行"}
                size={12}
                color={c().sub}
              />
            ))}
      </View>
    </View>
  );
}
function Report() {
  const saving = signal(false),
    message = signal("");
  async function save() {
    if (saving() || !run.report() || run.readonly()) return;
    const id = key();
    saving.set(true);
    message.set("");
    try {
      const path = await exportReport(await run.python(), id);
      message.set("报告已保存到 " + path);
    } catch (e) {
      message.set("导出失败，请核对本地服务与演示目录。" + String(e));
    } finally {
      saving.set(false);
    }
  }
  return (
    <View selectable>
      <Label text={title() + " · " + key()} color={c().muted} size={13.5} line={23.625} />
      <DataRow label="设备覆盖" value={coverage()} />
      <DataRow
        label="高风险"
        value={
          findings()
            .filter((f) => f.level === "critical")
            .map(deviceName)
            .join("、") || (missing().length ? "暂无结论" : "无")
        }
      />
      <DataRow
        label="审批结果"
        value={
          resolved()?.approved === true
            ? "已批准"
            : resolved()?.approved === false
              ? "已拒绝"
              : ticket()
                ? phase()
                : "无审批申请"
        }
      />
      <DataRow label="模拟派工设备数" value={String(resolved()?.executed.length ?? 0)} />
      {!!resolved()?.note && <Label text={resolved()?.note ?? ""} />}
      <View style={{ marginTop: 22, marginBottom: 20.9 }}>
        <Label text="执行记录" strong line={21.7} />
      </View>
      <Steps detail />
      <View style={wrap}>
        {!!run.report() && !run.readonly() && (
          <Action
            primary
            icon="download"
            size={13.5}
            style={{ paddingHorizontal: 10, height: 32.25 }}
            text={saving() ? "正在导出" : "导出报告"}
            disabled={saving()}
            act={() => void save()}
          />
        )}
        <Action text="查看设备清单" act={() => modal.set("设备清单")} />
      </View>
      {!!message() && <Label text={message()} size={13} />}
      <DataRow
        label="风险分布"
        value={
          "高风险 " +
          count("critical") +
          " · 关注 " +
          count("warning") +
          " · 正常 " +
          count("normal")
        }
      />
      {run.report() && (
        <DataRow label="计划覆盖率" value={Math.round(run.report()!.coverage * 100) + "%"} />
      )}
      {resolved()?.approved != null && (
        <DataRow label="回执" value={"决定已确认 · " + (resolved()?.approved ? "批准" : "拒绝")} />
      )}
      <DataRow label="已派工设备" value={resolved()?.executed.join("、") || "暂无成功派工记录"} />
      <Label
        text={run.report()?.notes ?? (run.report() ? "已生成报告" : "暂未收到最终报告")}
        color={c().muted}
      />
      <Label text={"工单 · " + orders().length} strong />
      {orders().map((o) => (
        <View style={{ gap: 4 }}>
          <Label text={o.deviceId + " · " + o.title + " · " + status[o.status]} />
          <Label text={o.action} size={13} color={c().muted} />
        </View>
      ))}
    </View>
  );
}
function SwitchEngine() {
  return (
    <View style={{ gap: 14 }}>
      <Label text={"花语引擎 · " + flora.title()} strong />
      <Label
        text="切换后原服务的进程内记忆会丢失，未发草稿按引擎分开保留。巡检、养护和订单继续运行。"
        color={c().muted}
      />
      <Action
        text={flora.engine() === "ts" ? "切换到 Go" : "切换到 TypeScript"}
        disabled={flora.busy() || flora.switching()}
        act={() =>
          confirm.set({
            text: "确认切换花语服务并开始新对话？原服务的内存历史不会迁移。",
            act: () => void flora.switchEngine(),
          })
        }
      />
    </View>
  );
}
function Options() {
  return (
    <View style={{ gap: 10 }}>
      {modal() === "搜索巡检" ? (
        <>
          <Input
            testID="query"
            autoFocus
            value={query()}
            placeholder="按站点、任务名称或编号查找"
            style={input()}
            onChange={(e) => query.set(e.value)}
          />
          <Recents search />
        </>
      ) : modal() === "工作台设置" ? (
        <>
          <Label text={run.online() ? "巡检服务在线" : "巡检服务待连接"} />
          <Label text={flora.connected() ? "花语服务在线" : "花语服务待连接"} />
          <Action
            text="重新连接"
            act={() => {
              void run.python().catch((e) => run.issue.set(String(e)));
              void flora.refresh();
            }}
          />
          <Action text="切换明暗主题" act={flip} />
          <SwitchEngine />
        </>
      ) : modal() === "花语引擎" ? (
        <SwitchEngine />
      ) : modal() === "选择助手" ? (
        <>
          <Action
            text="设备巡检"
            act={() => go(run.record() || run.active() ? "巡检" : "新巡检")}
          />
          <Action text="花语助手" act={() => go("花语")} />
        </>
      ) : page() === "花语" ? (
        <>
          <Action
            text="降低预算"
            act={() => {
              hide();
              flora.draft.set("预算再低一点，150 元以内。");
            }}
          />
          <Action text="创建养护计划" act={carePlan} />
          <Action
            text="清空对话"
            disabled={flora.busy() || flora.switching()}
            act={() => {
              flora.clearChat();
              hide();
            }}
          />
        </>
      ) : (
        <>
          <Action text="新建巡检" disabled={!!run.active()} act={newRun} />
          <Action text="查看设备" act={() => modal.set("设备清单")} />
          <Action
            text="追问处置依据"
            act={() => {
              fill("为什么需要复检？");
              hide();
            }}
          />
        </>
      )}
    </View>
  );
}
function Sources() {
  const turn = () => flora.turns()[refTurn()];
  return (
    <View>
      <Label text="本轮使用的示例资料" size={13.5} line={23.625} color={c().muted} />
      <View>
        {turn()?.refs.map((r) => (
          <Action
            plain
            text={"依据 · " + r.source}
            act={() => void flora.inspect(r)}
            style={{ height: undefined, paddingHorizontal: 0 }}
          >
            <View style={{ flex: 1 }}>
              <DataRow label={r.source} value={r.quote} />
            </View>
          </Action>
        ))}
        {turn()
          ?.cards.flatMap((card) => card.items)
          .map((item) => (
            <View>
              <DataRow label="在售目录" value={item.name} />
              <DataRow label="标价" value={price(item.priceFen)} />
            </View>
          ))}
      </View>
      {flora.source() && (
        <>
          <Label text={flora.source()?.source ?? ""} strong />
          <Label
            text={"可信度 " + flora.source()?.credibility + "%"}
            color={(flora.source()?.credibility ?? 0) < 80 ? c().amber : c().green}
          />
          <Label text={flora.source()?.quote ?? ""} line={25} />
          <Label text={flora.source()?.analyzedAt ?? ""} color={c().sub} />
        </>
      )}
      {!!flora.message() && <Label text={flora.message()} color={c().muted} />}
    </View>
  );
}
function Prompt() {
  return (
    <View>
      <Label text={confirm()?.text ?? ""} color={c().muted} size={13.5} line={23.625} />
      {confirm()?.targets && (
        <View>
          <DataRow label="站点" value={forSite()} />
          <DataRow label="复检目标" value={confirm()?.targets?.join("、") ?? ""} />
          <DataRow
            label="检查方式"
            value={thermal(pending()?.devices ?? []) ? "无人机热成像" : "无人机复核（模拟）"}
          />
        </View>
      )}
      <View style={{ ...row, marginTop: 22, justifyContent: "flex-end" }}>
        <Action
          plain
          size={13.5}
          color={c().ink}
          style={{ height: 34.25, paddingHorizontal: 15, paddingTop: 0.75 }}
          text="返回"
          act={hide}
        />
        <Action
          text={confirm()?.yes ?? "确认"}
          id="确认"
          primary
          style={{ minWidth: 84, height: 34.25, paddingHorizontal: 15, paddingTop: 0.75 }}
          size={13.5}
          act={() => {
            const choice = confirm();
            confirm.set(null);
            modal.set("");
            choice?.act();
          }}
        />
      </View>
    </View>
  );
}
function Popup() {
  const nav = () => !confirm() && modal() === "导航";
  const sheet = () =>
    !confirm() &&
    ["巡检详情", "设备清单", "遥测记录", "巡检规程", "巡检报告", "推荐依据"].includes(modal());
  const name = () =>
    confirm()
      ? (confirm()?.title ?? "请确认")
      : modal() === "巡检规程"
        ? String(target()?.metrics.procedure ?? modal())
        : modal();
  return (
    <Dialog
      animation="none"
      onCancel={hide}
      autoFocus={false}
      accessibilityLabel={name()}
      backdropStyle={{
        backgroundColor: dark() ? "#02020888" : "#10121d45",
        backdropFilter: "blur(2px)",
      }}
      style={{
        width: nav() ? railWidth() : sheet() ? 425 : 450,
        maxWidth: "100%",
        height: nav() || sheet() ? "100%" : undefined,
        marginVertical: nav() || sheet() ? 0 : "auto",
        maxHeight: nav() || sheet() ? "100%" : "88%",
        alignSelf: nav() ? "flex-start" : sheet() ? "flex-end" : "center",
        backgroundColor: c().paper,
        borderRadius: nav() || sheet() ? 0 : 17,
        borderWidth: nav() || sheet() ? 0 : 1,
        borderLeftWidth: nav() ? 0 : 1,
        borderColor: sheet() ? c().line : c().edge,
      }}
    >
      {nav() ? (
        <Rail />
      ) : (
        <View
          role="group"
          accessibilityLabel="操作面板"
          testID="popup"
          style={{ flexShrink: 1, height: sheet() ? "100%" : undefined }}
        >
          <View
            style={{
              ...row,
              height: 62,
              paddingHorizontal: sheet() ? 21 : 20,
              paddingTop: sheet() ? 0 : 5,
              borderBottomWidth: sheet() ? 1 : 0,
              borderColor: c().line,
            }}
          >
            <Label text={name()} strong grow size={17} spacing={-0.255} line={24.65} />
            <Action text="关闭" id="close" plain only icon="close" act={hide} />
          </View>
          <Scroll style={{ flexShrink: 1 }}>
            <View
              style={{ paddingHorizontal: 21, paddingTop: sheet() ? 21 : 5, paddingBottom: 22 }}
            >
              {confirm() ? (
                <Prompt />
              ) : modal() === "巡检详情" ? (
                <Detail sheet />
              ) : modal() === "设备清单" ? (
                <Devices all />
              ) : modal() === "遥测记录" || modal() === "巡检规程" ? (
                <Evidence />
              ) : modal() === "巡检报告" ? (
                <Report />
              ) : modal() === "养护计划" ? (
                <Plan />
              ) : modal() === "新建巡检" ? (
                <NewRun />
              ) : modal() === "推荐依据" ? (
                <Sources />
              ) : (
                <Options />
              )}
            </View>
          </Scroll>
        </View>
      )}
    </Dialog>
  );
}
function App() {
  setColorScheme("light");
  const leave = () => {
    shutdown();
    Application.quit();
  };
  const close = () => {
    if (
      run.active() ||
      run.creating() ||
      flora.busy() ||
      flora.orderBusy() ||
      ["queued", "running"].includes(flora.care()?.status ?? "")
    )
      confirm.set({
        text: "退出将停止自启服务，活动巡检和养护需重开续跑。内存对话及沙箱订单会丢失。",
        act: leave,
      });
    else leave();
  };
  cleanup(Application.on("quitRequest", close));
  cleanup(Application.on("quit", shutdown));
  void run.restore().then(() => {
    if (run.active()) go("巡检");
  });
  void flora.restoreCare();
  void run.python().catch(() => run.issue.set("巡检服务不可用，请检查 Python 环境"));
  void flora.boot();

  return (
    <Window
      id="main"
      title="Agent Hub · 巡检工作台"
      defaultSize={{ width: 1366, height: 900 }}
      minSize={{ width: 560, height: 470 }}
      closeOnPress={false}
      onClosePress={close}
    >
      <View
        style={{ flex: 1, flexDirection: "row", backgroundColor: c().paper }}
        onLayout={(e) => {
          width.set(e.bounds.size.width);
          height.set(e.bounds.size.height);
          if (!narrow() && modal() === "导航") hide();
        }}
        onKeyDown={(e) => {
          if (e.isComposing || e.repeat || confirm() || modal() || !e.modifiers.control) return;
          if (e.key === "1") go(run.active() || run.record() ? "巡检" : "新巡检");
          if (e.key === "2") go("花语");
          if (e.key.toLowerCase() === "k") search();
        }}
      >
        {!narrow() && !closed() && <Rail />}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Top />
          {page() === "巡检" ? (
            <Inspection />
          ) : page() === "花语" ? (
            <Chat />
          ) : (
            <Scroll style={{ flex: 1 }}>
              <View style={{ paddingHorizontal: gutter() }}>
                <View
                  role="group"
                  accessibilityLabel={page() === "订单" ? "任务与订单列表" : "巡检表单"}
                  testID={page() === "订单" ? "checkout" : "form"}
                  style={{
                    ...column(),
                    paddingVertical: 36,
                    maxWidth: page() === "订单" ? 750 : 620,
                    gap: 24,
                  }}
                >
                  {page() === "新巡检" ? (
                    <NewRun />
                  ) : (
                    <>
                      <View style={row}>
                        <Label text="任务与订单" size={22} spacing={-0.33} grow strong />
                        <Action
                          icon="leaf"
                          text="花语助手"
                          size={14}
                          style={{ height: 35, paddingHorizontal: 10, paddingBottom: 2 }}
                          act={() => go("花语")}
                        />
                      </View>
                      <Care />
                      <Orders />
                    </>
                  )}
                </View>
              </View>
            </Scroll>
          )}
        </View>
        {(!!modal() || !!confirm()) && <Popup />}
      </View>
    </Window>
  );
}
mount(App);
