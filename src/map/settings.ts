import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const SETTINGS_JSON_FILES = ["local.settings.json", "local.settings.example.json", "local.settings.sample.json"];
const ENV_FILES = [".env", ".env.example", ".env.sample"];

function isUsableValue(val: string): boolean {
  const trimmed = val.trim();
  if (trimmed === "") return false;
  if (trimmed.includes("<") || trimmed.includes(">") || /\s/.test(trimmed)) return false;
  return true;
}

function addIfMissing(target: Map<string, string>, key: string, value: string): void {
  if (!target.has(key) && isUsableValue(value)) {
    target.set(key, value.trim());
  }
}

async function tryRead(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

function parseLocalSettings(raw: string, out: Map<string, string>): void {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("Values" in parsed)) return;
    const values = (parsed as { Values?: unknown }).Values;
    if (typeof values !== "object" || values === null) return;
    for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
      if (typeof v === "string") addIfMissing(out, k, v);
    }
  } catch {
    // Ignore malformed JSON
  }
}

function parseDotEnv(raw: string, out: Map<string, string>): void {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    addIfMissing(out, key, val);
  }
}

function parseInfraTemplates(raw: string, out: Map<string, string>): void {
  const bicepPairs = /name:\s*['"]([A-Z0-9_]+)['"][\s\S]{0,120}?value:\s*['"]([^'"]+)['"]/g;
  for (const m of raw.matchAll(bicepPairs)) {
    if (m[1] !== undefined && m[2] !== undefined) addIfMissing(out, m[1], m[2]);
  }
  const armPairs = /"name"\s*:\s*"([A-Z0-9_]+)"[\s\S]{0,120}?"value"\s*:\s*"([^"]+)"/g;
  for (const m of raw.matchAll(armPairs)) {
    if (m[1] !== undefined && m[2] !== undefined) addIfMissing(out, m[1], m[2]);
  }
}

function parsePythonEnvDefaults(raw: string, out: Map<string, string>): void {
  const pyDefaults = /os\.(?:environ\.get|getenv)\(\s*["']([A-Z0-9_]+)["']\s*,\s*["']([^"'<>\s]+)["']\s*\)/g;
  for (const m of raw.matchAll(pyDefaults)) {
    if (m[1] !== undefined && m[2] !== undefined) addIfMissing(out, m[1], m[2]);
  }
}

/**
 * Reads deterministic setting values from `local.settings*.json`, `.env*`, top-level/infra Bicep/ARM files,
 * and Python `os.environ.get(KEY, default)` fallbacks across the scanned repo directories.
 */
export async function readRepoSettings(dirs: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniqueDirs = [...new Set(dirs)];

  for (const dir of uniqueDirs) {
    for (const file of SETTINGS_JSON_FILES) {
      const raw = await tryRead(join(dir, file));
      if (raw !== undefined) parseLocalSettings(raw, out);
    }
    for (const file of ENV_FILES) {
      const raw = await tryRead(join(dir, file));
      if (raw !== undefined) parseDotEnv(raw, out);
    }
    for (const sub of ["", "infra"]) {
      const folder = sub === "" ? dir : join(dir, sub);
      let entries: string[] = [];
      try {
        entries = await readdir(folder);
      } catch {
        continue;
      }
      for (const name of entries.sort()) {
        if (name.endsWith(".bicep") || (sub === "infra" && name.endsWith(".json"))) {
          const raw = await tryRead(join(folder, name));
          if (raw !== undefined) parseInfraTemplates(raw, out);
        } else if (sub === "" && name.endsWith(".py")) {
          const raw = await tryRead(join(folder, name));
          if (raw !== undefined) parsePythonEnvDefaults(raw, out);
        }
      }
    }
  }
  return out;
}

/**
 * Resolves `${VAR_NAME}` from repo settings, or humanizes `VAR_NAME` (e.g. `INGESTION_TABLE_NAME` -> `ingestion table`).
 */
export function resolveSettingName(raw: string, settings?: ReadonlyMap<string, string>): string {
  const m = /^\$\{([^}]+)\}$/.exec(raw);
  if (m?.[1] === undefined) return raw;
  const varName = m[1];
  const resolved = settings?.get(varName);
  if (resolved !== undefined && resolved !== "") return resolved;
  return varName
    .replace(/_NAME$/i, "")
    .replace(/_/g, " ")
    .toLowerCase();
}
