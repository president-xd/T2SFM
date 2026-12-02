import type { ReactNode } from "react";
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Check,
  ChevronDown,
  CloudCheck,
  CloudOff,
  FileText,
  GraduationCap,
  History,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Receipt,
  School,
  Settings as SettingsIcon,
  UserCog,
  Users,
  Wallet,
  WalletCards,
  type LucideIcon,
} from "lucide-react";
import logoUrl from "../assets/logo.png";
import { useApp, type Page } from "../lib/app";
import { ROLE_LABELS, timeAgo } from "../lib/format";
import type { Role } from "../lib/api";
import { Avatar, cn, Menu, MenuItem, useToast } from "./ui";
import { errorText } from "../lib/api";

interface NavItem {
  page: Page;
  label: string;
  icon: LucideIcon;
  role?: Role;
}

const NAV: { heading?: string; items: NavItem[] }[] = [
  {
    items: [
      { page: "dashboard", label: "Dashboard", icon: LayoutDashboard },
      { page: "collect", label: "Collect fee", icon: Wallet, role: "accountant" },
    ],
  },
  {
    heading: "Fees",
    items: [
      { page: "students", label: "Students", icon: Users },
      { page: "vouchers", label: "Fee vouchers", icon: FileText },
      { page: "payments", label: "Payments", icon: Receipt },
      { page: "defaulters", label: "Defaulters", icon: AlertTriangle },
      { page: "expenses", label: "Expenses", icon: WalletCards },
      { page: "reports", label: "Reports", icon: BarChart3 },
    ],
  },
  {
    heading: "Setup",
    items: [
      { page: "classes", label: "Classes and fees", icon: School },
      { page: "promotion", label: "Year-end promotion", icon: GraduationCap, role: "admin" },
      { page: "users", label: "Staff accounts", icon: UserCog, role: "admin" },
      { page: "activity", label: "Activity history", icon: History, role: "admin" },
      { page: "settings", label: "Settings", icon: SettingsIcon },
    ],
  },
];

function SaveStatus() {
  const { cloud, go } = useApp();
  const s = cloud.sync;
  let icon: ReactNode;
  let text: string;
  let tone = "text-ink-600";
  if (!cloud.connected) {
    icon = <CloudOff size={16} className="text-amber-600" />;
    text = "Saved on this computer only";
    tone = "text-amber-700";
  } else if (s.state === "syncing") {
    icon = <Loader2 size={16} className="animate-spin text-ink-500" />;
    text = "Saving online";
  } else if (s.state === "offline") {
    icon = <CloudOff size={16} className="text-amber-600" />;
    text = "No internet, saved on this computer";
    tone = "text-amber-700";
  } else if (s.state === "reauth" || s.state === "error") {
    icon = <AlertTriangle size={16} className="text-brand-600" />;
    text = s.state === "reauth" ? "Access token needs replacing" : "Could not save online";
    tone = "text-brand-700";
  } else if (cloud.pending) {
    icon = <Loader2 size={16} className="animate-spin text-ink-500" />;
    text = "Saving online";
  } else {
    icon = <CloudCheck size={16} className="text-emerald-600" />;
    text = s.lastSyncAt ? `Saved online ${timeAgo(s.lastSyncAt)}` : "Saved online";
  }
  return (
    <button
      type="button"
      onClick={() => go("settings", { tab: "online" })}
      title={s.message || text}
      className={cn("inline-flex h-9 items-center gap-2 rounded-lg px-3 text-[13px] hover:bg-ink-100", tone)}
    >
      {icon}
      {text}
    </button>
  );
}

function CampusSwitcher() {
  const { campus, campuses, switchCampus, user } = useApp();
  const toast = useToast();
  const canSwitch = user.homeCampus === "" && campuses.length > 1;
  const button = (open: boolean) => (
    <button
      type="button"
      className={cn(
        "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors",
        open ? "border-brand-300 bg-brand-50 text-brand-800" : "border-ink-200 bg-white text-ink-800 hover:border-ink-300",
        !canSwitch && "cursor-default",
      )}
    >
      <Building2 size={16} className="text-brand-600" />
      {campus.name || "Campus"}
      {canSwitch && <ChevronDown size={15} className="text-ink-400" />}
    </button>
  );
  if (!canSwitch) return button(false);
  return (
    <Menu align="left" width={260} trigger={button}>
      {(close) => (
        <>
          <p className="px-2.5 pt-1 pb-2 text-xs font-medium text-ink-500">Switch campus</p>
          {campuses.map((c) => (
            <MenuItem
              key={c.id}
              icon={Building2}
              active={c.id === campus.id}
              onClick={async () => {
                close();
                if (c.id === campus.id) return;
                try {
                  await switchCampus(c.id);
                  toast.info(`Now showing ${c.name}.`);
                } catch (e) {
                  toast.error(errorText(e));
                }
              }}
            >
              <span className="flex items-center justify-between">
                {c.name}
                {c.id === campus.id && <Check size={15} />}
              </span>
            </MenuItem>
          ))}
        </>
      )}
    </Menu>
  );
}

function UserMenu({ onChangePassword }: { onChangePassword: () => void }) {
  const { user, logout } = useApp();
  return (
    <Menu
      width={230}
      trigger={() => (
        <button type="button" className="flex items-center gap-2.5 rounded-lg py-1 pr-2 pl-1 hover:bg-ink-100">
          <Avatar name={user.fullName} />
          <span className="text-left leading-tight">
            <span className="block text-sm font-medium text-ink-800">{user.fullName}</span>
            <span className="block text-xs text-ink-500">{ROLE_LABELS[user.role]}</span>
          </span>
          <ChevronDown size={15} className="text-ink-400" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon={KeyRound}
            onClick={() => {
              close();
              onChangePassword();
            }}
          >
            Change my password
          </MenuItem>
          <MenuItem icon={LogOut} tone="danger" onClick={() => void logout()}>
            Sign out
          </MenuItem>
        </>
      )}
    </Menu>
  );
}

export function Layout({ children, onChangePassword }: { children: ReactNode; onChangePassword: () => void }) {
  const { route, go, can } = useApp();
  const current = route.page === "student" ? "students" : route.page;
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-[244px] shrink-0 flex-col border-r border-ink-200 bg-white">
        <div className="px-5 pt-5 pb-4">
          <img src={logoUrl} alt="The Smart School" className="h-[52px] w-auto" draggable={false} />
          <p className="mt-2 text-[11px] font-medium tracking-wide text-ink-400">FEE MANAGEMENT</p>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-4">
          {NAV.map((group, gi) => {
            const items = group.items.filter((i) => !i.role || can(i.role));
            if (!items.length) return null;
            return (
              <div key={gi} className="mb-3">
                {group.heading && <p className="px-3 pt-2 pb-1.5 text-[11px] font-medium tracking-wide text-ink-400 uppercase">{group.heading}</p>}
                {items.map((item) => {
                  const active = current === item.page;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.page}
                      type="button"
                      onClick={() => go(item.page)}
                      className={cn(
                        "relative mb-0.5 flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                        active ? "bg-brand-50 font-medium text-brand-700" : "text-ink-600 hover:bg-ink-50 hover:text-ink-900",
                      )}
                    >
                      {active && <span className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r bg-brand-600" />}
                      <Icon size={18} strokeWidth={active ? 2.2 : 1.8} />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-4 border-b border-ink-200 bg-white px-6">
          <CampusSwitcher />
          <div className="flex items-center gap-2">
            <SaveStatus />
            <span className="h-6 w-px bg-ink-200" />
            <UserMenu onChangePassword={onChangePassword} />
          </div>
        </header>
        <main id="main-scroll" className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1320px] px-7 py-6">{children}</div>
        </main>
      </div>
    </div>
  );
}
