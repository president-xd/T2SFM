import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorText, type AppStatus, type Campus, type CloudStatus, type Role, type SessionUser, type Settings } from "./api";
import { configureMoney } from "./format";

export type Page =
  | "dashboard"
  | "collect"
  | "students"
  | "student"
  | "vouchers"
  | "payments"
  | "defaulters"
  | "expenses"
  | "reports"
  | "classes"
  | "promotion"
  | "users"
  | "activity"
  | "settings";

export interface Route {
  page: Page;
  /** Record id, e.g. the student on the "student" page or the student to collect from. */
  id?: string;
  /** Optional tab to open. */
  tab?: string;
}

const RANK: Record<Role, number> = { viewer: 1, accountant: 2, admin: 3 };

interface AppCtx {
  status: AppStatus;
  refreshStatus: () => Promise<void>;
  user: SessionUser;
  campuses: Campus[];
  campus: Campus;
  switchCampus: (id: string) => Promise<void>;
  settings: Settings;
  refreshSettings: () => Promise<void>;
  cloud: CloudStatus;
  route: Route;
  go: (page: Page, opts?: { id?: string; tab?: string }) => void;
  back: () => void;
  /** True when the signed-in role is at least `role`. */
  can: (role: Role) => boolean;
  /** Increases whenever data changes (here or from another computer); reload when it changes. */
  dataVersion: number;
  bumpData: () => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside AppProvider");
  return c;
}

export function AppProvider({
  status,
  refreshStatus,
  user,
  children,
}: {
  status: AppStatus;
  refreshStatus: () => Promise<void>;
  user: SessionUser;
  children: ReactNode;
}) {
  const [campuses, setCampuses] = useState<Campus[]>([]);
  const [settings, setSettings] = useState<Settings>({});
  const [cloud, setCloud] = useState<CloudStatus>(status.cloud);
  const [history, setHistory] = useState<Route[]>([{ page: "dashboard" }]);
  const [dataVersion, setDataVersion] = useState(0);
  const [currentUser, setCurrentUser] = useState(user);

  const refreshSettings = useCallback(async () => {
    const s = await api.getSettings();
    configureMoney(s.currency, s.decimals);
    setSettings(s);
  }, []);

  const loadCampuses = useCallback(async () => setCampuses(await api.listCampuses()), []);

  useEffect(() => {
    void refreshSettings();
    void loadCampuses();
  }, [refreshSettings, loadCampuses, dataVersion]);

  useEffect(() => setCloud(status.cloud), [status.cloud]);
  useEffect(() => setCurrentUser(user), [user]);

  useEffect(() => {
    const un1 = listen<CloudStatus>("sync-status", (e) => setCloud(e.payload));
    const un2 = listen("data-changed", () => {
      setDataVersion((v) => v + 1);
      void refreshStatus();
    });
    return () => {
      void un1.then((f) => f());
      void un2.then((f) => f());
    };
  }, [refreshStatus]);

  const switchCampus = useCallback(async (id: string) => {
    const u = await api.switchCampus(id);
    setCurrentUser(u);
    setHistory([{ page: "dashboard" }]);
    setDataVersion((v) => v + 1);
  }, []);

  const go = useCallback((page: Page, opts?: { id?: string; tab?: string }) => {
    setHistory((h) => [...h.slice(-30), { page, ...opts }]);
    document.getElementById("main-scroll")?.scrollTo({ top: 0 });
  }, []);
  const back = useCallback(() => setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h)), []);

  const campus = campuses.find((c) => c.id === currentUser.campusId) ?? campuses[0] ?? {
    id: currentUser.campusId,
    name: "",
    code: "",
    address: "",
    phone: "",
    email: "",
    bankDetails: "",
    sortOrder: 0,
  };

  const value: AppCtx = {
    status,
    refreshStatus,
    user: currentUser,
    campuses,
    campus,
    switchCampus,
    settings,
    refreshSettings,
    cloud,
    route: history[history.length - 1]!,
    go,
    back,
    can: (role) => RANK[currentUser.role] >= RANK[role],
    dataVersion,
    bumpData: () => setDataVersion((v) => v + 1),
    logout: async () => {
      await api.logout();
      await refreshStatus();
    },
  };

  if (!settings.currency) return null;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Load data for a screen. Reloads when `deps` change and whenever data changes
 * (on this computer or arriving from another computer).
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const { dataVersion } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const counter = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(async () => {
    const n = ++counter.current;
    setLoading(true);
    try {
      const d = await fnRef.current();
      if (n === counter.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (n === counter.current) setError(errorText(e));
    } finally {
      if (n === counter.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, dataVersion, ...deps]);

  return { data, error, loading, reload, setData };
}

/** Wait `ms` after the last change before using a value (for search boxes). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Warn before leaving a form with unsaved changes (closing the window). */
export function useUnsavedGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);
}
