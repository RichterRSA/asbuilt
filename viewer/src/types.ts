export type State = "both" | "planned" | "drift" | "unchecked" | "outside";

export type Evidence = { file: string; line: number; by?: string };

export type MapEndpoint = {
  ref: string;
  trigger: string;
  value: string;
  component?: string;
  auth?: string;
  role?: string;
  cron?: string;
  once?: boolean;
  source?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
};

export type MapCollection = {
  ref: string;
  name: string;
  about?: string;
  ops?: string;
  state?: State;
  evidence?: Evidence[];
};

export type MapTableField = {
  name: string;
  type: string;
  pk?: boolean;
  fk?: string;
  nullable?: boolean;
};

export type MapTableImpact = { reads: string[]; writes: string[]; deletes: string[] };

export type BlindRoot = { file: string; files: number; lines: number };
export type BlindLanguage = { language: string; files: number; lines: number };
export type BlindCall = {
  kind: string;
  file: string;
  line: number;
  detail: string;
  reason?: string;
  fn?: string;
  param?: string;
  callers?: number;
  via?: string[];
};
export type BlindImports = { count: number; examples: string[] };
export type ServiceBlind = {
  lines: number;
  reachableLines: number;
  coverage: number;
  roots?: BlindRoot[];
  unreadCode?: BlindLanguage[];
  unreadCalls?: BlindCall[];
  unresolvedImports?: BlindImports;
};

export type MapNode = {
  ref: string;
  kind: "service" | "datastore" | "external" | "component" | "collection" | "table" | "domain";
  label: string;
  sublabel?: string;
  repo?: string;
  role?: string;
  boundary?: boolean;
  drillable?: boolean;
  state?: State;
  about?: string;
  paths?: string[];
  detect?: string[];
  endpoints?: MapEndpoint[];
  collections?: MapCollection[];
  fields?: MapTableField[];
  impact?: MapTableImpact;
  evidence?: Evidence[];
  counts?: { components?: number; endpoints?: number; collections?: number; drift?: number; planned?: number };
  blind?: ServiceBlind;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type MapPoint = { x: number; y: number };
export type MapGroup = { id: string; label: string; x: number; y: number; width: number; height: number };

export type MapEdgeReverse = {
  id: string;
  via?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
  calls?: string[];
  routes?: string[];
};

export type MapEdge = {
  id: string;
  from: string;
  to: string;
  via?: string;
  about?: string;
  state?: State;
  evidence?: Evidence[];
  calls?: string[];
  routes?: string[];
  tables?: string[];
  relations?: string[];
  fromField?: string;
  toField?: string;
  hub?: boolean;
  bidirectional?: boolean;
  reverse?: MapEdgeReverse;
  points?: MapPoint[];
  labelPos?: MapPoint;
};

export type MapView = {
  id: string;
  title: string;
  subtitle?: string;
  nodes: MapNode[];
  edges: MapEdge[];
  groups?: MapGroup[];
};

export type MapFlowStepKind = "guard" | "validate" | "db" | "external" | "call" | "ui";
export type FoldReason = "shared" | "prep" | "absorbed";

export type MapFlowStep = {
  kind: MapFlowStepKind;
  label: string;
  detail?: string;
  op?: string;
  target?: string;
  store?: string;
  file?: string;
  line?: number;
  onError?: boolean;
  children?: MapFlowStep[];
  folded?: boolean;
  foldReason?: FoldReason;
  sharedFlowCount?: number;
  handlesErrors?: boolean;
};

export type MapFlowTable = {
  table: string;
  store?: string;
  ops: string[];
  reads?: string[];
  writes?: string[];
  filters?: string[];
};

export type MapFlow = {
  id: string;
  service: string;
  domain: string;
  trigger: string;
  value: string;
  source?: string;
  file: string;
  line: number;
  modules: string[];
  tables: MapFlowTable[];
  externals: string[];
  auth?: string[];
  steps?: MapFlowStep[];
};

export type DiffProblem = {
  message: string;
  file?: string;
  line?: number;
};

export type MapData = {
  system: string;
  about?: string;
  hasDiff: boolean;
  counts?: Partial<Record<State, number>>;
  problems?: DiffProblem[];
  enums?: Record<string, string[]>;
  flows?: MapFlow[];
  blind?: Record<string, ServiceBlind>;
  views: {
    system: MapView;
    services: Record<string, MapView>;
    datastores: Record<string, MapView>;
  };
};

export type Scope = { kind: "system" } | { kind: "service"; id: string } | { kind: "datastore"; id: string };

export type Mode = "architecture" | "processes" | "schema";
