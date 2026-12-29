import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { FSWatcher, watch } from "node:fs";
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESSES } from "../spec";
import { createClaudeReceiptReducer } from "./claude";
import { prepareTurnRecord } from "./record";

const marker = "[awf-delivery:test]";

/** Pauses of 20 ms, about 4 s: past the rescan that finds a file no event told of. */
const PASSES = 200;

/** claude's transcript for `cwd`, read as the pane host reads it, through its spec. */
async function prepareClaudeReceipt(
  cwd: string,
  watched: string,
  home?: string,
  options: { sessionRef?: string; watchDirectory?: typeof watch } = {},
) {
  const record = HARNESSES.claude.turnRecord!;
  return prepareTurnRecord(
    await record.place({
      cwd,
      since: Date.now(),
      ...(home ? { home } : {}),
      ...(options.sessionRef ? { session: options.sessionRef } : {}),
    }),
    watched,
    () => record.reducer(watched),
    options.watchDirectory ? { watchDirectory: options.watchDirectory } : {},
  );
}
const user = (uuid = "input") => ({
  type: "user",
  uuid,
  message: { content: `${marker} question` },
});
const assistant = (parentUuid: string, model = "claude") => ({
  type: "assistant",
  uuid: "answer",
  parentUuid,
  message: { role: "assistant", model, content: [{ type: "tool_use", name: "Bash" }] },
});

test("native enqueue proves acceptance but linked model output proves receipt", () => {
  const reader = createClaudeReceiptReducer(marker);
  expect(
    reader.push({ type: "queue-operation", operation: "enqueue", content: `${marker} question` }),
  ).toEqual({ accepted: true, received: false });
  expect(reader.push(assistant("unrelated"))).toEqual({ accepted: true, received: false });
});

test("user input ancestry includes attachment and system rows, without timestamp ordering", () => {
  const reader = createClaudeReceiptReducer(marker);
  reader.push(user());
  reader.push({ type: "system", uuid: "system", parentUuid: "input", timestamp: "later" });
  reader.push({ type: "attachment", uuid: "reminder", parentUuid: "system", timestamp: "earlier" });
  expect(reader.push(assistant("reminder"))).toEqual({ accepted: true, received: true });
});

test("a human queued command is consumed without a user row", () => {
  const reader = createClaudeReceiptReducer(marker);
  expect(
    reader.push({
      type: "attachment",
      uuid: "queued",
      parentUuid: "old-tool-result",
      attachment: {
        type: "queued_command",
        prompt: `${marker} question`,
        commandMode: "prompt",
        humanTurn: true,
        origin: { kind: "human" },
        source_uuid: "other",
        delivery_id: "native",
        timestamp: "before append",
      },
    }),
  ).toEqual({ accepted: true, received: false });
  reader.push({ type: "attachment", uuid: "reminder", parentUuid: "queued" });
  expect(reader.push(assistant("reminder"))).toEqual({ accepted: true, received: true });
});

test("echoes, tool results, synthetic errors, sidechains and missing ancestry are not receipt", () => {
  for (const row of [
    {
      type: "user",
      uuid: "input",
      message: { content: [{ type: "tool_result", content: marker }] },
    },
    { ...user(), isSidechain: true },
    { type: "attachment", uuid: "input", attachment: { type: "queued_command", prompt: marker } },
    { type: "assistant", uuid: "input", message: { content: marker } },
  ]) {
    const reader = createClaudeReceiptReducer(marker);
    reader.push(row);
    expect(reader.push(assistant("input"))).toEqual({ accepted: false, received: false });
  }
  const reader = createClaudeReceiptReducer(marker);
  reader.push(user());
  expect(reader.push(assistant("input", "<synthetic>"))).toEqual({
    accepted: true,
    received: false,
  });
  expect(reader.push({ ...assistant("missing"), uuid: "other" })).toEqual({
    accepted: true,
    received: false,
  });
});

test("ancestry is bounded and cycles cannot prove receipt", () => {
  const reader = createClaudeReceiptReducer(marker);
  reader.push({ uuid: "a", parentUuid: "b" });
  reader.push({ uuid: "b", parentUuid: "a" });
  expect(reader.push(assistant("a")).received).toBe(false);
  reader.push(user());
  for (let i = 0; i < 4095; i++) reader.push({ uuid: `row-${i}` });
  expect(() => reader.push({ uuid: "overflow" })).toThrow("ancestry exceeds");
});

test("watch skips old history, buffers a partial UTF-8 row and stops at linked receipt", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const cwd = "/probe";
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "session.jsonl");
  const old = `${JSON.stringify(user("old"))}\n${JSON.stringify(assistant("old"))}\n`;
  await writeFile(path, old);
  try {
    const receipt = await prepareClaudeReceipt(cwd, marker, home, { sessionRef: "session" });
    const controller = new AbortController();
    const input = JSON.stringify({ ...user("new"), message: { content: `${marker} café` } });
    const bytes = Buffer.from(input);
    const split = bytes.indexOf(Buffer.from("é")) + 1;
    let accepted = 0;
    let received = 0;
    // The poll starts with a partial row; acceptance cannot come from the pre-baseline pair.
    await appendFile(path, bytes.subarray(0, split));
    let scanned!: () => void;
    const partialScanned = new Promise<void>((resolve) => {
      scanned = resolve;
    });
    let resume!: (again: boolean) => void;
    const resumed = new Promise<boolean>((resolve) => {
      resume = resolve;
    });
    const watching = receipt.watch(
      controller.signal,
      {
        accepted: () => {
          accepted++;
        },
        received: () => {
          received++;
        },
      },
      async () => {
        scanned();
        return resumed;
      },
    );
    await partialScanned;
    expect(accepted).toBe(0);
    await appendFile(
      path,
      Buffer.concat([
        bytes.subarray(split),
        Buffer.from(`\n${JSON.stringify({ ...assistant("new"), uuid: "fresh" })}\n`),
      ]),
    );
    resume(true);
    await watching;
    expect(accepted).toBe(1);
    expect(received).toBe(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("replaced or truncated baseline fails closed", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const path = join(directory, "session.jsonl");
  try {
    await writeFile(path, `${JSON.stringify(user())}\n`);
    const receipt = await prepareClaudeReceipt("/probe", marker, home, { sessionRef: "session" });
    await writeFile(path, "");
    await expect(
      receipt.watch(new AbortController().signal, { accepted: () => {}, received: () => {} }),
    ).rejects.toThrow("truncated");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("empty transcript churn stays bounded without failing our receipt", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    let generation = 0;
    let received = false;
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => {
        if (++generation > PASSES) return false;
        if (generation <= 30)
          for (let index = 0; index < 10; index++)
            await writeFile(join(directory, `${generation}-${index}.jsonl`), "");
        if (generation === 31)
          await writeFile(
            join(directory, "ours.jsonl"),
            `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
          );
        await Bun.sleep(generation <= 31 ? 1 : 20);
        return true;
      },
    );
    expect(received).toBe(true);
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("a symlink cwd observes Claude's canonical project directory", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  try {
    const target = join(home, "target");
    const alias = join(home, "alias");
    await mkdir(target);
    await symlink(target, alias);
    const canonical = await realpath(target);
    const directory = join(home, "projects", canonical.replace(/[^A-Za-z0-9]/g, "-"));
    await mkdir(directory, { recursive: true });
    const receipt = await prepareClaudeReceipt(alias, marker, home);
    await writeFile(
      join(directory, "native.jsonl"),
      `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
    );
    let received = false;
    await receipt.watch(
      new AbortController().signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => false,
    );
    expect(received).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("native bracketed paste wrapper preserves marker identity and ancestry", () => {
  const reader = createClaudeReceiptReducer(marker);
  expect(
    reader.push({
      ...user(),
      message: {
        content: `\n\n<pasted_content id="83ad">\n${marker} prompt\n</pasted_content id="83ad">\n\nDo what the text above asks.`,
      },
    }),
  ).toEqual({ accepted: true, received: false });
  expect(reader.push(assistant("input")).received).toBe(true);
  const echo = createClaudeReceiptReducer(marker);
  expect(echo.push({ ...user(), message: { content: `quoted ${marker}` } }).accepted).toBe(false);
});

test("a prompt pasted after its typed lead is the delivery, and other words before it are not", () => {
  const lead = "Do what the pasted text below asks. ";
  const pasted = `\n\n<pasted_content id="be6e">\n${marker} prompt\n</pasted_content id="be6e">\n`;
  const reader = createClaudeReceiptReducer(marker, lead);
  expect(reader.push({ ...user(), message: { content: `${lead}${pasted}` } }).accepted).toBe(true);
  const inline = createClaudeReceiptReducer(marker, lead);
  expect(inline.push({ ...user(), message: { content: `${lead}${marker} prompt` } }).accepted).toBe(
    true,
  );
  const other = createClaudeReceiptReducer(marker, lead);
  expect(other.push({ ...user(), message: { content: `Other words. ${pasted}` } }).accepted).toBe(
    false,
  );
});

test("claude may persist the lead without its trailing space", () => {
  const lead = "Do what the pasted text below asks. ";
  const pasted = `\n\n<pasted_content id="be6e">\n${marker} prompt\n</pasted_content id="be6e">\n`;
  const reader = createClaudeReceiptReducer(marker, lead);
  expect(
    reader.push({ ...user(), message: { content: `${lead.trimEnd()}${pasted}` } }).accepted,
  ).toBe(true);
  const inline = createClaudeReceiptReducer(marker, lead);
  expect(
    inline.push({ ...user(), message: { content: `${lead.trimEnd()}${marker} prompt` } }).accepted,
  ).toBe(true);
});

test("historical cwd sessions do not exhaust the live receipt file budget", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  try {
    for (let i = 0; i < 300; i++) await writeFile(join(directory, `old-${i}.jsonl`), "");
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    await writeFile(
      join(directory, "new.jsonl"),
      `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
    );
    let received = false;
    await receipt.watch(
      new AbortController().signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => false,
    );
    expect(received).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("known session receipt ignores preexisting siblings", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  try {
    for (let i = 0; i < 300; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), "");
    const path = join(directory, "known.jsonl");
    await writeFile(path, "");
    const receipt = await prepareClaudeReceipt("/probe", marker, home, { sessionRef: "known" });
    await appendFile(path, `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`);
    let received = false;
    await receipt.watch(
      new AbortController().signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => false,
    );
    expect(received).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test.each([true, false])(
  "receipt selection ignores file timestamps (already exists: %s)",
  async (exists) => {
    const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
    const directory = join(home, "projects", "-probe");
    await mkdir(directory, { recursive: true });
    const path = join(directory, "native.jsonl");
    const originalNow = Date.now;
    try {
      if (exists) await writeFile(path, "");
      // Clock skew models coarse or unavailable birthtime: native creation predates this clock.
      Date.now = () => originalNow() + 60_000;
      const receipt = await prepareClaudeReceipt("/probe", marker, home);
      Date.now = originalNow;
      await appendFile(path, `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`);
      let received = false;
      await receipt.watch(
        new AbortController().signal,
        {
          accepted: () => {},
          received: () => {
            received = true;
          },
        },
        async () => false,
      );
      expect(received).toBe(true);
    } finally {
      Date.now = originalNow;
      await rm(home, { recursive: true, force: true });
    }
  },
);

test.each(["truncate", "replace", "delete"])(
  "unrelated candidate %s cannot fail our receipt",
  async (change) => {
    const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
    const directory = join(home, "projects", "-probe");
    await mkdir(directory, { recursive: true });
    const sibling = join(directory, "sibling.jsonl");
    await writeFile(sibling, "");
    const controller = new AbortController();
    try {
      const receipt = await prepareClaudeReceipt("/probe", marker, home);
      await appendFile(sibling, `${JSON.stringify({ uuid: "unrelated" })}\n`);
      let passes = 0;
      let received = false;
      await receipt.watch(
        controller.signal,
        {
          accepted: () => {},
          received: () => {
            received = true;
          },
        },
        async () => {
          if (++passes > PASSES) return false;
          if (passes !== 1) {
            await Bun.sleep(20);
            return true;
          }
          if (change === "delete" || change === "replace") await rm(sibling);
          if (change !== "delete") await writeFile(sibling, "");
          await writeFile(
            join(directory, "ours.jsonl"),
            `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
          );
          return true;
        },
      );
      expect(received).toBe(true);
    } finally {
      controller.abort();
      await rm(home, { recursive: true, force: true });
    }
  },
);

test("more than256 unrelated candidates leave room for our receipt", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    for (let i = 0; i < 300; i++)
      await writeFile(
        join(directory, `sibling-${i}.jsonl`),
        `${JSON.stringify({ uuid: `sibling-${i}` })}\n`,
      );
    await writeFile(
      join(directory, "ours.jsonl"),
      `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
    );
    let passes = 0;
    let received = false;
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => ++passes < 12,
    );
    expect(received).toBe(true);
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("unread candidates survive the per-pass byte budget without later file events", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    const unrelated = `${JSON.stringify({ text: "x".repeat(300 * 1024) })}\n`;
    for (let i = 0; i < 70; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), unrelated);
    await writeFile(
      join(directory, "zz-ours.jsonl"),
      `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
    );
    // Three passes read it all at the budget, whatever order the directory lists it in.
    let passes = 0;
    let received = false;
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => ++passes < 4,
    );
    expect(received).toBe(true);
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("a file no event told of is found all the same", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const silent = () => Object.assign(new EventEmitter(), { close() {} }) as unknown as FSWatcher;
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home, {
      watchDirectory: silent as unknown as typeof watch,
    });
    let passes = 0;
    let received = false;
    await receipt.watch(
      new AbortController().signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => {
        if (++passes > PASSES) return false;
        if (passes === 1)
          await writeFile(
            join(directory, "ours.jsonl"),
            `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
          );
        await Bun.sleep(20);
        return true;
      },
    );
    expect(received).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a file an event tells of is read before the directory is read again", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  let tell: (event: string, name: string) => void = () => {};
  const told = (_path: unknown, _options: unknown, listener: typeof tell) => {
    tell = listener;
    return Object.assign(new EventEmitter(), { close() {} }) as unknown as FSWatcher;
  };
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home, {
      watchDirectory: told as unknown as typeof watch,
    });
    let passes = 0;
    let received = false;
    await receipt.watch(
      new AbortController().signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => {
        // The first pause ends the first scan; two more at once are far within a rescan's second.
        if (++passes > 3) return false;
        if (passes === 1) {
          await writeFile(
            join(directory, "ours.jsonl"),
            `${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
          );
          tell("rename", "ours.jsonl");
        }
        return true;
      },
    );
    expect(received).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("an evicted split marker is reread from its baseline", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  const path = join(directory, "000-ours.jsonl");
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    const input = JSON.stringify(user());
    await writeFile(path, input.slice(0, 35));
    for (let i = 0; i < 300; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), "");
    let passes = 0;
    let received = false;
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => {
        if (++passes > PASSES) return false;
        if (passes === 1)
          await appendFile(path, `${input.slice(35)}\n${JSON.stringify(assistant("input"))}\n`);
        await Bun.sleep(20);
        return true;
      },
    );
    expect(received).toBe(true);
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("a marker-bearing unknown transcript stays protected during sibling churn", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  const path = join(directory, "ours.jsonl");
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    await writeFile(path, `${JSON.stringify(user())}\n`);
    let accepted = false;
    await expect(
      receipt.watch(
        controller.signal,
        {
          accepted: () => {
            accepted = true;
          },
          received: () => {},
        },
        async () => {
          expect(accepted).toBe(true);
          for (let i = 0; i < 300; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), "");
          await writeFile(path, "");
          return true;
        },
      ),
    ).rejects.toThrow("truncated");
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("large unmarked rows reach polling pauses without consuming a CPU core", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    const unrelated = `${JSON.stringify({ text: "x".repeat(2 * 1024 * 1024) })}\n`;
    for (let i = 0; i < 10; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), unrelated);
    let pauses = 0;
    let accepted = false;
    timeout = setTimeout(() => controller.abort(), 1000);
    const before = process.cpuUsage();
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {
          accepted = true;
        },
        received: () => {},
      },
      async () => {
        pauses += 1;
        await Bun.sleep(50);
        return true;
      },
    );
    const cpu = process.cpuUsage(before);
    expect(accepted).toBe(false);
    expect(pauses).toBeGreaterThanOrEqual(3);
    expect((cpu.user + cpu.system) / 1000).toBeLessThan(700);
  } finally {
    clearTimeout(timeout);
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
});

test("a receipt beyond one read chunk survives more than256 large siblings", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    const unrelated = `${JSON.stringify({ text: "x".repeat(400 * 1024) })}\n`;
    for (let i = 0; i < 300; i++) await writeFile(join(directory, `sibling-${i}.jsonl`), unrelated);
    await writeFile(
      join(directory, "zz-ours.jsonl"),
      `${unrelated}${JSON.stringify(user())}\n${JSON.stringify(assistant("input"))}\n`,
    );
    let received = false;
    timeout = setTimeout(() => controller.abort(), 3000);
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {},
        received: () => {
          received = true;
        },
      },
      async () => {
        await Bun.sleep(10);
        return true;
      },
    );
    expect(received).toBe(true);
  } finally {
    clearTimeout(timeout);
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
}, 5000);

async function scannedReceipt(contents: string) {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-scanner-"));
  const directory = join(home, "projects", "-probe");
  await mkdir(directory, { recursive: true });
  const controller = new AbortController();
  try {
    const receipt = await prepareClaudeReceipt("/probe", marker, home);
    await writeFile(join(directory, "native.jsonl"), contents);
    let accepted = false;
    let received = false;
    await receipt.watch(
      controller.signal,
      {
        accepted: () => {
          accepted = true;
        },
        received: () => {
          received = true;
        },
      },
      async () => false,
    );
    return { accepted, received };
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
}

test("the native receipt marker may cross a filesystem read boundary", async () => {
  const row = { padding: "", ...user() };
  const prefix = JSON.stringify(row).indexOf(marker);
  row.padding = "x".repeat(256 * 1024 - prefix - 8);
  expect(JSON.stringify(row).indexOf(marker)).toBe(256 * 1024 - 8);
  expect(
    await scannedReceipt(`${JSON.stringify(row)}\n${JSON.stringify(assistant("input"))}\n`),
  ).toEqual({ accepted: true, received: true });
});

test.each([
  { type: "user", uuid: "input", message: { content: [{ type: "tool_result", content: marker }] } },
  { ...user(), isSidechain: true },
  {
    type: "assistant",
    uuid: "input",
    message: { role: "assistant", model: "claude", content: marker },
  },
])("a raw marker in a non-input native row is not delivery evidence (%j)", async (row) => {
  expect(
    await scannedReceipt(`${JSON.stringify(row)}\n${JSON.stringify(assistant("input"))}\n`),
  ).toEqual({ accepted: false, received: false });
});

test("marker fragments on separate native rows cannot establish delivery", async () => {
  const first = { type: "user", uuid: "input", message: { content: marker.slice(0, 8) } };
  const second = { type: "user", uuid: "other", message: { content: marker.slice(8) } };
  expect(
    await scannedReceipt(
      `${JSON.stringify(first)}\n${JSON.stringify(second)}\n${JSON.stringify(assistant("input"))}\n`,
    ),
  ).toEqual({ accepted: false, received: false });
});

test("a400KiB marked input is validated before the assistant in its final read chunk", async () => {
  const input = user();
  input.message.content += "x".repeat(400 * 1024);
  expect(
    await scannedReceipt(`${JSON.stringify(input)}\n${JSON.stringify(assistant("input"))}\n`),
  ).toEqual({ accepted: true, received: true });
});

test("a watch with nothing to read and a pause that answers at once still ends at its abort", async () => {
  const home = await mkdtemp(join(tmpdir(), "awf-receipt-"));
  const controller = new AbortController();
  try {
    const receipt = await prepareClaudeReceipt("/nowhere", marker, home, { sessionRef: "s" });
    setTimeout(() => controller.abort(), 50);
    await receipt.watch(
      controller.signal,
      { accepted: () => {}, received: () => {} },
      async () => true,
    );
    expect(controller.signal.aborted).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
