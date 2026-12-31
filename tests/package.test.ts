import { createRequire } from "node:module";
import * as esm from "../dist/index.mjs";

const cjs = createRequire(import.meta.url)("../dist/index.js");

test("the ES module exports the DLMM class as its default", () => {
  expect(esm.default.name).toBe("DLMM");
});

test("require returns the DLMM class with the named exports on it", () => {
  expect(cjs.name).toBe("DLMM");
  expect(typeof cjs.create).toBe("function");
  for (const name of Object.keys(esm).filter((name) => name !== "default")) {
    expect(cjs[name], name).toBeDefined();
  }
});
