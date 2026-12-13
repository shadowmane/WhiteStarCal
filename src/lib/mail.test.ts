import { describe, expect, it } from "vitest";
import type { Asset } from "../bindings/Asset";
import type { LookupItem } from "../bindings/LookupItem";
import type { LookupMap } from "./lookups";
import {
  buildReport,
  DEFAULT_REPORT_OPTIONS,
  describeResult,
  describeSchedule,
  ownerReminders,
  parseOptions,
  reportContent,
  resolveRecipients,
} from "./mail";

function asset(id: number, tag: string, over: Partial<Asset> = {}): Asset {
  return {
    id,
    asset_tag: tag,
    kind: "instrument",
    parent_id: null,
    parent_tag: null,
    description: `${tag} description`,
    manufacturer_id: null,
    manufacturer_name: "Fluke",
    model_number: "87V",
    serial_number: null,
    location_id: 1,
    location_name: "Lab A",
    department_id: null,
    department_name: null,
    owner_id: null,
    owner_name: null,
    owner_since: null,
    status_id: 1,
    status_name: "Active",
    status_role: null,
    previous_status_id: null,
    warranty_end_date: null,
    cal_interval: { value: 12, unit: "months", end_of_month: false },
    in_service_date: null,
    first_cal_date: null,
    last_cal_date: null,
    last_cal_date_entered: null,
    next_cal_date: null,
    calibration_extended: false,
    cal_aggregate: false,
    due_status: "no_schedule",
    child_count: 0,
    notes: null,
    is_archived: false,
    row_version: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function owner(id: number, name: string, is_active = true): LookupItem {
  return {
    id,
    kind: "owner",
    name,
    description: null,
    is_active,
    sort_order: 0,
    is_internal: null,
    tracks_due: null,
    counts_as_calibration: null,
    is_extension: null,
    is_repair: null,
    status_role: null,
    user_id: null,
    user_name: null,
    contact_name: null,
    contact_owner_id: null,
    email: null,
    phone: null,
    address: null,
    department_id: null,
    department_name: null,
  };
}

const lists = (owners: LookupItem[]): LookupMap =>
  ({
    owner: owners,
    location: [],
    department: [],
    manufacturer: [],
    provider: [],
    status: [],
    service_type: [],
  }) as LookupMap;

describe("ownerReminders", () => {
  const today = "2026-11-20";
  const assets = [
    asset(1, "LATE", {
      owner_id: 1,
      owner_name: "Pat",
      next_cal_date: "2026-11-01",
      due_status: "overdue",
    }),
    asset(2, "SOON", {
      owner_id: 1,
      owner_name: "Pat",
      next_cal_date: "2026-12-10",
      due_status: "due_soon",
    }),
    asset(3, "FINE", {
      owner_id: 2,
      owner_name: "Kim",
      next_cal_date: "2027-06-01",
      due_status: "current",
    }),
    asset(4, "THEIRS", {
      owner_id: 3,
      owner_name: "Gone",
      next_cal_date: "2026-11-01",
      due_status: "overdue",
    }),
  ];

  it("writes to each active owner with items due, listing them", () => {
    const content = ownerReminders(
      assets,
      lists([owner(1, "Pat"), owner(2, "Kim"), owner(3, "Gone", false)]),
      { within_days: 30 },
      today,
    );
    expect(content.type).toBe("per_owner");
    if (content.type !== "per_owner") return;
    expect(content.messages.map((m) => m.owner_id)).toEqual([1]);
    const text = content.messages[0].summary;
    expect(text).toContain("Hello Pat,");
    expect(text).toContain("LATE LATE description: 2026-11-01 (19 days overdue)");
    expect(text).toContain("SOON SOON description: 2026-12-10 (due in 20 days)");
    expect(content.messages[0].sheet.rows).toHaveLength(2);
  });

  it("can stick to overdue items", () => {
    const content = ownerReminders(assets, lists([owner(1, "Pat")]), { within_days: 0 }, today);
    if (content.type !== "per_owner") throw new Error("per owner");
    expect(content.messages[0].sheet.rows.map((r) => r[0])).toEqual(["LATE"]);
  });
});

describe("saved report options", () => {
  it("fall back to the defaults for anything missing or unreadable", () => {
    expect(parseOptions('{"within_days":60}', DEFAULT_REPORT_OPTIONS).within_days).toBe(60);
    expect(parseOptions('{"within_days":60}', DEFAULT_REPORT_OPTIONS).oot_days).toBe(365);
    expect(parseOptions("not json", DEFAULT_REPORT_OPTIONS)).toEqual(DEFAULT_REPORT_OPTIONS);
  });

  it("build the same due report as the Reports page", () => {
    const assets = [
      asset(1, "LATE", {
        owner_id: 1,
        next_cal_date: "2026-11-01",
        due_status: "overdue",
      }),
    ];
    const table = buildReport(
      "due",
      DEFAULT_REPORT_OPTIONS,
      { assets, calibrations: null, lookups: undefined },
      "2026-11-20",
    );
    expect(table?.rows.map((r) => r[0])).toEqual(["LATE"]);
    expect(
      buildReport("oot", DEFAULT_REPORT_OPTIONS, {
        assets,
        calibrations: null,
        lookups: undefined,
      }),
    ).toBeNull();
  });
});

describe("describing", () => {
  it("schedules", () => {
    expect(describeSchedule("never", null)).toBe("Not scheduled");
    expect(describeSchedule("weekly", 1)).toBe("Weekly on Monday");
    expect(describeSchedule("monthly", 15)).toBe("Monthly on day 15");
  });

  it("send results", () => {
    expect(describeResult({ sent_to: ["a@x.com"], skipped: ["Kim"], errors: [] })).toEqual({
      ok: true,
      text: "Sent to a@x.com. Skipped (no email address): Kim.",
    });
    expect(describeResult({ sent_to: [], skipped: [], errors: ["refused"] }).ok).toBe(false);
  });
});

describe("resolveRecipients", () => {
  const directory = {
    configured: true,
    from: "Lab <lab@x.com>",
    users: [
      { id: 1, name: "Pat", email: "pat@x.com", is_active: true },
      { id: 2, name: "Kim", email: null, is_active: true },
      { id: 3, name: "Gone", email: "gone@x.com", is_active: false },
    ],
    owners: [
      { id: 1, name: "Pat (owner)", email: "PAT@x.com", is_active: true },
      { id: 2, name: "Lab team", email: "team@x.com", is_active: true },
    ],
  };

  it("lists each address once, skips people without one, and leaves out inactive users", () => {
    const r = resolveRecipients(directory, {
      user_ids: [1, 2, 3],
      owner_ids: [1, 2],
      addresses: ["qa@x.com", "team@x.com"],
    });
    expect(r.to).toEqual([
      { name: "Pat", email: "pat@x.com" },
      { name: "Lab team", email: "team@x.com" },
      { name: null, email: "qa@x.com" },
    ]);
    expect(r.skipped).toEqual(["Kim"]);
  });
});

describe("reportContent", () => {
  it("writes the message that is previewed and sent", () => {
    const c = reportContent(
      { title: "Due and overdue", subtitle: "Overdue items · as of 2026-11-20", columns: [], rows: [["A"], ["B"]] },
      "2026-11-20",
    );
    expect(c.subject).toBe("Due and overdue (2026-11-20)");
    expect(c.summary).toBe(
      "Due and overdue: 2 rows.\nOverdue items · as of 2026-11-20\n\nThe report is attached as an Excel file.",
    );
    expect(c.file_name).toBe("Due and overdue 2026-11-20.xlsx");
  });
});
