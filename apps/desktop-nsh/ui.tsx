import { View, Text, Canvas, Path2D, colorScheme, type JSX, type ViewStyle } from "nsh";
import { Tooltip } from "nsh/base";

export const dark = () => colorScheme() === "dark";
const light = {
  paper: "#ffffff",
  rail: "#f6f7f9",
  ink: "#21232b",
  line: "#e9eaee",
  edge: "#dbdde4",
  muted: "#646975",
  sub: "#717681",
  tint: "#f4f5f8",
  pick: "#e9eaf0",
  hover: "#edeff4",
  accent: "#574cca",
  bright: "#6056d8",
  soft: "#eeefff",
  green: "#147956",
  greenBg: "#e8f7f0",
  amber: "#a75c16",
  amberBg: "#fff3df",
  red: "#c04735",
  heat: "#e5704c",
  canvas: "#fcfcfe",
  ctrl: "#23252b",
  inv: "#ffffff",
};
const night: typeof light = {
  paper: "#1c1d22",
  rail: "#16171b",
  ink: "#ecedf2",
  line: "#32343b",
  edge: "#383a43",
  muted: "#a7abb9",
  sub: "#9499a8",
  tint: "#26272e",
  pick: "#353540",
  hover: "#303039",
  accent: "#bab2ff",
  bright: "#aca2fa",
  soft: "#2b2943",
  green: "#5dd3ab",
  greenBg: "#15342d",
  amber: "#efb155",
  amberBg: "#362b1f",
  red: "#ff887c",
  heat: "#ff9772",
  canvas: "#1f2026",
  ctrl: "#e9eaf0",
  inv: "#18191e",
};
export const c = () => (dark() ? night : light);
export const font = "'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei'";
export const row = { flexDirection: "row", alignItems: "center", gap: 9 } as const;
export const wrap = { ...row, flexWrap: "wrap" } as const;
export const center = { alignItems: "center", justifyContent: "center" } as const;
export const box = () => ({
  backgroundColor: c().paper,
  borderWidth: 1,
  borderColor: c().edge,
  borderRadius: 15,
});
export const input = () => ({
  ...box(),
  borderRadius: 9,
  paddingHorizontal: 11,
  height: 40,
  fontFamily: font,
  fontSize: 14,
  color: c().ink,
  placeholderColor: c().sub,
  caretColor: c().accent,
});

// 路径来自用户提供的工作台原型，用原生画布按实际分辨率绘制。
const paths = {
  panel: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16",
  plus: "M5 12h14M12 5v14",
  down: "m6 9 6 6 6-6",
  next: "m9 6 6 6-6 6",
  up: "M12 20V4M5 11l7-7 7 7",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12l4.5 4.5L20 6",
  moon: "M21 13A9 9 0 1 1 11 3 7.5 7.5 0 0 0 21 13Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 5.5 5.5",
  add: "M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M17 3l4 4-10 10-5 1 1-5z",
  inspect: "M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M2 12h5l2-4 4 8 2-4h7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  ok: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  leaf: "M20 3c-6 4-11 0-15 6a7 7 0 1 0 12 8c4-5 3-10 3-14zM3 21 15 9",
  bag: "M4 7h16l1 14H3L4 7zm4 1V6a4 4 0 0 1 8 0v2m-7 5 2 2 4-4",
  sliders:
    "M3 6h5m4 0h9M3 12h11m4 0h3M3 18h2m4 0h12M12 6a2 2 0 1 0-4 0 2 2 0 0 0 4 0m6 6a2 2 0 1 0-4 0 2 2 0 0 0 4 0m-9 6a2 2 0 1 0-4 0 2 2 0 0 0 4 0",
  drone:
    "M7 7l10 10M7 17 17 7M9 5.5A3.5 3.5 0 1 1 2 5.5a3.5 3.5 0 0 1 7 0m13 0a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0m0 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0m-13 0a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0",
  box: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7 5l9 5",
  bolt: "M14 2 4 14h7l-1 8 10-12h-7z",
  file: "M5 2h9l5 5v15H5zM14 2v6h5M9 13h6M9 17h4",
  temp: "M15 14V5a3 3 0 1 0-6 0v9a5 5 0 1 0 6 0M12 10v7",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  stop: "M6 6h12v12H6z",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  refresh: "M20 10a8 8 0 0 0-14-3L3 10m0-5v5h5m-4 4a8 8 0 0 0 14 3l3-3m0 5v-5h-5",
  replay: "M3 5v5h5M3 10a9 9 0 1 1 1 7m6-9 6 4-6 4z",
};
type Glyph = keyof typeof paths | "brand";
export function Icon(p: { name: Glyph; size?: number; color?: string }) {
  return (
    <Canvas
      style={{ width: p.size ?? 17, height: p.size ?? 17, flexShrink: 0 }}
      draw={(g, { width: w }) => {
        if (p.name === "brand") {
          g.translate(w / 2, w / 2);
          g.scale(w / 32, w / 32);
          g.fillStyle = c().bright;
          const petal = new Path2D("M-1 -15 C-6 -15 -8 -11 -6 -7 L-1 -1 3 -5 3 -11 Q3 -15 -1 -15Z");
          for (let i = 0; i < 6; i++) {
            g.fill(petal);
            g.rotate(Math.PI / 3);
          }
          g.fillStyle = c().rail;
          g.beginPath();
          g.arc(0, 0, 3.2, 0, Math.PI * 2);
          g.fill();
          return;
        }
        g.scale(w / 24, w / 24);
        g.lineWidth = 1.7;
        g.lineJoin = "round";
        g.lineCap = "round";
        g.strokeStyle = p.color ?? c().muted;
        g.stroke(new Path2D(paths[p.name]));
      }}
    />
  );
}
export function Bouquet() {
  return (
    <View
      style={{
        ...center,
        width: 148,
        alignSelf: "stretch",
        backgroundColor: dark() ? "#332930" : "#f5eff0",
      }}
    >
      <Canvas
        accessibilityLabel="粉色郁金香花束插图"
        style={{ width: 132, height: 163 }}
        draw={(g) => {
          g.translate(0, 7);
          g.scale(0.825, 0.825);
          function fill(path: string, color: string) {
            g.fillStyle = color;
            g.fill(new Path2D(path));
          }
          fill("M80 163Q30 115 36 62Q79 83 80 163M77 153Q90 86 139 75Q120 142 77 153", "#698b73");
          fill("M82 156Q55 89 12 90Q23 135 82 156M80 150Q73 77 109 51Q98 118 80 150", "#a2b797");
          g.lineWidth = 3;
          g.strokeStyle = "#527b62";
          [32, 56, 80, 104, 128].forEach((x, i) =>
            g.stroke(new Path2D("M80 170Q" + x + " 88 " + x + " " + (48 + (i % 2) * 22))),
          );
          for (const i of [0, 2, 4, 1, 3]) {
            g.save();
            g.translate(32 + i * 24, (i % 2 ? 76 : 47) + Math.abs(2 - i) * 6);
            g.rotate(((i - 2) * Math.PI) / 15);
            fill(
              "M0 8Q-22 5 -17 -28L-10 -22L0 -34L9 -22L17 -29Q23 4 0 8",
              i % 2 ? "#ed9e9d" : "#efc0bb",
            );
            fill("M0 8Q-9 -11 17 -28Q23 3 0 8", "#d6767a");
            fill("M-16 -27Q-4 -20 3 7Q-22 4 -16 -27", "#ffd3ce");
            g.restore();
          }
          fill("M80 172L29 115L121 117L92 174Z", "#f0ddba");
          fill("M80 172L40 113L95 128L85 174Z", "#fff1d6");
          g.strokeStyle = "#9c7960";
          g.lineWidth = 4;
          g.stroke(new Path2D("M67 147L97 145"));
        }}
      />
    </View>
  );
}
export function Label(p: {
  text: string;
  spacing?: number;
  weight?: number;
  size?: number;
  color?: string;
  strong?: boolean;
  line?: number;
  cut?: boolean;
  grow?: boolean;
}) {
  return (
    <Text
      style={{
        fontFamily: font,
        fontSize: p.size ?? 14,
        letterSpacing: p.spacing,
        fontWeight: p.weight ?? (p.strong ? 600 : 400),
        // Windows 会减淡深底反白字。仅在主按钮上补偿左右的笔画边缘。
        textShadow:
          p.weight && !dark() && p.color === c().inv
            ? "1px 0 0 #ffffff48, -1px 0 0 #ffffff48"
            : undefined,
        lineHeight: p.line ?? Math.round((p.size ?? 14) * 1.55),
        color: p.color ?? c().ink,
        flex: p.grow ? 1 : undefined,
        numberOfLines: p.cut ? 1 : undefined,
        textOverflow: "ellipsis",
      }}
    >
      {p.text}
    </Text>
  );
}
export function Space() {
  return <View style={{ flex: 1 }} />;
}
export function Action(p: {
  text: string;
  act: () => void;
  primary?: boolean;
  disabled?: boolean;
  plain?: boolean;
  icon?: Glyph;
  iconSize?: number;
  only?: boolean;
  after?: Glyph;
  color?: string;
  strong?: boolean;
  size?: number;
  style?: ViewStyle;
  id?: string;
  children?: JSX.Element;
}) {
  const fire = () => {
    if (!p.disabled) p.act();
  };
  const fg = () => p.color ?? (p.primary ? c().inv : p.plain ? c().muted : c().ink);
  return (
    <View
      role="button"
      accessibilityLabel={p.text}
      tooltip={
        p.only ? (
          <Tooltip
            style={{
              backgroundColor: c().ctrl,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 7,
            }}
          >
            <Label text={p.text} size={12} color={c().inv} />
          </Tooltip>
        ) : undefined
      }
      testID={p.id ?? (p.only ? p.text : undefined)}
      disabled={p.disabled}
      focusable={!p.disabled}
      onPress={fire}
      onKeyDown={(e) => {
        if (!e.repeat && !e.isComposing && (e.key === "Enter" || e.key === " ")) fire();
      }}
      style={{
        ...row,
        justifyContent: "center",
        gap: 7,
        paddingHorizontal: p.only ? 0 : p.plain ? 6 : 13,
        width: p.only ? 31 : undefined,
        height: p.only ? 31 : p.plain ? 28 : p.primary ? 31.5 : 33.5,
        borderRadius: p.primary ? 7.75 : 8,
        borderWidth: p.primary || p.plain ? 0 : 1,
        borderColor: c().edge,
        opacity: p.disabled ? 0.48 : 1,
        backgroundColor: p.primary ? c().ctrl : "transparent",
        ...p.style,
      }}
      hoverStyle={{ backgroundColor: p.primary ? c().muted : c().hover }}
      activeStyle={{ opacity: 0.72 }}
      focusVisibleStyle={{ boxShadow: "0 0 0 2px " + c().bright }}
    >
      {p.icon && <Icon name={p.icon} size={p.iconSize} color={fg()} />}
      {p.children ??
        (!p.only && (
          <Label
            text={p.text}
            strong={p.strong}
            weight={p.primary ? 550 : undefined}
            size={p.size ?? 13}
            color={fg()}
          />
        ))}
      {p.after && <Icon name={p.after} size={13} color={c().sub} />}
    </View>
  );
}
export function Segment(p: {
  items: string[];
  index: number;
  pick: (i: number) => void;
  small?: boolean;
}) {
  return (
    <View
      style={{
        ...row,
        gap: 1,
        borderRadius: 8,
        padding: p.small ? 2 : 3,
        backgroundColor: c().tint,
      }}
    >
      {p.items.map((name, i) => (
        <Action
          plain
          text={name}
          size={p.small ? 11 : 12}
          act={() => p.pick(i)}
          strong={p.index === i}
          color={p.index === i ? c().ink : c().muted}
          style={{
            height: p.small ? 23 : 26,
            paddingHorizontal: p.small ? 9 : 10,
            borderRadius: 6,
            backgroundColor: p.index === i ? (dark() ? c().edge : c().paper) : "transparent",
            boxShadow: p.index === i ? "0 1px 3px #12172922" : undefined,
          }}
        />
      ))}
    </View>
  );
}
