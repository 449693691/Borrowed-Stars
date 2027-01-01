import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// Every run gets a fresh local database, an ephemeral port and synthetic credentials.
const directory = fileURLToPath(new URL(".", import.meta.url));
const data = await mkdtemp(join(tmpdir(), "borrowed-stars-test-"));
process.env.STARS_PORT = "0";
process.env.STARS_DATA_DIR = data;
process.env.NO_PROXY = "127.0.0.1,localhost";
for (const key of ["STARS_PUBLIC_ORIGIN", "STARS_LEGACY_GRANT_HASH", "REFEREE_KEYS_V1",
  "STARS_SEAT_URL", "STARS_MODEL_KEY", "STARS_LOG_FILE"]) delete process.env[key];

let server;
try {
  ({server} = await import("../local.mjs"));
  if (!server.listening) await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const suites = (await readdir(directory)).filter(name => name.endsWith(".mjs") && name !== "run.mjs");
  const failures = [];
  await Promise.all(suites.map(async name => {
    const child = spawn(process.execPath, [join(directory, name), url], {
      stdio: "inherit", windowsHide: true, timeout: 120000
    });
    const [code] = await once(child, "close");
    if (code !== 0) failures.push(name);
  }));
  if (failures.length) throw Error("Failed suites: " + failures.join(", "));
  console.log("Passed all " + suites.length + " suites.");
} finally {
  if (server?.listening) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  await rm(data, {recursive: true, force: true, maxRetries: 3});
}
