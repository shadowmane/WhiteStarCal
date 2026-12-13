//! Email: the mail server settings, sending over SMTP, saved reports and alerts, and the
//! scheduled sending any open copy of the app does (see `whitestar_core::mail`).
//!
//! Reports are built on the screen, the same way the Reports page builds them, and handed
//! here as Excel sheets. Who receives them always comes from the saved mailing, never from
//! the screen, so a scheduled send can't be pointed at other people.

use std::sync::Arc;
use std::time::Duration;

use chrono::{Local, Utc};
use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde::{Deserialize, Serialize};
use tauri::State;
use ts_rs::TS;
use whitestar_core::Store;
use whitestar_core::auth::User;
use whitestar_core::mail::{
    MailLogEntry, MailSecurity, MailServer, MailSettings, MailSettingsInput, MailStatus, Mailing,
    MailingInput, MailingKind, NewMailLog, Recipients, claim_period, is_due,
};
use whitestar_core::model::{CalibrationRecord, ConditionReceived, ConditionReturned, LookupKind};
use whitestar_core::{Error, Id};

use crate::commands::{CmdResult, CommandError, Need, ctx, require};
use crate::export::{ExportSheet, workbook_bytes};
use crate::state::AppState;

// --- Sending -------------------------------------------------------------------------------

/// A person to write to.
#[derive(Debug, Clone, PartialEq, Eq)]
struct To {
    name: Option<String>,
    email: String,
}

fn mailbox(name: Option<&str>, email: &str) -> Result<Mailbox, String> {
    let address = email
        .parse()
        .map_err(|e| format!("{email} isn't a usable address: {e}"))?;
    Ok(Mailbox::new(name.map(str::to_string), address))
}

/// One email, to everyone in `to`.
struct Outgoing {
    to: Vec<To>,
    subject: String,
    text: String,
    attachment: Option<(String, Vec<u8>)>,
}

fn transport(server: &MailServer) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let builder = match server.security {
        MailSecurity::Starttls => {
            AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&server.host)
        }
        MailSecurity::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(&server.host),
        MailSecurity::None => Ok(AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(
            &server.host,
        )),
    }
    .map_err(|e| format!("Can't use the mail server {}: {e}", server.host))?;
    let mut builder = builder
        .port(server.port)
        .timeout(Some(Duration::from_secs(30)));
    if let Some(user) = &server.username {
        builder = builder.credentials(Credentials::new(
            user.clone(),
            server.password.clone().unwrap_or_default(),
        ));
    }
    Ok(builder.build())
}

async fn send(server: &MailServer, mail: &Outgoing) -> Result<(), String> {
    let mut message = Message::builder()
        .from(mailbox(server.from_name.as_deref(), &server.from_address)?)
        .subject(&mail.subject);
    for to in &mail.to {
        message = message.to(mailbox(to.name.as_deref(), &to.email)?);
    }
    let text = SinglePart::plain(mail.text.clone());
    let message = match &mail.attachment {
        Some((file_name, bytes)) => message.multipart(
            MultiPart::mixed().singlepart(text).singlepart(
                Attachment::new(file_name.clone()).body(
                    bytes.clone(),
                    ContentType::parse(
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                    .expect("a valid content type"),
                ),
            ),
        ),
        None => message.singlepart(text),
    }
    .map_err(|e| format!("Couldn't put the email together: {e}"))?;
    transport(server)?
        .send(message)
        .await
        .map(|_| ())
        .map_err(|e| format!("The mail server didn't take the email: {e}"))
}

/// Who did the sending, for the log.
fn sender(user: &User, scheduled: bool) -> String {
    let who = match whitestar_store::this_computer() {
        Some(pc) => format!("{}@{pc}", user.username),
        None => user.username.clone(),
    };
    if scheduled {
        format!("Scheduled ({who})")
    } else {
        who
    }
}

/// Sends `mail` and logs it, whatever happens.
async fn send_and_log(
    store: &Arc<dyn Store>,
    server: &MailServer,
    mail: &Outgoing,
    mailing_id: Option<Id>,
    sent_by: &str,
) -> Result<(), String> {
    let result = send(server, mail).await;
    let entry = NewMailLog {
        mailing_id,
        subject: mail.subject.clone(),
        recipients: mail
            .to
            .iter()
            .map(|t| t.email.as_str())
            .collect::<Vec<_>>()
            .join(", "),
        status: if result.is_ok() {
            MailStatus::Sent
        } else {
            MailStatus::Failed
        },
        error: result.as_ref().err().cloned(),
        sent_by: sent_by.to_string(),
    };
    if let Err(e) = store.log_mail(entry).await {
        eprintln!("couldn't log an email: {e}");
    }
    result
}

/// Ends every email. The Email report dialog's preview shows the same (`MAIL_FOOTER` in
/// src/lib/mail.ts).
const FOOTER: &str = "\n\n--\nSent by White Star Calibration.";

// --- Recipients ----------------------------------------------------------------------------

/// The addresses for `recipients`, without repeats, and the names of anyone skipped
/// because they have no email address.
async fn resolve(store: &dyn Store, recipients: &Recipients) -> CmdResult<(Vec<To>, Vec<String>)> {
    let mut to: Vec<To> = Vec::new();
    let mut skipped = Vec::new();
    let mut add =
        |name: Option<String>, email: Option<String>, skipped: &mut Vec<String>| match email {
            Some(email) => {
                if !to.iter().any(|t| t.email.eq_ignore_ascii_case(&email)) {
                    to.push(To { name, email });
                }
            }
            None => skipped.extend(name),
        };
    if !recipients.user_ids.is_empty() {
        for u in store.list_users().await? {
            if recipients.user_ids.contains(&u.id) && u.is_active {
                add(Some(u.display_name), u.email, &mut skipped);
            }
        }
    }
    if !recipients.owner_ids.is_empty() {
        for o in store.list_lookups(LookupKind::Owner, true).await? {
            if recipients.owner_ids.contains(&o.id) {
                add(Some(o.name), o.email, &mut skipped);
            }
        }
    }
    for a in &recipients.addresses {
        add(None, Some(a.clone()), &mut skipped);
    }
    Ok((to, skipped))
}

/// People who can be picked as recipients, with their addresses.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct MailContact {
    pub id: Id,
    pub name: String,
    pub email: Option<String>,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export)]
pub struct MailDirectory {
    pub users: Vec<MailContact>,
    pub owners: Vec<MailContact>,
    /// Whether a mail server is set up, so email can be sent at all.
    pub configured: bool,
    /// Who emails come from, as recipients see it ("Name <address>"), for previews.
    pub from: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn mail_directory(state: State<'_, AppState>) -> CmdResult<MailDirectory> {
    let (store, _) = require(&state, Need::Editor).await?;
    let users = store
        .list_users()
        .await?
        .into_iter()
        .map(|u| MailContact {
            id: u.id,
            name: u.display_name,
            email: u.email,
            is_active: u.is_active,
        })
        .collect();
    let owners = store
        .list_lookups(LookupKind::Owner, true)
        .await?
        .into_iter()
        .map(|o| MailContact {
            id: o.id,
            name: o.name,
            email: o.email,
            is_active: o.is_active,
        })
        .collect();
    let server = store.mail_server().await?;
    Ok(MailDirectory {
        users,
        owners,
        configured: server.is_some(),
        from: server.map(|s| match s.from_name {
            Some(name) => format!("{name} <{}>", s.from_address),
            None => s.from_address,
        }),
    })
}

// --- Settings ------------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn get_mail_settings(state: State<'_, AppState>) -> CmdResult<MailSettings> {
    let (store, _) = require(&state, Need::Admin).await?;
    Ok(store.mail_settings().await?)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_mail_settings(
    state: State<'_, AppState>,
    input: MailSettingsInput,
) -> CmdResult<MailSettings> {
    let (store, me) = require(&state, Need::Admin).await?;
    Ok(store.update_mail_settings(&ctx(&me, None), input).await?)
}

fn failed(message: String) -> CommandError {
    CommandError::from(Error::Conflict(message))
}

/// Sends a test email to `to` with the settings as entered (the saved password when
/// none was typed), before or after saving them.
#[tauri::command(rename_all = "snake_case")]
pub async fn send_test_mail(
    state: State<'_, AppState>,
    mut input: MailSettingsInput,
    to: String,
) -> CmdResult<()> {
    let (store, me) = require(&state, Need::Admin).await?;
    input.normalize()?;
    let to = to.trim().to_string();
    whitestar_core::model::check_email(&Some(to.clone()), "to")?;
    let (Some(host), Some(from_address)) = (input.host.clone(), input.from_address.clone()) else {
        return Err(CommandError::from(Error::validation(
            "host",
            "Enter the mail server first.",
        )));
    };
    let saved = store.mail_server().await?;
    let password = match (&input.password, input.clear_password) {
        (Some(p), _) => Some(p.clone()),
        (None, true) => None,
        (None, false) => saved.and_then(|s| s.password),
    };
    let server = MailServer {
        host,
        port: input.port,
        security: input.security,
        username: input.username.clone(),
        password,
        from_address,
        from_name: input.from_name.clone(),
    };
    let mail = Outgoing {
        to: vec![To {
            name: None,
            email: to,
        }],
        subject: "White Star Calibration test email".into(),
        text: format!(
            "This is a test from White Star Calibration, sent by {} through {} (port {}).\n\nIf you're reading it, email works.{FOOTER}",
            me.display_name, server.host, server.port
        ),
        attachment: None,
    };
    send_and_log(&store, &server, &mail, None, &sender(&me, false))
        .await
        .map_err(failed)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_mail_log(state: State<'_, AppState>) -> CmdResult<Vec<MailLogEntry>> {
    let (store, _) = require(&state, Need::Admin).await?;
    Ok(store.list_mail_log(200).await?)
}

// --- Saved reports and alerts --------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn list_mailings(state: State<'_, AppState>) -> CmdResult<Vec<Mailing>> {
    let (store, _) = require(&state, Need::Editor).await?;
    Ok(store.list_mailings().await?)
}

/// Technicians may set up reports; alerts are for administrators.
fn need_for(kind: MailingKind) -> Need {
    match kind {
        MailingKind::Report => Need::Editor,
        MailingKind::OwnerReminders | MailingKind::OotNotice => Need::Admin,
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn save_mailing(state: State<'_, AppState>, input: MailingInput) -> CmdResult<Mailing> {
    let (store, me) = require(&state, need_for(input.kind)).await?;
    Ok(store.save_mailing(&ctx(&me, None), input).await?)
}

/// What a report or alert says, built on the screen.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum MailContent {
    /// One email to the mailing's recipients, with the report attached. `summary` is the
    /// message as written (the footer is added).
    Report {
        subject: String,
        summary: String,
        sheet: ExportSheet,
        file_name: String,
    },
    /// An email to each owner about their own items.
    PerOwner {
        subject: String,
        messages: Vec<OwnerMessage>,
    },
}

#[derive(Debug, Clone, Deserialize, TS)]
#[ts(export)]
pub struct OwnerMessage {
    pub owner_id: Id,
    pub summary: String,
    pub sheet: ExportSheet,
    pub file_name: String,
}

/// Who got it and who didn't.
#[derive(Debug, Clone, Default, Serialize, TS)]
#[ts(export)]
pub struct SendResult {
    pub sent_to: Vec<String>,
    /// People skipped for having no email address.
    pub skipped: Vec<String>,
    /// Why some or all of it couldn't be sent.
    pub errors: Vec<String>,
}

async fn deliver(
    store: &Arc<dyn Store>,
    server: &MailServer,
    mailing: &Mailing,
    content: MailContent,
    sent_by: &str,
) -> CmdResult<SendResult> {
    let mut result = SendResult::default();
    match content {
        MailContent::Report {
            subject,
            summary,
            sheet,
            file_name,
        } => {
            let (to, skipped) = resolve(store.as_ref(), &mailing.recipients).await?;
            result.skipped = skipped;
            // Nobody with an address: nothing to send, and `skipped` says who was left out.
            if to.is_empty() {
                return Ok(result);
            }
            let bytes = workbook_bytes(&[sheet])
                .map_err(|e| failed(format!("Couldn't make the Excel file: {e}")))?;
            let mail = Outgoing {
                to: to.clone(),
                subject,
                text: format!("{summary}{FOOTER}"),
                attachment: Some((file_name, bytes)),
            };
            match send_and_log(store, server, &mail, Some(mailing.id), sent_by).await {
                Ok(()) => result.sent_to = to.into_iter().map(|t| t.email).collect(),
                Err(e) => result.errors.push(e),
            }
        }
        MailContent::PerOwner { subject, messages } => {
            let owners = store.list_lookups(LookupKind::Owner, true).await?;
            for m in messages {
                let Some(owner) = owners.iter().find(|o| o.id == m.owner_id) else {
                    continue;
                };
                let Some(email) = owner.email.clone() else {
                    result.skipped.push(owner.name.clone());
                    continue;
                };
                let bytes = workbook_bytes(&[m.sheet])
                    .map_err(|e| failed(format!("Couldn't make the Excel file: {e}")))?;
                let mail = Outgoing {
                    to: vec![To {
                        name: Some(owner.name.clone()),
                        email: email.clone(),
                    }],
                    subject: subject.clone(),
                    text: format!("{}{FOOTER}", m.summary),
                    attachment: Some((m.file_name, bytes)),
                };
                match send_and_log(store, server, &mail, Some(mailing.id), sent_by).await {
                    Ok(()) => result.sent_to.push(email),
                    Err(e) => result.errors.push(format!("{}: {e}", owner.name)),
                }
            }
        }
    }
    Ok(result)
}

async fn server_of(store: &dyn Store) -> CmdResult<MailServer> {
    store.mail_server().await?.ok_or_else(|| {
        failed("Email isn't set up yet. An administrator can set up the mail server in Settings > Configuration.".into())
    })
}

/// Saves a report or alert as given and sends it now.
#[tauri::command(rename_all = "snake_case")]
pub async fn send_mailing_now(
    state: State<'_, AppState>,
    input: MailingInput,
    content: MailContent,
) -> CmdResult<SendResult> {
    let (store, me) = require(&state, need_for(input.kind)).await?;
    let server = server_of(store.as_ref()).await?;
    let mailing = store.save_mailing(&ctx(&me, None), input).await?;
    let result = deliver(&store, &server, &mailing, content, &sender(&me, false)).await?;
    if !result.sent_to.is_empty() {
        store.mailing_sent(mailing.id, Utc::now()).await?;
    }
    Ok(result)
}

/// The scheduled mailings that are due, taken by this copy of the app to send. Any
/// signed-in user's copy does this, whatever their role.
#[tauri::command(rename_all = "snake_case")]
pub async fn claim_due_mailings(state: State<'_, AppState>) -> CmdResult<Vec<Mailing>> {
    let (store, _) = require(&state, Need::SignedIn).await?;
    if store.mail_server().await?.is_none() {
        return Ok(Vec::new());
    }
    let now = Utc::now();
    let mut claimed = Vec::new();
    for m in store.list_mailings().await? {
        if is_due(&m, &Local::now()) && store.claim_mailing(m.id, now, now + claim_period()).await?
        {
            claimed.push(m);
        }
    }
    Ok(claimed)
}

/// Sends a scheduled mailing this copy took with [`claim_due_mailings`].
#[tauri::command(rename_all = "snake_case")]
pub async fn send_scheduled_mailing(
    state: State<'_, AppState>,
    id: Id,
    content: MailContent,
) -> CmdResult<SendResult> {
    let (store, me) = require(&state, Need::SignedIn).await?;
    let server = server_of(store.as_ref()).await?;
    let mailing = store
        .list_mailings()
        .await?
        .into_iter()
        .find(|m| m.id == id)
        .ok_or(Error::NotFound {
            entity: "mailing",
            id,
        })?;
    // Only what's actually due; recipients come from the saved mailing.
    if !is_due(&mailing, &Local::now()) {
        return Ok(SendResult::default());
    }
    let result = deliver(&store, &server, &mailing, content, &sender(&me, true)).await?;
    // Sent to someone, or nobody to send to: done for this time. If it couldn't be sent,
    // the hold runs out and a later check tries again.
    if result.errors.is_empty() || !result.sent_to.is_empty() {
        store.mailing_sent(mailing.id, Utc::now()).await?;
    }
    Ok(result)
}

// --- Out-of-tolerance notices --------------------------------------------------------------

/// Whether saving a record (over one received `before`, for an edit) should send an
/// out-of-tolerance notice: it newly records the item as out of tolerance or inoperative.
pub fn needs_oot_notice(before: Option<ConditionReceived>, after: &CalibrationRecord) -> bool {
    after.condition_received != ConditionReceived::Pass
        && !after.is_archived
        && before.is_none_or(|b| b == ConditionReceived::Pass)
}

/// Sends the out-of-tolerance notice for `record`, if that alert is on: to the item's
/// owner, its department's contact, and the alert's own recipients. Runs in the
/// background; problems only reach the email log.
pub fn send_oot_notice(store: Arc<dyn Store>, record: CalibrationRecord, user: User) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = oot_notice(&store, &record, &user).await {
            eprintln!("couldn't send an out-of-tolerance notice: {e:?}");
        }
    });
}

async fn oot_notice(
    store: &Arc<dyn Store>,
    record: &CalibrationRecord,
    user: &User,
) -> CmdResult<()> {
    let Some(server) = store.mail_server().await? else {
        return Ok(());
    };
    let Some(alert) = store
        .list_mailings()
        .await?
        .into_iter()
        .find(|m| m.kind == MailingKind::OotNotice && m.is_active)
    else {
        return Ok(());
    };
    let asset = store.get_asset(record.asset_id).await?;
    let mut recipients = alert.recipients.clone();
    if let Some(owner) = asset.owner_id {
        recipients.owner_ids.push(owner);
    }
    let (mut to, _) = resolve(store.as_ref(), &recipients).await?;
    if let Some(department) = asset.department_id
        && let Some(d) = store
            .list_lookups(LookupKind::Department, true)
            .await?
            .into_iter()
            .find(|d| d.id == department)
        && let Some(email) = d.email
        && !to.iter().any(|t| t.email.eq_ignore_ascii_case(&email))
    {
        to.push(To {
            name: d.contact_name,
            email,
        });
    }
    if to.is_empty() {
        return Ok(());
    }
    let how = match record.condition_received {
        ConditionReceived::Inoperative => "inoperative",
        _ => "out of tolerance",
    };
    let line = |label: &str, value: Option<String>| {
        value.map(|v| format!("{label}: {v}\n")).unwrap_or_default()
    };
    let text = format!(
        "{tag} ({description}) was received {how} at its {service} on {date}.\n\n{by}{tech}{cert}{returned}{location}{department}{owner}{notes}\nRecorded by {who}. Review what the item was used for since its last good calibration.{FOOTER}",
        tag = asset.asset_tag,
        description = asset.description,
        service = record.service_type_name.to_lowercase(),
        date = record.cal_date.format("%Y-%m-%d"),
        by = line("Performed by", record.calibrated_by_name.clone()),
        tech = line("Technician", record.technician.clone()),
        cert = line("Certificate", record.certificate_number.clone()),
        returned = line(
            "As returned",
            Some(
                match record.condition_returned {
                    ConditionReturned::Pass => "Pass",
                    ConditionReturned::Fail => "Fail",
                    ConditionReturned::Limited => "Limited calibration",
                }
                .to_string()
            )
        ),
        location = line("Location", asset.location_name.clone()),
        department = line("Department", asset.department_name.clone()),
        owner = line("Owner", asset.owner_name.clone()),
        notes = line("Notes", record.notes.clone()),
        who = user.display_name,
    );
    let mail = Outgoing {
        to,
        subject: format!(
            "{}: {} {}",
            match record.condition_received {
                ConditionReceived::Inoperative => "Inoperative",
                _ => "Out of tolerance",
            },
            asset.asset_tag,
            asset.description
        ),
        text,
        attachment: None,
    };
    send_and_log(store, &server, &mail, Some(alert.id), &sender(user, false))
        .await
        .map_err(failed)?;
    Ok(store.mailing_sent(alert.id, Utc::now()).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_checked_before_sending() {
        assert!(mailbox(Some("QA"), "qa@example.com").is_ok());
        assert!(mailbox(None, "not an address").is_err());
    }
}
