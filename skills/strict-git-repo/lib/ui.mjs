const useColor = Boolean(process.stdout.isTTY)
  && !process.env.NO_COLOR
  && process.env.TERM !== "dumb";

const useCursor = Boolean(process.stdout.isTTY);

export function cursorSupported() {
  return useCursor;
}

function sgr(codes, text) {
  if (!useColor) return text;
  return `\x1b[${codes.join(";")}m${text}\x1b[0m`;
}

export const style = {
  cyan: (text) => sgr([36], text),
  green: (text) => sgr([32], text),
  gray: (text) => sgr([90], text),
  dim: (text) => sgr([2], text),
  red: (text) => sgr([31], text),
  yellow: (text) => sgr([33], text),
  bold: (text) => sgr([1], text),
  heading: (text) => sgr([1, 36], text),
  inverse: (text) => sgr([7], text),
  badge: (text) => sgr([46, 30], ` ${text} `),
};

export const sym = {
  bar: "│",
  end: "└",
  active: "◆",
  submit: "◇",
  radioOn: "●",
  radioOff: "○",
  error: "■",
};

const LOGO = [
  " ███████╗████████╗██████╗ ██╗ ██████╗████████╗",
  " ██╔════╝╚══██╔══╝██╔══██╗██║██╔════╝╚══██╔══╝",
  " ███████╗   ██║   ██████╔╝██║██║        ██║",
  " ╚════██║   ██║   ██╔══██╗██║██║        ██║",
  " ███████║   ██║   ██║  ██║██║╚██████╗   ██║",
  " ╚══════╝   ╚═╝   ╚═╝  ╚═╝╚═╝ ╚═════╝   ╚═╝",
].join("\n");

export function isInteractive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function clearScreen() {
  if (useCursor) process.stdout.write("\x1b[2J\x1b[H");
}

export function intro(title, version, tagline) {
  const width = process.stdout.columns || 80;
  console.log(style.cyan(width >= 60 ? LOGO : `  ${title}`));
  console.log();
  console.log(`  ${style.badge(title)} ${style.dim(`v${version}`)}`);
  if (tagline) console.log(`  ${style.dim(tagline)}`);
  console.log(style.gray(sym.bar));
}

export function section(label) {
  console.log(`${style.cyan(sym.active)}  ${label}`);
}

export function success(label) {
  console.log(`${style.green(sym.submit)}  ${label}`);
}

export function kv(label, value) {
  console.log(`${style.cyan(sym.bar)}  ${style.dim(label.padEnd(14))} ${value}`);
}

export function blank() {
  console.log(style.gray(sym.bar));
}

export function outro(message) {
  console.log(style.gray(sym.bar));
  console.log(`${style.gray(sym.end)}  ${message}`);
  console.log();
}

export function error(message) {
  console.error(`${style.red(sym.error)}  ${message}`);
}

const STATUS_COLOR = {
  PASS: style.green,
  WARN: style.yellow,
  FAIL: style.red,
  MISS: style.yellow,
  INFO: style.cyan,
  SKIP: style.gray,
};

export function formatSummary(summary = {}) {
  const parts = [];
  if (summary.fail) parts.push(`${summary.fail} fail`);
  if (summary.warn) parts.push(`${summary.warn} warn`);
  if (summary.miss) parts.push(`${summary.miss} missing guardrail${summary.miss === 1 ? "" : "s"}`);
  if (parts.length === 0 && summary.pass) parts.push(`${summary.pass} passed`);
  if (summary.info) parts.push(`${summary.info} info`);
  if (summary.skip) parts.push(`${summary.skip} skipped`);
  if (parts.length === 0) return `all ${summary.pass || 0} checks passed`;
  return parts.join(", ");
}

export function printDoctorReport(report) {
  const name = report.name || report.repo || "repository";
  const branch = report.branch || "unknown";
  const examined = report.examined ?? 0;
  const windowText = report.since
    ? (examined === 0
      ? `0 commits since ${report.since}`
      : `last ${examined} commit${examined === 1 ? "" : "s"} since ${report.since}`)
    : (examined === 0
      ? "no commits yet"
      : `last ${examined} commit${examined === 1 ? "" : "s"}`);
  console.log(`${style.bold("strict-git-repo doctor")} ${style.dim("(read-only)")}`);
  console.log(`${"repo".padEnd(18)}${name} (${branch}, ${windowText})`);
  console.log();
  for (const group of report.groups || []) {
    console.log(style.heading(group.title));
    for (const item of group.checks || []) {
      const paint = STATUS_COLOR[item.status] || ((text) => text);
      console.log(`  ${style.dim(item.label.padEnd(20))} ${paint(String(item.status).padEnd(4))}   ${item.detail}`);
    }
    console.log();
  }
  console.log(`Summary: ${formatSummary(report.summary)}`);
  if (report.nextStep) console.log(`Next step: ${report.nextStep}`);
}

