//! Email: the organization's mail server, saved mailings (reports and alerts with their
//! recipients and schedule), and the log of what was sent.
//!
//! White Star Calibration has no server of its own, so scheduled mail is sent by whichever
//! copy of the app is open with someone signed in once a mailing is due ([`is_due`]); the
//! database hands each due mailing to one copy at a time.

use std::fmt;
use std::str::FromStr;

use chrono::{DateTime, Datelike, Days, Duration, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::model::{check_email, text_enum};
use crate::{Error, Id, Result};

text_enum!(
    /// How the connection to the mail server is protected.
    MailSecurity {
        /// Plain connection upgraded to TLS (usually port 587).
        Starttls => "starttls",
        /// TLS from the start (usually port 465).
        Tls => "tls",
        /// No encryption (an internal relay, usually port 25).
        None => "none",
    }
);

/// The mail server, with its password. Never sent to the screen; see [`MailSettings`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailServer {
    pub host: String,
    pub port: u16,
    pub security: MailSecurity,
    pub username: Option<String>,
    pub password: Option<String>,
    pub from_address: String,
    pub from_name: Option<String>,
}

/// The mail server settings as administrators see them: the password only as "is set".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct MailSettings {
    /// Empty when no mail server is set up, which turns email off.
    pub host: Option<String>,
    pub port: u16,
    pub security: MailSecurity,
    pub username: Option<String>,
    pub has_password: bool,
    pub from_address: Option<String>,
    pub from_name: Option<String>,
}

impl MailSettings {
    pub const DEFAULT_PORT: u16 = 587;
}

/// Changes to the mail server settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MailSettingsInput {
    pub host: Option<String>,
    pub port: u16,
    pub security: MailSecurity,
    pub username: Option<String>,
    /// A new password; `None` keeps the saved one (see `clear_password`).
    pub password: Option<String>,
    /// Removes the saved password.
    #[serde(default)]
    pub clear_password: bool,
    pub from_address: Option<String>,
    pub from_name: Option<String>,
}

fn tidy(v: &mut Option<String>) {
    *v = v
        .take()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
}

impl MailSettingsInput {
    /// Trims the fields and checks them. A blank server turns email off, and then
    /// nothing else is needed.
    pub fn normalize(&mut self) -> Result<()> {
        tidy(&mut self.host);
        tidy(&mut self.username);
        tidy(&mut self.from_address);
        tidy(&mut self.from_name);
        if self.password.as_deref() == Some("") {
            self.password = None;
        }
        if self.host.is_none() {
            return Ok(());
        }
        if self
            .host
            .as_ref()
            .is_some_and(|h| h.contains(char::is_whitespace))
        {
            return Err(Error::validation(
                "host",
                "Enter the server's name or IP address, without spaces.",
            ));
        }
        if self.port == 0 {
            return Err(Error::validation("port", "Enter a port from 1 to 65535."));
        }
        if self.from_address.is_none() {
            return Err(Error::validation(
                "from_address",
                "Enter the address emails are sent from.",
            ));
        }
        check_email(&self.from_address, "from_address")
    }
}

/// Who a mailing goes to. People without an email address are skipped.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Recipients {
    #[serde(default)]
    pub user_ids: Vec<Id>,
    #[serde(default)]
    pub owner_ids: Vec<Id>,
    /// Addresses typed in, for people who aren't users or owners.
    #[serde(default)]
    pub addresses: Vec<String>,
}

impl Recipients {
    pub fn is_empty(&self) -> bool {
        self.user_ids.is_empty() && self.owner_ids.is_empty() && self.addresses.is_empty()
    }

    fn normalize(&mut self) -> Result<()> {
        self.user_ids.sort_unstable();
        self.user_ids.dedup();
        self.owner_ids.sort_unstable();
        self.owner_ids.dedup();
        let mut addresses = Vec::new();
        for a in self.addresses.drain(..) {
            let a = a.trim().to_string();
            if a.is_empty()
                || addresses
                    .iter()
                    .any(|x: &String| x.eq_ignore_ascii_case(&a))
            {
                continue;
            }
            check_email(&Some(a.clone()), "addresses")?;
            addresses.push(a);
        }
        self.addresses = addresses;
        Ok(())
    }
}

text_enum!(
    /// What a mailing sends.
    MailingKind {
        /// One of the reports on the Reports page (`report` says which), as an Excel file.
        Report => "report",
        /// Each owner's own items that are due soon or overdue.
        OwnerReminders => "owner_reminders",
        /// A notice when a service record finds an item out of tolerance or inoperative.
        OotNotice => "oot_notice",
    }
);

text_enum!(
    /// How often a mailing is sent on its own.
    Frequency {
        /// Only when someone sends it.
        Never => "never",
        Daily => "daily",
        /// On `day`: 1 is Monday, 7 is Sunday.
        Weekly => "weekly",
        /// On `day` of the month, 1 to 28.
        Monthly => "monthly",
    }
);

/// The reports a mailing can send (see `src/pages/ReportsPage.tsx`).
pub const REPORTS: &[&str] = &["due", "oot", "register", "invoiced"];

/// A saved report or alert: what it sends, to whom, and how often.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct Mailing {
    pub id: Id,
    pub kind: MailingKind,
    /// For [`MailingKind::Report`]: which report.
    pub report: Option<String>,
    /// The report's or alert's options as the app saved them (JSON), for example which
    /// items a due list covers.
    pub options: String,
    pub recipients: Recipients,
    pub frequency: Frequency,
    pub day: Option<u32>,
    /// Alerts can be turned off without losing their settings.
    pub is_active: bool,
    /// When the schedule was last set; it doesn't send for times before that.
    pub scheduled_at: DateTime<Utc>,
    pub last_sent_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

/// A mailing to save. There's one per report and one of each alert, so saving replaces it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MailingInput {
    pub kind: MailingKind,
    pub report: Option<String>,
    #[serde(default)]
    pub options: String,
    #[serde(default)]
    pub recipients: Recipients,
    pub frequency: Frequency,
    pub day: Option<u32>,
    pub is_active: bool,
}

impl MailingInput {
    pub fn normalize(&mut self) -> Result<()> {
        tidy(&mut self.report);
        match self.kind {
            MailingKind::Report => {
                if !self.report.as_deref().is_some_and(|r| REPORTS.contains(&r)) {
                    return Err(Error::validation("report", "Choose one of the reports."));
                }
            }
            _ => self.report = None,
        }
        if self.options.trim().is_empty() {
            self.options = "{}".into();
        }
        if self.options.len() > 4000 {
            return Err(Error::validation(
                "options",
                "The report's options are too long.",
            ));
        }
        self.recipients.normalize()?;
        if self.kind == MailingKind::OotNotice {
            // Sent when a record is saved, never on a schedule.
            self.frequency = Frequency::Never;
        }
        self.day = match self.frequency {
            Frequency::Never | Frequency::Daily => None,
            Frequency::Weekly => match self.day.unwrap_or(1) {
                d @ 1..=7 => Some(d),
                _ => return Err(Error::validation("day", "Choose a day of the week.")),
            },
            Frequency::Monthly => match self.day.unwrap_or(1) {
                d @ 1..=28 => Some(d),
                _ => return Err(Error::validation("day", "Choose a day from 1 to 28.")),
            },
        };
        Ok(())
    }
}

/// Scheduled mail goes out from this time of day (local time) on its day.
pub const SEND_FROM: NaiveTime = NaiveTime::from_hms_opt(6, 0, 0).unwrap();

/// The latest time at or before `now` that a mailing with this schedule was meant to go
/// out, or `None` if it's never sent on its own.
pub fn last_send_time<Tz: TimeZone>(
    frequency: Frequency,
    day: Option<u32>,
    now: &DateTime<Tz>,
) -> Option<DateTime<Tz>> {
    let tz = now.timezone();
    let today = now.date_naive();
    let at = |date: chrono::NaiveDate| tz.from_local_datetime(&date.and_time(SEND_FROM)).earliest();
    let on_or_before = |date: chrono::NaiveDate| -> Option<DateTime<Tz>> {
        let t = at(date)?;
        Some(t)
    };
    let candidate = match frequency {
        Frequency::Never => return None,
        Frequency::Daily => today,
        Frequency::Weekly => {
            let want = day.unwrap_or(1).clamp(1, 7);
            let have = today.weekday().number_from_monday();
            today.checked_sub_days(Days::new(u64::from((have + 7 - want) % 7)))?
        }
        Frequency::Monthly => {
            let want = day.unwrap_or(1).clamp(1, 28);
            if today.day() >= want {
                today.with_day(want)?
            } else {
                let prev = today.with_day(1)?.checked_sub_days(Days::new(1))?;
                prev.with_day(want)?
            }
        }
    };
    let t = on_or_before(candidate)?;
    if t <= *now {
        return Some(t);
    }
    // Today's (or this week's, or this month's) time hasn't come yet: the one before.
    let earlier = match frequency {
        Frequency::Daily => candidate.checked_sub_days(Days::new(1))?,
        Frequency::Weekly => candidate.checked_sub_days(Days::new(7))?,
        Frequency::Monthly => {
            let prev = candidate.with_day(1)?.checked_sub_days(Days::new(1))?;
            prev.with_day(candidate.day())?
        }
        Frequency::Never => return None,
    };
    on_or_before(earlier)
}

/// Whether a mailing is due: its latest send time has passed since it was last sent (or
/// since its schedule was set, so a new schedule doesn't send for times before it).
pub fn is_due<Tz: TimeZone>(mailing: &Mailing, now: &DateTime<Tz>) -> bool {
    if !mailing.is_active || mailing.kind == MailingKind::OotNotice {
        return false;
    }
    let Some(due) = last_send_time(mailing.frequency, mailing.day, now) else {
        return false;
    };
    let since = mailing
        .last_sent_at
        .map_or(mailing.scheduled_at, |l| l.max(mailing.scheduled_at));
    due.with_timezone(&Utc) > since
}

/// How long a copy of the app has to send a mailing it took before another may try.
pub fn claim_period() -> Duration {
    Duration::minutes(15)
}

text_enum!(
    /// Whether an email went out.
    MailStatus { Sent => "sent", Failed => "failed" }
);

/// One email sent (or tried), for the log administrators see.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct MailLogEntry {
    pub id: Id,
    pub sent_at: DateTime<Utc>,
    pub mailing_id: Option<Id>,
    pub subject: String,
    /// The addresses, comma separated.
    pub recipients: String,
    pub status: MailStatus,
    pub error: Option<String>,
    /// `username@computer`, or "Scheduled (username@computer)" for scheduled mail.
    pub sent_by: String,
}

/// A log entry to write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewMailLog {
    pub mailing_id: Option<Id>,
    pub subject: String,
    pub recipients: String,
    pub status: MailStatus,
    pub error: Option<String>,
    pub sent_by: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn local(s: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(s).unwrap()
    }

    fn mailing(
        frequency: Frequency,
        day: Option<u32>,
        scheduled: &str,
        last: Option<&str>,
    ) -> Mailing {
        Mailing {
            id: 1,
            kind: MailingKind::Report,
            report: Some("due".into()),
            options: "{}".into(),
            recipients: Recipients::default(),
            frequency,
            day,
            is_active: true,
            scheduled_at: local(scheduled).with_timezone(&Utc),
            last_sent_at: last.map(|l| local(l).with_timezone(&Utc)),
            updated_at: local(scheduled).with_timezone(&Utc),
        }
    }

    #[test]
    fn send_times_fall_on_their_day_from_six_in_the_morning() {
        // Wednesday 2026-12-16, 09:00 at UTC-6.
        let now = local("2026-12-16T09:00:00-06:00");
        let t = |f, d| last_send_time(f, d, &now).map(|t| t.to_rfc3339());
        assert_eq!(
            t(Frequency::Daily, None).as_deref(),
            Some("2026-12-16T06:00:00-06:00")
        );
        assert_eq!(
            t(Frequency::Weekly, Some(1)).as_deref(),
            Some("2026-12-14T06:00:00-06:00")
        );
        assert_eq!(
            t(Frequency::Weekly, Some(3)).as_deref(),
            Some("2026-12-16T06:00:00-06:00")
        );
        assert_eq!(
            t(Frequency::Weekly, Some(4)).as_deref(),
            Some("2026-12-10T06:00:00-06:00")
        );
        assert_eq!(
            t(Frequency::Monthly, Some(1)).as_deref(),
            Some("2026-12-01T06:00:00-06:00")
        );
        assert_eq!(
            t(Frequency::Monthly, Some(20)).as_deref(),
            Some("2026-11-20T06:00:00-06:00")
        );
        assert_eq!(t(Frequency::Never, None), None);
        // Before six, today's hasn't come yet.
        let early = local("2026-12-16T05:00:00-06:00");
        assert_eq!(
            last_send_time(Frequency::Daily, None, &early)
                .map(|t| t.to_rfc3339())
                .as_deref(),
            Some("2026-12-15T06:00:00-06:00")
        );
        assert_eq!(
            last_send_time(Frequency::Weekly, Some(3), &early)
                .map(|t| t.to_rfc3339())
                .as_deref(),
            Some("2026-12-09T06:00:00-06:00")
        );
        let first = local("2026-12-01T05:00:00-06:00");
        assert_eq!(
            last_send_time(Frequency::Monthly, Some(1), &first)
                .map(|t| t.to_rfc3339())
                .as_deref(),
            Some("2026-11-01T06:00:00-06:00")
        );
    }

    #[test]
    fn a_mailing_is_due_once_per_period_and_not_for_times_before_its_schedule() {
        let now = local("2026-12-16T09:00:00-06:00");
        // Weekly on Monday, set up last month, sent last Monday: due again this Monday.
        let m = mailing(
            Frequency::Weekly,
            Some(1),
            "2026-11-01T00:00:00-06:00",
            Some("2026-12-07T07:00:00-06:00"),
        );
        assert!(is_due(&m, &now));
        // Already sent this Monday (or on Tuesday, when nobody had it open on Monday).
        let m = mailing(
            Frequency::Weekly,
            Some(1),
            "2026-11-01T00:00:00-06:00",
            Some("2026-12-15T10:00:00-06:00"),
        );
        assert!(!is_due(&m, &now));
        // Scheduled today for Mondays: waits for next Monday.
        let m = mailing(
            Frequency::Weekly,
            Some(1),
            "2026-12-16T08:00:00-06:00",
            None,
        );
        assert!(!is_due(&m, &now));
        // Scheduled daily before six this morning: due now.
        let m = mailing(Frequency::Daily, None, "2026-12-16T05:00:00-06:00", None);
        assert!(is_due(&m, &now));
        // Never on its own, or turned off.
        assert!(!is_due(
            &mailing(Frequency::Never, None, "2026-01-01T00:00:00-06:00", None),
            &now
        ));
        let mut off = mailing(Frequency::Daily, None, "2026-01-01T00:00:00-06:00", None);
        off.is_active = false;
        assert!(!is_due(&off, &now));
    }

    #[test]
    fn mailings_and_mail_settings_are_checked() {
        let mut m = MailingInput {
            kind: MailingKind::Report,
            report: Some("due".into()),
            options: String::new(),
            recipients: Recipients {
                user_ids: vec![3, 1, 3],
                owner_ids: vec![],
                addresses: vec![" a@example.com ".into(), "A@example.com".into(), "".into()],
            },
            frequency: Frequency::Monthly,
            day: Some(31),
            is_active: true,
        };
        assert!(matches!(m.normalize(), Err(Error::Validation(ref e)) if e[0].field == "day"));
        m.day = Some(28);
        m.normalize().unwrap();
        assert_eq!(m.recipients.user_ids, [1, 3]);
        assert_eq!(m.recipients.addresses, ["a@example.com"]);
        assert_eq!(m.options, "{}");
        m.report = Some("nope".into());
        assert!(m.normalize().is_err());

        let mut s = MailSettingsInput {
            host: Some(" ".into()),
            port: 587,
            security: MailSecurity::Starttls,
            username: None,
            password: Some(String::new()),
            clear_password: false,
            from_address: None,
            from_name: None,
        };
        s.normalize().unwrap();
        assert_eq!((s.host.as_deref(), s.password.as_deref()), (None, None));
        s.host = Some("smtp.example.com".into());
        assert!(
            matches!(s.normalize(), Err(Error::Validation(ref e)) if e[0].field == "from_address")
        );
        s.from_address = Some("cal@example.com".into());
        s.normalize().unwrap();
    }
}
