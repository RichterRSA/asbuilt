import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkRepo, extractorsFor } from "../scan/run.ts";
import { ExtractorFailed, parseOutput, programExtractor } from "./program.ts";

const FILES = new Set(["app/views.py", "app/models.py"]);

describe("reading a program's output", () => {
  it("takes facts and coverage, fills in by, and normalises a coverage root to a folder", () => {
    const output = [
      '{"fact":"route","method":"GET","path":"/orders","at":{"file":"app/views.py","line":3},"by":"someone-else"}',
      "",
      '{"covers":{"kind":"route","root":"app"}}',
      '{"covers":{"kind":"data","root":"","store":{"package":"pkg:pypi/django"}}}',
      '{"covers":{"kind":"route","root":"app/"}}',
    ].join("\n");
    expect(parseOutput("django", output, FILES)).toEqual({
      facts: [{ fact: "route", method: "GET", path: "/orders", at: { file: "app/views.py", line: 3 }, by: "django" }],
      covers: [
        { kind: "data", root: "", store: { package: "pkg:pypi/django" } },
        { kind: "route", root: "app/" },
      ],
      warnings: [],
    });
  });

  it("keeps a route's request and response schemas", () => {
    const route = {
      fact: "route",
      method: "POST",
      path: "/orders",
      request: { type: "object", required: ["sku"] },
      response: { type: "object" },
      at: { file: "app/views.py", line: 3 },
    };
    expect(parseOutput("django", JSON.stringify(route), FILES).facts).toEqual([{ ...route, by: "django" }]);
  });

  it("skips kinds it doesn't know, with a warning, so newer extractors work with older cores", () => {
    const output = [
      '{"fact":"grpc","service":"Orders","at":{"file":"app/views.py","line":1}}',
      '{"covers":{"kind":"grpc","root":""}}',
    ].join("\n");
    expect(parseOutput("x", output, FILES)).toEqual({
      facts: [],
      covers: [],
      warnings: [
        "Extractor x reports a kind of fact asbuilt doesn't know: grpc.",
        "Extractor x covers a kind of fact asbuilt doesn't know: grpc.",
      ],
    });
  });

  it.each([
    ["not JSON", "line 1: not JSON."],
    ["[1]", "line 1: not an object."],
    ['{"hello":1}', "line 1: neither a fact nor a coverage line."],
    ['{"covers":{"kind":"route"}}', "line 1: a coverage line is"],
    ['{"fact":"route","method":"GET","at":{"file":"app/views.py","line":1}}', "line 1: "],
    ['{"fact":"route","method":"GET","path":"/","request":"x","at":{"file":"app/views.py","line":1}}', "line 1: "],
    [
      '{"fact":"env","name":"X","at":{"file":"../etc/passwd","line":1}}',
      "line 1: ../etc/passwd isn't one of the files it was given.",
    ],
  ])("fails on %s, naming the extractor and the line", (line, message) => {
    expect(() => parseOutput("x", line, FILES)).toThrow(ExtractorFailed);
    expect(() => parseOutput("x", line, FILES)).toThrow(`Extractor x, ${message}`);
  });
});

describe("running a program", async () => {
  const root = await mkdtemp(join(tmpdir(), "asbuilt-program-"));
  afterAll(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tools"));
  // Echoes its input back as an env fact per file, so the test sees exactly what it was given.
  await writeFile(
    join(root, "tools/echo.mjs"),
    [
      'let input = "";',
      "for await (const chunk of process.stdin) input += chunk;",
      "const request = JSON.parse(input);",
      "for (const file of request.files) {",
      '  const name = [request.protocol, request.repo, request.options.flag, process.cwd() === request.root].join("|");',
      '  console.log(JSON.stringify({ fact: "env", name, at: { file, line: 1 } }));',
      "}",
      'console.log(JSON.stringify({ covers: { kind: "env", root: "" } }));',
      'console.error("a log line for people");',
    ].join("\n"),
  );
  await writeFile(join(root, "tools/fail.mjs"), "process.exit(3);\n");
  const node = process.execPath;

  it("gives it the protocol's input in the repository's root, and reads its facts", async () => {
    const extractor = programExtractor("echo", { run: [node, "tools/echo.mjs"], options: { flag: "on" } }, "shop");
    const read = () => Promise.resolve("");
    const result = await extractor.extract({ root, files: ["a.py"], read });
    expect(result.facts).toEqual([
      { fact: "env", name: "asbuilt-facts/0.1|shop|on|true", at: { file: "a.py", line: 1 }, by: "echo" },
    ]);
    expect(result.covers).toEqual([{ kind: "env", root: "" }]);
  });

  it("fails the scan, naming the extractor and what ran, when the program fails or can't start", async () => {
    const read = () => Promise.resolve("");
    const failing = programExtractor("fail", { run: [node, "tools/fail.mjs"] }, "shop");
    await expect(failing.extract({ root, files: [], read })).rejects.toThrow(
      `Extractor fail exited with 3 (ran ${JSON.stringify([node, "tools/fail.mjs"])} in ${root}).`,
    );
    const missing = programExtractor("missing", { run: ["./tools/no-such-program"] }, "shop");
    await expect(missing.extract({ root, files: [], read })).rejects.toThrow("Extractor missing didn't start");
  });

  it("runs the design's programs only when asked, and not under a built-in's id", async () => {
    await mkdir(join(root, "docs/design"), { recursive: true });
    const system = (id: string) =>
      [
        'asbuilt: "0.1"',
        "system: shop",
        "services:",
        "  app: { kind: service, paths: ['**'] }",
        "extractors:",
        `  ${id}: { run: [${JSON.stringify(node)}, tools/echo.mjs] }`,
        "",
      ].join("\n");
    await writeFile(join(root, "docs/design/system.yaml"), system("echo"));
    const without = await checkRepo(root);
    const withPrograms = await checkRepo(root, { programs: true });
    if (!without.ok || !withPrograms.ok) throw new Error("the design should load");
    expect(without.scan.covers.some((cover) => cover.kind === "env")).toBe(false);
    expect(withPrograms.scan.covers).toContainEqual({ kind: "env", root: "", by: "echo" });
    expect(withPrograms.scan.summary.facts).toBeGreaterThan(without.scan.summary.facts);

    await writeFile(join(root, "docs/design/system.yaml"), system("prisma"));
    await expect(checkRepo(root, { programs: true })).rejects.toThrow("that id is a built-in extractor's");
    expect(extractorsFor(undefined, { programs: true }).map((e) => e.id)).toEqual(
      extractorsFor(undefined).map((e) => e.id),
    );
  });
});
