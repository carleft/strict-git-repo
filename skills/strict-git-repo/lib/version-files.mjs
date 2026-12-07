import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isVersion(value) {
  return typeof value === "string" && SEMVER.test(value);
}

export const VERSION_RULES = [
  { path: "VERSION", type: "plain" },
  { path: "package.json", type: "json", pointers: [["version"]] },
  { path: "package-lock.json", type: "json", pointers: [["version"], ["packages", "", "version"]] },
  { path: "pyproject.toml", type: "toml", section: "project" },
  { path: "Cargo.toml", type: "toml", section: "package" },
];

export function ruleForPath(file) {
  if (file === "VERSION" || /^skills\/[^/]+\/VERSION$/.test(file)) {
    return { path: file, type: "plain" };
  }
  return VERSION_RULES.find((rule) => rule.path === file) ?? null;
}

function pointerValue(data, pointer) {
  let value = data;
  for (const key of pointer) {
    if (value === null || typeof value !== "object" || !(key in value)) return undefined;
    value = value[key];
  }
  return value;
}

function parseJsonValues(content, pointers) {
  let data;
  try {
    data = JSON.parse(content);
  } catch (error) {
    throw new Error(`invalid JSON (${error.message})`);
  }
  const values = [];
  for (const pointer of pointers) {
    const value = pointerValue(data, pointer);
    if (value === undefined) continue;
    if (typeof value !== "string" || !isVersion(value)) {
      throw new Error(`${pointer.join(".")} is not MAJOR.MINOR.PATCH`);
    }
    values.push(value);
  }
  if (values.length === 0) throw new Error(`cannot find ${pointers.map((pointer) => pointer.join(".")).join(" or ")}`);
  const distinct = new Set(values);
  if (distinct.size > 1) throw new Error(`version fields disagree: ${[...distinct].join(", ")}`);
  return values[0];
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
      else if (content[index] === "\"") {
        index += 1;
        return JSON.parse(content.slice(start, index));
      } else {
        index += 1;
      }
    }
    throw new Error("unterminated string");
  };
  const skipValue = () => {
    skip();
    if (content[index] === "\"") {
      parseString();
      return;
    }
    if (content[index] === "{" || content[index] === "[") {
      const open = content[index];
      const close = open === "{" ? "}" : "]";
      let depth = 0;
      while (index < content.length) {
        if (content[index] === "\"") {
          parseString();
          continue;
        }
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

function replaceJsonValues(content, pointers, version) {
  const data = JSON.parse(content);
  let output = content;
  let replaced = 0;
  for (const pointer of pointers) {
    if (pointerValue(data, pointer) === undefined) continue;
    const span = findJsonValueSpan(output, pointer);
    if (!span) throw new Error(`cannot locate ${pointer.join(".")}`);
    output = `${output.slice(0, span.start)}"${version}"${output.slice(span.end)}`;
    replaced += 1;
  }
  if (replaced === 0) throw new Error("no declared version field was found");
  return output;
}

function tomlSection(content, section) {
  const lines = content.split(/\r?\n/);
  const header = new RegExp(`^\\s*\\[${section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*(?:#.*)?$`);
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) throw new Error(`cannot find [${section}]`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return { lines, start, end };
}

function parseTomlVersion(content, section) {
  const { lines, start, end } = tomlSection(content, section);
  const line = lines.slice(start + 1, end).find((candidate) => /^\s*version\s*=/.test(candidate));
  if (!line) throw new Error(`cannot find version in [${section}]`);
  const match = line.match(/^\s*version\s*=\s*(?:"([^"]+)"|'([^']+)')\s*(?:#.*)?$/);
  if (!match) throw new Error(`version in [${section}] is not a quoted string`);
  const value = match[1] ?? match[2];
  if (!isVersion(value)) throw new Error(`version in [${section}] is not MAJOR.MINOR.PATCH`);
  return value;
}

function replaceTomlVersion(content, section, version) {
  const { lines, start, end } = tomlSection(content, section);
  for (let index = start + 1; index < end; index += 1) {
    if (!/^\s*version\s*=/.test(lines[index])) continue;
    const match = lines[index].match(/^(\s*version\s*=\s*)(?:"[^"]+"|'[^']+')(\s*(?:#.*)?)$/);
    if (!match) throw new Error(`version in [${section}] is not a quoted string`);
    lines[index] = `${match[1]}"${version}"${match[2]}`;
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    return lines.join(eol);
  }
  throw new Error(`cannot find version in [${section}]`);
}

export function readVersionFromContent(content, rule) {
  if (rule.type === "plain") {
    const value = content.trim();
    if (!isVersion(value)) throw new Error("is not MAJOR.MINOR.PATCH");
    return value;
  }
  if (rule.type === "json") return parseJsonValues(content, rule.pointers ?? [["version"]]);
  if (rule.type === "toml") return parseTomlVersion(content, rule.section);
  throw new Error(`unsupported version adapter: ${rule.type}`);
}

export function replaceVersionInContent(content, rule, version) {
  if (!isVersion(version)) throw new Error(`version must be MAJOR.MINOR.PATCH; got ${version}`);
  if (rule.type === "plain") return `${version}\n`;
  if (rule.type === "json") return replaceJsonValues(content, rule.pointers ?? [["version"]], version);
  if (rule.type === "toml") return replaceTomlVersion(content, rule.section, version);
  throw new Error(`unsupported version adapter: ${rule.type}`);
}

function skillVersionFiles(root) {
  const skills = path.join(root, "skills");
  if (!existsSync(skills)) return [];
  return readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join("skills", entry.name, "VERSION"))
    .filter((file) => existsSync(path.join(root, file)))
    .map((file) => ({ path: file, type: "plain" }));
}

export function collectVersionRules(root) {
  const rules = [];
  for (const rule of VERSION_RULES) {
    if (existsSync(path.join(root, rule.path))) rules.push({ ...rule });
  }
  for (const rule of skillVersionFiles(root)) {
    if (!rules.some((existing) => existing.path === rule.path)) rules.push(rule);
  }
  return rules;
}

export function readVersionSnapshot(root) {
  const rules = collectVersionRules(root);
  const values = [];
  const details = [];
  for (const rule of rules) {
    let content;
    try {
      content = readFileSync(path.join(root, rule.path), "utf8");
    } catch (error) {
      return { error: `${rule.path}: cannot read (${error.message})`, rules };
    }
    try {
      const value = readVersionFromContent(content, rule);
      values.push(value);
      details.push(`${rule.path}=${value}`);
    } catch (error) {
      return { error: `${rule.path}: ${error.message}`, rules };
    }
  }
  const distinct = new Set(values);
  if (distinct.size > 1) return { error: `version fields disagree: ${details.join(", ")}`, rules };
  return { version: values[0] ?? null, rules, details };
}

export function writeVersionFiles(root, version, rules = collectVersionRules(root)) {
  if (!isVersion(version)) throw new Error(`version must be MAJOR.MINOR.PATCH; got ${version}`);
  const changes = [];
  for (const rule of rules) {
    const file = path.join(root, rule.path);
    const content = existsSync(file) ? readFileSync(file, "utf8") : "";
    const next = replaceVersionInContent(content, rule, version);
    if (next === content) continue;
    changes.push({ file, path: rule.path, content: next });
  }
  for (const change of changes) writeFileSync(change.file, change.content);
  return changes.map((change) => change.path);
}

export function compareVersions(left, right) {
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

export function bumpVersion(current, bump) {
  if (isVersion(bump)) return bump;
  if (!["patch", "minor", "major"].includes(bump)) throw new Error("bump must be patch, minor, major, or x.y.z");
  const [major, minor, patch] = (current ?? "0.0.0").split(".").map(BigInt);
  if (bump === "patch") return `${major}.${minor}.${patch + 1n}`;
  if (bump === "minor") return `${major}.${minor + 1n}.0`;
  return `${major + 1n}.0.0`;
}
