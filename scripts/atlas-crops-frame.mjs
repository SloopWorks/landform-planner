import { readFile } from "node:fs/promises";
import { transform } from "../field-io.mjs";
import { bounds } from "../landscape/model.ts";
const source = await readFile(new URL("../assets/transou-terrain.js", import.meta.url), "utf8");
const dataset = JSON.parse(source.match(/const site = (\{[^\n]+\});/)[1]);
const boundary = dataset.studyArea;
export const study = { boundary, ...bounds(boundary), ...transform({ dataset }) };
