const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const SECRET_KEYS = /(token|secret|password|api[-_]?key|web[-_]?key|authorization)/i;

function redact(value) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SECRET_KEYS.test(key) ? "***" : redact(val);
    }
    return out;
  }
  return value;
}

function serialize(value) {
  if (value instanceof Error) {
    return { error: value.name, message: value.message, code: value.code };
  }
  if (typeof value === "object" && value !== null) return redact(value);
  return value;
}

export function createLogger({ level = "info", format = "pretty" } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function emit(levelName, message, fields) {
    if (LEVELS[levelName] < threshold) return;
    const time = new Date().toISOString();
    if (format === "json") {
      const record = { time, level: levelName, message, ...serialize(fields || {}) };
      process.stdout.write(`${JSON.stringify(record)}\n`);
      return;
    }
    let line = `${time} ${levelName.toUpperCase().padEnd(5)} ${message}`;
    if (fields && Object.keys(fields).length > 0) {
      const serialized = serialize(fields);
      const parts = Object.entries(serialized)
        .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
        .join(" ");
      if (parts) line += ` ${parts}`;
    }
    process.stdout.write(`${line}\n`);
  }

  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (prefix) => {
      const wrap = (fn) => (message, fields) => fn(`${prefix} ${message}`, fields);
      return {
        debug: wrap(emit.bind(null, "debug")),
        info: wrap(emit.bind(null, "info")),
        warn: wrap(emit.bind(null, "warn")),
        error: wrap(emit.bind(null, "error")),
      };
    },
  };
}
