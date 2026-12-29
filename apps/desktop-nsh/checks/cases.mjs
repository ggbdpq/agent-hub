// 每个状态共用同一对 HTML 和 UIA 断言。同名组件通过标识配对，区域不作遮罩。
export const sizes = [
  [1366, 900],
  [1102, 812],
  [800, 720],
];
export const regions = {
  rail: ".rail",
  top: ".top",
  talk: ".talk",
  sideinfo: ".sideinfo",
  review: ".review",
  ask: ".ask",
  draft: "#draft",
  chart: ".sensor",
  plot: ".plot",
  popup: "dialog[open]",
  flowerCard: ".flora",
  checkout: ".checkout",
  批准: ".review .primary",
  拒绝: ".review .border",
  确认: "dialog[open] .primary",
  发送: "#send",
  下单: ".flowerBody .primary",
  报告: ".review .border",
  支付: ".shoprow .primary",
};
export function plan(width, height, approve = true) {
  const narrow = width <= 900,
    wide = width >= 1150;
  const cases = [],
    setup = [];
  for (const [site, goal, ids] of [
    ["东湖配电站", "周末专项巡检", "C-04"],
    ["江北配电站", "早班温度复核", "A-05"],
    ["滨海配电站", "主变压器巡检", "B-02"],
    [
      "江北配电站",
      "午间例行巡检",
      Array.from({ length: 12 }, (_, i) => "A-" + String(i + 1).padStart(2, "0")).join(","),
    ],
  ]) {
    if (setup.length) setup.push("wait:查看报告", "!nav", "新建巡检");
    setup.push("site=" + site, "devices=" + ids, "goal=" + goal, "发起巡检");
  }
  setup.push("wait:批准复检", "wait:92.6");
  const frame = ["top", ...(narrow ? [] : ["rail"])],
    base = [...frame, "talk", "review", "ask", "draft", "发送"];
  const chart = [...base, "chart", "plot", ...(wide ? ["sideinfo"] : [])],
    home = [...chart, "批准", "拒绝"],
    flower = [...frame, "talk", "ask", "draft", "flowerCard", "发送", "下单"];
  const rail = narrow ? [".openrail"] : [];
  const add = (name, steps, html, required, areas, expect = required) =>
    cases.push({ name, steps, html, required, areas, expect });
  const theme = "切换明暗主题",
    flip = "[data-theme-icon]";
  const decision = approve ? "批准" : "拒绝";
  if (approve) {
    add("pending", [], [], ["92.6", "批准复检", "拒绝", "午间例行巡检"], home);
    add(
      "detail",
      ["#审批与工单"],
      [".switch button"],
      wide ? ["92.6", "批准复检"] : ["巡检详情", "12 / 12", "高风险 1"],
      wide ? [...base, "chart", "plot"] : ["popup"],
    );
    const close = wide ? "#审批与工单" : "#close",
      back = wide ? ".switch button" : "!escape";
    add("six", [close, "6 小时"], [back, "text:6 小时"], ["92.6", "温度曲线 · 6 小时"], home, [
      "92.6",
      "6 小时",
    ]);
    add("day", ["24 小时"], ["text:24 小时"], ["92.6", "温度曲线 · 24 小时"], home, [
      "92.6",
      "24 小时",
    ]);
    add(
      "hover",
      ["1 小时", "hover:#plot"],
      ["text:1 小时", "!hover"],
      ["92.6", "温度曲线 · 1 小时 · 14:02 69 °C"],
      home,
      ["92.6", "1 小时"],
    );
    add("evidence", ["1"], [".cite"], ["关键读数", "最新读数", "92.6"], ["popup"]);
    add(
      "procedure",
      ["采样详情", "wait:阈值", "wait:事件 #7 · 第 1 次执行", "收起采样详情", "查看规程依据"],
      ["dialog .option"],
      ["巡检规程", "引用位置", "热成像复检条件", "核对原始读数"],
      ["popup"],
    );
    add("trace", ["#close", "轨迹"], ["!escape", ".traceLink"], ["执行轨迹", "返回对话"], base);
    add("dark", ["对话", theme], [".top .segment button", flip], ["92.6", "批准复检"], home);
    add("dark-evidence", ["遥测记录"], [".cite"], ["关键读数", "最新读数"], ["popup"]);
    add(
      "dark-confirm",
      ["#close", "#批准"],
      ["!escape", ".review .primary"],
      ["确认派出无人机", "江北配电站", "确认批准"],
      ["popup", "确认"],
    );
  }
  add(
    approve ? "confirm" : "reject",
    approve ? ["返回", theme, "#批准"] : ["拒绝"],
    approve ? ["!escape", flip, ".review .primary"] : [".review .border"],
    ["确认" + decision, "复检目标", "江北配电站"],
    ["popup", "确认"],
  );
  add(
    approve ? "accepted" : "deny-accepted",
    ["#确认"],
    ["dialog .primary"],
    ["审批已受理"],
    chart,
  );
  add(
    approve ? "result" : "refused",
    ["!finish", "wait:查看报告"],
    ["!result"],
    ["查看报告", approve ? "已派工" : "已拒绝复检"],
    [...chart, "报告"],
    ["查看报告", approve ? "复检已派发" : "已拒绝复检"],
  );
  add(
    approve ? "report" : "deny-report",
    ["查看报告"],
    [".review .border"],
    ["巡检报告", approve ? "已批准" : "已拒绝", "模拟派工设备数"],
    ["popup"],
    ["巡检报告", approve ? "已批准" : "已拒绝", "模拟派工次数"],
  );
  const replay = [
    "#close",
    "!nav",
    "#最近完成",
    "wait:午间例行巡检 · 只读",
    "wait:查看报告",
    "!replay",
  ];
  if (approve) {
    add(
      "flora",
      [
        ...replay,
        "!nav",
        "#花语",
        "draft=想给妈妈送生日花束，喜欢浅色系，预算 200 元。",
        "发送",
        "wait:#下单",
      ],
      ["!escape", ...rail, ".nav:has-text('花语助手')"],
      ["晨雾郁金香", "模拟下单", "推荐依据"],
      flower,
    );
    add("refs", ["推荐依据"], [".flowerBody .muted"], ["购买历史", "推荐依据"], ["popup"]);
    add(
      "orders",
      ["#close", "#下单", "微信下单", "进入收银台"],
      ["!escape", ".flowerBody .primary", "dialog .primary"],
      ["晨雾郁金香", "模拟支付", "沙箱订单"],
      [...frame, "checkout", "支付"],
    );
    add(
      "paid",
      ["刷新", "wait:模拟支付", "模拟支付"],
      [".shoprow .primary", "!toast"],
      ["已支付", "沙箱订单"],
      [...frame, "checkout"],
    );
    add(
      "care",
      ["!nav", "#花语", "创建养护计划"],
      [...rail, ".nav:has-text('花语助手')", ".suggest button:last-child"],
      ["养护任务", "查看计划"],
      [...frame, "checkout"],
    );
  }
  return {
    id: approve ? "approve" : "reject",
    width,
    height,
    approve,
    setup,
    cases,
    after: approve
      ? ["查看计划", "确认归档", "wait:已保存 · 查看", "重放沙箱回调", "wait:重复回调，未重复入账"]
      : replay,
  };
}
