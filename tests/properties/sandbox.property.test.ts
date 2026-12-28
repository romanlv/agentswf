import * as fc from "fast-check";
import { mountArgs } from "../../packages/sandbox/src/docker/args";
import { isDomain, writableIn } from "../../packages/sandbox/src/resolve";
import type { ResolvedSandbox } from "../../packages/sandbox/src/seam";
import { secretsText, shellQuote } from "../../packages/sandbox/src/secrets";
import { property } from "./property";

const DIRECTORIES = ["/w", "/w/a", "/w/a/b", "/w/a/b/c", "/w/ab", "/n", "/n/a"];

/** A path in or under what a spec names, and beside it. */
const paths = fc
  .tuple(fc.constantFrom(...DIRECTORIES), fc.constantFrom("", "/x"))
  .map(([directory, below]) => `${directory}${below}`);

/** Reads and writes that nest any way, none in both, as a spec resolves to. */
const reaches: fc.Arbitrary<ResolvedSandbox<unknown>> = fc
  .tuple(
    fc.shuffledSubarray(DIRECTORIES),
    fc.shuffledSubarray(DIRECTORIES),
    fc.constantFrom(...DIRECTORIES),
  )
  .map(([write, read, cwd]) => ({
    key: "box",
    cwd,
    write,
    read: read.filter((path) => !write.includes(path)),
    network: [],
    sockets: [],
    webSearch: false,
    hidden: [],
    gitdirs: [],
    environment: {},
  }));

/** Whether the longest path in the spec that holds `path` is one of `write`. */
function mostSpecificWrites({ read, write }: ResolvedSandbox<unknown>, path: string) {
  const holding = [...read, ...write].filter((root) => `${path}/`.startsWith(`${root}/`));
  const longest = holding.sort((a, b) => b.length - a.length)[0];
  return longest !== undefined && write.includes(longest);
}

property(
  "the most specific path of a spec decides what is writable, in docker's mounts too",
  fc.tuple(reaches, paths),
  ([spec, path]) => {
    const expected = mostSpecificWrites(spec, path);
    if (writableIn(spec, path) !== expected) throw new Error(`writableIn, not ${expected}`);
    // Docker lays each mount over the ones before it.
    const over = mountArgs(spec, "/sandbox", []).findLast((mount) => {
      const target = /target=([^,]+)/.exec(mount)?.[1];
      return target !== undefined && `${path}/`.startsWith(`${target}/`);
    });
    const mounted = over !== undefined && !over.endsWith(",readonly");
    if (mounted !== expected) throw new Error(`mounted ${over}, not writable ${expected}`);
  },
);

const label = fc.oneof(
  fc.stringMatching(/^[a-z0-9-]{1,6}$/),
  fc.constantFrom("0x7f", "0X1", "127", "1e3", "com", "0x", "xn--nxasmq6b", "a_b", ""),
);

property(
  "a sandbox's domain is a name every URL parser leaves a name, never an address",
  fc.array(label, { minLength: 1, maxLength: 5 }).map((labels) => labels.join(".")),
  (domain) => {
    if (!isDomain(domain) || domain.includes("xn--")) return;
    const { hostname } = new URL(`http://${domain}/`);
    if (hostname !== domain.toLowerCase()) throw new Error(`read as ${hostname}`);
  },
  { runs: 5_000 },
);

const value = fc
  .oneof(
    fc.string({ unit: "grapheme", maxLength: 12 }),
    fc.string({
      unit: fc.constantFrom("'", '"', "\\", "$", "`", "\n", " ", "!", "#", "=", "a"),
      maxLength: 12,
    }),
  )
  .filter((text) => !text.includes("\0"));

property(
  "a shell reads each secret, and each quoted word, as the value it was",
  fc.array(value, { minLength: 1, maxLength: 20 }),
  (values) => {
    const names = values.map((_, n) => `S${n}`);
    const secrets = secretsText(Object.fromEntries(names.map((name, n) => [name, values[n]!])));
    const { stdout, stderr } = Bun.spawnSync([
      "/bin/sh",
      "-c",
      `${secrets}printf '%s\\0' ${names.map((name) => `"$${name}"`).join(" ")} ${values.map(shellQuote).join(" ")}`,
    ]);
    const read = stdout.toString().split("\0").slice(0, -1);
    if (!Bun.deepEquals(read, [...values, ...values]))
      throw new Error(`${JSON.stringify(read)} ${stderr}`);
  },
  { runs: 60 },
);
