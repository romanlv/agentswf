import Type from "typebox";

// `awf-lab.json`: a workspace of datasets of cases.

export const CONFIG_FILE = "awf-lab.json";
export const WORKSPACE_KIND = "awf.lab-workspace/1";

const Text = Type.String({ minLength: 1 });

export const AgentSchema = Type.Object(
  {
    harness: Text,
    model: Text,
    /** The criteria judge's voters per criterion, odd: 3 when absent. */
    voters: Type.Optional(Type.Integer({ minimum: 1, maximum: 9, multipleOf: 1 })),
  },
  { additionalProperties: false },
);
export type Agent = Type.Static<typeof AgentSchema>;

const FIELDS = {
  kind: Type.Literal(WORKSPACE_KIND),
  judgeAgent: Type.Optional({
    ...AgentSchema,
    description: "The criteria judge's harness and model; a dataset.json may give its own.",
  }),
  store: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "Where runs of cases are kept, in place of ~/.awf/lab/{project}-{first commit}; never inside the repository.",
    }),
  ),
  records: Type.Optional(
    Type.String({
      minLength: 1,
      description:
        "A folder inside evals/ the run, trial and score records are also written to, to be committed, so a fresh clone sees them.",
    }),
  ),
  hide: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      uniqueItems: true,
      description:
        "Paths in the code folder, relative to it, the lab's box hides as it hides keys: tracked files that hold or quote a key, such as an older lab's fixtures.",
    }),
  ),
  reuseIgnore: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      uniqueItems: true,
      description:
        "Paths in the code folder, relative to it, that shape no trial, such as docs/: a change there keeps kept trials reusable. The lab's box hides them, so a trial that reads one fails rather than reuse going stale.",
    }),
  ),
};

export const WorkspaceSchema = Type.Object(
  { $schema: Type.Optional(Type.String()), ...FIELDS },
  { additionalProperties: false },
);
export type WorkspaceConfig = Type.Static<typeof WorkspaceSchema>;
