import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { builds, host } from "../samples/editor.mjs";

const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);
const plugin = "editor-toolkit";

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function writeDocument(path, body) {
  const content = JSON.stringify(body, null, 2) + "\n";
  await writeFile(new URL(path, dist), content);
  return hash(content);
}

async function writeBuild(spec) {
  const { id, label, ports } = spec;
  const base = "data/builds/" + id + "/";
  await mkdir(new URL(base + "artifacts/", dist), { recursive: true });

  const groups = new Map();
  const exports = [];
  const indexPorts = [];
  const witnessRows = [];

  for (const port of ports) {
    if (!groups.has(port.group)) groups.set(port.group, []);
    for (const branch of port.branches) {
      groups.get(port.group).push({
        id: port.id,
        branch: branch.id,
        ...branch.implementation
      });
      if (branch.declaration) {
        exports.push({ id: port.id, branch: branch.id, ...branch.declaration });
      }
      indexPorts.push({
        id: port.id,
        branch: branch.id,
        version: branch.implementation.version,
        abi: branch.implementation.abi,
        visibility: port.visibility,
        artifact: port.group,
        capability: branch.capability
      });
      if (branch.witness) {
        witnessRows.push({
          id: port.id,
          branch: branch.id,
          ...branch.witness
        });
      }
    }
  }

  const artifacts = [];
  for (const [groupId, rows] of groups) {
    const body = { schema: 1, id: groupId, ports: rows };
    const digest = await writeDocument(base + "artifacts/" + groupId + ".json", body);
    const size = Buffer.byteLength(JSON.stringify(body, null, 2) + "\n");
    artifacts.push({ id: groupId, size, digest });
  }

  const identity = { schema: 1, plugin, build: id };
  const manifestDigest = await writeDocument(base + "manifest.json", {
    ...identity, label, exports
  });
  const indexDigest = await writeDocument(base + "index.json", {
    ...identity, artifacts, ports: indexPorts
  });
  const witnessDigest = await writeDocument(base + "witness.json", {
    ...identity,
    witnesses: witnessRows.map(row => ({
      ...row,
      artifact: indexPorts.find(port => port.id === row.id && port.branch === row.branch).artifact,
      artifactDigest: artifacts.find(artifact => artifact.id ===
        indexPorts.find(port => port.id === row.id && port.branch === row.branch).artifact).digest
    }))
  });
  return { id, label, manifestDigest, indexDigest, witnessDigest };
}

await rm(dist, { recursive: true, force: true });
await mkdir(new URL("data/", dist), { recursive: true });
for (const folder of ["contract", "evidence", "audit", "approval", "runtime", "desk"]) {
  await cp(new URL(folder + "/", root), new URL(folder + "/", dist), {
    recursive: true,
    filter: source => !source.endsWith("index.html")
  });
}
await cp(new URL("desk/index.html", root), new URL("index.html", dist));

const hostDigest = await writeDocument("data/host.json", host);
const entries = [];
for (const build of builds) {
  entries.push(await writeBuild(build));
}
await writeDocument("data/catalogue.json", { schema: 1, builds: entries, hostDigest });
console.log("Built " + entries.length + " own plugin builds into " + fileURLToPath(dist));
