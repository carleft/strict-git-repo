import { emitKeypressEvents } from "node:readline";
import { cursorSupported, isInteractive, style, sym } from "./ui.mjs";

export { isInteractive };

function createPrompt() {
  const stdin = process.stdin;
  const stdout = process.stdout;
  const wasRaw = stdin.isRaw;
  const useCursor = cursorSupported();
  let saved = false;
  let closed = false;
  let onKey = null;
  let rejectPrompt = () => {};

  const clear = () => {
    if (!saved || !useCursor) return;
    stdout.write("\x1b8\x1b[0J");
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (onKey) stdin.removeListener("keypress", onKey);
    stdin.removeListener("error", onError);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (!wasRaw) stdin.setRawMode(false);
    stdin.pause();
    if (useCursor) stdout.write("\x1b[?25h");
  };

  const onError = (error) => {
    cleanup();
    rejectPrompt(error);
  };

  const onSignal = () => {
    cleanup();
    if (useCursor) stdout.write("\n");
    rejectPrompt(new Error("cancelled"));
  };

  return {
    stdin,
    stdout,
    clear,
    startRender() {
      if (!useCursor) return;
      if (saved) stdout.write("\x1b8\x1b[0J");
      else {
        stdout.write("\x1b7");
        saved = true;
      }
    },
    cleanup,
    start(reject, handler) {
      rejectPrompt = reject;
      onKey = handler;
      stdin.on("keypress", handler);
      stdin.on("error", onError);
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.resume();
      if (useCursor) stdout.write("\x1b[?25l");
    },
  };
}

function finishPrompt(prompt, message, answer) {
  prompt.clear();
  prompt.cleanup();
  prompt.stdout.write(`${style.green(sym.submit)}  ${message}\n`);
  prompt.stdout.write(`${style.gray(sym.bar)}  ${style.dim(answer)}\n`);
  prompt.stdout.write(`${style.gray(sym.bar)}\n`);
}

function renderOptions(options, index) {
  return options.map((option, optionIndex) => {
    const active = optionIndex === index;
    const marker = active ? style.green(sym.radioOn) : style.dim(sym.radioOff);
    const label = active ? option.label : style.dim(option.label);
    const recommended = option.recommended ? style.dim(" (recommended)") : "";
    return `${style.cyan(sym.bar)}  ${marker} ${label}${recommended}`;
  });
}

export function select({ message, options, initial = 0, shortcuts = {}, quiet = false }) {
  return new Promise((resolve, reject) => {
    const prompt = createPrompt();
    let index = Math.max(0, Math.min(initial, options.length - 1));

    const render = () => {
      prompt.startRender();
      const lines = [
        `${style.cyan(sym.active)}  ${message}`,
        ...renderOptions(options, index),
      ];
      const hint = options[index]?.hint;
      if (hint) lines.push(`${style.cyan(sym.bar)}  ${style.dim(hint)}`);
      lines.push(`${style.cyan(sym.bar)}  ${style.dim("↑/↓ move · Enter select")}`);
      lines.push(style.cyan(sym.end));
      prompt.stdout.write(`${lines.join("\n")}\n`);
    };

    const finish = (value) => {
      const selected = options.find((option) => option.value === value) ?? options[index];
      if (quiet) {
        prompt.clear();
        prompt.cleanup();
      } else {
        finishPrompt(prompt, message, selected.label);
      }
      resolve(value);
    };

    const onKey = (str, key) => {
      if (key?.ctrl && key.name === "c") {
        prompt.cleanup();
        prompt.stdout.write("\n");
        reject(new Error("cancelled"));
        return;
      }
      const shortcut = str && shortcuts[str.toLowerCase()];
      if (shortcut !== undefined) {
        finish(shortcut);
        return;
      }
      if (key?.name === "up" || str === "k") {
        index = (index - 1 + options.length) % options.length;
        render();
        return;
      }
      if (key?.name === "down" || str === "j") {
        index = (index + 1) % options.length;
        render();
        return;
      }
      if (key?.name === "return") finish(options[index].value);
    };

    prompt.start(reject, onKey);
    render();
  });
}

export function confirm({ message, initial = false }) {
  return select({
    message,
    initial: initial ? 1 : 0,
    options: [
      { value: false, label: "No" },
      { value: true, label: "Yes" },
    ],
    shortcuts: { n: false, y: true },
  });
}

export function text({ message, initial = "", required = false, hint = "", validate }) {
  return new Promise((resolve, reject) => {
    const prompt = createPrompt();
    const fallback = initial ?? "";
    let value = "";
    let cursor = 0;
    let error = null;

    const render = () => {
      prompt.startRender();
      let input;
      if (value === "") {
        input = `${style.inverse(" ")}${style.dim(fallback || "type a value")}`;
      } else {
        const before = value.slice(0, cursor);
        const at = value[cursor] ?? " ";
        const after = value.slice(cursor + 1);
        input = `${before}${style.inverse(at)}${after}`;
      }
      const lines = [
        `${style.cyan(sym.active)}  ${message}`,
        `${style.cyan(sym.bar)}  ${input}`,
      ];
      if (error) lines.push(`${style.yellow(sym.bar)}  ${style.yellow(error)}`);
      else if (hint) lines.push(`${style.cyan(sym.bar)}  ${style.dim(hint)}`);
      lines.push(style.cyan(sym.end));
      prompt.stdout.write(`${lines.join("\n")}\n`);
    };

    const finish = () => {
      const answer = value.trim() || fallback;
      if (required && !answer) {
        error = "A value is required.";
        render();
        return;
      }
      if (validate) {
        const validationError = validate(answer);
        if (validationError) {
          error = validationError;
          render();
          return;
        }
      }
      finishPrompt(prompt, message, answer);
      resolve(answer);
    };

    const onKey = (str, key) => {
      if (key?.ctrl && key.name === "c") {
        prompt.cleanup();
        prompt.stdout.write("\n");
        reject(new Error("cancelled"));
        return;
      }
      if (key?.name === "return") {
        finish();
        return;
      }
      if (key?.name === "backspace") {
        if (cursor > 0) {
          value = value.slice(0, cursor - 1) + value.slice(cursor);
          cursor -= 1;
        }
        error = null;
        render();
        return;
      }
      if (key?.name === "delete") {
        value = value.slice(0, cursor) + value.slice(cursor + 1);
        error = null;
        render();
        return;
      }
      if (key?.name === "left") {
        cursor = Math.max(0, cursor - 1);
        render();
        return;
      }
      if (key?.name === "right") {
        cursor = Math.min(value.length, cursor + 1);
        render();
        return;
      }
      if (key?.name === "home") {
        cursor = 0;
        render();
        return;
      }
      if (key?.name === "end") {
        cursor = value.length;
        render();
        return;
      }
      if (key?.ctrl && key.name === "u") {
        value = value.slice(cursor);
        cursor = 0;
        error = null;
        render();
        return;
      }
      if (str && !key?.ctrl && !key?.meta) {
        const printable = str.replace(/[\r\n]/g, "");
        if (printable) {
          value = value.slice(0, cursor) + printable + value.slice(cursor);
          cursor += printable.length;
          error = null;
          render();
        }
      }
    };

    prompt.start(reject, onKey);
    render();
  });
}
