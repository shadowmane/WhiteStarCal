// Pieces shared by the email screens: picking recipients, picking a schedule, and the
// dialog that emails a report from the Reports page.

import { Alert, Button, Modal, toast } from "@heroui/react";
import { FileSpreadsheet, Mail, Send } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import type { Frequency } from "../bindings/Frequency";
import type { MailContact } from "../bindings/MailContact";
import type { MailContent } from "../bindings/MailContent";
import type { MailDirectory } from "../bindings/MailDirectory";
import type { Recipients } from "../bindings/Recipients";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  describeResult,
  describeSchedule,
  MAIL_FOOTER,
  REPORT_NAMES,
  type ReportId,
  type ReportOptions,
  reportContent,
  resolveRecipients,
  WEEKDAYS,
} from "../lib/mail";
import type { ReportTable } from "../lib/reports";
import { useAsync } from "../lib/useAsync";
import { formatDateTime } from "../lib/format";
import { CheckboxInput, SelectInput, TextAreaInput, TextInput } from "./fields";

export const NO_RECIPIENTS: Recipients = {
  user_ids: [],
  owner_ids: [],
  addresses: [],
};

export function useMailDirectory(enabled = true) {
  return useAsync(() => (enabled ? api.mailDirectory() : Promise.resolve(null)), [enabled]);
}

function ContactList({
  title,
  contacts,
  chosen,
  onChange,
  filter,
}: {
  title: string;
  contacts: MailContact[];
  chosen: number[];
  onChange: (ids: number[]) => void;
  filter: string;
}) {
  const shown = contacts.filter(
    (c) =>
      (c.is_active || chosen.includes(c.id)) &&
      (!filter || `${c.name} ${c.email ?? ""}`.toLowerCase().includes(filter.toLowerCase())),
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="text-xs font-semibold tracking-wider text-muted uppercase">
        {title} <span className="font-normal normal-case">({chosen.length} chosen)</span>
      </div>
      <div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-xl border border-separator p-3">
        {shown.length === 0 && <p className="text-sm text-muted">No one{filter ? " matches" : ""}.</p>}
        {shown.map((c) => (
          <CheckboxInput
            key={c.id}
            label={c.name}
            description={c.email ?? "No email address: skipped"}
            isSelected={chosen.includes(c.id)}
            onChange={(on) => onChange(on ? [...chosen, c.id] : chosen.filter((id) => id !== c.id))}
          />
        ))}
      </div>
    </div>
  );
}

/** Users and owners to tick, plus other addresses. People without an address are skipped. */
export function RecipientPicker({
  directory,
  value,
  onChange,
  error,
}: {
  directory?: MailDirectory | null;
  value: Recipients;
  onChange: (r: Recipients) => void;
  error?: string;
}) {
  const [filter, setFilter] = useState("");
  const [addresses, setAddresses] = useState(value.addresses.join("\n"));
  useEffect(() => setAddresses(value.addresses.join("\n")), [value.addresses]);
  if (!directory) return <p className="text-sm text-muted">Loading people…</p>;
  return (
    <div className="flex flex-col gap-3">
      <TextInput label="Find people" value={filter} onChange={setFilter} className="max-w-xs" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ContactList
          title="Users"
          contacts={directory.users}
          chosen={value.user_ids}
          onChange={(user_ids) => onChange({ ...value, user_ids })}
          filter={filter}
        />
        <ContactList
          title="Owners"
          contacts={directory.owners}
          chosen={value.owner_ids}
          onChange={(owner_ids) => onChange({ ...value, owner_ids })}
          filter={filter}
        />
      </div>
      <TextAreaInput
        label="Other email addresses"
        description="For people who aren't users or owners. One per line, or separated by commas."
        value={addresses}
        onChange={(v) => {
          setAddresses(v);
          onChange({
            ...value,
            addresses: v
              .split(/[\n,;]/)
              .map((a) => a.trim())
              .filter(Boolean),
          });
        }}
        rows={2}
        error={error}
      />
    </div>
  );
}

/** How often, and on which day. */
export function ScheduleFields({
  frequency,
  day,
  onChange,
  allowNever = true,
}: {
  frequency: Frequency;
  day: number | null;
  onChange: (frequency: Frequency, day: number | null) => void;
  allowNever?: boolean;
}) {
  const options: { id: Frequency; label: string }[] = [
    ...(allowNever ? [{ id: "never" as Frequency, label: "Only when sent by hand" }] : []),
    { id: "daily", label: "Every day" },
    { id: "weekly", label: "Every week" },
    { id: "monthly", label: "Every month" },
  ];
  return (
    <div className="flex flex-wrap items-start gap-3">
      <SelectInput<Frequency>
        label="Send"
        value={frequency}
        onChange={(f) =>
          f && onChange(f, f === "weekly" ? (day && day <= 7 ? day : 1) : f === "monthly" ? (day ?? 1) : null)
        }
        options={options}
        allowEmpty={false}
        className="w-56"
      />
      {frequency === "weekly" && (
        <SelectInput<number>
          label="On"
          value={day ?? 1}
          onChange={(d) => d && onChange(frequency, d)}
          options={WEEKDAYS.map((label, i) => ({ id: i + 1, label }))}
          allowEmpty={false}
          className="w-44"
        />
      )}
      {frequency === "monthly" && (
        <SelectInput<number>
          label="On day"
          value={day ?? 1}
          onChange={(d) => d && onChange(frequency, d)}
          options={Array.from({ length: 28 }, (_, i) => ({
            id: i + 1,
            label: String(i + 1),
          }))}
          allowEmpty={false}
          className="w-32"
        />
      )}
    </div>
  );
}

/** The note shown when nobody has set up the mail server yet. */
export function MailNotSetUp() {
  const { can } = useAuth();
  return (
    <Alert status="warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Email isn't set up yet</Alert.Title>
        <Alert.Description>
          {can("admin") ? (
            <>
              Enter the mail server in{" "}
              <Link to="/settings?tab=configuration" className="font-medium underline">
                Settings &gt; Configuration
              </Link>{" "}
              first. You can still choose recipients and a schedule now.
            </>
          ) : (
            "An administrator needs to enter the mail server in Settings first. You can still choose recipients and a schedule now."
          )}
        </Alert.Description>
      </Alert.Content>
    </Alert>
  );
}

type EmailReportProps = {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  report: ReportId;
  options: ReportOptions;
  table: ReportTable | null;
};

function PreviewRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 border-b border-separator px-4 py-2 text-sm">
      <div className="text-muted">{label}</div>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

/** The email as recipients will get it, updated as recipients are picked. */
function MessagePreview({
  directory,
  recipients,
  content,
  scheduled,
}: {
  directory?: MailDirectory | null;
  recipients: Recipients;
  content: (MailContent & { type: "report" }) | null;
  scheduled: boolean;
}) {
  const { to, skipped } = directory ? resolveRecipients(directory, recipients) : { to: [], skipped: [] };
  const rows = content?.sheet.rows.length ?? 0;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="text-xs font-semibold tracking-wider text-muted uppercase">Preview</div>
      <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-separator">
        <PreviewRow label="From">
          {directory?.from ?? <span className="text-muted">Set in Settings &gt; Configuration</span>}
        </PreviewRow>
        <PreviewRow label="To">
          {to.length === 0 ? (
            <span className="text-muted">Nobody yet: choose people with email addresses.</span>
          ) : (
            to.map((t) => (t.name ? `${t.name} <${t.email}>` : t.email)).join(", ")
          )}
          {skipped.length > 0 && (
            <div className="mt-0.5 text-xs text-warning">Skipped, no email address: {skipped.join(", ")}</div>
          )}
        </PreviewRow>
        <PreviewRow label="Subject">{content?.subject ?? "—"}</PreviewRow>
        <div className="px-4 py-3 text-sm whitespace-pre-wrap">
          {content ? content.summary + MAIL_FOOTER : "The report is still loading."}
        </div>
        {content && (
          <div className="flex items-center gap-2 border-t border-separator bg-default/40 px-4 py-2 text-sm">
            <FileSpreadsheet className="size-4 shrink-0 text-success" />
            <span className="min-w-0 truncate">{content.file_name}</span>
            <span className="shrink-0 text-xs text-muted">
              {rows} {rows === 1 ? "row" : "rows"}
            </span>
          </div>
        )}
      </div>
      {scheduled && (
        <p className="text-xs text-muted">Scheduled emails carry that day's date and the report as it is then.</p>
      )}
    </div>
  );
}

/** Emails the report on screen, and saves who gets it and how often. */
export function EmailReportDialog(props: EmailReportProps) {
  // Mounted only while open, so each opening starts from what's saved.
  return props.isOpen ? <EmailReportForm {...props} /> : null;
}

function EmailReportForm({ isOpen, onOpenChange, report, options, table }: EmailReportProps) {
  const directory = useMailDirectory();
  const mailings = useAsync(() => api.listMailings(), []);
  const saved = useMemo(
    () => mailings.data?.find((m) => m.kind === "report" && m.report === report),
    [mailings.data, report],
  );
  const [recipients, setRecipients] = useState<typeof NO_RECIPIENTS>(NO_RECIPIENTS);
  const [frequency, setFrequency] = useState<Frequency>("never");
  const [day, setDay] = useState<number | null>(null);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [error, setError] = useState<string>();

  // Fill the form once the saved mailing has loaded; a reload after sending mustn't wipe
  // what's shown.
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    if (filled || mailings.loading) return;
    setRecipients(saved?.recipients ?? NO_RECIPIENTS);
    setFrequency(saved?.frequency ?? "never");
    setDay(saved?.day ?? null);
    setResult(undefined);
    setError(undefined);
    setFilled(true);
  }, [saved, filled, mailings.loading]);

  const input = {
    kind: "report" as const,
    report,
    options: JSON.stringify(options),
    recipients,
    frequency,
    day,
    is_active: true,
  };
  const nobody = recipients.user_ids.length + recipients.owner_ids.length + recipients.addresses.length === 0;
  // Exactly what Send now sends; the preview shows it.
  const content = useMemo(() => (table ? reportContent(table) : null), [table]);

  async function run(what: "save" | "send") {
    setBusy(what);
    setResult(undefined);
    setError(undefined);
    try {
      if (what === "save") {
        await api.saveMailing(input);
        toast.success(frequency === "never" ? "Recipients saved" : `Saved: ${describeSchedule(frequency, day)}`);
        mailings.reload();
      } else if (content) {
        const r = describeResult(await api.sendMailingNow(input, content));
        setResult(r);
        if (r.ok) toast.success("Report emailed");
        mailings.reload();
      }
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError("database", String(e));
      if (err.fields?.length) setError(err.fields[0].message);
      else setResult({ ok: false, text: err.message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal>
      <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} isDismissable={!busy}>
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog className="sm:max-w-[min(76rem,calc(100vw-4rem))]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Email {REPORT_NAMES[report]}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <div className="grid grid-cols-1 gap-6 p-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-4">
                  {directory.data && !directory.data.configured && <MailNotSetUp />}
                  <p className="text-sm text-muted">
                    Sends the report as shown now, with these filters, as an Excel file. Who gets it and the schedule
                    are saved for next time.
                    {saved?.last_sent_at && ` Last sent ${formatDateTime(saved.last_sent_at)}.`}
                  </p>
                  <RecipientPicker
                    directory={directory.data}
                    value={recipients}
                    onChange={setRecipients}
                    error={error}
                  />
                  <ScheduleFields
                    frequency={frequency}
                    day={day}
                    onChange={(f, d) => {
                      setFrequency(f);
                      setDay(d);
                    }}
                  />
                  {frequency !== "never" && (
                    <p className="text-xs text-muted">
                      Sent from 6 AM on its day by any copy of White Star Calibration that's open with someone signed
                      in, or as soon as one is.
                    </p>
                  )}
                  {result && <p className={`text-sm break-words ${result.ok ? "" : "text-danger"}`}>{result.text}</p>}
                </div>
                <MessagePreview
                  directory={directory.data}
                  recipients={recipients}
                  content={content}
                  scheduled={frequency !== "never"}
                />
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button slot="close" variant="tertiary" isDisabled={!!busy}>
                Close
              </Button>
              <Button
                variant="secondary"
                isPending={busy === "save"}
                isDisabled={!!busy}
                onPress={() => void run("save")}
              >
                <Mail className="size-4" /> Save
              </Button>
              <Button
                isPending={busy === "send"}
                isDisabled={!!busy || nobody || !table || !directory.data?.configured}
                onPress={() => void run("send")}
              >
                <Send className="size-4" /> Send now
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
