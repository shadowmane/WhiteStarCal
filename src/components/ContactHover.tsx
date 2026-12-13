// Contact details for a pick-list entry (Manufacturer, Location, Department, Owner, or
// Calibration provider), shown in a small card while the pointer is over its name or the
// name has keyboard focus. The card stays open while the pointer is over it, so its email
// links can be used.

import { openUrl } from "@tauri-apps/plugin-opener";
import { Mail, MapPin, Phone, UserRound, Users } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LookupItem } from "../bindings/LookupItem";
import type { LookupKind } from "../bindings/LookupKind";
import { api } from "../lib/api";
import { LOOKUP_KINDS } from "../lib/format";
import type { LookupMap } from "../lib/lookups";

/** The lists, shared by every card on screen and read again after half a minute. */
let cached: { at: number; lists: Promise<LookupMap> } | null = null;
function loadLists(): Promise<LookupMap> {
  if (!cached || Date.now() - cached.at > 30_000) {
    const lists = Promise.all(LOOKUP_KINDS.map((k) => api.listLookups(k, true))).then(
      (all) => Object.fromEntries(LOOKUP_KINDS.map((k, i) => [k, all[i]])) as LookupMap,
    );
    cached = { at: Date.now(), lists };
    lists.catch(() => (cached = null));
  }
  return cached.lists;
}

function EmailLink({ email }: { email: string }) {
  return (
    <button
      type="button"
      className="text-left break-all text-accent hover:underline focus-visible:underline focus-visible:outline-none"
      title={`Write to ${email}`}
      onClick={() => void openUrl(`mailto:${email}`)}
    >
      {email}
    </button>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="mt-0.5 shrink-0 text-muted">{icon}</span>
      <div className="min-w-0 select-text">{children}</div>
    </div>
  );
}

const icon = "size-3.5";

/** A person and their email, either of which may be missing. */
function Person({ name, email, role }: { name?: string | null; email?: string | null; role: string }) {
  return (
    <Line icon={<UserRound className={icon} />}>
      <div className="text-xs text-muted">{role}</div>
      {name && <div>{name}</div>}
      {email && <EmailLink email={email} />}
    </Line>
  );
}

/** What the card says about `item`, or `null` when there's nothing to add to its name. */
function details(kind: LookupKind, item: LookupItem, lists: LookupMap): ReactNode | null {
  const department = (id: number | null) => (id == null ? undefined : lists.department.find((d) => d.id === id));
  const lines: ReactNode[] = [];
  const address = item.address && (
    <Line key="address" icon={<MapPin className={icon} />}>
      <span className="whitespace-pre-line">{item.address}</span>
    </Line>
  );
  switch (kind) {
    case "manufacturer":
      if (item.phone)
        lines.push(
          <Line key="phone" icon={<Phone className={icon} />}>
            <div className="text-xs text-muted">Service department</div>
            {item.phone}
          </Line>,
        );
      if (item.email)
        lines.push(
          <Line key="email" icon={<Mail className={icon} />}>
            {!item.phone && <div className="text-xs text-muted">Service department</div>}
            <EmailLink email={item.email} />
          </Line>,
        );
      if (address) lines.push(address);
      break;
    case "provider":
      if (item.contact_name || item.email)
        lines.push(<Person key="contact" role="Point of contact" name={item.contact_name} email={item.email} />);
      if (address && !item.is_internal) lines.push(address);
      break;
    case "owner": {
      if (item.email)
        lines.push(
          <Line key="email" icon={<Mail className={icon} />}>
            <EmailLink email={item.email} />
          </Line>,
        );
      if (item.department_name)
        lines.push(
          <Line key="department" icon={<Users className={icon} />}>
            <div className="text-xs text-muted">Department</div>
            {item.department_name}
          </Line>,
        );
      break;
    }
    case "department":
      if (item.contact_name || item.email)
        lines.push(<Person key="contact" role="Point of contact" name={item.contact_name} email={item.email} />);
      break;
    case "location": {
      const d = department(item.department_id);
      if (d) {
        lines.push(
          <Line key="department" icon={<Users className={icon} />}>
            <div className="text-xs text-muted">Department</div>
            {d.name}
          </Line>,
        );
        if (d.contact_name || d.email)
          lines.push(<Person key="contact" role="Department contact" name={d.contact_name} email={d.email} />);
      }
      break;
    }
  }
  if (!lines.length && !item.description) return null;
  return (
    <>
      <div className="font-medium">{item.name}</div>
      {item.description && <div className="text-xs text-muted">{item.description}</div>}
      {lines.length > 0 && <div className="mt-2 flex flex-col gap-2">{lines}</div>}
    </>
  );
}

/**
 * `children` (the entry's name), with a card of the entry's contact details on hover or
 * focus. With no `id`, or nothing to show, just `children`.
 */
export function ContactHover({ kind, id, children }: { kind: LookupKind; id: number | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState<ReactNode | null | undefined>(undefined);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const trigger = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | undefined>(undefined);

  // Learn whether there's anything to show, so names without details don't look hoverable.
  useEffect(() => {
    if (id == null) return setCard(null);
    let live = true;
    loadLists()
      .then((lists) => {
        const item = lists[kind].find((i) => i.id === id);
        if (live) setCard(item ? details(kind, item, lists) : null);
      })
      .catch(() => live && setCard(null));
    return () => {
      live = false;
    };
  }, [kind, id]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function show(delay: number) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r) return;
      const width = 320;
      setPlace({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) });
      setOpen(true);
    }, delay);
  }
  function hide() {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), 200);
  }

  if (!card) return <>{children}</>;
  // Inside a table row, clicks in the card mustn't open the row.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <>
      <span
        ref={trigger}
        tabIndex={0}
        className="cursor-help underline decoration-muted decoration-dotted underline-offset-4 outline-none focus-visible:rounded focus-visible:ring-2 focus-visible:ring-accent"
        onMouseEnter={() => show(250)}
        onMouseLeave={hide}
        onFocus={() => show(0)}
        onBlur={hide}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      >
        {children}
      </span>
      {open &&
        place &&
        createPortal(
          <div
            role="tooltip"
            style={{ position: "fixed", top: place.top, left: place.left, width: 320 }}
            className="z-[60] rounded-xl border border-separator bg-surface p-3 text-sm shadow-lg"
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={hide}
            onPointerDown={stop}
            onPointerUp={stop}
            onClick={stop}
            onKeyDown={stop}
          >
            {card}
          </div>,
          document.body,
        )}
    </>
  );
}
