import { expect, test } from "@playwright/test";

// 三条最小端到端用例，对应 README 四主线中的三条用户故事：
// 流式分段 → A2UI 卡片 → 证据抽屉 → 任务按 taskId 恢复。
// mock LLM 确定性剧本驱动，无需真实 API Key。

test("对话页：提问后收到流式分段并渲染 A2UI 卡片", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(/说说你的用花场景/);
  await input.fill("想给妈妈送生日礼物");
  await input.press("Enter");

  // 思考分段流式到达（thought 事件 → 可折叠思考面板）
  await expect(page.getByText(/思考过程 · 第 \d+ 段/).first()).toBeVisible();
  // card 事件 → A2UI 推荐卡（gift 场景确定性剧本）
  await expect(page.getByText("送礼首选：轻奢礼盒")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  for (const name of ["香槟乌梅礼盒", "永生花圆舞曲"]) {
    const label = page.getByText(name, { exact: true });
    await expect(label).toBeVisible();
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  // token 事件 → 正文打字机段落
  await expect(page.getByText(/送礼场景我推荐礼盒款/)).toBeVisible();
});

test("A2UI 卡片：点依据打开证据抽屉并展示可信度分级", async ({ page }) => {
  await page.goto("/");
  const input = page.getByPlaceholder(/说说你的用花场景/);
  await input.fill("日常自用来点花");
  await input.press("Enter");

  // 卡片携带证据引用入口（evidenceId → 依据按钮）
  const evidenceButton = page.getByRole("button", { name: "近 90 天订单记录" });
  await expect(evidenceButton).toBeVisible();
  await evidenceButton.click();

  // 证据抽屉：来源 + 可信度 + 引用原文（结论与依据分离）
  await expect(page.getByRole("heading", { name: "推荐依据" })).toBeVisible();
  await expect(page.getByText(/可信度 88/)).toBeVisible();
  await expect(page.getByText(/近 90 天购买 3 次鲜切花/)).toBeVisible();
});

test("任务页：刷新后按 taskId 恢复，并自动继续追踪到终态", async ({ page }) => {
  await page.goto("/tasks");
  await page.getByRole("button", { name: "创建生成任务" }).click();

  // 前提：任务仍在进行（取消按钮仅在非终态可见），保证刷新发生在恢复场景内
  await expect(page.getByText(/单号 YH/)).toBeVisible();
  await expect(page.getByRole("button", { name: "取消任务" })).toBeVisible();

  // 刷新 → localStorage 里的 taskId 作为恢复锚点，远端快照回放
  await page.reload();
  await expect(page.getByText(/单号 YH/)).toBeVisible();

  // 关键断言：无需再次刷新/操作，恢复后自动继续轮询直到终态
  // （结果分区「浇水」仅completed 态渲染；确认保存按钮仅 completed 态出现）
  await expect(page.getByText("浇水")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "确认保存" })).toBeVisible();
});

test("多轮记忆：同一会话请求携带相同 threadId，点清空后更换", async ({ page }) => {
  await page.goto("/");
  const bodies: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/agent/chat")) bodies.push(req.postData() ?? "");
  });

  const input = page.getByPlaceholder(/说说你的用花场景/);
  await input.fill("想给妈妈送生日礼物");
  await input.press("Enter");
  await expect(page.getByText("送礼首选：轻奢礼盒")).toBeVisible();

  await input.fill("日常自用来点花");
  await input.press("Enter");
  await expect(page.getByText("本周自用鲜花组合")).toBeVisible();

  // 同一会话两轮请求携带相同 threadId（服务端据此续接上下文）
  const tid1 = JSON.parse(bodies[0]).threadId as string;
  const tid2 = JSON.parse(bodies[1]).threadId as string;
  expect(tid1).toBeTruthy();
  expect(tid2).toBe(tid1);

  // 点"清空"后 threadId 重置：下一次请求携带新 id
  await page.getByRole("button", { name: "清空" }).click();
  await input.fill("下周去医院探望朋友");
  await input.press("Enter");
  await expect(page.getByText("探望慰问：素雅安神")).toBeVisible();
  const tid3 = JSON.parse(bodies[2]).threadId as string;
  expect(tid3).not.toBe(tid1);
});

// -- 巡检多智能体（I8，AGENT_HUB_LLM=scripted 离线确定性档） --

test("巡检页：发起巡检 → 审批 → 报告完成（创建到终态全链路）", async ({ page }) => {
  await page.goto("/runs");
  await page.getByLabel(/设备 ID/).fill("INV-001, INV-005, INV-002");
  await page.getByRole("button", { name: "发起巡检" }).click();

  // 时间线推进：规划阶段可见（离线档走确定性判读 + 规程检索）
  await expect(page.getByText(/规划完成/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("批准派无人机")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "批准派无人机" }).click();
  await expect(page.getByText("巡检报告")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/审批通过/).first()).toBeVisible();
  await expect(page.getByText(/覆盖率 100%/)).toBeVisible();
  const reporter = page.locator("section").filter({ hasText: "报告与审批" });
  await reporter.getByRole("button", { name: /展开工具调用/ }).click();
  const dispatch = reporter.locator("li").filter({ hasText: /tool\.called.*dispatch_drone/ });
  await expect(dispatch).toContainText("approval_id");
  const call = JSON.parse((await dispatch.innerText()).split("tool.called ")[1]);
  await expect(page.getByText(/无人机派工已模拟执行/)).toContainText(call.args.approval_id);
});

test("巡检页：审批中断 → 刷新页面重建时间线和审批条 → 批准 → 报告", async ({ page }) => {
  await page.goto("/runs");
  await page.getByLabel(/设备 ID/).fill("INV-001, INV-005, INV-002");
  await page.getByLabel("站点").fill("北区");
  await page.getByLabel("巡检目标").fill("夜班复核");
  await page.getByRole("button", { name: "发起巡检" }).click();

  // critical 设备触发人工审批
  await expect(page.getByText("批准派无人机")).toBeVisible({ timeout: 20_000 });

  // 刷新按 runId 从头重放，本页没有可复用的事件游标
  await page.reload();
  await expect(page.getByText("批准派无人机")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("站点")).toHaveValue("北区");
  await expect(page.getByLabel("巡检目标")).toHaveValue("夜班复核");
  await expect(page.getByLabel(/设备 ID/)).not.toBeEditable();
  await page.getByRole("button", { name: "批准派无人机" }).click();

  await expect(page.getByText("巡检报告")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/审批通过/).first()).toBeVisible();
});

test("巡检页：审批拒绝 → 不派工，报告说明拒绝原因", async ({ page }) => {
  await page.goto("/runs");
  await page.getByLabel(/设备 ID/).fill("INV-001, INV-005, INV-002");
  await page.getByRole("button", { name: "发起巡检" }).click();

  await expect(page.getByRole("button", { name: "拒绝" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "拒绝", exact: true }).click();

  await expect(page.getByText("巡检报告")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/审批拒绝/).first()).toBeVisible();
});

test("巡检恢复暂时不可达时保留审批，重连不新建", async ({ page }) => {
  await page.goto("/runs");
  let creates = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/api/runs") && req.method() === "POST") creates++;
  });
  const start = page.getByRole("button", { name: "发起巡检" });
  const reject = page.getByRole("button", { name: "拒绝", exact: true });
  await start.click();
  await expect(reject).toBeVisible({ timeout: 20_000 });
  const details = /\/api\/runs\/[^/]+$/;
  await page.route(details, (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(page.getByRole("button", { name: "重新连接巡检" })).toBeVisible();
  await expect(start).toBeDisabled();
  await page.unroute(details);
  await page.getByRole("button", { name: "重新连接巡检" }).click();
  await reject.click();
  await expect(page.getByText("巡检报告")).toBeVisible();
  expect(creates).toBe(1);
});

test("A 的通知迟到不改写 B，已支付后列表刷新失败仍可查询", async ({ page, request }) => {
  async function create(flowerName: string, amountFen: number) {
    const res = await request.post("/api/orders", {
      data: { flowerName, amountFen, channel: "wechat" },
    });
    return res.json();
  }
  const a = await create("玫瑰", 6911);
  const b = await create("洋桔梗", 3599);
  const row = (no: string) => page.getByText("单号 " + no).locator("../../..");
  const pay = page.getByRole("button", { name: "模拟支付成功" });
  const dialog = page.getByRole("dialog");
  await page.goto("/orders");
  const release = Promise.withResolvers<void>();
  const received = Promise.withResolvers<void>();
  await page.route("**/" + a.orderId + "/notify", async (route) => {
    const response = await route.fetch();
    received.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await row(a.orderNo).getByRole("button").click();
  await pay.click();
  await received.promise;
  await page.keyboard.press("Escape");
  await row(b.orderNo).getByRole("button").click();
  await expect(dialog).toContainText(b.orderNo);
  release.resolve();
  await expect(row(a.orderNo)).toContainText("已支付");
  await expect(dialog).toContainText(b.orderNo);
  await expect(dialog).toContainText("¥35.99");
  await page.route("**/api/orders", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await pay.click();
  await page.getByRole("button", { name: "完成" }).click();
  await expect(page.getByText(/订单列表刷新失败/)).toBeVisible();
  await expect(row(b.orderNo)).toContainText("已支付");
  await expect(row(b.orderNo).getByRole("button")).toHaveCount(0);
});

test("中文输入法确认候选不提交，正式回车只发一次", async ({ page }) => {
  await page.goto("/");
  const input = page.getByRole("textbox");
  let posts = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/agent/chat")) posts++;
  });
  await input.fill("日常自用来点花");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveValue("日常自用来点花");
  await input.press("Enter");
  await expect(page.getByText("本周自用鲜花组合")).toBeVisible();
  expect(posts).toBe(1);
});
