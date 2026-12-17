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
  { path: "Cargo.toml", type: "toml", section: "package", fallbackSection: "workspace.package" },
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

function scanTomlLine(line, state) {
  let { arrayDepth, multi } = state;
  let index = 0;
  while (index < line.length) {
    if (multi) {
      const quote = multi[0];
      if (quote === '"' && line[index] === "\\") {
        index += 2;
        continue;
      }
      if (line[index] === quote) {
        let run = 1;
        while (line[index + run] === quote) run += 1;
        if (run >= 3) {
          multi = null;
          index += run;
          continue;
        }
        index += run;
        continue;
      }
      index += 1;
      continue;
    }
    const char = line[index];
    if (char === "#") break;
    if (char === '"' || char === "'") {
      if (line.slice(index, index + 3) === char.repeat(3)) {
        multi = char.repeat(3);
        index += 3;
        continue;
      }
      index += 1;
      while (index < line.length) {
        if (char === '"' && line[index] === "\\") {
          index += 2;
          continue;
        }
        if (line[index] === char) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (char === "[") {
      arrayDepth += 1;
      index += 1;
      continue;
    }
    if (char === "]") {
      if (arrayDepth > 0) arrayDepth -= 1;
      index += 1;
      continue;
    }
    index += 1;
  }
  return { arrayDepth, multi };
}

export function tomlSection(content, section) {
  const lines = content.split(/\r?\n/);
  const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = new RegExp(`^\\s*\\[${escaped}\\]\\s*(?:#.*)?$`);
  let state = { arrayDepth: 0, multi: null };
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const topLevel = !state.multi && state.arrayDepth === 0;
    if (topLevel && /^\s*\[/.test(line)) {
      if (header.test(line)) {
        start = index;
        break;
      }
      continue;
    }
    state = scanTomlLine(line, state);
  }
  if (start === -1) throw new Error(`cannot find [${section}]`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const topLevel = !state.multi && state.arrayDepth === 0;
    if (topLevel && /^\s*\[/.test(line)) {
      end = index;
      break;
    }
    state = scanTomlLine(line, state);
  }
  return { lines, start, end };
}

const TOML_LITERAL_VERSION = /^(\s*version\s*=\s*)(?:"([^"]*)"|'([^']*)')(\s*(?:#.*)?)$/;
const TOML_INHERITED_VERSION = [
  /^\s*version\s*\.\s*workspace\s*=\s*true\s*(?:#.*)?$/,
  /^\s*version\s*=\s*\{[^}]*\bworkspace\s*=\s*true\b[^}]*\}\s*(?:#.*)?$/,
];
const TOML_VERSION_DECL = /^\s*version\s*(?:=|\.)/;

function findTomlVersion(content, rule) {
  const sections = [];
  if (rule.section) sections.push(rule.section);
  if (rule.fallbackSection && rule.fallbackSection !== rule.section) sections.push(rule.fallbackSection);
  let inherited = null;
  let sawAnySection = false;
  let sawWorkspaceSection = false;
  for (const section of sections) {
    let parsed;
    try {
      parsed = tomlSection(content, section);
    } catch {
      continue;
    }
    sawAnySection = true;
    if (section === "workspace" || section === "workspace.package") sawWorkspaceSection = true;
    const { lines, start, end } = parsed;
    let sectionInherited = null;
    for (let index = start + 1; index < end; index += 1) {
      const line = lines[index];
      if (TOML_INHERITED_VERSION.some((pattern) => pattern.test(line))) {
        sectionInherited = { kind: "inherited", section, lineIndex: index, lines };
        break;
      }
      const match = line.match(TOML_LITERAL_VERSION);
      if (match) {
        return {
          kind: "literal",
          section,
          lineIndex: index,
          match,
          value: match[2] ?? match[3],
          lines,
        };
      }
      if (TOML_VERSION_DECL.test(line)) {
        return { kind: "unsupported", section, lineIndex: index, line, lines };
      }
    }
    if (sectionInherited) {
      if (section === rule.section) inherited = sectionInherited;
      else return sectionInherited;
      continue;
    }
  }
  if (inherited) return inherited;
  if (!sawAnySection) {
    try {
      tomlSection(content, "workspace");
      sawWorkspaceSection = true;
    } catch {
      // Not a workspace manifest either.
    }
    if (sawWorkspaceSection) return { kind: "inherited" };
    return { kind: "missing-section" };
  }
  if (sawWorkspaceSection) return { kind: "inherited" };
  return { kind: "missing" };
}

function parseTomlVersion(content, rule) {
  const found = findTomlVersion(content, rule);
  if (found.kind === "literal") {
    if (!isVersion(found.value)) throw new Error(`version in [${found.section}] is not MAJOR.MINOR.PATCH`);
    return found.value;
  }
  if (found.kind === "inherited") return null;
  if (found.kind === "unsupported") throw new Error(`version in [${found.section}] is not a quoted string`);
  if (found.kind === "missing") throw new Error(`cannot find version in [${rule.section}]`);
  throw new Error(`cannot find [${rule.section}]`);
}

function replaceTomlVersion(content, rule, version) {
  const found = findTomlVersion(content, rule);
  if (found.kind === "literal") {
    const lines = [...found.lines];
    lines[found.lineIndex] = `${found.match[1]}"${version}"${found.match[4]}`;
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    return lines.join(eol);
  }
  if (found.kind === "inherited") return content;
  if (found.kind === "unsupported") throw new Error(`version in [${found.section}] is not a quoted string`);
  if (found.kind === "missing") throw new Error(`cannot find version in [${rule.section}]`);
  throw new Error(`cannot find [${rule.section}]`);
}

export function normalizeTomlVersion(content, rule) {
  const found = findTomlVersion(content, rule);
  if (found.kind === "literal") {
    const lines = [...found.lines];
    lines[found.lineIndex] = `${found.match[1]}<version>${found.match[4]}`;
    const eol = content.includes("\r\n") ? "\r\n" : "\n";
    return lines.join(eol);
  }
  if (found.kind === "inherited" || found.kind === "missing" || found.kind === "missing-section") {
    return content;
  }
  if (found.kind === "unsupported") throw new Error(`version in [${found.section}] is not a quoted string`);
  return content;
}

export function readVersionFromContent(content, rule) {
  if (rule.type === "plain") {
    const value = content.trim();
    if (!isVersion(value)) throw new Error("is not MAJOR.MINOR.PATCH");
    return value;
  }
  if (rule.type === "json") return parseJsonValues(content, rule.pointers ?? [["version"]]);
  if (rule.type === "toml") return parseTomlVersion(content, rule);
  throw new Error(`unsupported version adapter: ${rule.type}`);
}

export function replaceVersionInContent(content, rule, version) {
  if (!isVersion(version)) throw new Error(`version must be MAJOR.MINOR.PATCH; got ${version}`);
  if (rule.type === "plain") return `${version}\n`;
  if (rule.type === "json") return replaceJsonValues(content, rule.pointers ?? [["version"]], version);
  if (rule.type === "toml") return replaceTomlVersion(content, rule, version);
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
    if (!existsSync(path.join(root, rule.path))) continue;
    if (rule.path === "Cargo.toml") {
      const content = readFileSync(path.join(root, rule.path), "utf8");
      try {
        if (findTomlVersion(content, rule).kind === "inherited") continue;
      } catch {
        // Keep the rule so the snapshot reports the parse error.
      }
    }
    rules.push({ ...rule });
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
      if (value == null) continue;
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
  if (!["patch", "minor", "major"].includes(bump)) {
    throw new Error("bump must be patch, minor, major, or MAJOR.MINOR.PATCH (pre-release versions are not supported)");
  }
  const [major, minor, patch] = (current ?? "0.0.0").split(".").map(BigInt);
  if (bump === "patch") return `${major}.${minor}.${patch + 1n}`;
  if (bump === "minor") return `${major}.${minor + 1n}.0`;
  return `${major + 1n}.0.0`;
}
