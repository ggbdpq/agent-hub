import { Canvas, View, signal, computed } from "nsh";
import type { Finding } from "../../packages/shared/src/contracts.ts";
import { samples, timeTicks } from "./state.ts";
import { box, c, Icon, Label, row, Space, Segment } from "./ui.tsx";

const periods = [1, 6, 24];
export function Chart(p: { item: Finding; height: number }) {
  const range = signal(0),
    hover = signal(-1);
  const series = computed(() => samples(p.item.metrics, periods[range()]));
  const latest = () => series().at(-1)?.value;
  const threshold = () =>
    typeof p.item.metrics.threshold === "number" ? p.item.metrics.threshold : null;
  const difference = () => Number(((latest() ?? 0) - (threshold() ?? 0)).toFixed(2));
  const endY = signal<number | null>(null);
  const short = () => p.height <= 780;
  let plotWidth = 0;
  const missing = () =>
    series().some((pt) => pt.value === null || pt.breakBefore) || series().length < 2;
  function point(x: number) {
    const a = series();
    if (!a.length || !plotWidth) return;
    const t = a[0].time + ((a[a.length - 1].time - a[0].time) * x) / plotWidth;
    hover.set(a.reduce((k, v, i) => (Math.abs(v.time - t) < Math.abs(a[k].time - t) ? i : k), 0));
  }
  return (
    <View
      role="group"
      accessibilityLabel="温度趋势"
      testID="chart"
      style={{
        ...box(),
        marginTop: p.height >= 840 ? 19 : short() ? 12 : 16,
        marginBottom: 11,
        paddingHorizontal: short() ? 15 : 19,
        paddingTop: short() ? 11 : 15,
        paddingBottom: short() ? 9 : 10,
      }}
    >
      <View style={{ ...row, gap: 8, height: 27 }}>
        <Icon name="temp" size={16} />
        <Label text={String(p.item.metrics.sensor ?? "温度")} size={13} spacing={-0.195} strong />
        <Label text={p.item.deviceId} color={c().sub} size={11.5} cut grow />
        <Segment
          small
          items={["1 小时", "6 小时", "24 小时"]}
          index={range()}
          pick={(i) => {
            hover.set(-1);
            range.set(i);
          }}
        />
      </View>
      <View style={{ ...row, height: 38, marginTop: 4, marginBottom: short() ? 3 : 4, gap: 5 }}>
        <Label text={String(latest() ?? "—")} size={29} line={38} strong spacing={-1.16} />
        <View style={{ paddingTop: 9, marginRight: 6 }}>
          <Label size={17} text="°C" strong />
        </View>
        {latest() != null && threshold() != null && difference() > 0 && (
          <View style={{ paddingTop: 15 }}>
            <Label text={"超出阈值 " + difference() + " °C"} color={c().red} size={12} />
          </View>
        )}
        <Space />
        {missing() && <Label text="采样不足，缺失处不连线" size={12} color={c().muted} />}
      </View>
      <View
        role="group"
        accessibilityLabel={
          "温度曲线 · " +
          periods[range()] +
          " 小时" +
          (series()[hover()]
            ? " · " +
              series()[hover()].label +
              " " +
              (series()[hover()].value === null ? "缺测" : series()[hover()].value + " °C")
            : "")
        }
        testID="plot"
        style={{ height: short() ? 88 : Math.max(85, Math.min(145, p.height * 0.13)) }}
      >
        <Canvas
          role="image"
          accessibilityLabel={"温度采样 " + series().length + " 条"}
          style={{ flex: 1 }}
          onMouseMove={(e) => point(e.position.x)}
          onMouseLeave={() => hover.set(-1)}
          onPress={(e) => point(e.position.x)}
          draw={(g, { width: w, height: h }) => {
            plotWidth = w;
            const a = series(),
              end = a.at(-1);
            if (!end) {
              endY.set(null);
              return;
            }
            const limit = threshold();
            const values = a.flatMap((pt) => (pt.value === null ? [] : [pt.value]));
            const lo = Math.min(35, ...values, limit ?? 35),
              hi = Math.max(100, ...values, limit ?? 100);
            const x = (i: number) =>
              end.time === a[0].time ? w : ((a[i].time - a[0].time) * w) / (end.time - a[0].time);
            const y = (v: number) => ((hi - v) * h) / (hi - lo);
            const path = (y: number) => {
              g.beginPath();
              g.moveTo(0, y);
              g.lineTo(w, y);
              g.stroke();
            };
            g.strokeStyle = c().line;
            for (const f of [0.5, 0.75, 1]) path(Math.round(h * f) - 0.5);
            if (limit !== null) {
              g.setLineDash([4, 4]);
              g.strokeStyle = c().heat + "99";
              path(y(limit));
              g.setLineDash([]);
            }
            const fade = g.createLinearGradient(0, 0, 0, h);
            fade.addColorStop(0, c().heat + "4a");
            fade.addColorStop(1, c().heat + "03");
            function dot(i: number, r: number, color: string) {
              const value = a[i].value;
              if (value === null) return;
              g.fillStyle = color;
              g.beginPath();
              g.arc(x(i), y(value), r, 0, Math.PI * 2);
              g.fill();
            }
            g.lineWidth = 2.3;
            g.lineCap = "round";
            g.strokeStyle = c().heat;
            for (let i = 0; i < a.length; i++) {
              if (a[i].value === null) continue;
              const start = i;
              g.beginPath();
              g.moveTo(x(i), y(a[i].value!));
              while (i + 1 < a.length && a[i + 1].value !== null && !a[i + 1].breakBefore) {
                const step = x(i + 1) - x(i);
                g.bezierCurveTo(
                  x(i) + step * 0.4,
                  y(a[i].value!),
                  x(i) + step * 0.6,
                  y(a[i + 1].value!),
                  x(i + 1),
                  y(a[i + 1].value!),
                );
                i++;
              }
              if (start === i) dot(i, 3, c().heat);
              else {
                g.stroke();
                g.lineTo(x(i), h);
                g.lineTo(x(start), h);
                g.closePath();
                g.fillStyle = fade;
                g.fill();
              }
            }
            endY.set(end.value === null ? null : y(end.value));
            g.font = "11px Microsoft YaHei UI";
            g.textBaseline = "middle";
            if (limit !== null) {
              const label = "阈值 " + limit + "°";
              g.fillStyle = c().paper;
              g.fillRect(0, y(limit) - 7, g.measureText(label).width + 6, 14);
              g.fillStyle = c().amber;
              g.fillText(label, 0, y(limit));
            }
            const i = hover();
            if (a[i]) {
              g.font = "12px Segoe UI";
              const label = a[i].label + " " + (a[i].value === null ? "缺测" : a[i].value + " °C");
              const width = g.measureText(label).width + 18;
              const left = Math.max(
                0,
                Math.min(w - width, Math.max(w * 0.16, Math.min(w * 0.84, x(i))) - width / 2),
              );
              const top = Math.max(0, h * 0.38 - 31);
              g.lineWidth = 1;
              g.lineCap = "butt";
              g.setLineDash([3, 2]);
              g.strokeStyle = c().sub;
              g.beginPath();
              const guide = Math.min(w - 0.5, Math.floor(x(i)) + 0.5);
              g.moveTo(guide, 0);
              g.lineTo(guide, h);
              g.stroke();
              g.setLineDash([]);
              g.fillStyle = c().ctrl;
              g.beginPath();
              g.roundRect(left, top, width, 31, 7);
              g.fill();
              g.fillStyle = c().inv;
              g.fillText(label, left + 9, top + 15.5);
            }
          }}
        />
        {endY() != null && (
          <View
            style={{
              position: "absolute",
              pointerEvents: "none",
              width: 8,
              height: 8,
              right: -4,
              top: (endY() ?? 0) - 4,
              borderRadius: 4,
              backgroundColor: c().heat,
              boxShadow: "0 0 0 4px " + c().heat + "28",
            }}
          />
        )}
      </View>
      <View
        style={{
          ...row,
          justifyContent: "space-between",
          marginTop: 5,
          height: 20,
          marginBottom: short() ? 3 : 2,
        }}
      >
        {timeTicks(series()).map((label) => (
          <Label text={label} size={11} color={c().muted} />
        ))}
      </View>
    </View>
  );
}
