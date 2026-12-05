# Scans and the diff

Version 0.1, draft.

A **scan** is what the code does, in the same shape as the design. The core builds it from the extractors' facts
([facts.md](facts.md)) and the design's paths and detect hints ([design.md](design.md)).

## From facts to a scan

1. **Place each file.** A file belongs to the service whose `paths` match it, and within that to the first component
   that matches. A file matched by two services is an error. A file matched by none, or by the design's `ignore`, is
   outside the system and its facts are dropped, with a count in the scan's summary. Only regular files are read: a
   symbolic link, which could point anywhere on the machine, is left out, as is a file over 4 MB. git runs with its
   hooks and fsmonitor off, so a repository's own config can't make it run a program.
2. **Endpoints.** `route`, `schedule`, `subscribe` and `action` facts become endpoints of the file's service. A fact
   takes the id of the designed endpoint it matches (see [design.md](design.md#servicesidyaml)): a route the endpoint
   that names it exactly, else the most specific pattern of the file's component that covers it. Several routes under
   one pattern make one endpoint, which lists the routes it covers. A route written out in the design for one component
   but found in a file of another is reported as **misplaced**. A fact that matches nothing gets the id its trigger
   makes, with `-2`, `-3` added if a designed endpoint or another trigger has it already.
3. **Targets.** Each `package`, `http`, `env` and `data` fact is resolved to what it reaches, using the design's
   detect hints and collection names:
   - for an `http` fact with a literal URL, the services whose `route: true` hints match it (its host, and a path
     ending in one of the service's designed routes), and nothing else;
   - an external, or another service, whose `detect` matches: `package` by its package URL, `http` by its URL's host
     or the environment variable it is built from, `env` by its name;
   - for `data`, the datastore that matches `store`, then the collection whose name matches;
   - for `publish` (a write) and `subscribe` (a read), the collection named by the topic: in the datastore that
     matches `store`; else in each `queue` datastore that lists the topic (for a `subscribe`, only when its `source`
     is `queue`, `pubsub`, `stream` or not stated); else, when the fact names a `store`, a provisional datastore for
     it. A topic nothing lists, from no `store`, reaches nothing;
   - otherwise, for `data`, a provisional datastore (`~pkg:npm/mongodb`, `~env:LEDGER_URL`), and for an `http` fact
     with a host, a provisional external (`~host:api.example.com`), both shown as drift. A host of one label
(`http://sp/…`), `localhost` or a loopback address names nothing outside. A package or an environment
     variable that nothing names is left out: most of them are libraries and settings, not connections.
4. **Connections.** Each resolved fact gives a connection from the fact's service, and from its component, to its
   target; an `env` fact only from the service, since a variable is read where the configuration is, not where it is
   used. An `import` of a file in another service gives a connection between the services, and one in another component
   of the same service, between the components.
5. **Evidence.** Every item and connection keeps the facts that produced it, so a viewer can open the exact line.
6. **Coverage.** Each extractor says what it looked for and where: a kind of fact under a folder (`route` under `web/`,
   for a Next.js app there), and for `data`, which client (`pkg:npm/@prisma/client`). A designed item is only missing
   from the code if something looked for it; otherwise it is **unchecked**. Without this, a design whose externals no
   extractor can see yet would be all "planned", and the real gaps would drown.

## Several repos

A design whose `repos` name more than the primary repo is scanned across them, as one system. Each other repo without
`scan: false` is read from its checkout: the folder given for it (`--repo <id>=<dir>`, or `repos` for `checkRepo`),
else its `path` from the primary repo's root. Its files, facts and coverage are named under `<id>:`
(`scan-function:function_app.py`), in the scan and in the evidence the diff shows, and a service's `paths` and
components match only the files of its own repo; `ignore` matches in every repo. The built-in extractors run in every
repo, the design's extractor programs only in the primary one, whose code they are.

A repo with no checkout (none given, and no `path`, or no folder there) isn't read: the scan lists it in `absent`,
with a warning for a folder that isn't there. Its services, their components, endpoints and connections are
**unchecked**, and so is an external, datastore or collection that only its services connect to in the design. So a
check in one repo of a system still passes or fails on what that repo can show.

`checkRepo` reads other repos only from the folders it is given: a design read as untrusted can't make it read a folder
outside the repository.

## The scan's shape

```json
{
  "asbuilt": "0.1",
  "commit": "9f1c2e4",
  "services": {
    "api": {
      "files": 41,
      "components": { "routes": { "files": 12 } },
      "endpoints": {
        "post-orders": { "trigger": "route", "value": "POST /orders", "component": "routes",
                         "handlers": ["createOrder"], "evidence": [ ... ] },
        "any-admin": { "trigger": "route", "value": "ANY /admin/**", "component": "routes",
                       "covers": ["GET /admin/stats", "POST /admin/reindex"], "evidence": [ ... ] }
      },
      "checked": ["route", "action"]
    }
  },
  "datastores": {
    "main": { "collections": { "orders": { "ops": ["read", "write"], "evidence": [ ... ] } }, "evidence": [ ... ] }
  },
  "externals": { "sendgrid": { "evidence": [ ... ] }, "~host:api.example.com": { "evidence": [ ... ] } },
  "connections": [{ "from": "service:api", "to": "datastore:main", "evidence": [ ... ] }],
  "inner": [{ "from": "component:api/data", "to": "collection:main/orders", "evidence": [ ... ] }],
  "covers": [
    { "kind": "route", "root": "", "by": "fastify" },
    { "kind": "data", "root": "", "store": { "package": "pkg:npm/mongodb" }, "by": "mongodb" }
  ],
  "conflicts": [],
  "summary": { "files": 212, "facts": 640, "outside": 3 }
}
```

`evidence` entries are `{ file, line, by }`, and `covers` entries name their extractor in `by` too. `handlers` are the
names of the functions handling an endpoint, where the code names them. An endpoint may also have `source`, for a topic,
and `stated`: each value the code states for `auth` or `once`, at the first place it does (`{ field, value, at }`).
`checked` lists the kinds of fact some extractor looked for in the service's files. A service may also have `blind`
when the scan detects blind spots: unexplained start roots (non-library services with low reachability from known
entry points), unread source languages, dropped (`unread`) calls, or unresolved imports. A scan may also have `absent`, the
other repos it didn't read (see [Several repos](#several-repos)), and `warnings`, for people: what an extractor
reported that this version of asbuilt couldn't use, or a repo's checkout that isn't there.

Endpoints found in the code take the id of the designed endpoint their match key matches, or the id their trigger makes
(see [design.md](design.md#ids-and-references)). Only targets the design doesn't know, which have no name to make an
id from, get a provisional `~` id.

## The diff

Comparing a design with a scan gives every item and connection one state: **both**, **planned** (design only),
**drift** (code only), **unchecked** (design only, where nothing looked) or **outside** (design only, where nothing in
the code could ever show it). A connection from an external is outside, and so is an external with no `detect` hints
that is only ever a connection's `from`: a caller from outside the system, such as a webhook sender. The summary counts
outside items only when there are some. Misplaced routes and files claimed by two
services are reported as problems. When any service has `blind` diagnostics, `diff`, `check` and `check --base` print a
`"What asbuilt couldn't see"` section as a warning (never failing the check).

What counts as looked at depends on the item. An endpoint, when its service's files were read for its kind of trigger.
A datastore or collection, when its client was, for `data`, `publish` or `subscribe`; a `queue` datastore also when
something looked for `publish` or `subscribe` without naming a client. An external, when its detect hints' kinds were looked for anywhere (an
external with no hints is always unchecked). A connection, when its `from` service's files were read for what would
show it: to a datastore or collection, its client; to an external, its hints' kinds; to a component, or to a service
`via: import` (or with no `via`), imports; to a service by another `via`, the target service's detect hints.

**Stated values.** Where the design and the code both state an endpoint's `auth`, or whether a schedule runs `once`,
and they differ, that is a problem, at the line of the fact that says otherwise. What only one side states isn't
compared, so an extractor that can't read auth says nothing about it.

Collections are compared only for datastores that list them. A service file's connections are compared for the kinds
of target it draws: one that draws a component's imports of other components is told of every undrawn one, one that
draws no connection to collections isn't told of the tables each component reads.

**Likely renames.** Comparing a change's diff with its base's (`check --base`), an endpoint that was in both and is now
planned (in the design, gone from the code) and one that is newly drift (in the code, not in the design) are reported
as a likely rename when they share a service, a kind of trigger and a handler, or, for handlers with no name (inline
functions are common), a file where they are the only such pair. A handler or a file shared by more than one such pair
says nothing, and a pattern is never renamed. A rename still fails the check, as the drift and the removal it is,
since the design doesn't say it yet.

Accepting it (`asbuilt rename`) changes the design entry's trigger and writes its old id into it, so the endpoint
keeps its history, and leaves the rest of the file as it was:

```yaml
  - { id: post-webhooks-payment, route: POST /hooks/payfast, component: routes }
```

## The command

```
asbuilt facts [repo]                      the facts, as JSON Lines
asbuilt scan  [repo] [--design <dir>]     the scan, as JSON
asbuilt diff  [repo] [--design <dir>]     the diff: drift, planned and problems in full; --all lists the rest
asbuilt check [repo] [--design <dir>]     the diff; exits 1 on drift, in an item or a connection, or a problem
asbuilt check [repo] --base <ref> [--markdown]
                                          what the work since <ref> moved; exits 1 when it adds drift or a
                                          problem, or removes designed code
asbuilt rename [repo] --base <ref>        writes the likely renames since <ref> into the design
asbuilt init  [repo...] [--design <dir>] [--add]
                                          drafts a design (see init.md), of one repo or several;
                                          --add adds the drift to one
asbuilt map   [repo] [--design <dir>] [--diff] [--design-only] [--depth <n>] [--out <file>]
                                          an interactive HTML map of the design and the code (see below)
```

`scan`, `diff`, `check`, `rename` and `init --add` read the design's other repos (see [Several repos](#several-repos)),
each from its `path` unless `--repo <id>=<dir>` (from the current folder, and repeatable) says where it is; a `--repo`
for a repo the design doesn't scan exits 2. With `--base`, the other repos are read as they are, for the base as for
the head. `map --diff` shows the diff across the repos too, and `map` traces the flows of every repo it reads: JavaScript and
TypeScript through their symbols, Python and AL through a call graph of the calls whose target the code makes plain.

## The map

`asbuilt map` writes one HTML page that draws the system. Its data and its viewer are inside it: it makes no network
requests and loads nothing from elsewhere, so it opens from disk, attached to a build or published as it is. It goes to
standard output, or to the file `--out` names (its folders are made). The design must load; when it doesn't, the
command exits 2.

- **Overview**: the design's services, datastores and externals and the connections between them, inside a box per
  repo when the design has several.
- **A service**: its components, endpoints and the collections it uses.
- **A datastore**: its tables as an entity-relationship diagram, with fields, primary and foreign keys, read from the
  repository's Prisma schemas and SQL files (`.down.sql` files left out, the rest in order of
  their paths, so numbered migrations apply in turn); without them, its collections and the components that use them.
- **Processes**: the flow of each endpoint, traced as below.

By default the code is read as for `scan`, and the processes are traced. With `--diff`, each item and connection is also
coloured by its state in the diff, and the design's problems are listed. With `--design-only`, the code isn't read: the
map is the design alone, with no processes. Where a service has `blind` diagnostics, the map shows them on it. The same
design and files give the same page; nodes moved by hand in the browser go back when the page is reloaded.

## Processes and folding

`asbuilt map` traces each endpoint's flow from its own entry handler, following intra-repo calls up to a configurable
depth (default `4`, `--depth <n>` on `map`) with cycle detection. A flow's tables and externals come only from the
functions reachable from that handler. Event subscribers start a flow (`source: "event"`) rather than appearing as
tables.

Each step in a flow's timeline has a kind (`guard`, `validate`, `db`, `external`, `ui`, `call`) and a deterministic
label built from the operation, target, and known fields (`Read X by F`, `Update X (F1, F2)`, `Stop unless ...`,
`Require ...`, `Open ...`). Outbound `external` calls whose URL path matches a scanned route in another service are
stitched to that route flow (`METHOD /path`), while runtime-constructed URLs are marked dynamic.

After all flows are traced, a deterministic folding pass collapses recurring plumbing into expandable `children` without
deleting any step:

- **`shared`:** a sub-process called by at least 4 distinct flows (or at least 25% of a service's flows) is folded with
  its caller count (`shared · N flows`), provided its subtree contains no writes or deletes (writes are never hidden).
- **`prep`:** a read-only `call` subtree with no writes, deletes, guards, externals, or UI opens is folded, and
  adjacent prep/read steps are grouped.
- **`absorbed`:** a wrapper `call` whose sole boundary effect is a single `external` call surfaces that call and nests
  its prep/auth helpers underneath it.

In the HTML viewer, folded steps render collapsed by default (`▸`) and expand inline on click or via the
**Summary / Full trace** toggle.

`repo` defaults to the current folder. `--design` names a folder from the current one (not from `repo`), and defaults
to `<repo>/docs/design`; a design's problems are shown at their files' paths from the current folder. With `--base`,
the design must be inside the repository, since the base's design is read from the same place in its worktree.
`facts` runs without a design, but not with a `--design` that doesn't load.

Each command runs the extractor programs the design declares (for `facts`, when there is a design that loads), unless
given `--no-programs`.

With `--base`, the commit `<ref>` names is checked out into a temporary worktree of the repository and checked too,
and the two diffs are compared: new drift, removed (in both before, planned now), new problems, built (planned before,
in both now) and resolved drift, and the likely renames among them. Only the first three fail. A base with no design, or one that doesn't load, counts as
an empty design. The design must load at the head; when it doesn't, or `<ref>` isn't a commit, the command exits 2.

The files scanned are those git tracks or would track (so `.gitignore` applies), or every file outside `.git` and
`node_modules` when the folder isn't a repository. Tools decide whether a failed check blocks a merge or only warns.
