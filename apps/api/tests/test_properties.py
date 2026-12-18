"""属性测试：把历史缺陷与关键不变量固化为确定性随机测试（零外部依赖）。"""
import random

from fastapi.testclient import TestClient

from app import orders, tasks
from app.main import app
from app.schemas import OrderStatus, PaymentChannel, TaskSnapshot, TaskStatus


def test_property_restore_snapshots_idempotent_and_resilient(tmp_path, monkeypatch):
    """反例回归：restore_snapshots 幂等（不因 task.status not in _TASKS 重复计数/覆盖）且容忍畸形单号。"""
    monkeypatch.setattr(tasks, "SNAPSHOT_DIR", tmp_path)
    monkeypatch.setattr(tasks, "_TASKS", {})
    monkeypatch.setattr(tasks, "_SEQ_DATE", "")
    monkeypatch.setattr(tasks, "_SEQ_N", 0)

    today = tasks._today()
    good = TaskSnapshot(taskId="t-good", taskNo=f"YH{today}007", kind="care_plan", status=TaskStatus.COMPLETED, progress=100)
    bad_no = TaskSnapshot(taskId="t-badno", taskNo=f"YH{today}²", kind="care_plan", status=TaskStatus.FAILED, progress=50)
    (tmp_path / "t-good.json").write_text(good.model_dump_json(), encoding="utf-8")
    (tmp_path / "t-badno.json").write_text(bad_no.model_dump_json(), encoding="utf-8")
    (tmp_path / "corrupt.json").write_text("{not-json", encoding="utf-8")

    assert tasks.restore_snapshots() == 2
    assert tasks._SEQ_N == 7

    # 修改内存态后再次恢复：不得覆盖已有任务，且新增计数为 0
    tasks._TASKS["t-good"].status = TaskStatus.ARCHIVED
    assert tasks.restore_snapshots() == 0
    assert tasks._TASKS["t-good"].status == TaskStatus.ARCHIVED


def test_property_order_state_machine_and_idempotency():
    """属性测试：100 笔订单随机事件序列下，状态机/渠道绑定/验签/幂等/终态吸收律恒成立。"""
    rng = random.Random(20261218)
    channels = [PaymentChannel.WECHAT, PaymentChannel.ALIPAY]

    for idx in range(100):
        ch = rng.choice(channels)
        order = orders.create_order(f"花束-{idx}", rng.randint(1, 50000), ch)
        seen_paying = False
        first_paid_at: str | None = None

        for _ in range(12):
            prev_status = order.status
            op = rng.choice(["cashier", "notify_ok", "notify_bad_sign", "notify_wrong_ch", "close"])

            if op == "cashier":
                orders.mark_paying(order.orderId)
                if prev_status == OrderStatus.CREATED:
                    assert order.status == OrderStatus.PAYING
                    seen_paying = True
                else:
                    assert order.status == prev_status

            elif op == "notify_ok":
                res = orders.handle_payment_notify(order.orderId, ch, orders.expected_sign(order.orderId, ch.value))
                if prev_status == OrderStatus.PAYING:
                    assert res["ok"] is True and res["duplicate"] is False
                    assert order.status == OrderStatus.PAID and order.paidAt is not None
                    first_paid_at = order.paidAt
                elif prev_status == OrderStatus.PAID:
                    assert res["ok"] is True and res["duplicate"] is True
                    assert order.paidAt == first_paid_at
                else:
                    assert res["ok"] is False and order.status == prev_status

            elif op == "notify_bad_sign":
                res = orders.handle_payment_notify(order.orderId, ch, rng.choice(["0" * 16, "无效"]))
                assert res["ok"] is False and order.status == prev_status

            elif op == "notify_wrong_ch":
                other = PaymentChannel.ALIPAY if ch == PaymentChannel.WECHAT else PaymentChannel.WECHAT
                res = orders.handle_payment_notify(order.orderId, other, orders.expected_sign(order.orderId, other.value))
                assert res["ok"] is False and order.status == prev_status

            elif op == "close":
                orders.close_order(order.orderId)
                if prev_status in (OrderStatus.CREATED, OrderStatus.PAYING):
                    assert order.status == OrderStatus.CLOSED
                else:
                    assert order.status == prev_status

            # 全局不变量：paid 必须经过 paying；paidAt 仅在 paid 时非空
            if order.status == OrderStatus.PAID:
                assert seen_paying is True
                assert order.paidAt is not None
            else:
                assert order.paidAt is None


def test_property_order_request_rejects_invalid_amount():
    """反例回归：POST /api/orders 金额非正整数 返回 422 而非 500。"""
    with TestClient(app) as client:
        for bad in (-100, -1, 0, True, "100", 1.5):
            resp = client.post(
                "/api/orders",
                json={"flowerName": "玫瑰", "amountFen": bad, "channel": "wechat"},
            )
            assert resp.status_code == 422
