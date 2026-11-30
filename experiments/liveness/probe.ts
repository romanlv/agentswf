// Can a Unix socket an awf process listens on tell a checker, reliably, whether that process lives?
// Run: bun probe.ts {dir}. Prints one line per case: what a checker saw, and what it should see.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const [mode, path, extra] = process.argv.slice(2);

if (mode === "hold") {
  const listener = Bun.listen({ unix: path!, socket: { data() {} } });
  if (extra === "unref") listener.unref();
  if (extra === "child") spawn("sleep", ["30"], { stdio: "ignore", detached: true }).unref();
  console.log("ready");
  if (extra === "unref") setTimeout(() => console.log("exited on its own"), 200);
  else setInterval(() => {}, 1 << 30);
} else {
  const dir = path ?? "/tmp/awf-probe";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const results: string[] = [];
  const report = (name: string, saw: string, want: string) =>
    results.push(`${saw === want ? "ok  " : "FAIL"} ${name}: ${saw} (want ${want})`);

  async function check(sock: string, timeoutMs = 2_000): Promise<string> {
    const attempt = new Promise<string>((resolve) => {
      Bun.connect({
        unix: sock,
        socket: {
          data() {},
          open(s) {
            s.end();
            resolve("live");
          },
          connectError(_s, e) {
            resolve(`dead ${(e as NodeJS.ErrnoException).code}`);
          },
        },
      }).catch((e: NodeJS.ErrnoException) => resolve(`dead ${e.code}`));
    });
    return Promise.race([attempt, Bun.sleep(timeoutMs).then(() => "timeout")]);
  }

  async function holder(name: string, how = ""): Promise<{ pid: number; sock: string }> {
    const sock = join(dir, `${name}.sock`);
    const child = Bun.spawn(["bun", import.meta.path, "hold", sock, how], { stdout: "pipe" });
    const reader = child.stdout.getReader();
    await reader.read();
    reader.releaseLock();
    return { pid: child.pid, sock };
  }

  // 1. Alive, then killed with SIGKILL: the file stays, the connect is refused.
  {
    const h = await holder("killed");
    report("alive", await check(h.sock), "live");
    process.kill(h.pid, "SIGKILL");
    await Bun.sleep(200);
    report(
      "after SIGKILL, file left",
      `${existsSync(h.sock) ? "file there, " : ""}${await check(h.sock)}`,
      "file there, dead ECONNREFUSED",
    );
  }
  // 2. Stopped (SIGSTOP), as a suspended or wedged process: still alive.
  {
    const h = await holder("stopped");
    process.kill(h.pid, "SIGSTOP");
    report("stopped", await check(h.sock), "live");
    // 3. Stopped with its accept queue full: many checkers at once, none accepted.
    const held: unknown[] = [];
    let first = "";
    for (let i = 0; i < 400; i++) {
      const saw = await check(h.sock, 300);
      if (saw !== "live" && !first) first = `connect ${i + 1}: ${saw}`;
      held.push(saw);
    }
    report("stopped, 400 connects never accepted", first || "live throughout", "live throughout");
    process.kill(h.pid, "SIGKILL");
  }
  // 4. A child the holder started outlives it: the socket must not.
  {
    const h = await holder("child", "child");
    process.kill(h.pid, "SIGKILL");
    await Bun.sleep(200);
    report("holder killed, its child alive", await check(h.sock), "dead ECONNREFUSED");
  }
  // 5. The socket file removed under a live holder: indistinguishable from a crashed run swept.
  {
    const h = await holder("unlinked");
    unlinkSync(h.sock);
    report("file removed, holder alive", await check(h.sock), "dead ENOENT");
    process.kill(h.pid, "SIGKILL");
  }
  // 6. An unref'd listener does not keep the process from exiting.
  {
    const sock = join(dir, "unref.sock");
    const child = Bun.spawn(["bun", import.meta.path, "hold", sock, "unref"], { stdout: "pipe" });
    const code = await Promise.race([child.exited, Bun.sleep(3_000).then(() => "still running")]);
    if (code === "still running") child.kill("SIGKILL");
    report(
      "unref'd listener, nothing else to do",
      code === "still running" ? "kept alive" : "exited",
      "exited",
    );
  }
  Bun.spawnSync(["sh", "-c", 'pkill -f "sleep 30" || true']);
  console.log(`${process.platform} ${process.arch}, bun ${Bun.version}`);
  for (const line of results) console.log(line);
}
