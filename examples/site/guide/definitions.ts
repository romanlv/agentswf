// Agents defined in files, with settings of the workflow's own. The page: /guide/definitions.
import { type EventSpec, readAgent } from "agentswf/definitions";
import { typed } from "agentswf/typebox";
import { defineWorkflow } from "agentswf/workflow";
import Type from "typebox";

export const NOTE = typed(Type.Object({ note: Type.String() }));
export const VERDICT = typed(
  Type.Object({ approved: Type.Boolean(), problem: Type.String() }),
);

// #region member
/** The settings every agent of this workflow can have, under `fields`. */
const SETTINGS = typed(
  Type.Object({
    audience: Type.String(),
    tries: Type.Optional(Type.Integer({ minimum: 1, maximum: 5 })),
  }),
);

/** An agent of this workflow: its file by name, and the settings they all share. */
export function member<const Events extends Record<string, EventSpec>>(
  name: string,
  events: Events,
) {
  const file = new URL(`./definitions/${name}.md`, import.meta.url);
  return readAgent(file, { events, fields: SETTINGS });
}

export const writer = member("writer", {
  "change.merged": {
    input: typed(Type.Object({ title: Type.String() })),
    output: NOTE,
  },
  "note.rejected": {
    input: typed(Type.Object({ problem: Type.String() })),
    output: NOTE,
  },
});
export const editor = member("editor", {
  "note.written": {
    input: typed(Type.Object({ title: Type.String(), note: Type.String() })),
    output: VERDICT,
  },
});
// #endregion member

// #region rule
// Only the writer tries again: in the editor's file `tries` would be read by nothing.
if (editor.fields.tries !== undefined)
  throw new Error("editor.md: tries is the writer's setting; take it out");
// #endregion rule

export default defineWorkflow({
  meta: {
    name: "release-note",
    description: "Write a change's release note, and have it checked.",
  },
  prepare: ({ argv }) => ({ title: argv.join(" ") }),
  async run(wf, { title }: { title: string }) {
    // #region act
    const author = await wf.agents.open({ key: "writer", ...writer.open });
    const checker = await wf.agents.open({ key: "editor", ...editor.open });

    let turn = writer.turn("change.merged", { title });
    // awf does nothing with a setting of yours: this line is what `tries` means.
    const tries = writer.fields.tries ?? 2;
    for (let tried = 1; tried <= tries; tried++) {
      // What a file doesn't have, such as a label, is added here.
      const written = await author.run({
        ...turn,
        label: `note, try ${tried}`,
      });
      if (!written.outcome.answered)
        return wf.stop(`writer: ${written.outcome.reason}`);
      const { note } = written.outcome.value;

      const checked = await checker.run(
        editor.turn("note.written", { title, note }),
      );
      if (!checked.outcome.answered)
        return wf.stop(`editor: ${checked.outcome.reason}`);
      const { approved, problem } = checked.outcome.value;
      if (approved) return { note };
      turn = writer.turn("note.rejected", { problem });
    }
    return wf.stop(`no note was approved in ${tries} tries`);
    // #endregion act
  },
});
