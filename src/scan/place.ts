import picomatch from "picomatch";
import type { Design } from "../design/check.ts";

/** Where a file belongs: its service and, if the service file says, its component. */
export type Place = { service: string; component?: string };

export type Placement = {
  place: (file: string) => Place | undefined;
  /** Files matched by more than one service, with the services. */
  conflicts: Map<string, string[]>;
};

/**
 * Places files by the design's globs: a file belongs to the one service whose `paths` match it, and within it to the
 * first component that matches. Files the design ignores, and services of repos that aren't scanned, place nothing.
 */
export function placement(design: Design): Placement {
  const scanned = (repo: string | undefined) => repo === undefined || design.system.repos?.[repo]?.scan !== false;
  const services = Object.entries(design.system.services)
    .filter(([, service]) => scanned(service.repo))
    .map(([id, service]) => ({
      id,
      match: picomatch(service.paths, { dot: true }),
      components: Object.entries(design.services[id]?.components ?? {}).map(([component, { paths }]) => ({
        id: component,
        match: picomatch(paths, { dot: true }),
      })),
    }));
  const ignored = picomatch(design.system.ignore ?? [], { dot: true });
  const conflicts = new Map<string, string[]>();
  const place = (file: string): Place | undefined => {
    if (ignored(file)) return undefined;
    const owners = services.filter((service) => service.match(file));
    const owner = owners[0];
    if (owner === undefined) return undefined;
    if (owners.length > 1)
      conflicts.set(
        file,
        owners.map((service) => service.id),
      );
    const component = owner.components.find((candidate) => candidate.match(file))?.id;
    return component === undefined ? { service: owner.id } : { service: owner.id, component };
  };
  return { place, conflicts };
}
