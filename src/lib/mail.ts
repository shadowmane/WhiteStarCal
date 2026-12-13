// Email: building the reports and reminders that are mailed, and sending the scheduled
// ones. Reports are built exactly as the Reports page builds them; who receives them is
// saved with the mailing and looked up by the app's backend.

import type { Asset } from "../bindings/Asset";
import type { CalibrationRecord } from "../bindings/CalibrationRecord";
import type { Frequency } from "../bindings/Frequency";
import type { MailContent } from "../bindings/MailContent";
import type { MailDirectory } from "../bindings/MailDirectory";
import type { Mailing } from "../bindings/Mailing";
import type { Recipients } from "../bindings/Recipients";
import type { SendResult } from "../bindings/SendResult";
import { api } from "./api";
import { currencySymbol } from "./currency";
import { dateFormat } from "./dates";
import type { LookupMap } from "./lookups";
import {
  addDays,
  dueReport,
  invoicedReport,
  isoToday,
  outOfToleranceReport,
  registerReport,
  type ReportTable,
  toSheet,
} from "./reports";
import { LOOKUP_KINDS } from "./format";

export type ReportId = "due" | "oot" | "register" | "invoiced";

export const REPORT_NAMES: Record<ReportId, string> = {
  due: "Due and overdue",
  oot: "Out of tolerance",
  register: "Instrument register",
  invoiced: "Invoiced calibrations",
};

/** A report's filters as saved with its mailing. */
export interface ReportOptions {
  within_days: number;
  location_id: number | null;
  department_id: number | null;
  owner_id: number | null;
  /** Out of tolerance: how many days back from the day it's sent. */
  oot_days: number;
  include_archived: boolean;
  provider_id: number | null;
  /** Invoiced: one year, or every year when null... */
  year: number | null;
  /** ...unless this is set: whatever the current year is when it's sent. */
  this_year: boolean;
}

export const DEFAULT_REPORT_OPTIONS: ReportOptions = {
  within_days: 30,
  location_id: null,
  department_id: null,
  owner_id: null,
  oot_days: 365,
  include_archived: false,
  provider_id: null,
  year: null,
  this_year: true,
};

export function parseOptions<T extends object>(json: string | undefined, defaults: T): T {
  try {
    return { ...defaults, ...(json ? (JSON.parse(json) as Partial<T>) : {}) };
  } catch {
    return defaults;
  }
}

function nameOf(list: { id: number; name: string }[] | undefined, id: number | null): string | undefined {
  return id == null ? undefined : list?.find((i) => i.id === id)?.name;
}

export interface ReportData {
  assets: Asset[];
  /** Needed for the out-of-tolerance and invoiced reports. */
  calibrations: CalibrationRecord[] | null;
  lookups: LookupMap | undefined;
}

/** Builds a report from its options, as the Reports page does. */
export function buildReport(id: ReportId, o: ReportOptions, data: ReportData, today = isoToday()): ReportTable | null {
  const { assets, calibrations, lookups: l } = data;
  switch (id) {
    case "due":
      return dueReport(
        assets,
        {
          withinDays: o.within_days,
          locationId: o.location_id,
          departmentId: o.department_id,
          ownerId: o.owner_id,
        },
        today,
        {
          location: nameOf(l?.location, o.location_id),
          department: nameOf(l?.department, o.department_id),
          owner: nameOf(l?.owner, o.owner_id),
        },
      );
    case "oot":
      return calibrations ? outOfToleranceReport(calibrations, assets, addDays(today, -o.oot_days), today) : null;
    case "invoiced": {
      if (!calibrations) return null;
      const year = o.this_year ? Number(today.slice(0, 4)) : o.year;
      return invoicedReport(calibrations, assets, o.provider_id, year, nameOf(l?.provider, o.provider_id));
    }
    case "register": {
      const filtered = assets.filter(
        (a) =>
          (o.location_id == null || a.location_id === o.location_id) &&
          (o.department_id == null || a.department_id === o.department_id) &&
          (o.owner_id == null || a.owner_id === o.owner_id),
      );
      const note = [
        nameOf(l?.location, o.location_id),
        nameOf(l?.department, o.department_id),
        nameOf(l?.owner, o.owner_id),
      ]
        .filter(Boolean)
        .join(" · ");
      return registerReport(filtered, o.include_archived, note);
    }
  }
}

/** The organization's formats, so the attachment matches what the app shows. */
function sheetOf(table: ReportTable) {
  return {
    ...toSheet(table),
    currency_symbol: currencySymbol(),
    date_format: dateFormat(),
  };
}

/** Ends every email; the backend adds it (`FOOTER` in src-tauri/src/mail.rs). */
export const MAIL_FOOTER = "\n\n--\nSent by White Star Calibration.";

/** What emailing `table` sends. */
export function reportContent(table: ReportTable, today = isoToday()): MailContent & { type: "report" } {
  const rows = table.rows.length;
  return {
    type: "report",
    subject: `${table.title} (${today})`,
    summary: [
      `${table.title}: ${rows === 0 ? "nothing to report" : `${rows} ${rows === 1 ? "row" : "rows"}`}.`,
      ...(table.subtitle ? [table.subtitle] : []),
      "",
      "The report is attached as an Excel file.",
    ].join("\n"),
    sheet: sheetOf(table),
    file_name: `${table.title} ${today}.xlsx`,
  };
}

/**
 * Who a mailing reaches, as the backend works it out: chosen active users and chosen
 * owners with an address, plus other addresses, without repeats. People without an
 * address are skipped.
 */
export function resolveRecipients(
  directory: MailDirectory,
  r: Recipients,
): { to: { name: string | null; email: string }[]; skipped: string[] } {
  const to: { name: string | null; email: string }[] = [];
  const skipped: string[] = [];
  const add = (name: string | null, email: string | null) => {
    if (!email) {
      if (name) skipped.push(name);
    } else if (!to.some((t) => t.email.toLowerCase() === email.toLowerCase())) {
      to.push({ name, email });
    }
  };
  for (const u of directory.users) if (r.user_ids.includes(u.id) && u.is_active) add(u.name, u.email);
  for (const o of directory.owners) if (r.owner_ids.includes(o.id)) add(o.name, o.email);
  for (const a of r.addresses) add(null, a);
  return { to, skipped };
}

/** Owner reminders' options as saved. */
export interface ReminderOptions {
  within_days: number;
}

export const DEFAULT_REMINDER_OPTIONS: ReminderOptions = { within_days: 30 };

/** An email for each owner with items due within the window or overdue. */
export function ownerReminders(
  assets: Asset[],
  lookups: LookupMap,
  o: ReminderOptions,
  today = isoToday(),
): MailContent {
  const messages = [];
  for (const owner of lookups.owner) {
    if (!owner.is_active) continue;
    const table = dueReport(
      assets,
      {
        withinDays: o.within_days,
        locationId: null,
        departmentId: null,
        ownerId: owner.id,
      },
      today,
      { owner: owner.name },
    );
    if (table.rows.length === 0) continue;
    const lines = table.rows.slice(0, 25).map((r) => {
      const [tag, description, , , , , , , due, days] = r;
      const left = Number(days);
      const when = left < 0 ? `${-left} days overdue` : left === 0 ? "due today" : `due in ${left} days`;
      return `  - ${tag} ${description}: ${due} (${when})`;
    });
    if (table.rows.length > 25) lines.push(`  ...and ${table.rows.length - 25} more (see the attachment).`);
    messages.push({
      owner_id: owner.id,
      summary: [
        `Hello ${owner.name},`,
        "",
        o.within_days === 0
          ? "These items you hold are overdue for calibration:"
          : `These items you hold are overdue or due for calibration within ${o.within_days} days:`,
        "",
        ...lines,
        "",
        "Please arrange their calibration. The full list is attached.",
      ].join("\n"),
      sheet: sheetOf(table),
      file_name: `Due and overdue ${today}.xlsx`,
    });
  }
  return {
    type: "per_owner",
    subject: `Calibration reminder (${today})`,
    messages,
  };
}

async function loadLookups(): Promise<LookupMap> {
  const lists = await Promise.all(LOOKUP_KINDS.map((k) => api.listLookups(k, true)));
  return Object.fromEntries(LOOKUP_KINDS.map((k, i) => [k, lists[i]])) as LookupMap;
}

/** Builds what a saved mailing sends, loading what it needs. `null` for notices. */
export async function contentFor(m: Mailing): Promise<MailContent | null> {
  const today = isoToday();
  const [assets, lookups] = await Promise.all([api.listAssets({ include_archived: true }), loadLookups()]);
  if (m.kind === "owner_reminders") {
    return ownerReminders(assets, lookups, parseOptions(m.options, DEFAULT_REMINDER_OPTIONS), today);
  }
  if (m.kind !== "report" || !m.report) return null;
  const id = m.report as ReportId;
  const o = parseOptions(m.options, DEFAULT_REPORT_OPTIONS);
  const calibrations =
    id === "oot"
      ? await api.listCalibrations({
          from_date: addDays(today, -o.oot_days),
          to_date: today,
        })
      : id === "invoiced"
        ? await api.listCalibrations()
        : null;
  const table = buildReport(id, o, { assets, calibrations, lookups }, today);
  return table ? reportContent(table, today) : null;
}

let running = false;

/**
 * Sends whatever scheduled mail is due and this copy of the app gets to send. Called
 * now and then while someone is signed in; does nothing if email isn't set up.
 */
export async function sendScheduledMail(): Promise<SendResult[]> {
  if (running) return [];
  running = true;
  try {
    const results = [];
    for (const m of await api.claimDueMailings()) {
      const content = await contentFor(m);
      if (content) results.push(await api.sendScheduledMailing(m.id, content));
    }
    return results;
  } finally {
    running = false;
  }
}

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "Weekly on Monday", "Monthly on day 5", "Not scheduled"... */
export function describeSchedule(frequency: Frequency, day: number | null): string {
  switch (frequency) {
    case "never":
      return "Not scheduled";
    case "daily":
      return "Daily";
    case "weekly":
      return `Weekly on ${WEEKDAYS[(day ?? 1) - 1]}`;
    case "monthly":
      return `Monthly on day ${day ?? 1}`;
  }
}

/** A sentence about a send: who got it, who was skipped, what went wrong. */
export function describeResult(r: SendResult): { ok: boolean; text: string } {
  const parts = [];
  if (r.sent_to.length) parts.push(`Sent to ${r.sent_to.join(", ")}.`);
  if (r.skipped.length) parts.push(`Skipped (no email address): ${r.skipped.join(", ")}.`);
  if (r.errors.length) parts.push(r.errors.join(" "));
  if (!parts.length) parts.push("There was nothing to send.");
  return {
    ok: r.errors.length === 0 && r.sent_to.length > 0,
    text: parts.join(" "),
  };
}
