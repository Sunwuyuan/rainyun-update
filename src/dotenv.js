import fs from "node:fs/promises";

/**
 * Minimal .env loader (no dependency). Existing process.env wins, matching the
 * convention of Node's --env-file and most deployment systems.
 */
export async function loadDotenv(file, env = process.env) {
  let text;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { loaded: false, path: file, keys: [] };
    throw error;
  }

  const keys = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (env[key] !== undefined) continue;
    let value = rawValue;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(" #");
      if (comment >= 0) value = value.slice(0, comment);
      value = value.trim();
    }
    value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    env[key] = value;
    keys.push(key);
  }
  return { loaded: true, path: file, keys };
}
