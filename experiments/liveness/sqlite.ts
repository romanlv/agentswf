// The same cases for a lock held through bun:sqlite: an exclusive transaction the holder keeps
// open for its life. Run: bun sqlite.ts {dir}.
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const [mode, path, extra] = process.argv.slice(2);
if (mode === "hold") {
  const db = new Database(path!, { create: true });
  db.run("PRAGMA locking_mode = EXCLUSIVE");
  db.run("BEGIN EXCLUSIVE");
  if (extra === "child") spawn("sleep", ["30"], { stdio: "ignore", detached: true }).unref();
  console.log("ready");
  setInterval(() => {}, 1 << 30);
} else {
  const dir = path ?? "/tmp/awf-sqlite";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const check = (file: string) => {
    const db = new Database(file, { readwrite: true });
    try {
      db.run("PRAGMA busy_timeout = 0");
      db.run("BEGIN EXCLUSIVE");
      db.run("ROLLBACK");
      return "dead";
    } catch (e) {
      return (e as { code?: string }).code === "SQLITE_BUSY"
        ? "live"
        : `error ${(e as Error).message}`;
    } finally {
      db.close();
    }
  };
  const holder = async (name: string, how = "") => {
    const file = join(dir, `${name}.db`);
    const child = Bun.spawn(["bun", import.meta.path, "hold", file, how], { stdout: "pipe" });
    const r = child.stdout.getReader();
    await r.read();
    r.releaseLock();
    return { pid: child.pid, file };
  };
  const out: string[] = [];
  const report = (n: string, saw: string, want: string) =>
    out.push(`${saw === want ? "ok  " : "FAIL"} ${n}: ${saw} (want ${want})`);
  {
    const h = await holder("killed");
    report("alive", check(h.file), "live");
    process.kill(h.pid, "SIGKILL");
    await Bun.sleep(200);
    report("after SIGKILL", check(h.file), "dead");
  }
  {
    const h = await holder("stopped");
    process.kill(h.pid, "SIGSTOP");
    let first = "";
    for (let i = 0; i < 400; i++) {
      const s = check(h.file);
      if (s !== "live" && !first) first = `check ${i + 1}: ${s}`;
    }
    report("stopped, 400 checks", first || "live throughout", "live throughout");
    process.kill(h.pid, "SIGKILL");
  }
  {
    const h = await holder("child", "child");
    process.kill(h.pid, "SIGKILL");
    await Bun.sleep(200);
    report("holder killed, its child alive", check(h.file), "dead");
  }
  {
    const h = await holder("twice");
    report(
      "checked again by the same checker process",
      check(h.file) + "," + check(h.file),
      "live,live",
    );
    process.kill(h.pid, "SIGKILL");
  }
  {
    const h = await holder("timing");
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) check(h.file);
    out.push(`     one check: ${((performance.now() - t0) / 1000).toFixed(3)} ms`);
    process.kill(h.pid, "SIGKILL");
  }
  Bun.spawnSync(["sh", "-c", 'pkill -f "sleep 30" || true']);
  console.log(`${process.platform} ${process.arch}, bun ${Bun.version}`);
  for (const l of out) console.log(l);
}
