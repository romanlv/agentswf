// What a definition's file can get wrong, and what the person who wrote it is told.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { DecisionSpec, JsonObject } from "@agentswf/contract/workflow";
import Type from "typebox";
import { DefinitionError, type EventSpec, readAgent, readRouter } from "./index";
import { collect } from "./problems";

const folder = mkdtempSync(join(tmpdir(), "definitions-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
mkdirSync(join(folder, "skills/browser"), { recursive: true });
writeFileSync(join(folder, "skills/browser/SKILL.md"), "---\nname: browser\n---\n");

let written = 0;
function write(text: string): URL {
  const path = join(folder, `${written++}.md`);
  writeFileSync(path, text);
  return pathToFileURL(path);
}

/** What is wrong, as `line: problem`; nothing when the file is right. */
function problems(read: () => unknown): string[] {
  try {
    read();
    return [];
  } catch (error) {
    if (!(error instanceof DefinitionError)) throw error;
    return error.problems.map(({ line, problem }) => `${line}: ${problem}`);
  }
}

const TESTER = `---
runtime: claude
fields: { account: qa@a.test }
on:
  - event: case.ready
    do: test-case
  - event: case.retry
    do: test-case
    timeout: 30m
  - event: chat.question
    prompt: |
      Someone asks:
      {text}
---

You test one case. Sign in as \`{account}\`.

## test-case

Test {case.title} at {url}.

### Steps

{case.steps}
`;

const Case = Type.Object({
  url: Type.String(),
  case: Type.Object({
    title: Type.String(),
    steps: Type.Array(Type.String()),
    note: Type.Optional(Type.String()),
    owner: Type.Union([Type.Object({ name: Type.String() }), Type.Null()]),
  }),
});
const Result = Type.Object({ passed: Type.Boolean() });
const EVENTS = {
  "case.ready": { input: Case, output: Result },
  "case.retry": { input: Case, output: Result },
  "chat.question": { input: Type.Object({ text: Type.String() }) },
} satisfies Record<string, EventSpec>;
const FIELDS = Type.Object({ account: Type.String(), tries: Type.Optional(Type.Integer()) });

const tester = (text: string) => readAgent(write(text), { fields: FIELDS, events: EVENTS });
const testerOf = (text: string, events: Record<string, EventSpec>) =>
  readAgent(write(text), { fields: FIELDS, events });
/** What is wrong with the tester's file once `from` is replaced by `to`. */
function wrong(from: string, to: string, events: Record<string, EventSpec> = EVENTS): string[] {
  expect(TESTER).toContain(from);
  return problems(() => testerOf(TESTER.replace(from, to), events));
}

const INPUT = {
  url: "https://a.test",
  case: { title: "sign in", steps: ["open", "type"], owner: null },
};

describe("an agent's file", () => {
  test("becomes what agents.open and agent.run take", () => {
    const agent = tester(TESTER);
    expect(agent.open).toEqual({
      runtime: "claude",
      instructions: "You test one case. Sign in as `qa@a.test`.",
    });
    expect(agent.fields).toEqual({ account: "qa@a.test" });
    const prompt = "Test sign in at https://a.test.\n\n### Steps\n\n- open\n- type";
    expect(agent.turn("case.ready", INPUT)).toEqual({ prompt, schema: Result } as never);
    expect(agent.turn("case.retry", INPUT)).toEqual({
      prompt,
      schema: Result,
      timeout: "30m",
    } as never);
    expect(agent.turn("chat.question", { text: "now?" })).toEqual({
      prompt: "Someone asks:\nnow?",
    } as never);
  });

  test("every event, section and placeholder misspelt, one at a time, is told at its line", () => {
    const lines = TESTER.split("\n");
    let tried = 0;
    for (const [index, line] of lines.entries()) {
      const names = [
        /^ {2}[- ] (?:event|do): (.*)/.exec(line)?.[1] ?? "",
        ...[...line.matchAll(/\{([\w.]+)\}/g)].map((match) => match[1]!),
      ];
      for (const name of names)
        for (const [word] of name.matchAll(/[a-z]{2,}/g)) {
          const swapped = `${word.slice(0, -2)}${word.at(-1)}${word.at(-2)}`;
          const broken = line.replace(name, name.replace(word, swapped));
          const found = problems(() => tester(lines.with(index, broken).join("\n")));
          expect(found).toEqual([expect.stringMatching(new RegExp(`^${index + 1}: unknown .*`))]);
          tried++;
        }
    }
    expect(tried).toBeGreaterThan(15);
  });

  test("a wrong name comes with the right one", () => {
    expect(wrong("event: case.retry", "event: case.rerty")).toEqual([
      '7: unknown event "case.rerty"; did you mean "case.retry"?',
    ]);
    expect(wrong("do: test-case", "do: tset-case")).toEqual([
      '6: unknown section "tset-case"; did you mean "test-case"?',
    ]);
    expect(wrong("{case.title}", "{case.titel}")).toEqual([
      '20: unknown placeholder "case.titel"; did you mean "case.title"?; for the text itself write \\{case.titel}',
    ]);
    expect(wrong("runtime:", "runtme:")).toEqual([
      '2: unknown field "runtme"; did you mean "runtime"?',
    ]);
  });

  test("an event is in both the file and the code, once", () => {
    expect(wrong("", "", { ...EVENTS, "run.over": {} })).toEqual([
      '4: the code also sends "run.over"; add it under on',
    ]);
    const { "chat.question": _, ...fewer } = EVENTS;
    expect(wrong("", "", fewer)).toEqual([
      '10: unknown event "chat.question"; there is "case.ready", "case.retry"',
    ]);
    expect(wrong("event: case.retry", "event: case.ready")).toEqual([
      '4: the code also sends "case.retry"; add it under on',
      '7: event "case.ready" is here twice; first at line 5',
    ]);
  });

  test("a section is one ## heading, and some event does it", () => {
    expect(wrong("### Steps", "## Steps")).toEqual(['22: no event does "Steps"']);
    expect(wrong("### Steps", "## test-case")).toEqual([
      '22: "test-case" is here twice; first at line 18',
    ]);
    expect(problems(() => tester(`${TESTER.split("Test {case")[0]}`))).toEqual([
      '18: "test-case" says nothing',
    ]);
  });

  test("other headings, and any in a code block, are text", () => {
    const text = TESTER.replace(
      "You test one case.",
      "# Tester\n\n```md\n## test-case\n```\n\n````\n```\n## another\n````\n\nSo:",
    );
    const agent = tester(text);
    expect(agent.open.instructions).toStartWith("# Tester\n\n```md\n## test-case\n```");
    expect(agent.open.instructions).toEndWith("So: Sign in as `qa@a.test`.");
    expect(wrong("You test one case.", "```md\nYou test one case.")).toEqual([
      "16: this code block is never closed",
    ]);
  });

  test("an event has a section or a prompt of its own", () => {
    const says = "5: an event has do, a ## section of this file, or prompt";
    expect(wrong("    do: test-case\n", "")).toEqual([says]);
    expect(wrong("    do: test-case\n", "    do: test-case\n    prompt: Test {it}.\n")).toEqual([
      says,
    ]);
  });

  test("a placeholder always has a value", () => {
    const says = (name: string) => [
      `20: "${name}" may be absent or null; have the code always give one, even if it says "none"`,
    ];
    expect(wrong("{case.title}", "{case.note}")).toEqual(says("case.note"));
    expect(wrong("{case.title}", "{case.owner}")).toEqual(says("case.owner"));
    expect(wrong("{case.title}", "{case.owner.name}")).toEqual(says("case.owner.name"));
    // The file is all there is to know of its own fields.
    expect(wrong("{case.title}", "{tries}")).toEqual(['20: "tries" has no value in this file']);
    const tried = TESTER.replace("{ account", "{ tries: 3, account");
    const { prompt } = tester(tried.replace("{case.title}", "{tries}")).turn("case.ready", INPUT);
    expect(prompt).toStartWith("Test 3 at");
  });

  test("what looks like a placeholder and isn't one is refused, unless it is escaped", () => {
    for (const written of [
      "{ case.titel }",
      "{case.steps[0]}",
      "{case?.title}",
      "{case title}",
      "{url()}",
      "{url|upper}",
      "{2fa}",
      "{prénom}",
      "{$url}",
      "{-url}",
      "$" + "{HOME}",
    ])
      expect(wrong("{case.title}", written)).toEqual([
        expect.stringMatching(/^20: unknown placeholder/),
      ]);
    const kept = 'Run $\\{HOME}/x with {} and {"a": 1}';
    const agent = tester(TESTER.replace("Test {case.title}", kept));
    expect(agent.turn("case.ready", INPUT).prompt).toStartWith(
      `Run $${"{HOME}"}/x with {} and {"a": 1} at https`,
    );
  });

  test("two braces are refused, as they would be sent around the value", () => {
    expect(wrong("{case.title}", "{{url}}")).toEqual([
      "20: {{url}} has two braces; write {url}, or {\\{url}} for the text itself",
    ]);
    const kept = tester(TESTER.replace("{case.title}", "{\\{url}}"));
    expect(kept.turn("case.ready", INPUT).prompt).toStartWith("Test {{url}} at https");
  });

  test("code in braces is text, and so are braces over several lines", () => {
    const code =
      "function f() {\n  return\n}\n\n{\n  url\n}\n\n{ a: 1 } { f(x, y); } \\d{4} {1..5}";
    const agent = tester(TESTER.replace("Test {case.title} at {url}.", code));
    expect(agent.turn("case.ready", INPUT).prompt).toStartWith(code);
  });

  test("a name in any letters fills", () => {
    const agent = readAgent(write(TESTER.replace("{case.title}", "{ prénom } {2fa}")), {
      fields: FIELDS,
      events: {
        ...EVENTS,
        "case.ready": {
          input: Type.Object({ ...Case.properties, prénom: Type.String(), "2fa": Type.String() }),
        },
        "case.retry": {
          input: Type.Object({ ...Case.properties, prénom: Type.String(), "2fa": Type.String() }),
        },
      },
    });
    const { prompt } = agent.turn("case.ready", { ...INPUT, prénom: "Zoé", "2fa": "on" });
    expect(prompt).toStartWith("Test Zoé on at");
  });

  test("YAML that would cut a text short, or read it as something else, is refused", () => {
    const prompt = (text: string) => {
      const found = wrong(
        "    prompt: |\n      Someone asks:\n      {text}\n",
        `    prompt: ${text}\n`,
      );
      return found.filter((each) => !each.includes("never closed"));
    };
    expect(prompt("Answer issue #{text} now")).toEqual([
      "11: a # after a space starts a comment, so the rest is never said; put the text in quotes, or in a block after |",
    ]);
    expect(prompt('"Answer issue #{text} now"')).toEqual([]);
    const marks = "a text that starts with a YAML mark, such as { [ * & or !, goes in quotes";
    expect(prompt("*Very")).toEqual([`11: *Very is a YAML alias of nothing; ${marks}`]);
    expect(prompt("*Very important")[0]).toEndWith(marks);
    expect(prompt("&now answer")).toEqual([`11: &now is a YAML anchor nothing uses; ${marks}`]);
    expect(prompt("!Important answer")[0]).toEndWith(`Unresolved tag: !Important; ${marks}`);
    expect(prompt("{text}")).toEqual([`11: "prompt" must be string; ${marks}`]);
    expect(prompt("{text} is what they ask")[0]).toEndWith(marks);
    expect(prompt("! see {text}")).toEqual([`11: ! is a YAML tag; ${marks}`]);
    expect(prompt("#3 is broken")).toEqual([
      '11: "prompt" has no value; a text that starts with # goes in quotes',
    ]);
    expect(prompt('" "')).toEqual(["11: the prompt says nothing"]);
  });

  test("an anchor that is used is YAML as ever", () => {
    const shared = TESTER.replace("do: test-case", "do: &do test-case").replace(
      "do: test-case\n    timeout",
      "do: *do\n    timeout",
    );
    expect(problems(() => tester(shared))).toEqual([]);
  });

  test("a wrong placeholder is told at its own line, not at an escaped one's above it", () => {
    expect(wrong("Someone asks:\n      {text}", "Write \\{txet}, not:\n      {txet}")).toEqual([
      expect.stringMatching(/^13: unknown placeholder "txet"/),
    ]);
  });

  test("a code block inside a list, and one that is only indented text", () => {
    const listed = "1. Run:\n\n    ```sh\n    ## not a section\n    ```\n\nTest {case.title}";
    expect(wrong("Test {case.title}", listed)).toEqual([]);
    expect(wrong("Test {case.title}", "Text:\n\n    ```\n\nTest {case.title}")).toEqual([]);
    const both = "    ```js\n\n```sh\nls\n```\n\nTest {case.title}";
    expect(wrong("Test {case.title}", both)).toEqual([]);
  });

  test("what fills a placeholder is never read for placeholders", () => {
    const { prompt } = tester(TESTER).turn("chat.question", { text: "{account} $& \\{text}" });
    expect(prompt).toBe("Someone asks:\n{account} $& \\{text}");
  });

  test("the introduction uses the file's own fields only: it is told before any event", () => {
    expect(wrong("Sign in as", "At {url}, sign in as")).toEqual([
      '16: "url" comes with an event, and this text is told before any; use it in a ## section',
    ]);
    expect(wrong("Sign in as", "At {nowhere}, sign in as")).toEqual([
      '16: unknown placeholder "nowhere"; there is "account", "tries"; for the text itself write \\{nowhere}',
    ]);
  });

  test("runtime and skills, as awf has them", () => {
    const agent = tester(
      TESTER.replace(
        "runtime: claude",
        "runtime: { harness: claude, model: sonnet, effort: high, placement: headless }\nskills:\n  - path: skills/browser\n  - { repo: a/b, skill: c, ref: v1 }",
      ),
    );
    expect(agent.open).toMatchObject({
      runtime: { harness: "claude", model: "sonnet", effort: "high", placement: "headless" },
      skills: [{ path: join(folder, "skills/browser") }, { repo: "a/b", skill: "c", ref: "v1" }],
    });
    const to = (runtime: string) => wrong("runtime: claude", runtime);
    expect(to("runtime: { alias: claude, modle: x }")).toEqual([
      '2: unknown field "modle"; did you mean "model"?',
    ]);
    expect(to("runtime: { alias: claude, placement: pane }")).toEqual([
      '2: "placement" is tui or headless',
    ]);
    expect(to("runtime: { harness: claude }")).toEqual(['2: "runtime" needs model']);
    expect(to("runtime: claude\nskills:\n  - pth: x")).toEqual([
      '4: unknown field "pth"; did you mean "path"?',
    ]);
    expect(to("runtime: 3")).toEqual([
      '2: "runtime" has a value it can\'t have; it may be text or { harness, model } or { alias }',
    ]);
    expect(to("runtime: claude\nskills:\n  - path: ./gone")).toEqual([
      "4: there is no SKILL.md in ./gone",
    ]);
    expect(wrong("timeout: 30m", "timeout: 30 min")[0]).toStartWith("9: a turn's timeout is");
    expect(wrong("timeout: 30m", "timeout: 0m")[0]).toStartWith("9: a turn's timeout is");
  });

  test("a workflow's own settings are held to their schema", () => {
    expect(wrong("account: qa@a.test", "acount: qa@a.test")).toEqual([
      '3: unknown field "acount"; did you mean "account"?',
    ]);
    expect(wrong("account: qa@a.test", "account: 3")).toEqual(['3: "account" must be string']);
    expect(wrong("{ account: qa@a.test }", "{}")).toEqual(['3: "fields" needs account']);
    expect(wrong("fields: { account: qa@a.test }\n", "")).toEqual([
      "1: the frontmatter needs fields",
    ]);
    expect(wrong("fields: { account: qa@a.test }", "account: qa@a.test")).toEqual([
      '3: "account" goes under fields',
    ]);
    const env = Type.Object({ env: Type.Union([Type.Literal("dev"), Type.Literal("staging")]) });
    const staged = write("---\nruntime: claude\nfields:\n  env: stagin\non: []\n---\n");
    expect(problems(() => readAgent(staged, { fields: env, events: {} }))).toEqual([
      '4: "env" has a value it can\'t have; it may be "dev" or "staging"',
    ]);
  });

  test("a workflow that declares no settings has none", () => {
    const file = write("---\nruntime: claude\nfields: { env: dev }\non: []\n---\n");
    expect(problems(() => readAgent(file, { events: {} }))).toEqual([
      '3: unknown field "env"; there is none',
    ]);
  });

  test("a mistake in a section is told with the misspelt event and do that lead to it", () => {
    const text = TESTER.replaceAll("do: test-case", "do: tset-case")
      .replace("event: case.ready", "event: case.raedy")
      .replace("event: case.retry", "event: case.rerty")
      .replace("{case.title}", "{case.titel}");
    expect(problems(() => tester(text)).map((each) => each.split(":")[0])).toEqual([
      "5",
      "6",
      "7",
      "8",
      "20",
    ]);
  });

  test("a setting is held to its schema all the way in", () => {
    const db = Type.Object({ host: Type.String(), port: Type.Optional(Type.Integer()) });
    const fields = Type.Object({ db, env: Type.Literal("staging") });
    const says = (given: string) => {
      const file = write(`---\nruntime: claude\nfields:\n  ${given}\non: []\n---\n`);
      return problems(() => readAgent(file, { fields, events: {} }));
    };
    expect(says("db: { host: h, prot: 1 }\n  env: staging")).toEqual([
      '4: unknown field "prot"; did you mean "port"?',
    ]);
    expect(says("db: { host: h }\n  env: stagin")).toEqual(['5: "env" is "staging"']);
  });

  test("however many fields are wrong, each is told", () => {
    const many = Array.from({ length: 12 }, (_, index) => `a${index}: 1`);
    expect(wrong("fields:", `${many.join("\n")}\nfields:`)).toHaveLength(12);
    expect(wrong("runtime: claude", "runtime: claude\nskills: [a, b, c, d, e]")).toEqual(
      [1, 2, 3, 4, 5].map(
        (nth) =>
          `3: entry ${nth} of "skills" has a value it can't have; it may be { path } or { repo, skill }`,
      ),
    );
  });

  test("what awf has elsewhere says where it goes", () => {
    const says = (field: string) => wrong("fields:", `${field}\nfields:`);
    expect(says("model: opus")).toEqual([
      '3: "model" goes in runtime: { harness: claude, model: sonnet }',
    ]);
    expect(says("cwd: /x")).toEqual(['3: "cwd" is given in code, to agents.open']);
  });

  test("a setting may have any name, even one of awf's", () => {
    const file = write("---\nruntime: claude\nfields: { model: opus, on: x }\non: []\n---\n");
    const fields = Type.Object({ model: Type.String(), on: Type.String() });
    expect(readAgent(file, { fields, events: {} }).fields).toEqual({ model: "opus", on: "x" });
  });

  test("a schema the engine wouldn't take is refused, and so is a name that means two things", () => {
    expect(() => testerOf(TESTER, { x: { input: Type.String() } })).toThrow("an object's schema");
    expect(() => testerOf(TESTER, { x: { schema: Type.String() } as object })).toThrow(
      '"x" has "schema"; an event has input and output',
    );
    expect(() => testerOf(TESTER, { x: { input: { type: "object" } } })).toThrow(
      'the input of "x"',
    );
    expect(() =>
      testerOf(TESTER, { x: { input: Type.Object({ account: Type.String() }) } }),
    ).toThrow('"account" is in fields and in the input of "x"');
  });

  test("a file that isn't one", () => {
    const says = (text: string) => problems(() => tester(text));
    expect(says("You test.")).toEqual([
      "1: starts with its frontmatter: a line ---, YAML, and a line ---",
    ]);
    expect(says("---\nruntime: claude\n")).toEqual(["1: its frontmatter has no closing ---"]);
    expect(says("---\n---\n")).toEqual([expect.stringMatching(/^1: the frontmatter/)]);
    expect(wrong("runtime: claude", "runtime: claude\nruntime: codex")).toEqual([
      "3: Map keys must be unique",
    ]);
    const gone = pathToFileURL(join(folder, "gone.md"));
    expect(problems(() => readAgent(gone, { events: {} }))).toEqual(["1: there is no such file"]);
    expect(() => readAgent("./tester.md" as never, { events: {} })).toThrow("import.meta.url");
  });

  test("reads the same with Windows line ends", () => {
    expect(tester(TESTER.replaceAll("\n", "\r\n")).turn("case.ready", INPUT)).toEqual(
      tester(TESTER).turn("case.ready", INPUT),
    );
  });

  test("a turn is only for an event the agent has, with what comes with it", () => {
    const agent = tester(TESTER);
    expect(() => agent.turn("case.redy" as "case.ready", INPUT)).toThrow(
      'unknown event "case.redy"; did you mean "case.ready"?',
    );
    expect(() => agent.turn("chat.question", {} as never)).toThrow(
      '"chat.question": value.text: required',
    );
  });

  test("an input may be undefined where it is optional, and never replaces the file's own field", () => {
    const agent = tester(TESTER.replace("Test {case.title}", "As {account}, test {case.title}"));
    const more = { ...INPUT, case: { ...INPUT.case, note: undefined }, account: "someone@else" };
    expect(agent.turn("case.ready", more as never).prompt).toStartWith("As qa@a.test, test");
  });

  test("every problem of a file is told at once, by line", () => {
    const text = TESTER.replace("do: test-case", "do: tset-case").replace("{text}", "{txet}");
    expect(problems(() => tester(text)).map((each) => each.split(":")[0])).toEqual(["6", "13"]);
  });
});

const SLACK = `---
on: slack.message
model: jev
confidence: 0.8

emits:
  slack.question: Does the message ask how the testing is going?
  slack.request:
    question: Does the message ask for something to be done differently?
    confidence: 0.9 # it changes the run
---

The testing is about {about}.

Someone wrote this message:
{text}
`;

describe("a router's file", () => {
  const read = (text: string, emits = ["slack.question", "slack.request"]) =>
    readRouter(write(text), {
      on: "slack.message",
      input: Type.Object({ text: Type.String(), about: Type.String() }),
      emits,
    });
  /** Routes one message, with the model this sure of each event. */
  async function routed(question: number, request: number) {
    const asked: DecisionSpec[] = [];
    const decisions = {
      decide: async (spec: DecisionSpec) => {
        asked.push(spec);
        return {
          answers: { "slack.question": { yes: question }, "slack.request": { yes: request } },
        };
      },
    };
    const input = { text: "how is it going?", about: "sign in" };
    const { events } = await read(SLACK).route({ decisions } as never, { key: "slack", input });
    return { events, asked };
  }

  test("emits what the model is sure enough of: one, two at once, or none", async () => {
    expect((await routed(0.8, 0.1)).events).toEqual(["slack.question"]);
    expect((await routed(0.95, 0.95)).events).toEqual(["slack.question", "slack.request"]);
    expect((await routed(0.79, 0.89)).events).toEqual([]);
  });

  test("asks every question in one call, about what the code gave", async () => {
    const { asked } = await routed(1, 1);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      key: "slack",
      model: "jev",
      state: "The testing is about sign in.\n\nSomeone wrote this message:\nhow is it going?",
    });
    const question = asked[0]!.questions["slack.question"] as unknown as JsonObject;
    expect(question).toEqual({
      type: "yes-no",
      instructions: "Does the message ask how the testing is going?",
    });
  });

  test("what is wrong with an event YAML reads as a number or a boolean is told at its line", () => {
    const text =
      "---\non: x\nmodel: jev\nconfidence: 0.5\nemits:\n  lost: Is {text} lost?\n  404: Is {txet} lost?\n  true:\n    question: Is {txet} so?\n---\n{text}\n";
    const input = Type.Object({ text: Type.String() });
    const told = (emits: string[]) =>
      problems(() => readRouter(write(text), { on: "x", input, emits }));
    expect(told(["lost", "404", "true"])).toEqual([
      expect.stringMatching(/^7: unknown placeholder/),
      expect.stringMatching(/^9: unknown placeholder/),
    ]);
    expect(told(["lost", "true"])).toContainEqual(expect.stringMatching(/^7: unknown event "404"/));
  });

  test("a model that fails isn't one that is unsure", async () => {
    const decisions = { decide: () => Promise.reject(new Error("the provider is down")) };
    const input = { text: "", about: "" };
    await expect(
      read(SLACK).route({ decisions } as never, { key: "slack", input }),
    ).rejects.toThrow("the provider is down");
  });

  test("is checked too", () => {
    const says = (from: string, to: string) => problems(() => read(SLACK.replace(from, to)));
    expect(says("on: slack.message", "on: slack.mesage")).toEqual([
      '2: unknown event "slack.mesage"; did you mean "slack.message"?',
    ]);
    expect(says("slack.question:", "slack.qustion:")).toEqual([
      '7: unknown event "slack.qustion"; did you mean "slack.question"?',
    ]);
    expect(says("{text}", "{txet}")).toEqual([
      '16: unknown placeholder "txet"; did you mean "text"?; for the text itself write \\{txet}',
    ]);
    expect(says("how the testing", "how {abuot}")[0]).toStartWith('7: unknown placeholder "abuot"');
    const silent = SLACK.replace("{about}", "sign in").replace("{text}", "hello");
    expect(problems(() => read(silent))).toEqual([
      "11: the text below says nothing of the event; use {text} or {about}",
    ]);
    expect(says("how the testing", "about #12, or how the testing")[0]).toStartWith("7: a # after");
    expect(says("confidence: 0.8", "confidence: 80%")).toEqual(['4: "confidence" must be number']);
    expect(says("0.9", "9")).toEqual(['10: "confidence" must be <= 1']);
    expect(says("    question:", "    qusetion:")).toEqual([
      '9: unknown field "qusetion"; did you mean "question"?',
    ]);
    expect(problems(() => read(SLACK, ["slack.question", "slack.request", "slack.stop"]))).toEqual([
      '6: the code also acts on "slack.stop"; add its question under emits',
    ]);
  });
});

test("while a workflow is loaded, every file's problems are gathered, and a wrong one isn't usable", async () => {
  await collect(async (into) => {
    const one = tester(TESTER.replace("do: test-case", "do: tset-case"));
    const two = tester(TESTER.replace("{account}", "{acount}"));
    tester(TESTER);
    expect(into.problems.map(({ line }) => line)).toEqual([6, 16]);
    expect(into.names).toHaveLength(3);
    expect(() => one.open).toThrow("tset-case");
    expect(() => two.turn("case.ready", INPUT)).toThrow("acount");
  });
  expect(problems(() => tester(TESTER.replace("{account}", "{acount}")))).toHaveLength(1);
});
