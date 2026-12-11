import { FormatError, canonical, digest, fields, id, list, namedRows, oneOf, textValue, unique } from "../contract/fields.js";
import { parseVersion } from "../contract/version.js";
import { parseSignature } from "../contract/abi.js";
import { branchKey } from "../contract/branch.js";
function readArtifact(raw, path) {
  fields(raw, ["id", "digest", "size"], path);
  if (!Number.isSafeInteger(raw.size) || raw.size < 1 || raw.size > 20000) {
    throw new FormatError(path + ".size", "产物需为 1–20000 字节");
  }
  return {
    id: id(raw.id, path + ".id"),
    digest: digest(raw.digest, path + ".digest"),
    size: raw.size
  };
}

function readPort(raw, path) {
  fields(raw, ["id", "branch", "artifact", "capability", "version", "abi", "visibility"], path);
  return {
    id: id(raw.id, path + ".id"),
    branch: id(raw.branch, path + ".branch"),
    artifact: id(raw.artifact, path + ".artifact"),
    capability: id(raw.capability, path + ".capability"),
    version: parseVersion(raw.version, path + ".version"),
    abi: parseSignature(raw.abi, path + ".abi"),
    visibility: oneOf(raw.visibility, ["public", "internal"], path + ".visibility")
  };
}

function readPorts(raw, path) {
  const rows = list(raw, path, 24 * 4).map((row, index) => readPort(row, path + "[" + index + "]"));
  // 同一出口可在不同分支下重复，但 (出口, 分支) 组合必须唯一。
  return unique(rows, port => branchKey(port.id, port.branch), path);
}

export function readIndex(raw) {
  fields(raw, ["schema", "plugin", "build", "artifacts", "ports"], "index");
  oneOf(raw.schema, [1], "index.schema");
  const artifacts = namedRows(raw.artifacts, "index.artifacts", readArtifact);
  const ports = readPorts(raw.ports, "index.ports");
  return {
    plugin: id(raw.plugin, "index.plugin"),
    build: id(raw.build, "index.build"),
    artifacts,
    ports
  };
}

function readWitness(raw, path) {
  fields(raw, ["id", "branch", "artifact", "artifactDigest", "version", "abi", "input", "output", "label"], path);
  return {
    id: id(raw.id, path + ".id"),
    branch: id(raw.branch, path + ".branch"),
    artifact: id(raw.artifact, path + ".artifact"),
    artifactDigest: digest(raw.artifactDigest, path + ".artifactDigest"),
    version: parseVersion(raw.version, path + ".version"),
    abi: parseSignature(raw.abi, path + ".abi"),
    input: raw.input,
    output: raw.output,
    label: textValue(raw.label, path + ".label")
  };
}

export function readWitnessSet(raw) {
  fields(raw, ["schema", "plugin", "build", "witnesses"], "witness");
  oneOf(raw.schema, [1], "witness.schema");
  const witnesses = unique(
    raw.witnesses.map((row, index) => readWitness(row, "witness.witnesses[" + index + "]")),
    witness => branchKey(witness.id, witness.branch),
    "witness.witnesses"
  );
  return {
    plugin: id(raw.plugin, "witness.plugin"),
    build: id(raw.build, "witness.build"),
    witnesses
  };
}

export function alignBuild(catalogueEntry, manifest, index, witnessSet) {
  const issues = [];
  for (const [name, document] of [["产物", index], ["见证", witnessSet]]) {
    if (document.build !== manifest.build) {
      issues.push(name + "属于另一构建 " + document.build);
    }
    if (document.plugin !== manifest.plugin) {
      issues.push(name + "属于另一插件 " + document.plugin);
    }
  }
  if (manifest.build !== catalogueEntry.id) {
    issues.push("声明的构建标识与目录不一致");
  }
  return issues;
}

export function indexPort(index, portId, branch) {
  const port = index.ports.find(row => row.id === portId && row.branch === branch);
  if (!port) {
    return null;
  }
  const artifact = index.artifacts.find(row => row.id === port.artifact);
  return { port, artifact };
}

export function indexBranches(index, portId) {
  return index.ports.filter(row => row.id === portId);
}

export function describeWitness(witness) {
  if (!witness) return "未编目见证";
  return witness.label + " · " + canonical(witness.input) + " → " + canonical(witness.output);
}
