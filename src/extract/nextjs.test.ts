import { describe, expect, it } from "vitest";
import type { ExtractInput } from "./extractor.ts";
import { nextjs } from "./nextjs.ts";

function memory(files: Record<string, string>): ExtractInput {
  return { root: "/repo", files: Object.keys(files).sort(), read: async (file) => files[file] ?? "" };
}

const NEXT = JSON.stringify({ dependencies: { next: "15.5.0" } });

async function facts(files: Record<string, string>) {
  const { facts } = await nextjs.extract(memory(files));
  return facts.map((fact) =>
    fact.fact === "route"
      ? `${fact.method} ${fact.path}${fact.handler ? ` ${fact.handler}` : ""} @${fact.at.line}`
      : fact.fact === "action"
        ? `action ${fact.name} @${fact.at.line}`
        : fact.fact,
  );
}

describe("nextjs", () => {
  it("reads App Router route handlers, however they are exported", async () => {
    const found = await facts({
      "package.json": NEXT,
      "app/api/orders/route.ts":
        "export async function GET() {}\n\nexport const POST = async () => {};\nexport const config = 1;",
      "app/api/orders/[id]/route.ts": "async function patch() {}\nexport { patch as PATCH };\nexport type X = 1;",
    });
    expect(found.sort()).toEqual(["GET /api/orders @1", "PATCH /api/orders/{id} patch @2", "POST /api/orders @3"]);
  });

  it("turns folders into paths: groups and slots drop out, private and intercepting folders are skipped", async () => {
    const found = await facts({
      "next.config.ts": "export default {};",
      "src/app/(shop)/cart/page.tsx": "export default function Cart() {}",
      "src/app/@modal/login/page.tsx": "export default function Login() {}",
      "src/app/docs/[...slug]/page.tsx": "export default () => null;",
      "src/app/files/[[...path]]/page.tsx": "export default () => null;",
      "src/app/_parts/page.tsx": "export default () => null;",
      "src/app/feed/(..)photo/[id]/page.tsx": "export default () => null;",
      "src/app/page.mdx": "# Home",
    });
    expect(found.sort()).toEqual([
      "GET / @1",
      "GET /cart Cart @1",
      "GET /docs/{...slug} @1",
      "GET /files/{...path} @1",
      "GET /login Login @1",
    ]);
  });

  it("reads the Pages Router", async () => {
    const found = await facts({
      "package.json": NEXT,
      "pages/index.tsx": "export default function Home() {}",
      "pages/blog/[slug].tsx": "export default function Post() {}",
      "pages/api/hook.ts": "export default function hook() {}",
      "pages/_app.tsx": "export default function App() {}",
    });
    expect(found.sort()).toEqual(["ANY /api/hook hook @1", "GET / Home @1", "GET /blog/{slug} Post @1"]);
  });

  it("finds server actions: exports of a use-server file, and functions that start with the directive", async () => {
    const found = await facts({
      "package.json": NEXT,
      "lib/actions.ts":
        '"use server";\n\nexport async function save() {}\nexport const remove = async () => {};\nexport type T = 1;',
      "app/edit/page.tsx": [
        "export default function Edit() {",
        "  async function publish() {",
        '    "use server";',
        "  }",
        "  const draft = async () => {",
        "    'use server';",
        "  };",
        "}",
      ].join("\n"),
      "lib/client.ts": '"use client";\nexport function notAnAction() {}',
    });
    expect(found.sort()).toEqual([
      "GET /edit Edit @1",
      "action draft @5",
      "action publish @2",
      "action remove @4",
      "action save @3",
    ]);
  });

  it("covers routes and actions only inside a Next.js app", async () => {
    const outside = await nextjs.extract(memory({ "app/api/x/route.ts": "export function GET() {}" }));
    expect(outside).toEqual({ facts: [], covers: [] });
    const inside = await nextjs.extract(
      memory({ "web/package.json": NEXT, "web/app/api/x/route.ts": "export function GET() {}" }),
    );
    expect(inside.covers).toEqual([
      { kind: "route", root: "web/" },
      { kind: "action", root: "web/" },
    ]);
    expect(inside.facts.map((fact) => fact.at.file)).toEqual(["web/app/api/x/route.ts"]);
  });
});

describe("nextjs: shapes", () => {
  it("reads the body a route handler takes and the answer it gives, and the API routes of the Pages Router", async () => {
    const { facts } = await nextjs.extract(
      memory({
        "package.json": NEXT,
        "app/api/orders/route.ts": [
          'import { z } from "zod";',
          "const Body = z.object({ sku: z.string(), qty: z.number().optional() });",
          "export async function POST(request: Request) {",
          "  const parsed = Body.safeParse(await request.json());",
          "  return NextResponse.json({ id: 'x', sku: 'y' }, { status: 201 });",
          "}",
          "export const GET = async () => Response.json({ items: [{ id: 1 }] });",
          "export async function DELETE(request: Request) { return NextResponse.json(await remove()); }",
        ].join("\n"),
        "pages/api/ping.ts": "export default function handler(req, res) { res.status(200).json({ pong: true }); }",
        "pages/index.tsx": "export default function Home() { return null; }",
      }),
    );
    const route = (method: string, path: string) => {
      const found = facts.find((fact) => fact.fact === "route" && fact.method === method && fact.path === path);
      if (found?.fact !== "route") throw new Error(`no ${method} ${path}`);
      return found;
    };
    expect(route("POST", "/api/orders").request).toEqual({
      type: "object",
      properties: { sku: { type: "string" }, qty: { type: "number" } },
      required: ["sku"],
    });
    expect(route("POST", "/api/orders").response?.properties).toEqual({
      id: { type: "string" },
      sku: { type: "string" },
    });
    expect(route("GET", "/api/orders").response).toMatchObject({
      properties: {
        items: { type: "array", items: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
      },
    });
    expect(route("ANY", "/api/ping").response?.properties).toEqual({ pong: { type: "boolean" } });
    expect(route("GET", "/").response).toBeUndefined();
    expect(facts.filter((fact) => fact.fact === "unread")).toMatchObject([
      { kind: "shape", detail: "response of DELETE /api/orders" },
    ]);
  });
});
