// Email (administrators): the alerts, the scheduled reports, and what was sent.

import { Button, Card, Table, toast } from "@heroui/react";
import { Mail, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import type { Frequency } from "../bindings/Frequency";
import type { Mailing } from "../bindings/Mailing";
import type { MailingInput } from "../bindings/MailingInput";
import type { Recipients } from "../bindings/Recipients";
import { EmptyNote, ErrorAlert, Loading, PageHeader, StatusChip } from "../components/common";
import { NumberInput, SwitchInput } from "../components/fields";
import {
  MailNotSetUp,
  NO_RECIPIENTS,
  RecipientPicker,
  ScheduleFields,
  useMailDirectory,
} from "../components/MailForms";
import { ApiError, api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import {
  DEFAULT_REMINDER_OPTIONS,
  contentFor,
  describeResult,
  describeSchedule,
  parseOptions,
  REPORT_NAMES,
  type ReportId,
} from "../lib/mail";
import { useAsync } from "../lib/useAsync";

function lastSent(m?: Mailing) {
  return m?.last_sent_at ? `Last sent ${formatDateTime(m.last_sent_at)}.` : "Not sent yet.";
}

function errorText(e: unknown) {
  return e instanceof ApiError ? (e.fields[0]?.message ?? e.message) : String(e);
}

function RemindersCard({ saved, configured, onSaved }: { saved?: Mailing; configured: boolean; onSaved: () => void }) {
  const [on, setOn] = useState(false);
  const [days, setDays] = useState<number | null>(DEFAULT_REMINDER_OPTIONS.within_days);
  const [frequency, setFrequency] = useState<Frequency>("weekly");
  const [day, setDay] = useState<number | null>(1);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  useEffect(() => {
    setOn(saved?.is_active ?? false);
    setDays(parseOptions(saved?.options, DEFAULT_REMINDER_OPTIONS).within_days);
    setFrequency(saved && saved.frequency !== "never" ? saved.frequency : "weekly");
    setDay(saved?.day ?? 1);
  }, [saved]);

  const input = (): MailingInput => ({
    kind: "owner_reminders",
    report: null,
    options: JSON.stringify({ within_days: days ?? 0 }),
    recipients: NO_RECIPIENTS,
    frequency,
    day,
    is_active: on,
  });

  async function run(what: "save" | "send") {
    if (days == null || days < 0 || days > 365) return setResult({ ok: false, text: "Enter 0 to 365 days." });
    setBusy(what);
    setResult(undefined);
    try {
      if (what === "save") {
        await api.saveMailing(input());
        toast.success("Reminders saved");
      } else {
        const m = await api.saveMailing(input());
        const content = await contentFor(m);
        if (content) setResult(describeResult(await api.sendMailingNow(input(), content)));
      }
      onSaved();
    } catch (e) {
      setResult({ ok: false, text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <Card.Header>
        <Card.Title>Due reminders to owners</Card.Title>
        <Card.Description>
          Each owner gets a list of their own items that are overdue or due soon, with an Excel copy. Owners without an
          email address (their own, or their user account's) are skipped. {lastSent(saved)}
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <SwitchInput label="Send due reminders" isSelected={on} onChange={setOn} />
        <NumberInput
          label="Items due within (days)"
          description="0 sends overdue items only."
          value={days}
          onChange={(v) => setDays(v == null ? null : Math.trunc(v))}
          minValue={0}
          className="max-w-xs"
        />
        <ScheduleFields
          frequency={frequency}
          day={day}
          allowNever={false}
          onChange={(f, d) => {
            setFrequency(f);
            setDay(d);
          }}
        />
        {result && <p className={`text-sm break-words ${result.ok ? "" : "text-danger"}`}>{result.text}</p>}
      </Card.Content>
      <Card.Footer className="flex gap-2">
        <Button variant="secondary" isPending={busy === "save"} isDisabled={!!busy} onPress={() => void run("save")}>
          Save
        </Button>
        <Button
          variant="tertiary"
          isPending={busy === "send"}
          isDisabled={!!busy || !configured}
          onPress={() => void run("send")}
        >
          <Send className="size-4" /> Send now
        </Button>
      </Card.Footer>
    </Card>
  );
}

function OotCard({ saved, onSaved }: { saved?: Mailing; onSaved: () => void }) {
  const directory = useMailDirectory();
  const [on, setOn] = useState(false);
  const [recipients, setRecipients] = useState<Recipients>(NO_RECIPIENTS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setOn(saved?.is_active ?? false);
    setRecipients(saved?.recipients ?? NO_RECIPIENTS);
  }, [saved]);

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await api.saveMailing({
        kind: "oot_notice",
        report: null,
        options: "{}",
        recipients,
        frequency: "never",
        day: null,
        is_active: on,
      });
      toast.success("Out-of-tolerance notices saved");
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Card.Header>
        <Card.Title>Out-of-tolerance notices</Card.Title>
        <Card.Description>
          When a service record is saved with the item received out of tolerance or inoperative, an email goes to the
          item's owner, its department's point of contact, and anyone chosen here. {lastSent(saved)}
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <SwitchInput label="Send out-of-tolerance notices" isSelected={on} onChange={setOn} />
        {on && <RecipientPicker directory={directory.data} value={recipients} onChange={setRecipients} error={error} />}
        {error && !on && <p className="text-sm text-danger">{error}</p>}
      </Card.Content>
      <Card.Footer>
        <Button variant="secondary" isPending={busy} onPress={() => void save()}>
          Save
        </Button>
      </Card.Footer>
    </Card>
  );
}

function ScheduledReports({ mailings }: { mailings: Mailing[] }) {
  const reports = mailings.filter((m) => m.kind === "report");
  return (
    <Card>
      <Card.Header>
        <Card.Title>Reports by email</Card.Title>
        <Card.Description>
          Set up from the Reports page with <span className="font-medium">Email…</span>: choose the report and its
          filters there, then who gets it and how often.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {reports.length === 0 ? (
          <p className="text-sm text-muted">No reports are set up for email yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-separator">
            {reports.map((m) => {
              const n = m.recipients.user_ids.length + m.recipients.owner_ids.length + m.recipients.addresses.length;
              return (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div>
                    <Link to={`/reports?report=${m.report}`} className="font-medium text-accent hover:underline">
                      {REPORT_NAMES[m.report as ReportId] ?? m.report}
                    </Link>
                    <div className="text-xs text-muted">
                      {n} {n === 1 ? "recipient" : "recipients"} · {lastSent(m)}
                    </div>
                  </div>
                  <StatusChip color={m.frequency === "never" ? "default" : "success"}>
                    {describeSchedule(m.frequency, m.day)}
                  </StatusChip>
                </li>
              );
            })}
          </ul>
        )}
      </Card.Content>
    </Card>
  );
}

function MailLog() {
  const log = useAsync(() => api.listMailLog(), []);
  return (
    <Card>
      <Card.Header>
        <Card.Title>Sent email</Card.Title>
        <Card.Description>The last 200 emails sent or tried, newest first.</Card.Description>
      </Card.Header>
      <Card.Content>
        {log.error && <ErrorAlert error={log.error} onRetry={log.reload} />}
        {log.loading && !log.data ? (
          <Loading />
        ) : (
          <Table>
            <Table.ScrollContainer>
              <Table.Content aria-label="Sent email">
                <Table.Header>
                  <Table.Column isRowHeader>When</Table.Column>
                  <Table.Column>Subject</Table.Column>
                  <Table.Column>To</Table.Column>
                  <Table.Column>Result</Table.Column>
                  <Table.Column>Sent by</Table.Column>
                </Table.Header>
                <Table.Body
                  items={log.data ?? []}
                  renderEmptyState={() => (
                    <EmptyNote icon={<Mail className="size-5" />} title="Nothing sent yet">
                      Emails appear here once they're sent.
                    </EmptyNote>
                  )}
                >
                  {(e) => (
                    <Table.Row id={e.id}>
                      <Table.Cell className="whitespace-nowrap">{formatDateTime(e.sent_at)}</Table.Cell>
                      <Table.Cell>{e.subject}</Table.Cell>
                      <Table.Cell className="max-w-xs break-words">{e.recipients}</Table.Cell>
                      <Table.Cell>
                        <StatusChip color={e.status === "sent" ? "success" : "danger"}>
                          {e.status === "sent" ? "Sent" : "Failed"}
                        </StatusChip>
                        {e.error && <div className="mt-1 max-w-sm text-xs break-words text-danger">{e.error}</div>}
                      </Table.Cell>
                      <Table.Cell className="text-xs text-muted">{e.sent_by}</Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        )}
      </Card.Content>
    </Card>
  );
}

export function EmailPage() {
  const { can } = useAuth();
  const mailings = useAsync(() => (can("admin") ? api.listMailings() : Promise.resolve([])), []);
  const directory = useMailDirectory(can("admin"));
  const find = useMemo(() => (kind: Mailing["kind"]) => mailings.data?.find((m) => m.kind === kind), [mailings.data]);

  if (!can("admin")) {
    return (
      <ErrorAlert
        error={{
          kind: "forbidden",
          message: "Only administrators can set up email alerts.",
        }}
      />
    );
  }
  const configured = !!directory.data?.configured;
  return (
    <>
      <PageHeader
        title="Email"
        description="Alerts and reports White Star Calibration sends by email. Scheduled ones go out from 6 AM on their day, from any copy of the app that's open with someone signed in, or as soon as one is."
      />
      {mailings.error && <ErrorAlert error={mailings.error} onRetry={mailings.reload} />}
      <div className="@container flex flex-col gap-6">
        {directory.data && !configured && <MailNotSetUp />}
        <div className="grid max-w-5xl grid-cols-1 items-start gap-6 @6xl:max-w-[110rem] @6xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-6">
            <RemindersCard saved={find("owner_reminders")} configured={configured} onSaved={mailings.reload} />
            <ScheduledReports mailings={mailings.data ?? []} />
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <OotCard saved={find("oot_notice")} onSaved={mailings.reload} />
          </div>
        </div>
        <div className="max-w-5xl @6xl:max-w-[110rem]">
          <MailLog />
        </div>
      </div>
    </>
  );
}
