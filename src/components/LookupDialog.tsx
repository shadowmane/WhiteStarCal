import { Alert, Button, Modal, toast } from "@heroui/react";
import { useEffect, useState } from "react";
import type { LookupInput } from "../bindings/LookupInput";
import type { LookupItem } from "../bindings/LookupItem";
import type { LookupKind } from "../bindings/LookupKind";
import { ApiError, api } from "../lib/api";
import { lookupKindMeta } from "../lib/format";
import { emptyLookupInput, type FieldErrors, fieldErrors, lookupToInput } from "../lib/forms";
import { Trash2 } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { SelectInput, SwitchInput, TextAreaInput, TextInput } from "./fields";
import { useAsync } from "../lib/useAsync";
import { lookupOptions, type LookupMap } from "../lib/lookups";

/** Add or edit one entry in a pick list. */
export function LookupDialog({
  kind,
  item,
  nextSortOrder,
  isOpen,
  onOpenChange,
  onSaved,
  onDeleted,
}: {
  kind: LookupKind;
  item?: LookupItem;
  nextSortOrder: number;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (item: LookupItem) => void;
  /** When given, editing an existing entry offers Delete (refused if the entry is in use). */
  onDeleted?: () => void;
}) {
  const meta = lookupKindMeta[kind];
  const [input, setInput] = useState<LookupInput>(emptyLookupInput(kind));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The list this kind's entries point at: departments for owners and locations, owners
  // for departments.
  const linked: LookupKind | null =
    kind === "owner" || kind === "location" ? "department" : kind === "department" ? "owner" : null;
  const links = useAsync(
    () => (isOpen && linked ? api.listLookups(linked, true) : Promise.resolve([])),
    [isOpen, linked],
  );
  const linkedMap = (linked ? { [linked]: links.data ?? [] } : {}) as LookupMap;
  const contact = kind === "department" ? links.data?.find((o) => o.id === input.contact_owner_id) : undefined;

  useEffect(() => {
    if (!isOpen) return;
    setInput(item ? lookupToInput(item) : emptyLookupInput(kind, nextSortOrder));
    setErrors({});
    setFormError(undefined);
  }, [isOpen, item, kind, nextSortOrder]);

  function set<K extends keyof LookupInput>(key: K, value: LookupInput[K]) {
    setInput((i) => ({ ...i, [key]: value }));
    setErrors(({ [key]: _cleared, ...rest }) => rest);
  }

  async function save() {
    setFormError(undefined);
    if (!input.name.trim()) {
      setErrors({ name: "Name is required." });
      return;
    }
    setSaving(true);
    try {
      const blank = (v: string | null) => v?.trim() || null;
      const payload = {
        ...input,
        description: blank(input.description),
        contact_name: blank(input.contact_name),
        email: blank(input.email),
        phone: blank(input.phone),
        address: blank(input.address),
      };
      const saved = item
        ? await api.updateLookup(kind, item.id, payload)
        : await api.createLookup(kind, payload);
      toast.success(item ? `Saved ${saved.name}` : `Added ${saved.name}`);
      onSaved(saved);
      onOpenChange(false);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError("database", String(e));
      if (err.kind === "duplicate") setErrors({ name: err.message });
      else {
        const fields = fieldErrors(err);
        setErrors(fields);
        if (Object.keys(fields).length === 0) setFormError(err.message);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal>
      <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} isDismissable={!saving}>
        <Modal.Container size="md">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{item ? `Edit ${meta.singular.toLowerCase()}` : `Add ${meta.singular.toLowerCase()}`}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <form
                id="lookup-form"
                noValidate
                className="flex flex-col gap-4 p-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  // This dialog can open from inside another form (the item form's "+" buttons).
                  // React passes events up through portals, so without this the item form would
                  // see the submit too and save itself.
                  e.stopPropagation();
                  void save();
                }}
              >
                {formError && (
                  <Alert status="danger">
                    <Alert.Indicator />
                    <Alert.Content>
                      <Alert.Title>Couldn't save</Alert.Title>
                      <Alert.Description>{formError}</Alert.Description>
                    </Alert.Content>
                  </Alert>
                )}
                <TextInput
                  label="Name"
                  value={input.name}
                  onChange={(v) => set("name", v)}
                  error={errors.name}
                  isRequired
                  autoFocus
                  maxLength={100}
                />
                <TextAreaInput
                  label="Description"
                  value={input.description ?? ""}
                  onChange={(v) => set("description", v)}
                  rows={2}
                />
                {kind === "provider" && (
                  <SwitchInput
                    label="Internal"
                    description="An in-house technician or lab rather than an outside vendor."
                    isSelected={!!input.is_internal}
                    onChange={(v) => set("is_internal", v)}
                  />
                )}
                {kind === "provider" && (
                  <>
                    <TextInput
                      label="Point of contact"
                      value={input.contact_name ?? ""}
                      onChange={(v) => set("contact_name", v)}
                      error={errors.contact_name}
                      maxLength={100}
                    />
                    <TextInput
                      label="Point of contact email"
                      type="email"
                      value={input.email ?? ""}
                      onChange={(v) => set("email", v)}
                      error={errors.email}
                    />
                    {!input.is_internal && (
                      <TextAreaInput
                        label="Address"
                        value={input.address ?? ""}
                        onChange={(v) => set("address", v)}
                        error={errors.address}
                        rows={3}
                      />
                    )}
                  </>
                )}
                {kind === "manufacturer" && (
                  <>
                    <TextInput
                      label="Service department phone"
                      value={input.phone ?? ""}
                      onChange={(v) => set("phone", v)}
                      error={errors.phone}
                      maxLength={50}
                    />
                    <TextInput
                      label="Service department email"
                      type="email"
                      value={input.email ?? ""}
                      onChange={(v) => set("email", v)}
                      error={errors.email}
                    />
                    <TextAreaInput
                      label="Address"
                      value={input.address ?? ""}
                      onChange={(v) => set("address", v)}
                      error={errors.address}
                      rows={3}
                    />
                  </>
                )}
                {kind === "owner" && (
                  <TextInput
                    label="Email"
                    type="email"
                    value={input.email ?? ""}
                    onChange={(v) => set("email", v)}
                    error={errors.email}
                  />
                )}
                {(kind === "owner" || kind === "location") && (
                  <SelectInput<number>
                    label="Department"
                    value={input.department_id}
                    onChange={(v) => set("department_id", v)}
                    options={lookupOptions(linkedMap, "department", input.department_id)}
                    placeholder="None"
                    error={errors.department_id}
                  />
                )}
                {kind === "department" && (
                  <SelectInput<number>
                    label="Point of contact"
                    value={input.contact_owner_id}
                    onChange={(v) => set("contact_owner_id", v)}
                    options={lookupOptions(linkedMap, "owner", input.contact_owner_id)}
                    placeholder="None"
                    error={errors.contact_owner_id}
                    description={
                      input.contact_owner_id == null
                        ? "Chosen from the Owners list. Their email is shown with it."
                        : contact?.email
                          ? `Email: ${contact.email} (from the Owners list)`
                          : "This owner has no email yet. Add one on the Owners tab."
                    }
                  />
                )}
                {kind === "service_type" && (
                  <SwitchInput
                    label="Counts as a calibration"
                    description="Records of this type set the item's last calibration and next due date. Turn off for repairs and other work."
                    isSelected={!!input.counts_as_calibration}
                    onChange={(v) => set("counts_as_calibration", v)}
                  />
                )}
                {kind === "service_type" && !item?.is_extension && (
                  <SwitchInput
                    label="Repair"
                    description="A failed repair retires the item; a passed one asks what status to give it back."
                    isSelected={!!input.is_repair}
                    onChange={(v) => set("is_repair", v)}
                  />
                )}
                {kind === "status" && (
                  <SwitchInput
                    label="Track due dates"
                    description={
                      item?.status_role
                        ? "Built in: items away for calibration or repair are always tracked; retired and stored items never are."
                        : "Items in this status appear in overdue and due-soon tracking."
                    }
                    isSelected={!!input.tracks_due}
                    onChange={(v) => set("tracks_due", v)}
                    isDisabled={!!item?.status_role}
                  />
                )}
                <SwitchInput
                  label="Active"
                  description="Inactive entries stay on existing records but can't be chosen for new ones."
                  isSelected={input.is_active}
                  onChange={(v) => set("is_active", v)}
                />
              </form>
            </Modal.Body>
            <Modal.Footer>
              {item && onDeleted && !item.status_role && !item.is_extension && (
                <Button variant="danger-soft" className="mr-auto" isDisabled={saving} onPress={() => setConfirmDelete(true)}>
                  <Trash2 className="size-4" /> Delete
                </Button>
              )}
              <Button slot="close" variant="tertiary" isDisabled={saving}>
                Cancel
              </Button>
              <Button type="submit" form="lookup-form" isPending={saving}>
                {item ? "Save" : "Add"}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {item && onDeleted && (
        <ConfirmDialog
          isOpen={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete ${item.name}?`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await api.deleteLookup(kind, item.id);
            toast.success(`Deleted ${item.name}`);
            setConfirmDelete(false);
            onOpenChange(false);
            onDeleted();
          }}
        >
          This removes it from the {meta.label.toLowerCase()} list for good. Entries that items or service
          records already use can't be deleted; make them inactive instead.
        </ConfirmDialog>
      )}
    </Modal>
  );
}
