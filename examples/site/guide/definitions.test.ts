import { describe, expect, test } from "bun:test";
import { answer, testWorkflow } from "agentswf/testing";
import workflow, { editor, NOTE, VERDICT, writer } from "./definitions";

const args = { title: "Add --dry-run" };
const written = answer(NOTE, {
  note: "You can now try a run without changing anything.",
});

describe("the definitions page's sample", () => {
  test("each agent is told what its file says, with the settings filled in", async () => {
    const run = await testWorkflow(workflow, {
      args,
      agents: {
        writer: written,
        editor: answer(VERDICT, { approved: true, problem: "" }),
      },
    });
    expect(run.value).toEqual({
      note: "You can now try a run without changing anything.",
    });
    expect(run.agentOf("writer").instructions).toContain(
      "for people who run the tool",
    );
    expect(run.turnsOf("writer")[0]!.prompt).toBe(
      "Write the note for this change: Add --dry-run",
    );
    expect(run.turnsOf("writer")[0]!.label).toBe("note, try 1");
  });

  test("a note is sent back as often as `tries` says", async () => {
    const run = await testWorkflow(workflow, {
      args,
      agents: {
        writer: written,
        editor: answer(VERDICT, { approved: false, problem: "it says how" }),
      },
    });
    expect(writer.fields.tries).toBe(3);
    expect(editor.fields.tries).toBeUndefined();
    expect(
      run
        .turnsOf("writer")
        .map((turn) => turn.prompt)
        .slice(1),
    ).toEqual([
      "Not yet: it says how. Send the whole note again.",
      "Not yet: it says how. Send the whole note again.",
    ]);
    expect(run.ending).toMatchObject({
      kind: "stopped",
      reason: "no note was approved in 3 tries",
    });
  });
});
