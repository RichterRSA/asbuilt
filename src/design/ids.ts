import { createHash } from "node:crypto";
import type { Endpoint } from "./schema.ts";

/** An id's longest form. */
const MAX = 63;
/** Hex digits of the hash that ends an id made too long. */
const HASH = 8;

/**
 * An endpoint's id: the one written in the design, or else one made from its trigger, so nobody has to choose one.
 * `GET /orders/{id}/refund` is `get-orders-id-refund`; the schedule `sendDailyDigest` is `schedule-send-daily-digest`;
 * the topic `order.placed` is `topic-order-placed`; the action `deleteUser` is `action-delete-user`; the pattern
 * `ANY /api/admin/**` is `any-api-admin`. A made id changes with its trigger, so a tool that changes a
 * trigger writes the old id into the design to keep the item's identity.
 */
export function endpointId(endpoint: Endpoint): string {
  if (endpoint.id !== undefined) return endpoint.id;
  if (endpoint.route !== undefined) return slug(endpoint.route);
  if (endpoint.schedule !== undefined) return slug(`schedule ${endpoint.schedule}`);
  if (endpoint.action !== undefined) return slug(`action ${endpoint.action}`);
  return slug(`topic ${endpoint.topic ?? ""}`);
}

/** Text as an id: words split at case changes and punctuation, lower case, joined by hyphens. */
export function slug(text: string): string {
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
  const joined = words.join("-");
  return shorten(/^[a-z]/.test(joined) ? joined : `e-${joined}`);
}

/** An id with a suffix after it (`get-orders-api`, `get-orders-2`), shortened as a made id is when that is too long. */
export function suffixed(id: string, suffix: string): string {
  return shorten(`${id}-${suffix}`);
}

/**
 * An id that is too long keeps its first whole words and ends in a hash of all of it, so two long triggers that
 * start alike still make different ids.
 */
function shorten(id: string): string {
  if (id.length <= MAX) return id;
  const hash = createHash("sha256").update(id).digest("hex").slice(0, HASH);
  const room = MAX - HASH - 1;
  const cut = id.lastIndexOf("-", room);
  return `${id.slice(0, cut > 0 ? cut : room)}-${hash}`;
}
