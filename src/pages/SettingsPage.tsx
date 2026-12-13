import { Button, Card, Tabs, toast } from "@heroui/react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ArrowDownCircle, ArrowRightLeft, Database, DatabaseBackup, FolderOpen, RefreshCw, Send } from "lucide-react";
import type { AppSettings } from "../bindings/AppSettings";
import type { MailSecurity } from "../bindings/MailSecurity";
import type { MailSettingsInput } from "../bindings/MailSettingsInput";
import type { PasswordPolicy } from "../bindings/PasswordPolicy";
import { type ReactNode, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorAlert, Loading, LockableTitle, PageHeader } from "../components/common";
import { CertificateTemplateSettings } from "../components/CertificateTemplateSettings";
import { ConnectionDialog, CopyDatabaseDialog } from "../components/DatabaseForms";
import { STORE_BACKEND_NAMES } from "../lib/database";
import { ApiError, api } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { NumberInput, SelectInput, SwitchInput, TextInput } from "../components/fields";
import { CURRENCY_SYMBOLS, setCurrencySymbol } from "../lib/currency";
import { DATE_FORMATS, type DateFormatId, formatYmd, setDateFormat } from "../lib/dates";
import { checkForUpdate, describeCheckError, installUpdate, useAvailableUpdate } from "../lib/updates";
import { useAuth } from "../lib/auth";
import { fieldErrors } from "../lib/forms";
import { formatDateTime } from "../lib/format";
import { describePasswordRules } from "../lib/password";
import { roleMeta } from "../lib/permissions";
import { EXAMPLE_SHARE, onWindows } from "../lib/platform";

function SecurityCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const { can, idleLockMinutes, refresh, user } = useAuth();
  const isAdmin = can("admin");
  const [minutes, setMinutes] = useState<number | null>(idleLockMinutes);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => setMinutes(idleLockMinutes), [idleLockMinutes]);

  async function save() {
    if (minutes == null) return setError("Enter a number of minutes.");
    if (!settings) return;
    setBusy(true);
    try {
      await api.updateSettings({ ...settings, idle_lock_minutes: minutes });
      await refresh();
      onSaved();
      setError(undefined);
      toast.success("Security settings saved");
    } catch (e) {
      const fields = fieldErrors(e);
      setError(fields.idle_lock_minutes ?? (e instanceof ApiError ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Card.Header>
        <LockableTitle locked={!isAdmin}>Security</LockableTitle>
        <Card.Description>
          Signed in as {user.display_name} ({user.username}), {roleMeta[user.role].label}.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {isAdmin ? (
          <div className="flex items-start gap-3">
            <NumberInput
              label="Auto-lock after (minutes)"
              value={minutes}
              onChange={(v) => {
                setMinutes(v == null ? null : Math.trunc(v));
                setError(undefined);
              }}
              minValue={1}
              error={error}
              description="White Star Calibration locks after this long without keyboard or mouse activity. Applies to everyone."
              className="max-w-xs"
            />
            <Button className="mt-6" variant="secondary" isPending={busy} onPress={() => void save()}>
              Save
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted">
            White Star Calibration locks after {idleLockMinutes} minutes without activity. An administrator can change this.
          </p>
        )}
      </Card.Content>
    </Card>
  );
}

const MIN_LENGTH_RANGE = [8, 128] as const;
const EXPIRY_DAYS_RANGE = [1, 3650] as const;
const DEFAULT_EXPIRY_DAYS = 90;

function PasswordRulesCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const { can, refresh } = useAuth();
  const isAdmin = can("admin");
  const saved = settings?.password_policy;
  const [form, setForm] = useState<PasswordPolicy | null>(null);
  // Remembered so turning expiry off and on again keeps the number typed.
  const [days, setDays] = useState<number | null>(DEFAULT_EXPIRY_DAYS);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!saved) return;
    setForm(saved);
    setDays(saved.expiry_days ?? DEFAULT_EXPIRY_DAYS);
  }, [saved]);

  const set = <K extends keyof PasswordPolicy>(key: K, value: PasswordPolicy[K]) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
    setErrors({});
  };
  const dirty = !!form && !!saved && JSON.stringify(form) !== JSON.stringify(saved);

  async function save() {
    if (!form || !settings) return;
    const local: Record<string, string> = {};
    const [minLen, maxLen] = MIN_LENGTH_RANGE;
    if (!(form.min_length >= minLen && form.min_length <= maxLen)) {
      local.password_min_length = `Enter a length from ${minLen} to ${maxLen}.`;
    }
    const [minDays, maxDays] = EXPIRY_DAYS_RANGE;
    if (form.expiry_days != null && !(form.expiry_days >= minDays && form.expiry_days <= maxDays)) {
      local.password_expiry_days = `Enter ${minDays} to ${maxDays} days.`;
    }
    if (Object.keys(local).length) return setErrors(local);
    setBusy(true);
    try {
      await api.updateSettings({ ...settings, password_policy: form });
      await refresh();
      onSaved();
      toast.success("Password rules saved");
    } catch (e) {
      const fields = fieldErrors(e);
      if (Object.keys(fields).length) setErrors(fields);
      else toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const expires = saved?.expiry_days;
  return (
    <Card>
      <Card.Header>
        <LockableTitle locked={!isAdmin}>Password rules</LockableTitle>
        <Card.Description>
          What new passwords must contain, and how long a password lasts. Existing passwords keep working;
          the rules apply to the next one each person chooses, including when theirs expires.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {!isAdmin || !form ? (
          <p className="text-sm text-muted">
            {saved ? (
              <>
                {describePasswordRules(saved)}{" "}
                {expires ? `Passwords expire after ${expires} days.` : "Passwords don't expire."}
                {!isAdmin && " An administrator can change this."}
              </>
            ) : (
              "Loading…"
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <NumberInput
              label="Minimum length (characters)"
              value={form.min_length}
              onChange={(v) => set("min_length", v == null ? 0 : Math.trunc(v))}
              minValue={MIN_LENGTH_RANGE[0]}
              error={errors.password_min_length}
              className="max-w-xs"
            />
            <SwitchInput
              label="Require a capital letter"
              isSelected={form.require_uppercase}
              onChange={(v) => set("require_uppercase", v)}
            />
            <SwitchInput
              label="Require a number"
              isSelected={form.require_number}
              onChange={(v) => set("require_number", v)}
            />
            <SwitchInput
              label="Require a special character"
              description="Anything other than a letter, number, or space, such as ! # $ or -."
              isSelected={form.require_symbol}
              onChange={(v) => set("require_symbol", v)}
            />
            <SwitchInput
              label="Passwords expire"
              description="When a password is older than this, its owner must choose a new one the next time they sign in."
              isSelected={form.expiry_days != null}
              onChange={(on) => set("expiry_days", on ? (days ?? DEFAULT_EXPIRY_DAYS) : null)}
            />
            {form.expiry_days != null && (
              <NumberInput
                label="Expire after (days)"
                value={form.expiry_days}
                onChange={(v) => {
                  const n = v == null ? null : Math.trunc(v);
                  setDays(n);
                  set("expiry_days", n ?? 0);
                }}
                minValue={EXPIRY_DAYS_RANGE[0]}
                error={errors.password_expiry_days}
                className="max-w-xs"
              />
            )}
          </div>
        )}
      </Card.Content>
      {isAdmin && form && (
        <Card.Footer className="flex gap-2">
          <Button variant="secondary" isPending={busy} isDisabled={!dirty} onPress={() => void save()}>
            Save
          </Button>
          {dirty && (
            <Button variant="tertiary" isDisabled={busy} onPress={() => saved && setForm(saved)}>
              Discard changes
            </Button>
          )}
        </Card.Footer>
      )}
    </Card>
  );
}

function UpdatesCard({ version, settings, onSaved }: { version?: string; settings?: AppSettings; onSaved: () => void }) {
  const { can } = useAuth();
  const isAdmin = can("admin");
  const update = useAvailableUpdate();
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState<"check" | "install" | "toggle" | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  async function check() {
    setBusy("check");
    setStatus(undefined);
    try {
      const found = await checkForUpdate();
      setStatus({ ok: true, text: found ? `Version ${found.version} is available.` : "White Star Calibration is up to date." });
    } catch (e) {
      setStatus({ ok: false, text: describeCheckError(e) });
    } finally {
      setBusy(null);
    }
  }

  async function install() {
    if (!update) return;
    setBusy("install");
    try {
      await installUpdate(update, setProgress);
    } catch (e) {
      setStatus({ ok: false, text: `The update couldn't be installed: ${e instanceof Error ? e.message : String(e)}` });
      setBusy(null);
    }
  }

  async function toggle(on: boolean) {
    if (!settings) return;
    setBusy("toggle");
    try {
      await api.updateSettings({ ...settings, update_checks: on });
      onSaved();
      toast.success(on ? "Automatic update checks turned on" : "Automatic update checks turned off");
    } catch (e) {
      toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <Card.Header>
        <Card.Title>Updates</Card.Title>
        <Card.Description>
          You're running White Star Calibration {version ?? ""}. New versions are signed, so only official releases install.
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        {update && (
          <div className="rounded-xl border border-separator p-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium">Version {update.version} is available</div>
                {update.date && <div className="text-xs text-muted">Released {update.date.slice(0, 10)}</div>}
              </div>
              <Button isPending={busy === "install"} onPress={() => void install()}>
                <ArrowDownCircle className="size-4" /> Install and restart
              </Button>
            </div>
            {update.body && <p className="mt-3 text-sm whitespace-pre-line text-muted">{update.body}</p>}
            {busy === "install" && (
              <p className="mt-3 text-sm text-muted">
                {progress == null ? "Downloading…" : progress < 1 ? `Downloading… ${Math.round(progress * 100)}%` : "Installing…"}
              </p>
            )}
          </div>
        )}
        {status && (
          <p className={`text-sm ${status.ok ? "" : "text-danger"}`}>{status.text}</p>
        )}
        <div>
          <Button variant="secondary" isPending={busy === "check"} isDisabled={busy === "install"} onPress={() => void check()}>
            <RefreshCw className="size-4" /> Check for updates
          </Button>
        </div>
        {isAdmin && settings && (
          <SwitchInput
            label="Check for updates automatically"
            description="Each computer looks for a new version when White Star Calibration starts. Turn this off if IT deploys updates instead. Applies to everyone."
            isSelected={settings.update_checks}
            isDisabled={busy === "toggle"}
            onChange={(on) => void toggle(on)}
          />
        )}
      </Card.Content>
    </Card>
  );
}

const BACKUP_DAYS_RANGE = [1, 3650] as const;

/** Today as YYYY-MM-DD, for the suggested backup file name. */
function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function BackupCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const [backingUp, setBackingUp] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [reminder, setReminder] = useState<{ on: boolean; days: number | null } | null>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings) setReminder({ on: settings.backup_reminder, days: settings.backup_reminder_days });
  }, [settings]);

  const last = settings?.last_backup_at;
  const daysAgo = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86_400_000) : null;
  const overdue = !!settings?.backup_reminder && daysAgo != null && daysAgo >= settings.backup_reminder_days;
  const dirty =
    !!settings && !!reminder && (reminder.on !== settings.backup_reminder || reminder.days !== settings.backup_reminder_days);

  async function backUp() {
    const path = await saveDialog({
      title: "Back up the database to",
      defaultPath: `White Star Calibration backup ${todayStamp()}.db`,
      filters: [{ name: "SQLite database", extensions: ["db"] }],
    });
    if (!path) return;
    setBackingUp(true);
    setResult(undefined);
    try {
      const report = await api.backUpDatabase(path);
      const rows = report.tables.reduce((n, t) => n + t.copied_rows, 0);
      setResult({ ok: true, text: `Backed up ${rows.toLocaleString()} rows to ${path}. Row counts were checked.` });
      toast.success("Database backed up");
      onSaved();
    } catch (e) {
      setResult({ ok: false, text: `The backup didn't finish: ${e instanceof ApiError ? e.message : String(e)}` });
    } finally {
      setBackingUp(false);
    }
  }

  async function saveReminder() {
    if (!settings || !reminder) return;
    const [min, max] = BACKUP_DAYS_RANGE;
    if (reminder.days == null || !(reminder.days >= min && reminder.days <= max)) {
      return setError(`Enter ${min} to ${max} days.`);
    }
    setSaving(true);
    try {
      await api.updateSettings({ ...settings, backup_reminder: reminder.on, backup_reminder_days: reminder.days });
      onSaved();
      toast.success("Backup reminder saved");
    } catch (e) {
      const fields = fieldErrors(e);
      if (fields.backup_reminder_days) setError(fields.backup_reminder_days);
      else toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <Card.Header>
        <Card.Title>Back up database</Card.Title>
        <Card.Description>
          Copies everything, including users and the audit trail, into a new SQLite file wherever you choose, from a
          SQLite file or a server database alike. To use a backup, connect to the file, or copy it into a new database
          with Copy data.
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button variant="secondary" isPending={backingUp} isDisabled={!settings} onPress={() => void backUp()}>
            <DatabaseBackup className="size-4" /> Back up…
          </Button>
          <span className={`text-sm ${overdue ? "text-warning" : "text-muted"}`}>
            Last backup:{" "}
            {last
              ? `${formatDateTime(last)} (${daysAgo === 0 ? "today" : daysAgo === 1 ? "yesterday" : `${daysAgo} days ago`})`
              : "never"}
          </span>
        </div>
        {result && <p className={`text-sm break-all ${result.ok ? "" : "text-danger"}`}>{result.text}</p>}
        {reminder && (
          <div className="flex flex-col gap-3 border-t border-separator pt-4">
            <SwitchInput
              label="Remind administrators to back up"
              description="When the last backup is older than this, administrators are reminded after they sign in."
              isSelected={reminder.on}
              onChange={(on) => setReminder({ ...reminder, on })}
            />
            {reminder.on && (
              <NumberInput
                label="Remind after (days)"
                value={reminder.days}
                onChange={(v) => {
                  setReminder({ ...reminder, days: v == null ? null : Math.trunc(v) });
                  setError(undefined);
                }}
                minValue={BACKUP_DAYS_RANGE[0]}
                error={error}
                className="max-w-xs"
              />
            )}
          </div>
        )}
      </Card.Content>
      {dirty && (
        <Card.Footer className="flex gap-2">
          <Button variant="secondary" isPending={saving} onPress={() => void saveReminder()}>
            Save
          </Button>
          <Button
            variant="tertiary"
            isDisabled={saving}
            onPress={() => {
              if (settings) setReminder({ on: settings.backup_reminder, days: settings.backup_reminder_days });
              setError(undefined);
            }}
          >
            Discard changes
          </Button>
        </Card.Footer>
      )}
    </Card>
  );
}

const SECURITY_OPTIONS: { id: MailSecurity; label: string; port: number }[] = [
  { id: "starttls", label: "STARTTLS (usually port 587)", port: 587 },
  { id: "tls", label: "SSL/TLS (usually port 465)", port: 465 },
  { id: "none", label: "None (an internal relay, usually port 25)", port: 25 },
];

function MailServerCard() {
  const { user } = useAuth();
  const saved = useAsync(() => api.getMailSettings(), []);
  const [form, setForm] = useState<MailSettingsInput | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [testTo, setTestTo] = useState(user.email ?? "");
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  useEffect(() => {
    const s = saved.data;
    if (!s) return;
    setForm({
      host: s.host,
      port: s.port,
      security: s.security,
      username: s.username,
      password: null,
      clear_password: false,
      from_address: s.from_address,
      from_name: s.from_name,
    });
  }, [saved.data]);

  if (!form) {
    return (
      <Card>
        <Card.Header>
          <Card.Title>Email server</Card.Title>
        </Card.Header>
        <Card.Content>
          {saved.error ? <ErrorAlert error={saved.error} onRetry={saved.reload} /> : <Loading />}
        </Card.Content>
      </Card>
    );
  }
  const set = <K extends keyof MailSettingsInput>(key: K, value: MailSettingsInput[K]) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
    setErrors({});
    setResult(undefined);
  };
  const hasPassword = !!saved.data?.has_password && !form.clear_password;

  async function run(what: "save" | "test") {
    if (!form) return;
    setBusy(what);
    setResult(undefined);
    try {
      if (what === "save") {
        await api.saveMailSettings(form);
        toast.success(form.host?.trim() ? "Email server saved" : "Email turned off");
        saved.reload();
      } else {
        await api.sendTestMail(form, testTo);
        setResult({
          ok: true,
          text: `Sent a test email to ${testTo}. Check that it arrived (and its spam folder).`,
        });
      }
    } catch (e) {
      const fields = fieldErrors(e);
      if (Object.keys(fields).length) setErrors(fields);
      else
        setResult({
          ok: false,
          text: e instanceof ApiError ? e.message : String(e),
        });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <Card.Header>
        <Card.Title>Email server</Card.Title>
        <Card.Description>
          The SMTP server White Star Calibration sends reports and alerts through. Use an account made for it: its
          password is kept in the database, so anyone who can read the database directly (or a backup) can read it.
          Leave the server empty to turn email off.
        </Card.Description>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
          <TextInput
            label="Server"
            value={form.host ?? ""}
            onChange={(v) => set("host", v)}
            error={errors.host}
            placeholder="smtp.example.com"
          />
          <NumberInput
            label="Port"
            value={form.port}
            onChange={(v) => set("port", v == null ? 0 : Math.trunc(v))}
            minValue={1}
            formatOptions={{ useGrouping: false }}
            error={errors.port}
          />
        </div>
        <SelectInput<MailSecurity>
          label="Security"
          value={form.security}
          onChange={(v) => {
            if (!v) return;
            const known = SECURITY_OPTIONS.map((o) => o.port);
            const port = SECURITY_OPTIONS.find((o) => o.id === v)!.port;
            setForm((f) =>
              f
                ? {
                    ...f,
                    security: v,
                    port: known.includes(f.port) ? port : f.port,
                  }
                : f,
            );
          }}
          options={SECURITY_OPTIONS}
          allowEmpty={false}
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextInput
            label="Username"
            value={form.username ?? ""}
            onChange={(v) => set("username", v)}
            description="Leave empty if the server doesn't ask for one."
            autoComplete="off"
          />
          <TextInput
            label="Password"
            type="password"
            value={form.password ?? ""}
            onChange={(v) => set("password", v || null)}
            placeholder={hasPassword ? "Saved; type to change" : ""}
            autoComplete="new-password"
            description={
              hasPassword
                ? undefined
                : saved.data?.has_password
                  ? "The saved password is removed when you save."
                  : undefined
            }
          />
        </div>
        {saved.data?.has_password && !form.password && (
          <div>
            <Button size="sm" variant="tertiary" onPress={() => set("clear_password", !form.clear_password)}>
              {form.clear_password ? "Keep the saved password" : "Remove the saved password"}
            </Button>
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextInput
            label="Send from address"
            type="email"
            value={form.from_address ?? ""}
            onChange={(v) => set("from_address", v)}
            error={errors.from_address}
            placeholder="calibration@example.com"
          />
          <TextInput
            label="Send from name"
            value={form.from_name ?? ""}
            onChange={(v) => set("from_name", v)}
            placeholder="White Star Calibration"
          />
        </div>
        <div className="flex flex-wrap items-end gap-2 border-t border-separator pt-4">
          <TextInput
            label="Send a test email to"
            type="email"
            value={testTo}
            onChange={setTestTo}
            error={errors.to}
            className="min-w-64 flex-1"
          />
          <Button
            variant="secondary"
            isPending={busy === "test"}
            isDisabled={!!busy || !form.host?.trim() || !testTo.trim()}
            onPress={() => void run("test")}
          >
            <Send className="size-4" /> Send test
          </Button>
        </div>
        {result && <p className={`text-sm break-words ${result.ok ? "" : "text-danger"}`}>{result.text}</p>}
      </Card.Content>
      <Card.Footer>
        <Button variant="secondary" isPending={busy === "save"} isDisabled={!!busy} onPress={() => void run("save")}>
          Save
        </Button>
      </Card.Footer>
    </Card>
  );
}

function CurrencyCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const { can } = useAuth();
  const isAdmin = can("admin");
  const [busy, setBusy] = useState(false);
  const current = settings?.currency_symbol ?? "$";
  const options = CURRENCY_SYMBOLS.some((c) => c.id === current)
    ? CURRENCY_SYMBOLS
    : [...CURRENCY_SYMBOLS, { id: current, label: current }];

  async function choose(symbol: string | null) {
    if (!settings || !symbol || symbol === current) return;
    setBusy(true);
    try {
      const saved = await api.updateSettings({ ...settings, currency_symbol: symbol });
      setCurrencySymbol(saved.currency_symbol);
      onSaved();
      toast.success(`Amounts now show in ${saved.currency_symbol}`);
    } catch (e) {
      toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Card.Header>
        <LockableTitle locked={!isAdmin}>Currency</LockableTitle>
        <Card.Description>
          The symbol shown with costs on service records, in reports, and in Excel exports. It doesn't convert
          amounts. Applies to everyone.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {isAdmin ? (
          <SelectInput<string>
            label="Currency symbol"
            value={current}
            onChange={(v) => void choose(v)}
            options={options}
            isDisabled={busy || !settings}
            isRequired
            allowEmpty={false}
            className="max-w-xs"
          />
        ) : (
          <p className="text-sm">
            Amounts are shown in <b>{current}</b>. An administrator can change this.
          </p>
        )}
      </Card.Content>
    </Card>
  );
}

/** Today in `format`, as an example. */
function exampleDate(format: DateFormatId): string {
  const now = new Date();
  return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate(), format);
}

function DateFormatCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const { can } = useAuth();
  const isAdmin = can("admin");
  const [busy, setBusy] = useState(false);
  const current = (settings?.date_format ?? "system") as DateFormatId;
  const options = DATE_FORMATS.map((f) =>
    f.id === "system"
      ? { id: f.id, label: f.pattern, description: `${exampleDate(f.id)} on this PC · ${f.usedIn}` }
      : { id: f.id, label: exampleDate(f.id), description: `${f.pattern} · ${f.usedIn}` },
  );
  const currentInfo = DATE_FORMATS.find((f) => f.id === current);

  async function choose(format: DateFormatId | null) {
    if (!settings || !format || format === current) return;
    setBusy(true);
    try {
      const saved = await api.updateSettings({ ...settings, date_format: format });
      setDateFormat(saved.date_format);
      onSaved();
      toast.success(`Dates now show as ${exampleDate(saved.date_format as DateFormatId)}`);
    } catch (e) {
      toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Card.Header>
        <LockableTitle locked={!isAdmin}>Date format</LockableTitle>
        <Card.Description>
          How dates appear in tables, on screens, in printed reports and labels, and in Excel exports. Date boxes
          take the day, month, and year in the same order. Applies to everyone.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {isAdmin ? (
          <SelectInput<DateFormatId>
            label="Date format"
            value={current}
            onChange={(v) => void choose(v)}
            options={options}
            isDisabled={busy || !settings}
            isRequired
            allowEmpty={false}
            className="max-w-xs"
          />
        ) : (
          <p className="text-sm">
            Dates are shown as <b>{exampleDate(current)}</b>
            {current === "system"
              ? onWindows
                ? " (this PC's Windows region setting)"
                : " (this computer's region setting)"
              : ` (${currentInfo?.pattern})`}. An
            administrator can change this.
          </p>
        )}
      </Card.Content>
    </Card>
  );
}


type FolderKey = "attachments_root" | "photos_root" | "service_manuals_root" | "documents_root";

const ATTACHMENT_FOLDERS: { key: FolderKey; label: string; hint: string }[] = [
  {
    key: "attachments_root",
    label: "Calibration certificates",
    hint: "Required before files can be attached. Any type below that's left empty is saved here too.",
  },
  { key: "photos_root", label: "Photos", hint: "" },
  { key: "service_manuals_root", label: "Service manuals", hint: "" },
  { key: "documents_root", label: "Other documents", hint: "Documents and files of type Other." },
];

const NO_FOLDERS: Record<FolderKey, string> = {
  attachments_root: "",
  photos_root: "",
  service_manuals_root: "",
  documents_root: "",
};

function AttachmentsFolderCard({ settings, onSaved }: { settings?: AppSettings; onSaved: () => void }) {
  const { can } = useAuth();
  const isAdmin = can("admin");
  const [folders, setFolders] = useState<Record<FolderKey, string>>(NO_FOLDERS);
  const [errors, setErrors] = useState<Partial<Record<FolderKey, string>>>({});
  const [busy, setBusy] = useState<FolderKey | "save" | null>(null);
  useEffect(() => {
    if (!settings) return;
    setFolders({
      attachments_root: settings.attachments_root ?? "",
      photos_root: settings.photos_root ?? "",
      service_manuals_root: settings.service_manuals_root ?? "",
      documents_root: settings.documents_root ?? "",
    });
  }, [settings]);

  const set = (key: FolderKey, value: string) => {
    setFolders((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  async function browse(key: FolderKey, label: string) {
    const picked = await openDialog({
      directory: true,
      multiple: false,
      title: `Choose the folder for ${label.toLowerCase()}`,
      defaultPath: folders[key] || folders.attachments_root || undefined,
    });
    if (typeof picked === "string") set(key, picked);
  }

  async function test(key: FolderKey) {
    setBusy(key);
    try {
      await api.checkAttachmentsFolder(folders[key]);
      setErrors((e) => ({ ...e, [key]: undefined }));
      toast.success("White Star Calibration can write to this folder");
    } catch (e) {
      setErrors((errs) => ({ ...errs, [key]: e instanceof ApiError ? e.message : String(e) }));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!settings) return;
    setBusy("save");
    const value = (key: FolderKey) => folders[key].trim() || null;
    try {
      await api.updateSettings({
        ...settings,
        attachments_root: value("attachments_root"),
        photos_root: value("photos_root"),
        service_manuals_root: value("service_manuals_root"),
        documents_root: value("documents_root"),
      });
      setErrors({});
      toast.success("Attachments folders saved");
      onSaved();
    } catch (e) {
      const fields = fieldErrors(e) as Partial<Record<FolderKey, string>>;
      if (Object.keys(fields).length) setErrors(fields);
      else toast.danger(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const certificates = folders.attachments_root.trim();
  return (
    <Card>
      <Card.Header>
        <LockableTitle locked={!isAdmin}>Attachments folders</LockableTitle>
        <Card.Description>
          Files are copied into these folders, in a folder per item, by type. Use network shares (for example
          {EXAMPLE_SHARE}) that everyone using White Star Calibration can reach with the same path
          {onWindows ? "" : " (mounted at the same place on every computer)"}.
        </Card.Description>
      </Card.Header>
      <Card.Content>
        {isAdmin ? (
          <div className="flex flex-col gap-4">
            {ATTACHMENT_FOLDERS.map(({ key, label, hint }) => {
              const main = key === "attachments_root";
              return (
                <div key={key} className="flex flex-col gap-1">
                  <div className="flex items-start gap-2">
                    <TextInput
                      label={label}
                      value={folders[key]}
                      onChange={(v) => set(key, v)}
                      error={errors[key]}
                      placeholder={main ? EXAMPLE_SHARE : certificates ? "Same as calibration certificates" : ""}
                      description={hint || undefined}
                      className="flex-1"
                    />
                    <Button
                      className="mt-6"
                      variant="secondary"
                      aria-label={`Browse for the ${label.toLowerCase()} folder`}
                      onPress={() => void browse(key, label)}
                    >
                      <FolderOpen className="size-4" /> Browse
                    </Button>
                    <Button
                      className="mt-6"
                      variant="tertiary"
                      aria-label={`Test access to the ${label.toLowerCase()} folder`}
                      isDisabled={!folders[key].trim()}
                      isPending={busy === key}
                      onPress={() => void test(key)}
                    >
                      Test
                    </Button>
                  </div>
                </div>
              );
            })}
            <div>
              <Button isPending={busy === "save"} onPress={() => void save()}>
                Save
              </Button>
            </div>
            <p className="text-xs text-muted">
              Changing a folder applies to files attached from then on; it doesn't move existing files. To move them,
              copy them to the new location yourself, keeping the same folder structure.
            </p>
          </div>
        ) : (
          <dl className="flex flex-col gap-2 text-sm">
            {ATTACHMENT_FOLDERS.map(({ key, label }) => (
              <div key={key}>
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="break-all">
                  {settings?.[key] ??
                    (key === "attachments_root" ? (
                      <span className="text-muted">
                        Not set. An administrator needs to choose a folder before files can be attached.
                      </span>
                    ) : (
                      <span className="text-muted">Same as calibration certificates</span>
                    ))}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card.Content>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[180px_1fr] gap-4 py-2.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

const SETTINGS_TABS = ["configuration", "certificate", "database", "security"] as const;

/**
 * Side by side when the page has room for both (e.g. the window maximized), stacked
 * otherwise, `left` first. Goes by the page's own width, not the window's, so the sidebar
 * is accounted for. Needs an `@container` around it.
 */
function SettingsColumns({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="grid max-w-5xl grid-cols-1 items-start gap-6 @6xl:max-w-[110rem] @6xl:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-6">{left}</div>
      <div className="flex min-w-0 flex-col gap-6">{right}</div>
    </div>
  );
}

/** The organization's settings, for administrators. Each user's own are on Preferences. */
export function SettingsPage() {
  const { can, refresh } = useAuth();
  const isAdmin = can("admin");
  const { data, error, loading, reload } = useAsync(() => api.appInfo(), []);
  const settings = useAsync(() => api.getSettings(), []);
  const [dialog, setDialog] = useState<"connection" | "copy" | null>(null);
  const connection = useAsync(() => (isAdmin ? api.getConnectionSettings() : Promise.resolve(null)), [isAdmin]);
  // The open tab is kept in the address, so going back to Settings returns to it.
  const [params, setParams] = useSearchParams();
  const tab = SETTINGS_TABS.find((t) => t === params.get("tab")) ?? "configuration";

  if (!isAdmin) {
    return <ErrorAlert error={{ kind: "forbidden", message: "Only administrators can change settings. Your own are on Preferences." }} />;
  }

  return (
    <>
      <PageHeader title="Settings" />
      {error && <ErrorAlert error={error} onRetry={reload} />}
      {loading && !data && <Loading />}

      {/* In a flex row so the tabs take only the width they need. */}
      <div className="mb-6 flex">
        <Tabs selectedKey={tab} onSelectionChange={(k) => setParams({ tab: String(k) }, { replace: true })}>
          <Tabs.ListContainer>
            <Tabs.List aria-label="Settings sections" className="*:whitespace-nowrap">
              <Tabs.Tab id="configuration">
                Configuration
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="certificate">
                Certificate Template
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="database">
                Database
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="security">
                Security
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      </div>

      {/* The certificate template has a preview beside it, so it gets the full width. */}
      <div className={tab === "certificate" ? "" : "@container"}>
        {tab === "configuration" && (
          <SettingsColumns
            left={
              <>
                <CurrencyCard settings={settings.data} onSaved={settings.reload} />
                <AttachmentsFolderCard settings={settings.data} onSaved={settings.reload} />
              </>
            }
            right={
              <>
                <DateFormatCard settings={settings.data} onSaved={settings.reload} />
                <MailServerCard />
              </>
            }
          />
        )}

        {tab === "certificate" && <CertificateTemplateSettings />}

        {tab === "database" && (
          <SettingsColumns
            left={
              <>
                {data && (
                  <Card>
                    <Card.Header>
                      <Card.Title>Database connection</Card.Title>
                      <Card.Description>
                        Where this computer's White Star Calibration keeps its data: a SQLite file, or a PostgreSQL,
                        MySQL/MariaDB, or SQL Server database.
                      </Card.Description>
                    </Card.Header>
                    <Card.Content>
                      {data.connection_error && (
                        <ErrorAlert error={{ kind: "not_connected", message: data.connection_error }} />
                      )}
                      <dl className="divide-y divide-separator">
                        <Row label="Connected to">{data.database}</Row>
                        {data.store && (
                          <>
                            <Row label="Database type">{STORE_BACKEND_NAMES[data.store.backend] ?? data.store.backend}</Row>
                            <Row label="Schema version">{data.store.schema_version}</Row>
                            <Row label="Records">
                              {data.store.asset_count} items · {data.store.calibration_count} service records
                            </Row>
                          </>
                        )}
                        <Row label="Settings from">
                          {connection.data?.shared_settings_file ? (
                            <>
                              Shared settings file <span className="text-muted">{connection.data.shared_settings_file}</span>
                            </>
                          ) : (
                            "This computer"
                          )}
                        </Row>
                        <Row label="Config file">{data.config_path}</Row>
                      </dl>
                    </Card.Content>
                    <Card.Footer className="flex gap-2">
                      <Button variant="secondary" onPress={() => setDialog("connection")}>
                        <Database className="size-4" /> Change connection…
                      </Button>
                    </Card.Footer>
                  </Card>
                )}
                {data?.store && (
                  <Card>
                    <Card.Header>
                      <Card.Title>Copy data to another database</Card.Title>
                      <Card.Description>
                        Moves everything, including users and the audit trail, into a new empty database: for example
                        from this SQLite file to a SQL Server, or from a server back to a SQLite file. Row counts are
                        checked afterwards, and the copy is recorded in both audit trails.
                      </Card.Description>
                    </Card.Header>
                    <Card.Footer>
                      <Button variant="secondary" onPress={() => setDialog("copy")}>
                        <ArrowRightLeft className="size-4" /> Copy data…
                      </Button>
                    </Card.Footer>
                  </Card>
                )}
              </>
            }
            right={
              <>
                <BackupCard settings={settings.data} onSaved={settings.reload} />
                <UpdatesCard version={data?.version} settings={settings.data} onSaved={settings.reload} />
              </>
            }
          />
        )}

        {tab === "security" && (
          <SettingsColumns
            left={<SecurityCard settings={settings.data} onSaved={settings.reload} />}
            right={<PasswordRulesCard settings={settings.data} onSaved={settings.reload} />}
          />
        )}

        <ConnectionDialog
          isOpen={dialog === "connection"}
          onOpenChange={(open) => setDialog(open ? "connection" : null)}
          onSaved={() => void refresh()}
        />
        <CopyDatabaseDialog
          isOpen={dialog === "copy"}
          onOpenChange={(open) => setDialog(open ? "copy" : null)}
          currentBackend={data?.store?.backend}
          onSwitched={() => void refresh()}
        />
      </div>
    </>
  );
}
