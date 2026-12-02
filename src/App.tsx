import { Component, useCallback, useEffect, useState, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { CloudUpload, RefreshCw } from "lucide-react";
import logoUrl from "./assets/logo.png";
import { api, errorText, type AppStatus } from "./lib/api";
import { AppProvider, useApp, type Page } from "./lib/app";
import { PrintProvider } from "./lib/print";
import { Layout } from "./components/Layout";
import { Button, DialogProvider, Field, Input, Modal, Notice, Spinner, ToastProvider, useToast } from "./components/ui";
import { CloudChoice, Login, Recovery, Welcome } from "./pages/auth";
import { DashboardPage } from "./pages/Dashboard";
import { CollectPage } from "./pages/Collect";
import { StudentsPage } from "./pages/Students";
import { StudentProfilePage } from "./pages/StudentProfile";
import { VouchersPage } from "./pages/Vouchers";
import { PaymentsPage } from "./pages/Payments";
import { DefaultersPage } from "./pages/Defaulters";
import { ExpensesPage } from "./pages/Expenses";
import { ReportsPage } from "./pages/Reports";
import { ClassesPage } from "./pages/Classes";
import { PromotionPage } from "./pages/Promotion";
import { UsersPage } from "./pages/Users";
import { ActivityPage } from "./pages/Activity";
import { SettingsPage } from "./pages/Settings";

const PAGES: Record<Page, ComponentType> = {
  dashboard: DashboardPage,
  collect: CollectPage,
  students: StudentsPage,
  student: StudentProfilePage,
  vouchers: VouchersPage,
  payments: PaymentsPage,
  defaulters: DefaultersPage,
  expenses: ExpensesPage,
  reports: ReportsPage,
  classes: ClassesPage,
  promotion: PromotionPage,
  users: UsersPage,
  activity: ActivityPage,
  settings: SettingsPage,
};

/** Keeps one broken screen from taking down the whole app. Saved data is never affected. */
class ErrorBoundary extends Component<{ children: ReactNode; onReset?: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto mt-16 max-w-lg">
        <Notice tone="error" title="This screen ran into a problem">
          Everything you saved is safe. Please go back and try again. If it keeps happening, restart the app.
        </Notice>
        <Button
          className="mt-4"
          icon={RefreshCw}
          onClick={() => {
            this.setState({ error: null });
            this.props.onReset?.();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
}

function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [oldPw, setOld] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setOld("");
      setPw("");
      setPw2("");
      setErr(null);
    }
  }, [open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Change my password"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              if (pw !== pw2) return setErr("The two new passwords do not match.");
              setBusy(true);
              setErr(null);
              try {
                await api.changePassword(oldPw, pw);
                toast.success("Your password has been changed.");
                onClose();
              } catch (e) {
                setErr(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Current password">
          <Input type="password" value={oldPw} onChange={(e) => setOld(e.target.value)} autoFocus />
        </Field>
        <Field label="New password" hint="At least 6 characters.">
          <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field label="Type the new password again">
          <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </Field>
        {err && <Notice tone="error">{err}</Notice>}
      </div>
    </Modal>
  );
}

function Shell() {
  const { route, go, status, refreshStatus, cloud } = useApp();
  const [pwOpen, setPwOpen] = useState(false);
  const PageComponent = PAGES[route.page];
  return (
    <>
      <Layout onChangePassword={() => setPwOpen(true)}>
        <ErrorBoundary key={`${route.page}:${route.id ?? ""}`} onReset={() => go("dashboard")}>
          <div className="animate-in">
            <PageComponent />
          </div>
        </ErrorBoundary>
      </Layout>
      <ChangePassword open={pwOpen} onClose={() => setPwOpen(false)} />
      {(cloud.needsChoice || status.cloud.needsChoice) && <CloudChoice onDone={refreshStatus} />}
    </>
  );
}

function Splash({ text }: { text?: string }) {
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-6 bg-ink-50">
      <img src={logoUrl} alt="" className="h-20 w-auto" />
      <div className="flex items-center gap-3 text-sm text-ink-500">
        <Spinner />
        {text ?? "Opening"}
      </div>
    </div>
  );
}

export default function App() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [closing, setClosing] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.appStatus());
    } catch (e) {
      setFatal(errorText(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const un = listen("app-closing", () => setClosing(true));
    return () => void un.then((f) => f());
  }, [refresh]);

  let body: ReactNode;
  if (fatal) {
    body = (
      <div className="mx-auto mt-24 max-w-md">
        <Notice tone="error" title="The app could not start">
          {fatal}
        </Notice>
      </div>
    );
  } else if (!status) {
    body = <Splash />;
  } else if (status.recovery) {
    body = <Recovery onDone={refresh} />;
  } else if (!status.initialized) {
    body = <Welcome status={status} onDone={refresh} />;
  } else if (!status.user) {
    body = <Login status={status} onDone={refresh} />;
  } else {
    body = (
      <AppProvider status={status} refreshStatus={refresh} user={status.user}>
        <Shell />
      </AppProvider>
    );
  }

  return (
    <ToastProvider>
      <DialogProvider>
        <PrintProvider>
          {body}
          {closing && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-ink-900/50 backdrop-blur-sm">
              <div className="animate-in w-[380px] rounded-2xl bg-white p-7 text-center shadow-pop">
                <span className="mx-auto mb-4 inline-flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                  <CloudUpload size={24} />
                </span>
                <p className="font-semibold text-ink-900">Saving your work</p>
                <p className="mt-1 text-sm text-ink-500">Making a backup and sending the latest changes online. The app will close in a moment.</p>
                <Spinner className="mx-auto mt-4" />
              </div>
            </div>
          )}
        </PrintProvider>
      </DialogProvider>
    </ToastProvider>
  );
}
