import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { log, sleep } from "./util";

/**
 * One CLI job at a time per machine: two jobs through the same server starve each
 * other (media 503s, frozen frames). Parallel workers live inside ONE job. A second
 * job waits and says what it's waiting for.
 */
const LOCK = join(process.env.SHADERLAB_HOME ?? join(homedir(), ".shaderlab"), "render.lock");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function withLock<T>(label: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(LOCK), { recursive: true });
  let told = false;
  for (;;) {
    try {
      writeFileSync(LOCK, JSON.stringify({ pid: process.pid, label, since: new Date().toISOString() }), { flag: "wx" });
      break;
    } catch {
      let held: { pid?: number; label?: string } = {};
      try {
        held = JSON.parse(readFileSync(LOCK, "utf8"));
      } catch {}
      if (!held.pid || !alive(held.pid)) {
        rmSync(LOCK, { force: true });
        continue;
      }
      if (!told) log(`waiting for another job to finish: ${held.label ?? "?"} (pid ${held.pid})`);
      told = true;
      await sleep(1000);
    }
  }
  const release = () => {
    try {
      if (JSON.parse(readFileSync(LOCK, "utf8")).pid === process.pid) rmSync(LOCK, { force: true });
    } catch {}
  };
  process.once("exit", release);
  process.once("SIGINT", () => (release(), process.exit(130)));
  try {
    return await fn();
  } finally {
    release();
  }
}
