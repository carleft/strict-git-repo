#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const CONFIG_FILE = ".version-sync.json";
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function fail(message) {
  console.error(`sync-version: ${message}`);
  process.exit(1);
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitLines(content) {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  return { eol, lines: content.split(eol) };
}

function jsonAdapter({ content, version, entry, file }) {
  let data;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(`${file}: invalid JSON (${error.message})`);
  }
  if (!("version" in data) && !entry.pointers) {
    throw new Error(`${file} has no version field`);
  }
  let output = content;
  for (const pointer of entry.pointers ?? [["version"]]) {
    const span = findJsonValueSpan(output, pointer);
    if (!span) throw new Error(`${file}: cannot locate ${pointer.join(".")}`);
    output = `${output.slice(0, span.start)}"${version}"${output.slice(span.end)}`;
  }
  return output;
}

function findJsonValueSpan(content, pointer) {
  let index = 0;
  const skip = () => {
    while (index < content.length && /\s/.test(content[index])) index += 1;
  };
  const parseString = () => {
    const start = index;
    index += 1;
    while (index < content.length) {
      if (content[index] === "\\") index += 2;
      else if (content[index] === "\"") { index += 1; return JSON.parse(content.slice(start, index)); }
      else index += 1;
    }
    throw new Error("unterminated string");
  };
  const skipValue = () => {
    skip();
    if (content[index] === "\"") { parseString(); return; }
    if (content[index] === "{" || content[index] === "[") {
      const open = content[index];
      const close = open === "{" ? "}" : "]";
      let depth = 0;
      while (index < content.length) {
        if (content[index] === "\"") { parseString(); continue; }
        if (content[index] === open) depth += 1;
        else if (content[index] === close) {
          depth -= 1;
          index += 1;
          if (depth === 0) return;
          continue;
        }
        index += 1;
      }
      throw new Error("unterminated container");
    }
    while (index < content.length && !/[\s,}\]]/.test(content[index])) index += 1;
  };
  const walk = (depth) => {
    skip();
    if (pointer[depth] === undefined) return null;
    const isArray = content[index] === "[";
    if (isArray !== (typeof pointer[depth] === "number")) return null;
    index += 1;
    if (isArray) {
      for (let item = 0; ; item += 1) {
        skip();
        if (content[index] === "]") return null;
        if (item === pointer[depth]) {
          if (depth === pointer.length - 1) {
            const start = index;
            skipValue();
            return { start, end: index };
          }
          const found = walk(depth + 1);
          if (found) return found;
        } else {
          skipValue();
        }
        skip();
        if (content[index] === ",") index += 1;
      }
    }
    for (;;) {
      skip();
      if (content[index] === "}") return null;
      const key = parseString();
      skip();
      if (content[index] !== ":") return null;
      index += 1;
      if (key === pointer[depth]) {
        if (depth === pointer.length - 1) {
          skip();
          const start = index;
          skipValue();
          return { start, end: index };
        }
        const found = walk(depth + 1);
        if (found) return found;
      } else {
        skipValue();
      }
      skip();
      if (content[index] === ",") index += 1;
    }
  };
  try {
    return walk(0);
  } catch {
    return null;
  }
}

function tomlAdapter({ content, version, entry, file }) {
  const { eol, lines } = splitLines(content);
  const section = entry.section ?? "project";
  const key = entry.key ?? "version";
  const keyRe = new RegExp(`^(\\s*)${escapeRegex(key)}\\s*=\\s*(?:"[^"]*"|'[^']*'|\\S+)(.*)$`);
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    const header = lines[index].match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) {
      current = header[1].trim();
      continue;
    }
    if (current !== section) continue;
    const match = lines[index].match(keyRe);
    if (!match) continue;
    lines[index] = `${match[1]}${key} = "${version}"${match[2]}`;
    return lines.join(eol);
  }
  throw new Error(`${file}: cannot find ${key} in [${section}]`);
}

function yamlAdapter({ content, version, entry, file }) {
  const { eol, lines } = splitLines(content);
  const key = entry.key ?? "version";
  const keyRe = new RegExp(`^(${escapeRegex(key)}:\\s*)(\\S+)(.*)$`);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(keyRe);
    if (!match) continue;
    const build = match[2].includes("+") ? `+${match[2].split("+").slice(1).join("+")}` : "";
    lines[index] = `${match[1]}${version}${build}${match[3]}`;
    return lines.join(eol);
  }
  throw new Error(`${file}: cannot find top-level ${key}`);
}

function depthDelta(line) {
  const stripped = line.replace(/<!--.*?-->/g, "").replace(/<\?.*?\?>/g, "");
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*)>/g;
  let delta = 0;
  let match;
  while ((match = tagRe.exec(stripped)) !== null) {
    if (match[3].trim().endsWith("/")) continue;
    delta += match[1] ? -1 : 1;
  }
  return delta;
}

function xmlAdapter({ content, version, entry, file }) {
  const { eol, lines } = splitLines(content);
  const tag = entry.tag ?? "version";
  const depth = entry.depth ?? 1;
  const tagRe = new RegExp(`^(\\s*)<${escapeRegex(tag)}>([^<]*)</${escapeRegex(tag)}>(\\s*)$`);
  let current = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (current === depth) {
      const match = lines[index].match(tagRe);
      if (match) {
        lines[index] = `${match[1]}<${tag}>${version}</${tag}>${match[3]}`;
        return lines.join(eol);
      }
    }
    current += depthDelta(lines[index]);
  }
  throw new Error(`${file}: cannot find <${tag}> at depth ${depth}`);
}

function iniAdapter({ content, version, entry, file }) {
  const { eol, lines } = splitLines(content);
  const section = entry.section ?? "metadata";
  const key = entry.key ?? "version";
  const keyRe = new RegExp(`^(\\s*${escapeRegex(key)}\\s*=\\s*).*$`);
  let current = null;
  for (let index = 0; index < lines.length; index += 1) {
    const header = lines[index].match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      current = header[1].trim();
      continue;
    }
    if (current !== section) continue;
    const match = lines[index].match(keyRe);
    if (!match) continue;
    lines[index] = `${match[1]}${version}`;
    return lines.join(eol);
  }
  throw new Error(`${file}: cannot find ${key} in [${section}]`);
}

function gradleAdapter({ content, version, entry, file }) {
  const { eol, lines } = splitLines(content);
  const key = entry.key ?? "version";
  const keyRe = new RegExp(`^(\\s*${escapeRegex(key)}\\s*(?:=\\s*)?)(['"]?)[^'"\\s]+(['"]?)(.*)$`);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(keyRe);
    if (!match) continue;
    lines[index] = `${match[1]}${match[2]}${version}${match[3]}${match[4]}`;
    return lines.join(eol);
  }
  throw new Error(`${file}: cannot find ${key} declaration`);
}

function npmPinAdapter({ content, version, entry }) {
  let output = content;
  for (const name of entry.names ?? []) {
    if (!name) continue;
    const escaped = escapeRegex(name);
    for (const separator of ["@", "#"]) {
      const re = new RegExp(
        `(^|[^A-Za-z0-9._-])(${escaped}${separator}v?)[0-9]+\\.[0-9]+\\.[0-9]+`,
        "gm",
      );
      output = output.replace(re, `$1$2${version}`);
    }
  }
  return output;
}

const SEMVER_TOKEN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/;
const DEFAULT_MARKER = "x-sync-version";

function markerAdapter({ content, version, entry, file }) {
  const markers = entry.markers ?? [DEFAULT_MARKER, "x-release-please-version"];
  const { eol, lines } = splitLines(content);
  let replaced = 0;
  let open = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const starts = markers.some((marker) => line.includes(`${marker}-start`));
    const ends = markers.some((marker) => line.includes(`${marker}-end`));
    const inline = markers.some((marker) => line.includes(marker));
    if (starts) open = true;
    if (!inline && !open) continue;
    const next = line.replace(SEMVER_TOKEN, version);
    if (next !== line) {
      lines[index] = next;
      replaced += 1;
    }
    if (ends) open = false;
  }
  if (replaced === 0) {
    throw new Error(`${file}: no version found next to a "${markers[0]}" marker; annotate the line that holds the version`);
  }
  return lines.join(eol);
}

const ADAPTERS = {
  plain: ({ version }) => `${version}\n`,
  marker: markerAdapter,
  json: jsonAdapter,
  toml: tomlAdapter,
  yaml: yamlAdapter,
  xml: xmlAdapter,
  ini: iniAdapter,
  gradle: gradleAdapter,
  "npm-pin": npmPinAdapter,
};

function parseArgs(argv) {
  const options = { mode: "check", out: null, config: CONFIG_FILE, version: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.mode = "check";
    else if (arg === "--write") options.mode = "write";
    else if (arg === "--out") {
      options.out = argv[index + 1];
      if (!options.out) fail("--out requires a directory");
      index += 1;
    } else if (arg === "--config") {
      options.config = argv[index + 1];
      if (!options.config) fail("--config requires a path");
      index += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log(`Usage: sync-version.sh [--check|--write] [--out DIR] [--config FILE] [version]

Reads .version-sync.json and updates declared version fields.
Without a version argument, uses the contents of VERSION.`);
      process.exit(0);
    } else if (arg.startsWith("-")) {
      fail(`unknown option ${arg}`);
    } else if (options.version === null) {
      options.version = arg;
    } else {
      fail(`unexpected argument ${arg}`);
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const configPath = path.resolve(options.config);
const root = path.dirname(configPath);

let manifest;
if (!existsSync(configPath)) {
  fail(`cannot find ${path.relative(process.cwd(), configPath) || CONFIG_FILE}; run: strict-git-repo init`);
}
try {
  manifest = JSON.parse(readFileSync(configPath, "utf8"));
} catch (error) {
  fail(`${options.config}: invalid JSON (${error.message})`);
}
if (!Array.isArray(manifest.files)) fail(`${options.config}: missing "files" array`);
manifest.files = [
  { path: "VERSION", type: "plain" },
  ...manifest.files.filter((entry) => !(entry && entry.path === "VERSION")),
];

let version = options.version;
if (version === null) {
  const versionPath = path.join(root, "VERSION");
  if (!existsSync(versionPath)) fail("VERSION is missing; pass a version argument");
  version = readFileSync(versionPath, "utf8").trim();
}
if (!VERSION_RE.test(version)) {
  fail(`version must be MAJOR.MINOR.PATCH without leading zeros; got ${version}`);
}

const changed = [];
const seenPaths = new Set();
for (const entry of manifest.files) {
  if (!entry || typeof entry.path !== "string" || entry.path.length === 0 || !ADAPTERS[entry.type]) {
    fail(`invalid manifest entry: ${JSON.stringify(entry)}`);
  }
  if (seenPaths.has(entry.path)) {
    fail(`duplicate manifest path: ${entry.path}; keep only one entry`);
  }
  seenPaths.add(entry.path);
  const source = path.join(root, entry.path);
  if (!existsSync(source)) {
    fail(`${entry.path} is missing; restore it or remove the entry from ${options.config}`);
  }
  let content;
  try {
    content = readFileSync(source, "utf8");
  } catch (error) {
    fail(`${entry.path}: cannot read (${error.message})`);
  }
  let next;
  try {
    next = ADAPTERS[entry.type]({ content, version, entry, file: entry.path, root });
  } catch (error) {
    fail(error.message);
  }
  if (next === content) continue;
  changed.push({ path: entry.path, content: next });
}

if (options.mode === "check") {
  for (const file of changed) console.log(`drift: ${file.path}`);
  process.exit(changed.length === 0 ? 0 : 1);
}

const outDir = options.out ? path.resolve(options.out) : root;
for (const file of changed) {
  const destination = path.join(outDir, file.path);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, file.content);
  console.log(file.path);
}
