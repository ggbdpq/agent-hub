import { Outlet } from "react-router";
import { Flower2, ListChecks, Radar, ReceiptText } from "lucide-react";
import { NavLink } from "react-router";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { to: "/", title: "花语顾问", icon: Flower2, end: true },
  { to: "/tasks", title: "养护方案", icon: ListChecks },
  { to: "/runs", title: "设备巡检", icon: Radar },
  { to: "/orders", title: "订单支付", icon: ReceiptText },
];

/** 主布局：顶部导航 + 内容出口。响应式优先，跨端由契约层保证（见 README）。 */
export function AppLayout() {
  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-6 border-b px-2 sm:px-5">
        <div className="hidden items-center gap-2 text-base font-semibold sm:flex">
          <Flower2 className="size-5 text-flora-primary" />
          花语智能体
        </div>
        <nav className="flex w-full items-center justify-between gap-1 sm:w-auto">
          {NAV_ITEMS.map(({ to, title, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-1 rounded-md px-1 py-2 text-xs whitespace-nowrap transition-colors sm:gap-1.5 sm:px-3 sm:text-sm",
                  isActive
                    ? "bg-accent font-medium text-accent-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )
              }
            >
              <Icon className="size-4" />
              {title}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="min-h-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  );
}
