// Reminds an administrator, when they sign in, that the database is due a backup
// (Settings > Database > Back up database, where the reminder is set).

import { Button, Modal } from "@heroui/react";
import { DatabaseBackup } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { BackupReminder } from "../bindings/BackupReminder";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";

export function BackupReminderDialog() {
  const { user, can } = useAuth();
  const isAdmin = can("admin");
  const navigate = useNavigate();
  const [reminder, setReminder] = useState<BackupReminder | null>(null);

  // Asked once per sign-in: the app's frame (and so this) appears when someone signs in.
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api
      .backupReminder()
      .then((r) => !cancelled && setReminder(r))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isAdmin, user.id]);

  if (!reminder) return null;
  const close = () => setReminder(null);
  return (
    <Modal>
      <Modal.Backdrop isOpen onOpenChange={(open) => !open && close()}>
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Time to back up the database</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <p className="text-sm">
                {reminder.last_backup_at
                  ? `The last backup was ${reminder.days} days ago, on ${formatDateTime(reminder.last_backup_at)}.`
                  : "This database hasn't been backed up from White Star Calibration yet."}{" "}
                Administrators are reminded every {reminder.reminder_days} days.
              </p>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={close}>
                Later
              </Button>
              <Button
                onPress={() => {
                  close();
                  navigate("/settings?tab=database");
                }}
              >
                <DatabaseBackup className="size-4" /> Go to backup
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
