import { describe, expect, test } from "bun:test";
import { criteriaOf, parseKey } from "./key";

const key = (front: string, note = "Why.") =>
  `---\nmarker: lantern-copper-walrus\n${front}---\n\n${note}\n`;

describe("parseKey", () => {
  test("reads expect, criteria and the note", () => {
    const read = parseKey(
      key(
        'expect:\n  relevant: true\n  children: "Daniel"\n  reply: null\nmust:\n  - a\n  - b\nmust-not:\n  - c\n',
      ),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.key.expect).toEqual({ relevant: true, children: "Daniel", reply: null });
    expect(read.value.note).toBe("Why.");
    expect(criteriaOf(read.value.key).map((c) => c.name)).toEqual([
      "must 1",
      "must 2",
      "must-not 1",
    ]);
  });

  test("refuses an unquoted string in expect, so no is never read as false", () => {
    const read = parseKey(key("expect:\n  replied: no\n"));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems[0]?.message).toContain('quote "no"');
  });

  test("refuses an unknown field, a reserved fact and a criterion given twice", () => {
    expect(parseKey(key("expects:\n  a: true\n")).ok).toBe(false);
    expect(parseKey(key('expect:\n  error: ""\n')).ok).toBe(false);
    expect(parseKey(key("must:\n  - a\n  - a\n")).ok).toBe(false);
  });

  test("reads shared, a list of paths in shared/, and refuses one that names no path there", () => {
    const said = (front: string) => {
      const read = parseKey(key(front));
      return read.ok ? read.value.key.shared : read.problems.map((p) => `${p.path} ${p.message}`);
    };
    expect(said("shared: [policy.md, history/01.bundle, history]\n")).toEqual([
      "policy.md",
      "history/01.bundle",
      "history",
    ]);
    expect(said("shared: []\n")).toEqual([]);
    expect(said("")).toBeUndefined();
    expect(said("shared: policy.md\n")).toEqual([
      " shared is a list of paths in shared/, such as shared: [policy.md, history]",
    ]);
    expect(said("shared: [policy.md, 1]\n")).toEqual([
      "/shared/1 is 1: a path in shared/ is a string, such as policy.md",
    ]);
    expect(said('shared: [""]\n')).toEqual([
      "/shared/0 is empty: name a file or folder in shared/",
    ]);
    expect(said("shared: [/etc/passwd]\n")).toEqual([
      "/shared/0 /etc/passwd is absolute: name it relative to shared/",
    ]);
    expect(said("shared: [history/../../cases]\n")).toEqual([
      "/shared/0 history/../../cases leaves shared/: name a path inside it",
    ]);
    expect(said("shared: [policy.md, policy.md]\n")).toEqual([
      "/shared/1 policy.md is given twice",
    ]);
  });

  test("reads a bound, { min, max }, on any fact, and refuses one with neither or min past max", () => {
    const said = (expectYaml: string) => {
      const read = parseKey(key(`expect:\n${expectYaml}`));
      return read.ok ? read.value.key.expect : read.problems.map((p) => `${p.path} ${p.message}`);
    };
    expect(said("  rounds: { max: 3 }\n  n: { min: 1, max: 1 }\n")).toEqual({
      rounds: { max: 3 },
      n: { min: 1, max: 1 },
    });
    expect(said("  n: {}\n")).toEqual([
      "/expect/n is a bound with neither min nor max: give one, such as { max: 3 }",
    ]);
    expect(said("  n: { min: 3, max: 1 }\n")).toEqual([
      "/expect/n is a bound whose min 3 is past its max 1",
    ]);
    expect(said("  n: { most: 3 }\n")).not.toHaveProperty("n");
    expect(said('  n: { max: "3" }\n')).not.toHaveProperty("n");
    // A string is an exact value again, never a bound.
    expect(said('  n: "<= 3"\n')).toEqual({ n: "<= 3" });
  });

  test("a _ name is one of the run facts the lab derives, given a number or a bound", () => {
    const said = (expectYaml: string) => {
      const read = parseKey(key(`expect:\n${expectYaml}`));
      return read.ok ? "ok" : read.problems.map((p) => `${p.path} ${p.message}`);
    };
    expect(
      said(
        '  _turns: 4\n  _turns_blocked: 0\n  _turns_timed_out: 0\n  _turns_by_checker: { max: 3 }\n  "_turns_by_review@2.x-1": 1\n',
      ),
    ).toBe("ok");
    expect(said("  _turn_blocked: 0\n")).toEqual([
      "/expect/_turn_blocked is no run fact: the lab gives _turns, _turns_answered, _turns_unanswered, _turns_blocked, _turns_timed_out, _turns_failed, _turns_cancelled and _turns_by_{agent}",
    ]);
    expect(said("  _ms: { max: 60000 }\n")[0]).toContain("/expect/_ms is no run fact");
    expect(said("  _turns_timed-out: 0\n")[0]).toContain("is no run fact");
    expect(said("  _turns_by_: 1\n")[0]).toContain("names no agent");
    expect(said("  _turns_by_Checker: 1\n")[0]).toContain("names no agent");
    expect(said('  _turns: "<= 3"\n')).toEqual([
      '/expect/_turns is a run fact, a number: give a number or a bound, such as { max: 3 }, not "<= 3"',
    ]);
    expect(said("  _turns: true\n")[0]).toContain("is a run fact, a number");
    expect(said("  _turns: { max: x }\n")[0]).toContain("is a run fact, a number");
  });

  test("says a schema's problems in words: an unknown field, the kind, a missing marker, a pattern", () => {
    const said = (text: string) => {
      const read = parseKey(text);
      return read.ok ? [] : read.problems.map((p) => p.message);
    };
    expect(said(key("expekt:\n  a: true\n"))).toEqual([
      "unknown field expekt; a key's fields: marker, expect, must, must-not, known-failing, pass, draft, holdout, tags, shared, captured",
    ]);
    // A format marker is no field of a file a person writes.
    expect(said("---\nkind: awf.lab-key/0\nmarker: lantern-copper-walrus\n---\n")).toEqual([
      "unknown field kind; a key's fields: marker, expect, must, must-not, known-failing, pass, draft, holdout, tags, shared, captured",
    ]);
    expect(said("---\ntags: [a]\n---\n")).toEqual([
      "no marker: case new writes one; copy one from another key, or remake the case",
    ]);
    expect(said("---\nmarker: verify-amber-f14\n---\n")).toEqual([
      'marker is three or more words of lowercase letters a-z, no digits, joined by hyphens, such as lantern-copper-walrus, not "verify-amber-f14"',
    ]);
    expect(said(key("pass: half\n"))).toEqual([
      'pass is all, or the share of trials that must pass, such as 2/3, not "half"',
    ]);
  });

  test("holdout is true or left out", () => {
    expect(parseKey(key("holdout: true\n")).ok).toBe(true);
    const read = parseKey(key("holdout: false\n"));
    expect(read.ok).toBe(false);
  });

  test("a YAML error gives its line and column in key.md", () => {
    const read = parseKey(key("expect:\n  a: true\n  a: false\n"));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems[0]?.message).toMatch(/^line 5:3: /);
  });

  test("an alias of an anchor is read", () => {
    const read = parseKey(key('must: &same ["says it"]\nmust-not: *same\n'));
    expect(read.ok && read.value.key["must-not"]).toEqual(["says it"]);
  });

  test("a criterion that starts with * unquoted, an alias of nothing, is refused with its line", () => {
    const read = parseKey(key("must:\n  - *important*\n"));
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems[0]?.message).toStartWith("line 4:5: *important* is a YAML alias");
  });

  test("refuses a key without frontmatter, or with a field given twice", () => {
    expect(parseKey("just a note").ok).toBe(false);
    expect(parseKey(key("pass: all\npass: 2/3\n")).ok).toBe(false);
  });
});
