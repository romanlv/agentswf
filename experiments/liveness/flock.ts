// The same cases for an flock'd file, through bun:ffi: alive, SIGKILL, SIGSTOP under many checks,
// a child outliving the holder. Run: bun flock.ts {dir}.
import { dlopen, FFIType } from "bun:ffi";
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";

const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
  flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
});
const EX_NB = 2 | 4,
  UN = 8;
const [mode, path, extra] = process.argv.slice(2);
if (mode === "hold") {
  const fd = openSync(path!, "a");
  if (libc.symbols.flock(fd, EX_NB) !== 0) throw new Error("not held");
  if (extra === "child") spawn("sleep", ["30"], { stdio: "ignore", detached: true }).unref();
  console.log("ready");
  setInterval(() => {}, 1 << 30);
} else {
  const dir = path ?? "/tmp/awf-flock";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const check = (file: string) => {
    const fd = openSync(file, "a");
    try {
      if (libc.symbols.flock(fd, EX_NB) !== 0) return "live";
      libc.symbols.flock(fd, UN);
      return "dead";
    } finally {
      closeSync(fd);
    }
  };
  const holder = async (name: string, how = "") => {
    const file = join(dir, `${name}.lock`);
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
  Bun.spawnSync(["sh", "-c", 'pkill -f "sleep 30" || true']);
  console.log(`${process.platform} ${process.arch}, bun ${Bun.version}`);
  for (const l of out) console.log(l);
}
