import { render } from "preact";
import { App } from "./App.tsx";
import type { MapData } from "./types.ts";

const el = document.getElementById("asbuilt-data");
const raw = el?.textContent ?? "{}";
const data = JSON.parse(raw) as MapData;
const root = document.getElementById("root");
if (root !== null) {
  render(<App data={data} />, root);
}
