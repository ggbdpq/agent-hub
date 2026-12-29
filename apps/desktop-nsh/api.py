"""只给桌面演示使用。进程持有目录锁，运行库仍由 FastAPI 管理。"""

import asyncio
import json
import msvcrt
import os
import sys
import uuid
from pathlib import Path


def main():
    port, data = int(sys.argv[1]), Path(sys.argv[2]).resolve()
    data.mkdir(parents=True, exist_ok=True)
    lock = (data / "api.lock").open("a+b")
    lock.seek(0)
    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    os.environ.update(
        AGENT_HUB_LLM="scripted",
        OPENAI_API_KEY="",
        AGENT_HUB_RUNS_DB=str(data / "runs.sqlite"),
        AGENT_HUB_CHECKPOINTS=str(data / "checkpoints.sqlite"),
        AGENT_HUB_SNAPSHOT_DIR=str(data / "snapshots"),
        AGENT_HUB_PAY_SECRET="sandbox-secret-do-not-use-in-prod",
    )
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
    import uvicorn
    from fastapi import Body, HTTPException
    from app.contracts.agent import Finding
    from app.knowledge.splitting import split_corpus
    from app.main import create_app
    from app.tools.anomaly import THRESHOLDS
    from app.tools.devices import DEFAULT_FIXTURE_ROOT, load_devices, load_telemetry
    from langchain_core.language_models.chat_models import SimpleChatModel

    # 共用 demo 的顺序队列会在第二次运行耗尽。按输入选择步骤，检索与判读仍走原工具。
    class DesktopScript(SimpleChatModel):
        @property
        def _llm_type(self):
            return "desktop-scripted"

        def _call(self, messages, **kwargs):
            request = json.loads(messages[1].content)
            if isinstance(request, list):
                result = {
                    "orders": [
                        {
                            "device_id": f["device_id"],
                            "title": "异常设备复核",
                            "action": "核对告警指标，按规程处置",
                        }
                        for f in request
                    ]
                }
            elif "devices" in request:
                result = {
                    "steps": [
                        {"device_id": d, "checks": ["遥测比对", "异常判读"]}
                        for d in request["devices"]
                    ]
                }
            elif len(messages) == 2:
                result = {
                    "tool": "detect_anomaly",
                    "args": {"device_id": request["device"]["device_id"]},
                }
            elif len(messages) == 3:
                result = {"tool": "search_procedures", "args": {"query": "异常判据 柜温"}}
            else:
                response = json.loads(messages[-1].content)
                hits = response["result"]["chunks"] if response["status"] == "ok" else []
                result = {"final": {"evidence_chunk_ids": [c["chunk_id"] for c in hits[:2]]}}
            return json.dumps(result, ensure_ascii=False)

        async def ainvoke(self, *args, **kwargs):
            if os.environ.get("AH_TEST_DELAY") == "1":
                await asyncio.sleep(0.5)
            return await super().ainvoke(*args, **kwargs)

    options = {"approval_timeout_s": 2.0} if os.environ.get("AH_TEST_FAST_TIMEOUT") == "1" else {}
    app = create_app(llm_factory=DesktopScript, **options)

    # 只补充离线数据源，不重新运行判断工具，也不接受客户端传来的文件路径。
    chunks = {c.chunk_id: c.text for c in split_corpus(DEFAULT_FIXTURE_ROOT / "corpus")}

    @app.get("/api/desktop/runs/{run_id}/observations", response_model=list[Finding])
    def observations(run_id: str):
        store = app.state.runs.store
        run = store.get(run_id)
        if not run:
            raise HTTPException(404, "run not found")
        levels, refs = {}, {}
        for e in store.events_after(run_id, 0):
            key = e.payload.get("device_id")
            if e.type == "node.completed" and e.node == "inspector":
                levels[key] = e.payload.get("level")
            elif e.type == "evidence.attached":
                refs[key] = e.payload.get("chunk_ids", [])
        rows = []
        for d in load_devices(site=run.input["site"]):
            key = d.device_id
            if key not in levels or key not in run.input["deviceIds"]:
                continue
            ids = refs.get(key, [])
            metrics = {"label": d.type_label, "quotes": {i: chunks[i] for i in ids if i in chunks}}
            try:
                points = load_telemetry(key).points
            except FileNotFoundError:
                points = []
            for field, label in (
                ("cabinet_temp_c", "柜内温度"),
                ("oil_temp_c", "油温"),
                ("cell_temp_max_c", "电芯最高温度"),
                ("nacelle_temp_c", "机舱温度"),
                ("temp_c", "温度"),
            ):
                if any(field in p.metrics for p in points):
                    metrics.update(
                        sensor=label,
                        threshold=THRESHOLDS.get(d.type, {}).get(field),
                        # fixtures/inspection/generate.py 每小时采集一行。
                        intervalMs=3_600_000,
                        points=[[p.ts, p.metrics.get(field)] for p in points],
                    )
                    break
            rows.append(
                Finding(
                    device_id=key,
                    level=levels[key],
                    summary="",
                    evidence_chunk_ids=ids,
                    metrics=metrics,
                )
            )
        return rows

    profile = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("AH_PROFILE", "demo")
    instance = profile + "." + uuid.uuid4().hex

    @app.post("/api/desktop/runs/{run_id}/export")
    def export_report(run_id: str, request: dict = Body()):
        if request != {"instance": instance}:
            raise HTTPException(409, "service instance changed")
        store = app.state.runs.store
        run = store.get(run_id)
        if not run:
            raise HTTPException(404, "run not found")
        if run.status not in ("completed", "partial") or not run.result:
            raise HTTPException(409, "report unavailable")
        report = run.model_dump(
            mode="json", by_alias=True, include={"run_id", "input", "status", "result"}
        )
        report["demo"] = True
        report["events"] = [
            e.model_dump(mode="json", by_alias=True)
            for e in store.events_after(run_id, 0)
            if e.type.startswith("approval.") or e.payload.get("tool") == "dispatch_drone"
        ]
        folder = data / "reports"
        folder.mkdir(exist_ok=True)
        path = folder / f"run-{uuid.uuid4().hex}.json"
        with path.open("x", encoding="utf-8") as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
        return {"runId": run_id, "path": str(path)}

    uvicorn.run(
        app,
        host="127.0.0.1",
        port=port,
        access_log=False,
        headers=[("X-Hub-Service", "api-scripted-v1"), ("X-Hub-Instance", instance)],
    )


if __name__ == "__main__":
    main()
