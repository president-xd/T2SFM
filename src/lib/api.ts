// Typed calls into the Rust backend. Every function returns a Promise that rejects with a
// plain-language message (a string) the screen can show as is.
import { invoke } from "@tauri-apps/api/core";

export type Role = "admin" | "accountant" | "viewer";

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  /** Assigned campus; empty = all campuses. */
  homeCampus: string;
  /** Campus currently open. */
  campusId: string;
}

export interface SyncStatus {
  state: "off" | "idle" | "syncing" | "offline" | "error" | "reauth";
  message: string;
  lastSyncAt: number;
}

/** The online copy of the records (a private GitHub repository). */
export interface CloudStatus {
  /** An access token exists on this computer (built in or entered in Settings). */
  configured: boolean;
  /** "built-in" | "saved" | "" */
  source: string;
  hasBuiltIn: boolean;
  repo: string;
  tokenHint: string;
  connected: boolean;
  needsReauth: boolean;
  needsChoice: boolean;
  repoUrl: string;
  pending: boolean;
  sync: SyncStatus;
}

export interface AppStatus {
  initialized: boolean;
  schoolName: string;
  user: SessionUser | null;
  cloud: CloudStatus;
  version: string;
  recovery: string | null;
}

export interface Campus {
  id: string;
  name: string;
  code: string;
  address: string;
  phone: string;
  email: string;
  bankDetails: string;
  sortOrder: number;
}

export type Settings = Record<string, string>;

export interface UserRow {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  active: boolean;
  campusId: string;
  createdAt: number;
}

export interface ClassRow {
  id: string;
  name: string;
  sections: string;
  sortOrder: number;
  studentCount: number;
}

export interface FeeHead {
  id: string;
  name: string;
  /** "monthly" = charged on monthly vouchers (only in `months` if set); "once" = one-time fee. */
  frequency: "monthly" | "once";
  /** Comma separated month numbers, e.g. "8" or "12,5". Empty = every month. */
  months: string;
  sortOrder: number;
  active: boolean;
}

export interface ClassFee {
  classId: string;
  feeHeadId: string;
  /** Minor units (paisa). */
  amount: number;
}

export type StudentStatus = "active" | "left" | "graduated";

export interface Student {
  id: string;
  admissionNo: string;
  rollNo: string;
  name: string;
  fatherName: string;
  motherName: string;
  gender: string;
  dob: string;
  phone: string;
  phone2: string;
  email: string;
  address: string;
  classId: string;
  section: string;
  admissionDate: string;
  status: StudentStatus;
  familyCode: string;
  notes: string;
  campusId: string;
  /** First month (YYYY-MM) fees are charged. No vouchers are made for earlier months. */
  feeStart: string;
}

/** One fee type amount, in minor units. */
export interface StudentFee {
  feeHeadId: string;
  amount: number;
}

export interface StudentRow extends Student {
  className: string;
  billed: number;
  paid: number;
  /** Positive = amount due, negative = paid in advance. */
  balance: number;
}

export interface Concession {
  feeHeadId: string;
  kind: "percent" | "fixed";
  /** Percent (0 to 100) or a fixed amount in minor units. */
  value: number;
  reason: string;
}

export interface StudentDetail {
  student: Student;
  className: string;
  concessions: Concession[];
  siblings: StudentRow[];
  /** The student's own monthly fees (fixed at admission, raised on promotion). */
  fees: StudentFee[];
  /** What the class charges new admissions today, for comparison. */
  classFees: StudentFee[];
}

export type VoucherStatus = "paid" | "partial" | "unpaid";

export interface InvoiceRow {
  id: string;
  number: string;
  studentId: string;
  campusId: string;
  classId: string;
  period: string;
  issueDate: string;
  dueDate: string;
  note: string;
  createdAt: number;
  total: number;
  paid: number;
  balance: number;
  status: VoucherStatus;
  overdue: boolean;
  studentName: string;
  fatherName: string;
  admissionNo: string;
  phone: string;
  className: string;
  section: string;
  periodLabel: string;
}

export interface InvoiceItem {
  id: string;
  feeHeadId: string;
  description: string;
  amount: number;
  kind: "fee" | "discount" | "charge" | "fine";
}

export interface BankAccount {
  id: string;
  campusId: string;
  bankName: string;
  accountTitle: string;
  accountNumber: string;
  iban: string;
  branch: string;
  sortOrder: number;
  active: boolean;
}

export interface VoucherDoc {
  invoice: InvoiceRow;
  items: InvoiceItem[];
  student: Student;
  /** Unpaid from earlier vouchers; negative = advance already paid. */
  previousBalance: number;
  payable: number;
  lateFee: number;
  lateFeeMode: "none" | "fixed" | "per_day";
  /** Where parents can pay (active accounts of the voucher's campus). */
  bankAccounts: BankAccount[];
  /** The voucher's campus (use this for the header, vouchers may come from several campuses). */
  campus: Campus;
}

export interface MonthResult {
  period: string;
  created: number;
  amount: number;
}

export interface GenerateResult {
  created: number;
  skippedExisting: number;
  skippedEmpty: number;
  /** Student-months before the student's fee start month. */
  skippedNotStarted: number;
  totalAmount: number;
  students: number;
  months: MonthResult[];
  /** Vouchers made in this run (empty for a check-only run). */
  invoiceIds: string[];
}

export interface GenerateInput {
  /** First month, YYYY-MM. */
  period: string;
  /** 1 to 12 months starting from `period`. */
  months: number;
  /** Empty = all classes. */
  classIds: string[];
  /** Only these students (one person). Empty = everyone in the chosen classes. */
  studentIds: string[];
  /** Issue and due date of the first month. */
  issueDate: string;
  dueDate: string;
  /** Due day for later months; 0 = the school's usual due day. */
  dueDay: number;
  note: string;
  dryRun: boolean;
}

export interface PromotionMove {
  studentId: string;
  /** promote = next class, keep = failed and stays, graduate = passed out, left = left school */
  action: "promote" | "keep" | "graduate" | "left";
  toClassId?: string;
  toSection?: string;
}

export interface FeeIncrement {
  /** The class the students are leaving. */
  fromClassId: string;
  feeHeadId: string;
  /** Added to each student's own fee, minor units. */
  amount: number;
}

export interface PromotionResult {
  promoted: number;
  keptBack: number;
  graduated: number;
  left: number;
  feesIncreased: number;
}

export interface ProofInput {
  fileName: string;
  /** File bytes, base64 (no "data:" prefix). */
  dataBase64: string;
}

export interface ProofData {
  fileName: string;
  mime: string;
  dataBase64: string;
  addedBy: string;
  addedAt: number;
}

export interface SetupCampusSummary {
  name: string;
  classes: number;
  students: number;
  bankAccounts: number;
}

export interface SetupSummary {
  schoolName: string;
  campuses: SetupCampusSummary[];
  feeTypes: number;
  students: number;
  staff: number;
  payments: number;
  expenses: number;
  voucherMonths: string;
  errors: string[];
  warnings: string[];
}

export interface CloudSetupFile {
  path: string;
  name: string;
  size: number;
}

export interface Charge {
  id: string;
  description: string;
  amount: number;
  invoiceId: string;
  createdAt: number;
}

export interface LedgerEntry {
  date: string;
  kind: "voucher" | "payment";
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
  refId: string;
}

export interface PaymentRow {
  id: string;
  receiptNo: string;
  date: string;
  studentId: string;
  studentName: string;
  fatherName: string;
  admissionNo: string;
  classId: string;
  className: string;
  section: string;
  amount: number;
  method: string;
  reference: string;
  note: string;
  receivedBy: string;
  receivedByName: string;
  voided: boolean;
  voidReason: string;
  createdAt: number;
  bankAccountId: string;
  /** e.g. "Meezan Bank, 0123456789" when paid into a school account. */
  bankLabel: string;
  /** A screenshot or bank slip is attached. */
  hasProof: boolean;
}

export interface StudentAccount {
  invoices: InvoiceRow[];
  payments: PaymentRow[];
  pendingCharges: Charge[];
  ledger: LedgerEntry[];
  billed: number;
  paid: number;
  balance: number;
}

export interface FineLine {
  invoiceId: string;
  periodLabel: string;
  daysLate: number;
  amount: number;
}

export interface CollectInfo {
  student: Student;
  className: string;
  openInvoices: InvoiceRow[];
  billed: number;
  paid: number;
  balance: number;
  suggestedFine: number;
  fineLines: FineLine[];
  recentPayments: PaymentRow[];
}

export interface ReceiptDoc {
  payment: PaymentRow;
  student: Student;
  className: string;
  lines: { label: string; amount: number }[];
  balanceAfter: number;
}

export interface Expense {
  id: string;
  date: string;
  category: string;
  description: string;
  amount: number;
  method: string;
  paidTo: string;
  reference: string;
  createdBy: string;
  createdByName: string;
}

export interface MonthPoint {
  period: string;
  label: string;
  billed: number;
  collected: number;
  expenses: number;
}

export interface ClassOutstanding {
  classId: string;
  className: string;
  students: number;
  billed: number;
  paid: number;
  outstanding: number;
  defaulters: number;
}

export interface NamedTotal {
  name: string;
  count: number;
  amount: number;
}

export interface Dashboard {
  activeStudents: number;
  todayCollection: number;
  todayCount: number;
  monthCollection: number;
  monthBilled: number;
  monthExpenses: number;
  outstanding: number;
  advance: number;
  defaulters: number;
  monthly: MonthPoint[];
  classes: ClassOutstanding[];
  methods: { method: string; count: number; amount: number }[];
  recentPayments: PaymentRow[];
}

export interface CampusSummary {
  campusId: string;
  campusName: string;
  activeStudents: number;
  todayCollection: number;
  monthCollection: number;
  monthExpenses: number;
  outstanding: number;
  defaulters: number;
}

export interface CollectionReport {
  rows: PaymentRow[];
  total: number;
  count: number;
  byMethod: NamedTotal[];
  byUser: NamedTotal[];
  byClass: NamedTotal[];
  byDay: NamedTotal[];
}

export interface DefaulterRow {
  studentId: string;
  name: string;
  fatherName: string;
  admissionNo: string;
  classId: string;
  className: string;
  section: string;
  phone: string;
  status: StudentStatus;
  balance: number;
  unpaidVouchers: number;
  oldestUnpaid: string;
  unpaidMonths: string;
  lastPaymentDate: string;
}

export interface MonthSummary {
  period: string;
  label: string;
  gross: number;
  concessions: number;
  fines: number;
  billed: number;
  collected: number;
  expenses: number;
  vouchers: number;
}

export interface HeadSummary {
  name: string;
  kind: string;
  lines: number;
  amount: number;
}

export interface IncomeExpense {
  months: MonthPoint[];
  byCategory: NamedTotal[];
  income: number;
  expense: number;
}

export interface ActivityRow {
  id: string;
  at: number;
  userName: string;
  campusName: string;
  action: string;
  details: string;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  createdClasses: string[];
  errors: string[];
}

export interface LocalBackup {
  path: string;
  kind: "latest" | "daily" | "safety";
  modifiedAt: number;
  size: number;
}

export interface BackupInfo {
  backups: LocalBackup[];
  extraFolder: string;
  dataFolder: string;
}

export interface RecoveryInfo {
  problem: string;
  backups: LocalBackup[];
  cloudAvailable: boolean;
}

export interface ConnectResult {
  repo: string;
  remoteFound: boolean;
  needsChoice: boolean;
  adopted: boolean;
}

export interface CloudBackup {
  id: string;
  name: string;
  /** "recent" (the current and previous full copy) | "daily" (one per day) */
  kind: "recent" | "daily";
  createdAt: string;
  size: number;
}

export interface StudentFilter {
  search?: string;
  classId?: string;
  section?: string;
  status?: "" | StudentStatus;
}

export interface InvoiceFilter {
  period?: string;
  classId?: string;
  status?: "" | "paid" | "unpaid" | "partial" | "overdue";
  search?: string;
  studentId?: string;
  /** Administrators of all campuses: list vouchers of every campus. */
  allCampuses?: boolean;
}

export interface PaymentFilter {
  from?: string;
  to?: string;
  method?: string;
  userId?: string;
  classId?: string;
  search?: string;
  studentId?: string;
  includeVoided?: boolean;
  limit?: number;
}

export interface DefaulterFilter {
  classId?: string;
  section?: string;
  minBalance?: number;
  minVouchers?: number;
  includeInactive?: boolean;
  onlyOverdue?: boolean;
}

export interface CollectInput {
  studentId: string;
  amount: number;
  date: string;
  method: string;
  reference: string;
  note: string;
  discount: number;
  discountReason: string;
  fine: number;
  fineInvoiceIds: string[];
  /** School bank account the money was paid into (bank transfers). */
  bankAccountId?: string;
  /** Screenshot or slip from the parent. */
  proof?: ProofInput;
}

const call = <T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);

export const api = {
  // accounts and campuses
  appStatus: () => call<AppStatus>("app_status"),
  setupSchool: (input: {
    schoolName: string;
    campuses: Partial<Campus>[];
    currency: string;
    adminFullName: string;
    adminUsername: string;
    adminPassword: string;
    seedDefaults: boolean;
  }) => call<SessionUser>("setup_school", { input }),
  login: (username: string, password: string) => call<SessionUser>("login", { username, password }),
  logout: () => call<void>("logout"),
  changePassword: (oldPassword: string, newPassword: string) => call<void>("change_password", { oldPassword, newPassword }),
  resetPasswordAfterCheck: (username: string, newPassword: string) =>
    call<void>("reset_password_after_check", { username, newPassword }),
  resetCandidates: () => call<string[]>("reset_candidates"),
  listUsers: () => call<UserRow[]>("list_users"),
  listUserNames: () => call<UserRow[]>("list_user_names"),
  saveUser: (input: { id?: string; username: string; fullName: string; role: Role; active: boolean; campusId: string; password?: string }) =>
    call<string>("save_user", { input }),
  deleteUser: (id: string) => call<void>("delete_user", { id }),
  listCampuses: () => call<Campus[]>("list_campuses"),
  switchCampus: (campusId: string) => call<SessionUser>("switch_campus", { campusId }),
  saveCampus: (input: Partial<Campus>) => call<string>("save_campus", { input }),
  deleteCampus: (id: string) => call<void>("delete_campus", { id }),

  // settings
  getSettings: () => call<Settings>("get_settings"),
  saveSettings: (values: Settings) => call<void>("save_settings", { values }),

  // classes and fees
  listClasses: () => call<ClassRow[]>("list_classes"),
  saveClass: (input: { id?: string; name: string; sections: string; sortOrder: number }) => call<string>("save_class", { input }),
  deleteClass: (id: string) => call<void>("delete_class", { id }),
  listFeeHeads: () => call<FeeHead[]>("list_fee_heads"),
  saveFeeHead: (input: { id?: string; name: string; frequency: "monthly" | "once"; months: string; sortOrder: number; active: boolean }) =>
    call<string>("save_fee_head", { input }),
  deleteFeeHead: (id: string) => call<void>("delete_fee_head", { id }),
  getFeeStructure: () => call<ClassFee[]>("get_fee_structure"),
  saveFeeStructure: (entries: ClassFee[]) => call<void>("save_fee_structure", { entries }),

  // students
  listStudents: (filter: StudentFilter = {}) => call<StudentRow[]>("list_students", { filter }),
  getStudent: (id: string) => call<StudentDetail>("get_student", { id }),
  nextAdmissionNo: () => call<string>("next_admission_no"),
  /** `fees` = the student's own monthly fees; leave out for a new student to copy today's class fees. */
  saveStudent: (input: { student: Partial<Student>; concessions: Concession[]; chargeOnceHeads?: string[]; fees?: StudentFee[] }) =>
    call<string>("save_student", { input }),
  setStudentFee: (studentId: string, feeHeadId: string, amount: number) => call<void>("set_student_fee_cmd", { studentId, feeHeadId, amount }),
  /** Yearly move to the next class with the fee increase (administrators). */
  promoteSession: (input: { moves: PromotionMove[]; increments: FeeIncrement[]; increaseKeptBack: boolean; newSession: string }) =>
    call<PromotionResult>("promote_session", { input }),
  /** Set every studying student of a class to the class's current amount for one fee type. */
  applyClassFeeToStudents: (classId: string, feeHeadId: string) => call<number>("apply_class_fee_to_students", { classId, feeHeadId }),
  deleteStudent: (id: string) => call<void>("delete_student", { id }),
  promoteStudents: (studentIds: string[], targetClassId: string, targetSection: string, newStatus: "" | StudentStatus) =>
    call<number>("promote_students", { studentIds, targetClassId, targetSection, newStatus }),

  // vouchers
  generateVouchers: (input: GenerateInput) => call<GenerateResult>("generate_vouchers", { input }),
  listInvoices: (filter: InvoiceFilter = {}) => call<InvoiceRow[]>("list_invoices", { filter }),
  voucherDocs: (invoiceIds: string[]) => call<VoucherDoc[]>("voucher_docs", { invoiceIds }),
  getInvoiceItems: (invoiceId: string) => call<InvoiceItem[]>("get_invoice_items", { invoiceId }),
  deleteInvoice: (id: string) => call<void>("delete_invoice", { id }),
  addCharges: (input: { studentIds: string[]; feeHeadId: string; description: string; amount: number; billNow: boolean; dueDate: string }) =>
    call<number>("add_charges", { input }),
  deleteCharge: (id: string) => call<void>("delete_charge", { id }),
  studentAccount: (studentId: string) => call<StudentAccount>("student_account", { studentId }),

  // payments
  listPayments: (filter: PaymentFilter = {}) => call<PaymentRow[]>("list_payments", { filter }),
  collectInfo: (studentId: string) => call<CollectInfo>("collect_info", { studentId }),
  collectPayment: (input: CollectInput) => call<string | null>("collect_payment", { input }),
  voidPayment: (id: string, reason: string) => call<void>("void_payment", { id, reason }),
  receiptDoc: (paymentId: string) => call<ReceiptDoc>("receipt_doc", { paymentId }),
  attachPaymentProof: (paymentId: string, proof: ProofInput) => call<void>("attach_payment_proof", { paymentId, proof }),
  /** null when no proof is attached. */
  paymentProof: (paymentId: string) => call<ProofData | null>("payment_proof", { paymentId }),

  // bank accounts
  listBankAccounts: (campusId?: string) => call<BankAccount[]>("list_bank_accounts", { campusId: campusId ?? null }),
  saveBankAccount: (input: Partial<BankAccount>) => call<string>("save_bank_account", { input }),
  deleteBankAccount: (id: string) => call<void>("delete_bank_account", { id }),

  // setting up from SmartSchoolFees-Setup.xlsx
  inspectSetupFile: (path: string) => call<SetupSummary>("inspect_setup_file", { path }),
  setupFromFile: (path: string, admin: { fullName: string; username: string; password: string }) =>
    call<SessionUser>("setup_from_file", { path, admin }),
  cloudFindSetupFile: () => call<CloudSetupFile | null>("cloud_find_setup_file"),
  /** Downloads the file to this computer; returns its path for inspectSetupFile / setupFromFile. */
  cloudFetchSetupFile: (path: string) => call<string>("cloud_fetch_setup_file", { path }),

  // expenses
  listExpenses: (filter: { from?: string; to?: string; category?: string; search?: string } = {}) =>
    call<Expense[]>("list_expenses", { filter }),
  expenseCategories: () => call<string[]>("expense_categories"),
  saveExpense: (input: Partial<Expense>) => call<string>("save_expense", { input }),
  deleteExpense: (id: string) => call<void>("delete_expense", { id }),

  // reports
  dashboard: () => call<Dashboard>("dashboard"),
  campusOverview: () => call<CampusSummary[]>("campus_overview"),
  reportCollection: (filter: PaymentFilter) => call<CollectionReport>("report_collection", { filter }),
  reportDefaulters: (filter: DefaulterFilter) => call<DefaulterRow[]>("report_defaulters", { filter }),
  reportMonthly: (year: number, startMonth: number) => call<MonthSummary[]>("report_monthly", { year, startMonth }),
  reportClasses: () => call<ClassOutstanding[]>("report_classes"),
  reportFeeHeads: (fromPeriod: string, toPeriod: string) => call<HeadSummary[]>("report_fee_heads", { fromPeriod, toPeriod }),
  reportIncomeExpense: (from: string, to: string) => call<IncomeExpense>("report_income_expense", { from, to }),
  listActivity: (filter: { from?: string; to?: string; userId?: string; campusId?: string; search?: string }) =>
    call<ActivityRow[]>("list_activity", { filter }),

  // Excel
  exportXlsx: (path: string, title: string, subtitle: string, columns: string[], rows: (string | number | null)[][]) =>
    call<void>("export_xlsx", { path, title, subtitle, columns, rows }),
  studentsTemplate: (path: string) => call<void>("students_template", { path }),
  /** Save a PDF (base64) to a full path; missing folders are created. */
  savePdfFile: (path: string, dataBase64: string) => call<void>("save_pdf_file", { path, dataBase64 }),
  importStudents: (path: string) => call<ImportResult>("import_students", { path }),

  // backups and recovery
  backupInfo: () => call<BackupInfo>("backup_info"),
  backupNow: () => call<void>("backup_now"),
  setBackupFolder: (folder: string) => call<void>("set_backup_folder", { folder }),
  backupExport: (path: string) => call<void>("backup_export", { path }),
  backupRestore: (path: string) => call<void>("backup_restore", { path }),
  recoveryInfo: () => call<RecoveryInfo>("recovery_info"),
  recoverFromBackup: (path: string) => call<void>("recover_from_backup", { path }),
  recoverFromCloud: () => call<void>("recover_from_cloud_cmd"),
  recoverStartFresh: () => call<void>("recover_start_fresh"),

  // Online copy (GitHub)
  cloudStatus: () => call<CloudStatus>("cloud_status_cmd"),
  cloudConnect: () => call<ConnectResult>("cloud_connect"),
  cloudSaveLink: (repo: string, token: string) => call<ConnectResult>("cloud_save_link", { repo, token }),
  cloudUseBuiltIn: () => call<ConnectResult>("cloud_use_built_in"),
  cloudResolve: (mode: "cloud" | "merge") => call<boolean>("cloud_resolve", { mode }),
  cloudDisconnect: () => call<void>("cloud_disconnect"),
  syncNow: () => call<CloudStatus>("sync_now"),
  cloudVerifyOwner: (token: string) => call<void>("cloud_verify_owner", { token }),
  listCloudBackups: () => call<CloudBackup[]>("list_cloud_backups"),
  restoreCloudBackup: (id: string) => call<void>("restore_cloud_backup", { id }),
};

/** Error text from a failed call. */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "Something went wrong. Please try again.";
}
