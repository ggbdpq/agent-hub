"""离线桌面与独立花语的配对采样。必须通过 PowerShell 包装器的错峰检查。"""

import argparse
import http.client
import json
import os
import random
import shutil
import socket
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from threading import Timer

from analyze import report
from resources import Monitor, tree

here = Path(__file__).resolve().parent
desk = here.parent
clock = time.perf_counter


def save(file, obj):
    with file.open("a", encoding="utf-8") as f:
        print(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), file=f, flush=True)


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def stop(p):
    if p.poll() is None:
        subprocess.run(
            ["taskkill.exe", "/PID", str(p.pid), "/T", "/F"],
            capture_output=True,
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        p.wait(10)


def health(base, kind, child):
    start = clock()
    while clock() - start < 35 and child.poll() is None:
        conn = http.client.HTTPConnection("127.0.0.1", base, timeout=1)
        try:
            conn.request("GET", "/api/health" if kind == "api" else "/healthz")
            res = conn.getresponse()
            if res.status == 200 and res.getheader("X-Hub-Service") == kind + "-scripted-v1":
                return
            raise RuntimeError("服务身份错误")
        except OSError:
            time.sleep(0.04)
        finally:
            conn.close()
    raise RuntimeError(kind + " 未启动")


def ask(base, thread):
    conn = http.client.HTTPConnection("127.0.0.1", base, timeout=20)
    body = json.dumps({"message": "想给妈妈送生日礼物", "threadId": thread})
    start = clock()
    conn.request("POST", "/api/agent/chat", body, {"Content-Type": "application/json"})
    res = conn.getresponse()
    times = {}
    refs = []
    evidence = []
    for raw in res:
        if not raw.startswith(b"data:"):
            continue
        e = json.loads(raw[5:])
        now = (clock() - start) * 1000
        if e["type"] == "token" and e["text"].strip():
            times.setdefault("token", now)
        elif e["type"] == "card":
            refs = [x["evidenceId"] for x in e["payload"]["evidenceRefs"]]
            if e["payload"]["items"][0]["id"] != "fl-101":
                raise ValueError("商品不符")
            times["card"] = now
        elif e["type"] == "evidence":
            evidence.append(e["evidence"]["id"])
            times["evidence"] = now
        elif e["type"] == "done":
            times["done"] = now
        elif e["type"] == "error":
            raise ValueError("意外错误帧")
    conn.close()
    if refs != ["ev-survey-02"] or evidence != refs or "token" not in times or "done" not in times:
        raise ValueError("回答不完整")
    return times


def aggregate(row, samples, start, end, count):
    samples = [s for s in samples if s["processes"]]
    if not samples:
        raise RuntimeError("未采集进程")
    active = [s for s in samples if end <= s["ms"]]
    idle = [s for s in samples if start <= s["ms"] < end]
    if idle:
        row["idleMs"] = end - start
        row["idle"] = statistics.median(s["private"] for s in idle)
        row["idleSamples"] = len(idle)
    row["peak"] = max(s["private"] for s in samples)
    row["roles"] = {
        role: max(sum(p["private"] for p in s["processes"] if p["role"] == role) for s in samples)
        for role in ("nsh", "python", "flora")
    }
    for role, peak in row["roles"].items():
        row[role + "Peak"] = peak
    if len(active) > 1:
        last = {}
        cpu = 0
        for s in active:
            for p in s["processes"]:
                cpu += max(0, p["cpu"] - last.get(p["pid"], p["cpu"]))
                last[p["pid"]] = p["cpu"]
        duration = active[-1]["ms"] - active[0]["ms"]
        row["cpu"] = cpu / max(count, 1)
        row["cpuPercent"] = 100 * cpu / duration / os.cpu_count()
        row["fall"] = active[-1]["private"]
        if len(active) > 120:
            row["privateSlope"] = statistics.linear_regression(
                [s["ms"] / 60000 for s in active], [s["private"] for s in active]
            ).slope


def verify_inspection(data, run_id, samples):
    # 仅验证脚本读取本轮数据库。窗口只走 HTTP。
    with sqlite3.connect((data / "runs.sqlite").as_uri() + "?mode=ro", uri=True) as db:
        result = db.execute("SELECT run_id,status FROM runs WHERE run_id=?", (run_id,)).fetchall()
        if result != [(run_id, "completed")]:
            raise ValueError("未完成同一巡检")
        ledger = db.execute(
            "SELECT key,status FROM tool_ledger WHERE key LIKE ? ORDER BY key", (run_id + ":%",)
        ).fetchall()
        if ledger != [
            (run_id + ":reporter:" + action + ":INV-005", "completed") for action in ("drone", "wo")
        ]:
            raise ValueError("工具账本与预期不符")
        events = db.execute(
            "SELECT type,payload FROM run_events WHERE run_id=? ORDER BY seq", (run_id,)
        )
        calls = []
        approval = None
        approved = False
        for kind, raw in events:
            payload = json.loads(raw)
            if kind == "approval.required":
                approval = payload["approvalId"]
            if kind == "approval.resolved" and approval and payload["approvalId"] == approval:
                approved = payload["approved"]
            if kind == "tool.called" and payload.get("tool") == "dispatch_drone":
                calls.append((payload["args"]["approval_id"], payload["args"]["device_id"]))
        if not approved or calls != [(approval, "INV-005")]:
            raise ValueError("审批、模拟派工不匹配")
        if db.execute(
            "SELECT approval_id,approved FROM approval_receipts WHERE approval_id=?", (approval,)
        ).fetchall() != [(approval, 1)]:
            raise ValueError("审批回执与最终决定不符")
    # 虚拟环境解释器和真正运行应用的 python.exe 可同时存在。
    pids = [{p["pid"] for p in s["processes"] if p["role"] == "python"} for s in samples]
    if not pids or not set.intersection(*pids) or pids[0] != pids[-1]:
        raise ValueError("巡检期间 Python 进程变化")
    return {"samePython": True, "approved": True, "orders": 1, "dispatches": len(calls)}


def measure(out, row, opts, final_ui):
    tag = uuid.uuid4().hex
    row["run"] = tag
    profile = "bench-" + tag
    ports = {k: port() for k in ("ts", "go", "api")}
    if len(set(ports.values())) != 3:
        raise RuntimeError("端口分配重复")
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in (
            "SYSTEMROOT",
            "WINDIR",
            "PATH",
            "TEMP",
            "TMP",
            "LOCALAPPDATA",
            "APPDATA",
            "USERPROFILE",
            "PROGRAMFILES",
            "PROGRAMFILES(X86)",
            "PROGRAMDATA",
            "COMSPEC",
            "PATHEXT",
            "NSH_TSC",
        )
    }
    data = Path(tempfile.mkdtemp(prefix="hub-" + tag[:8] + "-"))
    fixture = out / "previous"
    if row["scenario"] == "existing":
        shutil.copytree(fixture, data, dirs_exist_ok=True)
    engine = row["engine"]
    window = row["mode"] != "service"
    ui = desk / ".nsh/phase2/apps/desktop-nsh" if row["version"]=="phase2" else final_ui
    packaged = out / "portable/AgentHub/apps/desktop-nsh"
    services = packaged if packaged.is_dir() else desk
    go_dir = packaged if packaged.is_dir() else desk.parent / "agent-go"
    env.update(
        AH_PROFILE=profile,
        AH_ROOT=str(services),
        AH_DATA=str(data),
        NO_PROXY="127.0.0.1",
        PYTHONUTF8="1",
        AGENT_MAX_THREADS="8",
        **{"AH_" + k.upper() + "_PORT": str(v) for k, v in ports.items()},
    )
    python = os.environ["AH_PYTHON"]
    env["PATH"] = os.pathsep.join([str(Path(python).parent), str(go_dir), env["PATH"]])
    commands = {
        "api": [python, "-I", str(services / "api.py"), str(ports["api"]), str(data)],
        "ts": [shutil.which("node"), str(services / "flora.mjs"), str(ports["ts"])],
        "go": [str(go_dir / "agent-go.exe"), "-port", str(ports["go"])],
    }
    children = []
    monitor = None
    ticks = {}
    inspection_id = None
    count = 0
    timer = None
    duration = opts.get("duration", 0)
    timeout = round(180 + opts["idle"] / 1000 + duration / 1000 + opts.get("switches", 0) * 25)

    def launch(cmd):
        child = subprocess.Popen(
            cmd,
            cwd=ui,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            errors="replace",
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        children.append(child)
        return child

    try:
        if row["mode"] == "headless":
            for service in ("api", engine):
                health(ports[service], service, launch(commands[service]))
        if window:
            options = dict(profile=profile, engine=engine, scenario=row["scenario"], **opts)
            if options.get("shots"):
                images = out / "screenshots" / tag
                images.mkdir(parents=True)
                options["shots"] = images.as_posix()
            script = (
                (here / "window.case")
                .read_text("utf-8")
                .replace("__OPTIONS__", json.dumps(options))
                .replace("__TIMEOUT__", str(timeout * 1000))
            )
            test = ui / ".nsh" / "window.test.tsx"
            test.parent.mkdir(exist_ok=True)
            test.write_text(script, "utf-8")
            cmd = [shutil.which("nsh"), "test", str(test), "--release"]
            if row["mode"] == "window":
                cmd += ["--target", "windows"]
        else:
            cmd = commands[engine]
        start = clock()
        child = launch(cmd)
        monitor = Monitor([p.pid for p in children], out / "resources.jsonl", tag, start)
        timer = Timer(timeout + 20, stop, args=[child])
        timer.daemon = True
        timer.start()
        if window:
            for line in child.stdout:
                now = (clock() - start) * 1000
                if "HUB {" not in line:
                    if "✓" not in line:
                        print(line.rstrip()[:1250], flush=True)
                    continue
                event = json.loads(line.split("HUB ", 1)[1])
                name = event.pop("name")
                if name == "pending":
                    inspection_id = event.pop("inspectionId")
                save(out / "events.jsonl", dict(run=tag, name=name, driver=now, **event))
                ticks[name] = now
                if name in ("firstFrame", "ready"):
                    row[name] = now
                if name == "round":
                    count += 1
                if name == "switch":
                    row["switches"] = row.get("switches", 0) + 1
                for k in (
                    "token",
                    "card",
                    "done",
                    "stop",
                    "scroll",
                    "evidence",
                    "inspection",
                    "clicks",
                    "elapsed",
                ):
                    if k in event:
                        row[k] = event[k]
            if child.wait() != 0 or "finished" not in ticks:
                raise RuntimeError("窗口流程未完成")
            row["clockDrift"] = abs((ticks["finished"] - ticks["firstFrame"]) - event["elapsed"])
            row["clockSource"] = "driver.perf_counter / nsh.performance.now"
            row["paint"] = "proxy: native controls matched"
        else:
            health(ports[engine], engine, child)
            row["health"] = ticks["idle"] = (clock() - start) * 1000
            time.sleep(opts["idle"] / 1000)
            ticks["active"] = (clock() - start) * 1000
            first = clock()
            while count < opts["rounds"] or (clock() - first) * 1000 < duration:
                metrics = ask(ports[engine], f"thread-{count // 10:06}")
                save(out / "events.jsonl", dict(run=tag, round=count, **metrics))
                if not count:
                    row.update(metrics)
                count += 1
                if duration:
                    time.sleep(max(0, first + count * duration / 1000 / opts["rounds"] - clock()))
            time.sleep(1)
        row["rounds"] = count
        row["seconds"] = round(clock() - start, 3)
        samples = monitor.finish()
        monitor = None
        # 宿主关闭后窗口子进程退出，不能把退出后的空树算作内存回落。
        usable = [s for s in samples if not window or s["ms"]<=ticks["finished"]]
        aggregate(row, usable, ticks["idle"], ticks["active"], count)
        if window:
            row["audit"] = verify_inspection(
                data,
                inspection_id,
                [s for s in samples if ticks["pending"] <= s["ms"] <= ticks["inspection"]],
            )
            if row["scenario"] == "fresh":
                shutil.copytree(data, fixture)
        if window and any(v <= 0 for v in row["roles"].values()) and row["mode"] == "window":
            raise RuntimeError("未采齐宿主、Python、花语进程")
        row["ok"] = True
    except (
        OSError,
        ValueError,
        RuntimeError,
        KeyError,
        http.client.HTTPException,
        subprocess.SubprocessError,
    ) as exc:
        row.update(ok=False, error=str(exc)[:180])
    finally:
        if timer:
            timer.cancel()
        if monitor:
            samples = monitor.finish()
        for child in reversed(children):
            stop(child)
        time.sleep(0.35)
        if "samples" in locals() and samples:
            observed = {p["pid"] for s in samples for p in s["processes"]}
            survivors = sorted(observed.intersection(tree(observed)))
            if survivors:
                row.update(ok=False, orphans=survivors)
        save(out / "samples.jsonl", row)
        print(row, flush=True)
    if row.get("orphans"):
        raise RuntimeError("发现可能残留的进程，停止后续轮次")
    return row["ok"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        choices=[
            "headless",
            "service",
            "window",
            "workflow",
            "history",
            "stability",
            "full",
            "matrix",
            "startup",
            "phase1",
        ],
    )
    parser.add_argument("output", type=Path)
    parser.add_argument("--engine", default="ts", choices=["ts", "go"])
    parser.add_argument("--version", default="final", choices=["final", "phase2"])
    parser.add_argument("--seed", type=int, default=793)
    parser.add_argument("--ui", type=Path, default=desk)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(args.seed)

    def single(
        mode,
        engine,
        scenario="decision",
        batch=1,
        pair=0,
        order="AB",
        warmup=False,
        version="final",
        **override,
    ):
        row = {
            "engine": engine,
            "mode": mode,
            "scenario": scenario,
            "batch": batch,
            "pair": pair,
            "order": order,
            "warmup": warmup,
            "version": version,
            "seed": args.seed,
        }
        opts = {
            "idle": 1000,
            "width": 1366,
            "height": 768,
            "scale": 1,
            "theme": "light",
            "rounds": 1,
            "switches": 0,
            "shots": False,
        }
        opts.update(override)
        row.update(
            width=opts["width"], height=opts["height"], scale=opts["scale"], theme=opts["theme"]
        )
        return measure(out, row, opts, args.ui.resolve())

    def batch(mode, n):
        for b in (1, 2):
            orders = ["AB", "BA"] * (n // 2)
            rng.shuffle(orders)
            for i, order in enumerate(["AB", "BA", "AB", "BA", "AB"] + orders):
                for engine in ["ts", "go"] if order == "AB" else ["go", "ts"]:
                    ok = single(mode, engine, "decision", b, i - 5, order, i < 5, idle=60200)
                    if i < 5 and not ok:
                        raise RuntimeError("预热失败")

    action = args.action
    ok = True
    if action == "full":
        batch("service", 30)
    if action in ("startup", "full"):
        ok = single("window", "ts", "fresh") and ok
        for engine in ("go", "ts"):
            ok = single("window", engine, "existing") and ok
        ok = single("window", "go", "new") and ok
        if not ok:
            raise RuntimeError("启动验证失败")
    if action in ("matrix", "full"):
        for version in ("phase2", "final"):
            for w, h in [(1366, 768), (1920, 1080)]:
                for scale in (1, 1.25, 1.5):
                    for theme in ("light", "dark"):
                        ok = (
                            single(
                                "window",
                                "ts",
                                "workflow",
                                version=version,
                                width=w,
                                height=h,
                                scale=scale,
                                theme=theme,
                                shots=True,
                                switches=6,
                            )
                            and ok
                        )
    if action in ("stability", "full"):
        for engine in ("ts", "go"):
            ok = (
                single("window", engine, "stability", duration=7200000, rounds=500, switches=50)
                and ok
            )
    if action == "full":
        batch("window", 100)
    if action == "headless":
        ok = single(action, args.engine, "workflow", version=args.version)
    if action=="phase1":
        ok=single("window","ts","workflow",version="phase1",shots=True,firstVersion=True)
    if action in ("service", "window"):
        ok = single(action, args.engine)
    if action in ("workflow", "history"):
        ok = single(
            "window",
            args.engine,
            action,
            shots=True,
            switches=6 if action == "workflow" else 0,
            rounds=10,
        )
    report(out)
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
