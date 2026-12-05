export { changeReport, main as cli, report } from "./cli.ts";
export {
  compareShapes,
  fieldsShape,
  flatten,
  type Mismatch,
  type Shape,
  type Slot,
  shapeFields,
} from "./contract/shape.ts";
export { checkDesign, type Design, type Problem } from "./design/check.ts";
export { endpointId, slug } from "./design/ids.ts";
export { jsonSchemas } from "./design/json-schema.ts";
export { type Loaded, type Located, loadDesign } from "./design/load.ts";
export { type Accepted, acceptRenames } from "./design/rename.ts";
export { isPattern, routeKey, routeMatches, specificity } from "./design/routes.ts";
export {
  AUTH,
  type Contract,
  DATASTORE_KINDS,
  type Endpoint,
  type ExtractorProgram,
  FIELD_TYPES,
  type Fields,
  FORMAT_VERSION,
  Id,
  type Operation,
  REF_KINDS,
  type RefKind,
  SERVICE_KINDS,
  ServiceFile,
  SOURCES,
  SystemFile,
  TRIGGERS,
  VIA,
} from "./design/schema.ts";
export { azureFunctions } from "./extract/azure-functions.ts";
export { express } from "./extract/express.ts";
export type { Coverage, Extracted, ExtractInput, Extractor, Store } from "./extract/extractor.ts";
export { fastify } from "./extract/fastify.ts";
export { imports } from "./extract/imports.ts";
export { kysely } from "./extract/kysely.ts";
export { mongodb } from "./extract/mongodb.ts";
export { nextjs } from "./extract/nextjs.ts";
export { outbound } from "./extract/outbound.ts";
export { prisma } from "./extract/prisma.ts";
export { ExtractorFailed, parseOutput, programExtractor, programExtractors } from "./extract/program.ts";
export { python } from "./extract/python.ts";
export { pythonAzureFunctions } from "./extract/python-azure-functions.ts";
export { CoverageLine, FACT_KINDS, FACTS_PROTOCOL, Fact, type FactKind, OutputLine, sortFacts } from "./facts/fact.ts";
export { guardedReader, MAX_FILE_BYTES, NotReadable } from "./files.ts";
export { type Added, addDrift } from "./init/add.ts";
export { type Drafted, type DraftInput, draftDesign } from "./init/draft.ts";
export { draftRepo, draftRepos, initRepo, initRepos, type Written } from "./init/run.ts";
export { serviceYaml, systemYaml, writeDesign } from "./init/write.ts";
export {
  type MapDatastoreSchema,
  type MapTableField,
  type MapTableRelation,
  type MapTableSchema,
  readRepoSchemas,
} from "./map/db-schema.ts";
export {
  type MapFlow,
  type MapFlowTable,
  type MapTableImpact,
  type TracedFlows,
  traceFlows,
} from "./map/flows.ts";
export { layoutView } from "./map/layout.ts";
export { layoutElkView } from "./map/layout-elk.ts";
export {
  buildMapData,
  type MapBuildOptions,
  type MapCollection,
  type MapData,
  type MapEdge,
  type MapEdgeReverse,
  type MapEndpoint,
  type MapNode,
  type MapNodeCounts,
  type MapNodeKind,
  type MapView,
} from "./map/model.ts";
export { renderMap, renderMapAsync } from "./map/render.ts";
export { domainOf } from "./map/stitch.ts";
export type { MapFlowStep, MapFlowStepKind } from "./map/trace-steps.ts";
export { buildSymbolTracer, type ReachableSpan, type SymbolTracer } from "./map/trace-symbols.ts";
export { type BaseChecked, checkAgainst, failsCheck, failsDiff } from "./scan/base.ts";
export {
  analyzeBlindSpots,
  type BlindCall,
  type BlindImports,
  type BlindLanguage,
  type BlindRoot,
  type ServiceBlind,
} from "./scan/blind.ts";
export { blindReportLines, enrichBlindCalls } from "./scan/blind-report.ts";
export { type Change, compareDiffs, unchanged } from "./scan/change.ts";
export { type ContractExchange, contractExchanges } from "./scan/contracts.ts";
export { type Diff, type DiffItem, type DiffProblem, diff, type FoundEndpoint, type State } from "./scan/diff.ts";
export { likelyRenames, type Rename } from "./scan/renames.ts";
export { checkouts, otherRepos, primaryRepo } from "./scan/repos.ts";
export {
  BUILT_INS,
  type Checked,
  checkRepo,
  type Extraction,
  type ExtractOptions,
  extractorsFor,
  extractRepo,
  extractRepos,
  scanRepo,
} from "./scan/run.ts";
export { buildScan, type Evidence, matchEndpoint, type Scan, type ScanEndpoint, type Trigger } from "./scan/scan.ts";
