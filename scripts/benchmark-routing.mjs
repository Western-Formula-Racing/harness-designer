// Run with node scripts/benchmark-routing.mjs from the checkout being measured.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false },
});
try {
  const { normalizeDoc } = await server.ssrLoadModule("/src/core/normalize.ts");
  const { routeWires } = await server.ssrLoadModule("/src/core/routing.ts");
  const branches = 250;
  const cavities = 20;
  const nodes = Array.from({ length: branches + 1 }, (_, i) => ({
    id: "n" + i,
    kind: "connector",
    name: "C" + i,
    x: i,
    y: 0,
  }));
  const segments = nodes.slice(1).map((node, i) => ({
    id: "s" + i,
    a: nodes[i].id,
    b: node.id,
    len: "100 mm",
  }));
  const tables = nodes.slice(0, -1).map((node, i) => ({
    id: "t" + i,
    node: node.id,
    head: ["Cavity", "Dest"],
    rows: Array.from({ length: cavities }, (_, pin) => [String(pin + 1), "C" + (i + 1) + "." + (pin + 1)]),
  }));
  const doc = normalizeDoc({ nodes, segments, tables });
  const time = (label, input, check) => {
    const run = () => {
      const start = performance.now();
      const routes = routeWires(input);
      const elapsed = performance.now() - start;
      check(routes);
      return elapsed;
    };
    run();
    run();
    const samples = Array.from({ length: 9 }, run).sort((a, b) => a - b);
    console.log(label + ", median of 9 runs:", samples[4].toFixed(2), "ms");
  };
  time("5,000 wires, 250 branches", doc, (routes) => {
    assert.equal(routes.length, branches * cavities);
    assert.ok(routes.every((wire) => wire.lengthMm === 100 && wire.path.length === 1));
  });

  // one connector at each end of a chain, so every wire walks all of it
  const long = 500;
  const chain = Array.from({ length: long + 1 }, (_, i) => ({ ...nodes[0], id: "n" + i, name: "C" + i }));
  const longDoc = normalizeDoc({
    nodes: chain,
    segments: chain.slice(1).map((node, i) => ({ id: "s" + i, a: chain[i].id, b: node.id, len: "100 mm" })),
    tables: [
      {
        id: "t0",
        node: "n0",
        head: ["Cavity", "Dest"],
        rows: Array.from({ length: 200 }, (_, pin) => [String(pin + 1), "C" + long + "." + (pin + 1)]),
      },
    ],
  });
  time("200 wires, each over 500 branches", longDoc, (routes) => {
    assert.equal(routes.length, 200);
    assert.ok(routes.every((wire) => wire.lengthMm === long * 100 && wire.path.length === long));
  });
} finally {
  await server.close();
}
