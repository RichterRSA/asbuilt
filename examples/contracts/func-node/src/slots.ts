import { app, type HttpRequest } from "@azure/functions";

const BASE = "https://api.businesscentral.dynamics.com/v2.0/production/api/harbourline/yard/v1.0";

type Container = { containerNo: string; slot: number };

app.http("slots", {
  methods: ["GET"],
  handler: async (request: HttpRequest) => {
    const company = request.query.get("company");
    const answer = await fetch(`${BASE}/companies(${company})/containers`);
    const body = (await answer.json()) as { value: Container[] };
    return { body: body.value.map((row) => `${row.containerNo}:${row.slot + 1}`).join(",") };
  },
});
