"""只消费离线文件。耗时毫秒，内存字节。拒绝用服务时间替代界面时间。"""

import csv
import json
import math
import random
import statistics
import sys
from collections import defaultdict
from pathlib import Path

metrics = ("ready", "idle", "card", "token", "done", "cpu", "peak", "inspection")
primary = set(metrics[:3])
gates = (
    "equivalence",
    "references",
    "isolation",
    "restart",
    "care",
    "orders",
    "fallback",
    "no_leaks",
    "stable",
    "actual_window",
    "idle60",
    "same_build",
)


def p95(values):
    return sorted(values)[math.ceil(len(values) * 0.95) - 1]


def stat(values, name):
    if name in ("ready", "idle"):
        return statistics.median(values)
    if name == "cpu":
        return statistics.mean(values)
    if name == "peak":
        return max(values)
    return p95(values)


def summarize(pairs, name, seed):
    left, right = zip(*pairs)
    baseline = stat(left, name)

    def diff(xs):
        a, b = zip(*xs)
        before, after = stat(a, name), stat(b, name)
        if not baseline:
            return after - before
        return (after - before) / before if before else math.inf

    rng = random.Random(seed)
    delta = diff(pairs)
    if len(set(pairs)) == 1:
        lo = hi = delta
    else:
        changes = sorted(diff(rng.choices(pairs, k=len(pairs))) for _ in range(2000))
        lo, hi = changes[49], changes[1949]
    result = {"n": len(pairs), "ci95": [x if math.isfinite(x) else None for x in (lo, hi)]}
    result["relative" if baseline else "absolute"] = delta
    for key, values in [("ts", left), ("go", right)]:
        result[key] = {
            "p50": statistics.median(values),
            "p95": p95(values),
            "max": max(values),
            "stat": stat(values, name),
        }
    return result


def decide(rows, proof):
    reasons = []
    severe = proof.get("severe", [])
    if severe:
        reasons.append("存在严重问题")
    reasons.extend(k for k in gates if proof.get(k) is not True)
    for key, floor in (("seconds", 7200), ("rounds", 500)):
        vals = proof.get(key, [])
        if len(vals) != 2 or not all(
            isinstance(v, (int, float)) and math.isfinite(v) and v >= floor for v in vals
        ):
            reasons.append(key)
    if proof.get("switches", 0) < 100 or proof.get("warmups", 0) < 5:
        reasons.append("切换或预热不足")
    paired = defaultdict(dict)
    warmups = defaultdict(set)
    settings = set()
    for r in rows:
        if (r.get("mode"), r.get("scenario"), r.get("version")) != ("window", "decision", "final"):
            continue
        if (
            r.get("batch") not in (1, 2)
            or r.get("engine") not in ("ts", "go")
            or type(r.get("pair")) is not int
            or type(r.get("seed")) is not int
        ):
            reasons.append("分组无效")
            continue
        config = tuple(r.get(k) for k in ("seed", "width", "height", "scale", "theme"))
        settings.add(config)
        if None in config or len(settings) > 1:
            reasons.append("环境参数不一致")
        if r.get("ok") is True and (r.get("idleMs", 0) < 60000 or r.get("idleSamples", 0) < 285):
            reasons.append("空闲采样不足")
        if r.get("warmup") is True:
            seen = warmups[r["batch"], r["engine"]]
            if r["pair"] in seen or r.get("ok") is not True:
                reasons.append("预热重复或失败")
            seen.add(r["pair"])
            continue
        if r.get("warmup") is not False or r["pair"] < 0:
            reasons.append("样本标记异常")
            continue
        group = paired[r["batch"], r["pair"]]
        if r["engine"] in group:
            reasons.append("重复样本")
        group[r["engine"]] = r
    wins = primary.copy()
    batches = []
    for batch in (1, 2):
        if len(warmups[batch, "ts"] & warmups[batch, "go"]) < 5:
            reasons.append("缺少预热记录")
        counts = {"AB": 0, "BA": 0}
        failed = {"ts": 0, "go": 0}
        valid = []
        for (number, _), group in paired.items():
            if number != batch:
                continue
            if set(group) != {"ts", "go"}:
                reasons.append("样本未配对")
                continue
            ts, go = group["ts"], group["go"]
            order = ts.get("order")
            if order not in counts or order != go.get("order") or ts.get("seed") != go.get("seed"):
                reasons.append("顺序或种子不符")
                continue
            counts[order] += 1
            for engine, r in group.items():
                failed[engine] += r.get("ok") is not True
            if ts.get("ok") is not True or go.get("ok") is not True:
                continue
            if any(
                type(r.get(m)) not in (int, float) or not math.isfinite(r[m]) or r[m] < 0
                for m in metrics
                for r in (ts, go)
            ):
                reasons.append("数据不完整")
                continue
            valid.append((ts, go))
        total = sum(counts.values())
        info = {
            "batch": batch,
            "orders": counts,
            "valid": len(valid),
            "failures": {k: v / total if total else None for k, v in failed.items()},
            "metrics": {},
        }
        batches.append(info)
        if failed["go"] > failed["ts"] or counts["AB"] != counts["BA"]:
            reasons.append("失败率升高或顺序不均衡")
        if len(valid) < 100:
            reasons.append(f"第{batch}批不足100个有效配对")
            continue
        won = set()
        for m in metrics:
            summary = summarize([(a[m], b[m]) for a, b in valid], m, valid[0][0].get("seed", 42))
            info["metrics"][m] = summary
            if (
                summary.get("relative", 0) <= -0.15
                and summary["ci95"][1] is not None
                and summary["ci95"][1] < 0
            ):
                won.add(m)
            if summary.get("relative", 0) > 0.05 or summary.get("absolute", 0) > 0:
                reasons.append("回归 " + m)
        wins &= won
    if len(wins) < 2:
        reasons.append("两批共同达标的主指标不足两项")
    return {
        "default": "blocked" if set(severe) == {"ts", "go"} else "ts" if reasons else "go",
        "reasons": sorted(set(reasons)),
        "wins": sorted(wins) if all(x["metrics"] for x in batches) else [],
        "batches": batches,
    }


def report(folder):
    source = folder / "samples.jsonl"
    rows = [json.loads(s) for s in source.read_text("utf-8-sig").splitlines() if s.strip()]
    evidence = folder / "evidence.json"
    proof = json.loads(evidence.read_text("utf-8-sig")) if evidence.exists() else {}
    result = decide(rows, proof)
    (folder / "decision.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False), "utf-8"
    )
    groups = defaultdict(list)
    for row in rows:
        if row.get("warmup"):
            continue
        groups[
            tuple(row.get(k, "") for k in ("mode", "version", "scenario", "batch", "engine"))
        ].append(row)
    chart = []
    with (folder / "summary.csv").open("w", encoding="utf-8-sig", newline="") as f:
        out = csv.writer(f)
        out.writerow(
            [
                "mode",
                "version",
                "scenario",
                "batch",
                "engine",
                "metric",
                "valid",
                "total",
                "failRate",
                "P50",
                "P95",
                "max",
            ]
        )
        for key, entries in groups.items():
            good = [r for r in entries if r.get("ok") is True]
            for metric in (
                *metrics,
                "health",
                "firstFrame",
                "evidence",
                "stop",
                "scroll",
                "modelWait",
                "cpuPercent",
                "recovery",
                "fall",
                "privateSlope",
                "clicks",
                "elapsed",
                "clockDrift",
                "nshPeak",
                "pythonPeak",
                "floraPeak",
            ):
                values = [
                    r[metric]
                    for r in good
                    if type(r.get(metric)) in (float, int) and math.isfinite(r[metric])
                ]
                if values:
                    out.writerow(
                        [
                            *key,
                            metric,
                            len(values),
                            len(entries),
                            1 - len(good) / len(entries),
                            statistics.median(values),
                            p95(values),
                            max(values),
                        ]
                    )
                    if metric in ("health", "ready", "card", "done"):
                        chart.append(
                            (" ".join(map(str, key)) + " " + metric, statistics.median(values))
                        )
    import html

    svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="1060" height="%s">'
        % (68 + len(chart) * 27),
        '<rect width="100%" height="100%" fill="white"/><text x="20" y="30">本机离线流程 · P50 (ms)</text>',
    ]
    scale = max([1] + [v for _, v in chart])
    for i, (label, value) in enumerate(chart):
        y = 51 + i * 27
        svg.append(
            f'<text x="20" y="{y + 10}" font-size="13">{html.escape(label)}</text>'
            f'<rect x="450" y="{y}" width="{value * 490 / scale}" height="12" fill="#087764"/>'
            f'<text x="960" y="{y + 10}" font-size="13">{value:.2f}</text>'
        )
    (folder / "chart.svg").write_text("\n".join(svg + ["</svg>"]), "utf-8")
    print(result["default"], result["reasons"])


if __name__ == "__main__":
    report(Path(sys.argv[1]))
