import unittest

from analyze import decide, gates, metrics, summarize


def sample(count=100):
    return [
        dict(
            batch=b,
            pair=i,
            order="AB" if i % 2 == 0 else "BA",
            engine=e,
            ok=True,
            mode="window",
            version="final",
            scenario="decision",
            seed=42,
            warmup=i < 0,
            idleMs=60000,
            idleSamples=300,
            width=1366,
            height=768,
            scale=1,
            theme="light",
            **{key: 85 if e == "go" and key in ("ready", "idle") else 100 for key in metrics},
        )
        for b in (1, 2)
        for i in range(-5, count)
        for e in ("ts", "go")
    ]


def evidence():
    return {
        **dict.fromkeys(gates, True),
        "warmups": 5,
        "seconds": [7200, 7200],
        "rounds": [500, 500],
        "switches": 100,
        "severe": [],
    }


class DecisionTests(unittest.TestCase):
    def test_threshold_and_ties(self):
        rows = sample()
        for row in rows:
            if row["engine"] == "go":
                row["token"] = 105
        self.assertEqual(decide(rows, evidence())["default"], "go")
        for row in rows:
            if row["engine"] == "go":
                row["token"] = 105.1
        self.assertEqual(decide(rows, evidence())["default"], "ts")

    def test_no_common_winners(self):
        rows = sample()
        for row in rows:
            if row["batch"] == 2 and row["engine"] == "go":
                row["idle"], row["card"] = 100, 80
        self.assertEqual(decide(rows, evidence())["default"], "ts")

    def test_raw_records_override_claims(self):
        for field, value in (("idleMs", 1000), ("idleSamples", 3), ("scale", 1.25), ("seed", None)):
            rows = sample()
            rows[-1][field] = value
            self.assertEqual(decide(rows, evidence())["default"], "ts", field)
        self.assertEqual(decide(sample()[2:], evidence())["default"], "ts")
        self.assertEqual(decide(sample()[:-1], evidence())["default"], "ts")
        self.assertEqual(decide(sample(102), evidence())["default"], "go")

    def test_no_shortcuts(self):
        rows = sample()
        for key, value in [
            ("switches", 99),
            ("rounds", [499, 501]),
            ("seconds", [7199, 8000]),
            ("warmups", 4),
            ("severe", ["go"]),
            ("equivalence", False),
        ]:
            self.assertEqual(decide(rows, {**evidence(), key: value})["default"], "ts")
        self.assertEqual(decide(rows, {**evidence(), "severe": ["ts", "go"]})["default"], "blocked")
        self.assertEqual(decide(sample(99), evidence())["default"], "ts")
        self.assertEqual(decide(rows + rows[:2], evidence())["default"], "ts")
        rows[11]["ok"] = False
        self.assertEqual(decide(rows, evidence())["default"], "ts")

    def test_failure_rate_and_uncertainty(self):
        rows = sample(102)
        rows[11]["ok"] = False
        self.assertEqual(decide(rows, evidence())["default"], "ts")
        rows = sample()
        for r in rows:
            if r["engine"] == "go" and r["pair"] >= 52:
                r["idle"] = 115
        self.assertEqual(decide(rows, evidence())["default"], "ts")
        self.assertEqual(summarize([(0, 2)] * 100, "ready", 42)["absolute"], 2)


if __name__ == "__main__":
    unittest.main()
