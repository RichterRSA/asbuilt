import type { State } from "./types.ts";

export type EntryKind = "page" | "api" | "action" | "event" | "topic" | "schedule" | "other";

export const KIND_ORDER: readonly EntryKind[] = ["page", "api", "action", "event", "topic", "schedule", "other"];

export const KIND_LABELS: Record<EntryKind, { title: string; badge: string }> = {
  page: { title: "Pages", badge: "PAGE" },
  api: { title: "API routes", badge: "API" },
  action: { title: "UI actions", badge: "ACTION" },
  event: { title: "Event subscribers", badge: "EVENT" },
  topic: { title: "Queues & topics", badge: "TOPIC" },
  schedule: { title: "Schedules", badge: "TIMER" },
  other: { title: "Other", badge: "OTHER" },
};

export const STATE_COLORS: Record<State, string> = {
  both: "var(--state-both)",
  planned: "var(--state-planned)",
  drift: "var(--state-drift)",
  unchecked: "var(--state-unchecked)",
  outside: "var(--state-outside)",
};

export const STATE_HELP: Record<State, string> = {
  both: "In the design and found in the code",
  drift: "Found in the code, not in the design",
  planned: "In the design, not found in the code where something looked for it",
  unchecked: "In the design; nothing could look for it in the code",
  outside: "In the design; outside the system, so no code shows it",
};

export function entryKindOf(trigger: string, value: string, source?: string): EntryKind {
  if (trigger === "route") {
    const path = value.includes(" ") ? value.slice(value.indexOf(" ") + 1) : value;
    return path.startsWith("/api") ? "api" : "page";
  }
  if (trigger === "action") return "action";
  if (trigger === "schedule") return "schedule";
  if (trigger === "topic") return source === "event" ? "event" : "topic";
  return "other";
}

export function shortName(value: string): string {
  const hash = value.lastIndexOf("#");
  return hash >= 0 ? value.slice(hash + 1) : value;
}

export function entryBadge(
  trigger: string,
  value: string,
  source?: string,
): { badge: string; cls: string; rest: string } {
  const kind = entryKindOf(trigger, value, source);
  if (kind === "api" || kind === "page") {
    const sp = value.indexOf(" ");
    const method = sp > 0 ? value.slice(0, sp) : "GET";
    const rest = sp > 0 ? value.slice(sp + 1) : value;
    const cls = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) ? `m-${method}` : "m-OTHER";
    return { badge: method, cls, rest };
  }
  return {
    badge: KIND_LABELS[kind].badge,
    cls: "m-OTHER",
    rest: kind === "action" ? shortName(value) : value,
  };
}

export function tableLabel(name: string): string {
  const m = /^\$\{(.+)\}$/.exec(name);
  return m?.[1] !== undefined ? `${m[1]} (app setting)` : name;
}

export function actionOwnerOf(file: string): string {
  const noRepo = file.includes(":") ? file.slice(file.indexOf(":") + 1) : file;
  const base = noRepo.split("/").pop() ?? noRepo;
  return base.replace(/\.(Page|PageExt|ControlAddIn|Table|TableExt|Codeunit)?\.(al|tsx?|jsx?|py)$/i, "");
}
