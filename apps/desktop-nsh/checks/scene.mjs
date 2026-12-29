// 原型验收数据。仅对测试窗口拦截网络，不随应用导入。
const curves = [
  [
    58, 59, 60, 59, 58, 58, 61, 62, 63, 62, 64, 63, 64, 67, 67, 69, 68, 70, 70, 75, 76, 78, 81, 80,
    82, 87, 89, 87, 89, 91, 92.6,
  ],
  [
    48, 46, 46, 47, 46, 46, 48, 49, 50, 51, 50, 51, 52, 53, 51, 52, 53, 52, 52, 54, 53, 56, 55, 56,
    58, 59, 58, 63, 71, 80, 92.6,
  ],
  [
    55, 50, 54, 51, 55, 47, 46, 46, 41, 41, 44, 40, 41, 41, 40, 42, 46, 48, 52, 54, 53, 49, 51, 56,
    51, 50, 51, 52, 58, 65, 92.6,
  ],
];
// 固定到验收开始时的 UTC 日，保留原型的时分和“昨天”的日历关系。
const ts = (process.env.AH_TEST_DAY || new Date().toISOString().slice(0, 10)) + "T14:32:00Z",
  runId = "RUN-128",
  approvalId = runId + ":approval:1";
const ids = Array.from({ length: 12 }, (_, i) => "A-" + String(i + 1).padStart(2, "0"));
const input = { site: "江北配电站", goal: "午间例行巡检", deviceIds: ids };
const record = {
  runId,
  kind: "inspection",
  status: "running",
  input,
  attempt: 1,
  fencingToken: 1,
  cancelRequested: false,
  createdAt: ts,
  updatedAt: ts,
};
const evidenceChunkIds = ["遥测记录", "巡检规程 §4.2"];
const workOrders = [
  { deviceId: "A-03", title: "开关柜超温", action: "无人机热成像", status: "draft" },
];
const findings = ids.map((deviceId, i) => ({
  deviceId,
  level: i === 2 ? "critical" : i < 2 ? "warning" : "normal",
  summary: ["负载偏高", "湿度偏高", "柜内温度过高"][i] ?? "正常",
  evidenceChunkIds,
  metrics: {},
}));
const rows = findings.map((f, i) => ({
  ...f,
  metrics: {
    label: i === 0 ? "变压器" : "开关柜",
    reading: i === 0 ? "86%" : i === 1 ? "74%" : undefined,
    procedure: "巡检规程 §4.2",
    procedureTitle: "配电设备温升复核",
    telemetrySource: "遥测记录",
    quotes: {
      "巡检规程 §4.2":
        "柜内温度超过 85 °C 时，标记为高风险并提交复检申请。获得当次授权后方可派出无人机。",
    },
    ...(i === 2
      ? {
          sensor: "柜内温度",
          threshold: 85,
          points: curves.flatMap((curve, k) =>
            curve.flatMap((v, j) => {
              const minutes = (30 - j) * [2, 12, 48][k];
              return k && minutes <= [0, 60, 360][k]
                ? []
                : [[new Date(Date.parse(ts) - minutes * 60000).toISOString(), v]];
            }),
          ),
        }
      : {}),
  },
}));
const frame = (e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n";
let seq = 0;
const evt = (type, payload = {}, node = "inspector") =>
  frame({ runId, type, payload, node, seq: ++seq, ts, attempt: 1 });
const log =
  evt("run.started") +
  evt("plan.created", {}, "planner") +
  rows
    .map(
      (f) =>
        evt("evidence.attached", { device_id: f.deviceId, chunk_ids: evidenceChunkIds }) +
        evt("node.completed", { device_id: f.deviceId, level: f.level }),
    )
    .join("") +
  evt("approval.required", { approvalId, devices: ["A-03"], workOrders }, "reporter");
const end =
  evt("approval.resolved", { approvalId, approved: true }, "reporter") +
  evt(
    "tool.called",
    { tool: "dispatch_drone", args: { device_id: "A-03", approval_id: approvalId } },
    "reporter",
  ) +
  evt("tool.result", { tool: "dispatch_drone", ok: true }, "reporter") +
  evt("run.completed");
const evidence = {
  id: "ev-purchase-01",
  source: "购买历史",
  sourceKind: "purchase_history",
  credibility: 90,
  quote: "粉白色花束",
  analyzedAt: ts,
};
const preference = {
  ...evidence,
  id: "ev-preference-01",
  sourceKind: "preference_survey",
  source: "偏好记录",
  quote: "浅色、淡香",
};
const chat = [
  { type: "token", text: "我会选一束粉白郁金香。你上次选了淡粉色，她也提过喜欢香味淡一些的花。" },
  {
    type: "card",
    payload: {
      scene: "gift",
      title: "鲜花",
      reason: "浅色包装，附手写贺卡",
      items: [
        {
          id: "f",
          name: "晨雾郁金香",
          priceFen: 19800,
          typeLabel: "12 枝郁金香，搭配白色洋桔梗",
          emoji: "",
        },
      ],
      evidenceRefs: [preference, evidence].map((r) => ({ evidenceId: r.id, label: r.source })),
    },
  },
  { type: "evidence", evidence: preference },
  { type: "evidence", evidence },
  { type: "done", replyId: "a" },
]
  .map(frame)
  .join("");
export {
  record,
  runId,
  approvalId,
  input,
  log,
  end,
  rows,
  workOrders,
  findings,
  evidence,
  preference,
  chat,
  ts,
};
