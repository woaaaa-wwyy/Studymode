import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
// Zero-dependency .env loader for portable cross-machine configuration
(function loadDotEnv() {
  const envPath = new URL('../.env', import.meta.url);
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = val;
  }
})();

if (process.env.STUDY_ROOT) process.env.STUDY_ROOT = path.resolve(fileURLToPath(new URL('../', import.meta.url)), process.env.STUDY_ROOT);
