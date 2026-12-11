import type { ReactNode } from "react";
import type { HqHistoricalBaseline } from "@shared/management-hq-history";
import type { HqTargetPlan } from "@shared/management-hq-targets";
import type { HqIncomeComparison } from "@shared/management-hq-income-performance";
import type { HqCostPlan } from "@shared/management-hq-costs";
import type { HqMembershipGrowth } from "@shared/management-hq-membership-growth";
import type { HqWeeklyScorecard } from "@shared/management-hq-weekly";
import type {
  HqCommercialView,
  HqCommercialBreakdown,
} from "@shared/management-hq-commercial";
import type {
  HqPortalOverviewResult,
  HqPortalSection,
} from "@shared/management-hq-portal-overview";

export type ReadState<T> = {
  data?: T;
  loading?: boolean;
  refreshing?: boolean;
  error?: unknown;
  onRetry?: () => void;
};
export type PortalPeriod = {
  year: number;
  month: number;
  mode: "month-to-date" | "previous-month" | "week" | "custom";
};
export type PortalTab = "overview" | "people" | "operations" | "actions";
export type PortalSections = {
  [S in Exclude<HqPortalSection, "income">]: ReadState<
    HqPortalOverviewResult<S>
  >;
};
/** Normalised display contract. Amounts are GBP major-unit decimals, never assumed pennies. */
export interface FinanceIncomeTotals {
  from: string;
  toExclusive: string | null;
  goCardless: string | null;
  goCardlessVat: string | null;
  goCardlessExVat: string | null;
  remittance: string | null;
  incomeAfterVat: string | null;
  goCardlessNote?: string;
}
export interface FinanceMonth {
  month: number;
  goCardless: string | null;
  remittance: string | null;
  /** Shared server-computed values; never reconstructed from gross payouts in the UI. */
  goCardlessVat?: string | null;
  goCardlessExVat?: string | null;
  incomeAfterVat?: string | null;
  yearToDate?: FinanceIncomeTotals;
  incomeComparison?: HqIncomeComparison;
  /** Original-currency decimals, never added to the GBP chart. */
  remittanceByCurrency?: Array<{ currency: string; amount: string }>;
  goCardlessNote?: string;
  remittanceNote?: string;
  coverage: "full_month" | "partial_month" | "unavailable";
  goCardlessCoverage?: "full_month" | "partial_month" | "unavailable";
  remittanceCoverage?: "full_month" | "partial_month" | "unavailable";
  from?: string;
  toExclusive?: string;
}
export interface PortalFinanceView {
  year: number;
  asOf: string;
  months: FinanceMonth[];
  sourceLabel: string;
  goCardlessSource?: string;
  /** Calendar windows do not certify complete provider history. */
  recordedHistoryUnverified?: true;
  warnings: string[];
  /** Only server-certified matching partial/full windows may populate this field. */
  comparison?: {
    month: number;
    label: string;
    goCardlessChange: string | null;
    remittanceChange: string | null;
  };
}
export interface PeoplePriority {
  id: string;
  name: string;
  detail: string;
  href: string;
  kind: "recruitment" | "learning" | "membership" | "calls";
}
export interface PortalPeopleView {
  year: number;
  month: number;
  asOf: string;
  priorities: PeoplePriority[];
  warnings: string[];
  movements?: { joined: number; notices: number; cancellations: number };
  groups?: { persons: number; linkedGroups: number; ungrouped: number };
  growth?: HqMembershipGrowth;
}
export interface PortalAction {
  id: string;
  title: string;
  description: string;
  status: "open" | "in_progress" | "waiting" | "completed" | "cancelled";
  ownerUserId: number;
  ownerName: string;
  dueDate: string;
  outcome: string;
  agentUserId: number | null;
}
export interface ActionDraft {
  title: string;
  description: string;
  ownerUserId: number;
  status: PortalAction["status"];
  dueDate: string;
  outcome: string;
  agentUserId: number | null;
}
export interface PortalActionsProps {
  state: ReadState<PortalAction[]>;
  staff: Array<{ id: number; name: string }>;
  agents?: Array<{ id: number; name: string }>;
  saving?: boolean;
  onCreate?: (draft: ActionDraft) => Promise<void>;
  onStatusChange?: (
    id: string,
    status: PortalAction["status"],
    outcome: string
  ) => Promise<void>;
}
export interface PortalFirstViewProps {
  period: PortalPeriod;
  onPeriodChange: (period: PortalPeriod) => void;
  finance: ReadState<PortalFinanceView>;
  people: ReadState<PortalPeopleView>;
  sections: PortalSections;
  manual: ReadState<HqHistoricalBaseline>;
  targets: ReadState<HqTargetPlan>;
  onRefresh: () => void;
  dataTools?: ReactNode;
  actions?: PortalActionsProps;
  onEditIncomeTarget?: () => void;
  costs?: ReadState<HqCostPlan>;
  onEditCosts?: () => void;
  additionalIncome?: ReactNode;
  weekly?: ReadState<HqWeeklyScorecard>;
  onLoadWeekly?: () => void;
  commercial?: ReadState<HqCommercialView>;
  commercialBreakdown?: ReadState<HqCommercialBreakdown>;
  onLoadCommercialBreakdown?: () => void;
  now?: Date;
}
export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export function londonMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  return {
    year: Number(parts.find(part => part.type === "year")!.value),
    month: Number(parts.find(part => part.type === "month")!.value),
  };
}
export function validPeriod(value: { year: number; month: number }) {
  return (
    Number.isInteger(value.year) &&
    value.year >= 2000 &&
    value.year <= 2100 &&
    Number.isInteger(value.month) &&
    value.month >= 1 &&
    value.month <= 12
  );
}
export function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
export function numeric(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^-?(0|[1-9]\d{0,14})(\.\d{1,2})?$/.test(value)
  )
    return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}
export function money(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^-?(0|[1-9]\d{0,14})(\.\d{1,2})?$/.test(value)
  )
    return "Unavailable";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  return `${negative ? "-" : ""}£${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction.padEnd(2, "0")}`;
}
export function count(value: unknown) {
  return validCount(value) ? value.toLocaleString("en-GB") : "Unavailable";
}
export function safeHref(value: unknown): value is string {
  return typeof value === "string" && /^\/(?!\/)[^\s\\]*$/.test(value);
}
