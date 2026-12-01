import type { Endpoint } from "./schema.ts";

/** An id's longest form. */
const MAX = 63;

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
  const id = words.join("-").slice(0, MAX).replace(/-+$/, "");
  return /^[a-z]/.test(id) ? id : `e-${id}`.slice(0, MAX);
}
