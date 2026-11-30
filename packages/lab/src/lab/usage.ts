import top from "../help/awf-lab.txt" with { type: "text" };
import caseHelp from "../help/case.txt" with { type: "text" };
import configHelp from "../help/config.txt" with { type: "text" };
import label from "../help/label.txt" with { type: "text" };
import loop from "../help/loop.txt" with { type: "text" };
import report from "../help/report.txt" with { type: "text" };
import run from "../help/run.txt" with { type: "text" };
import runs from "../help/runs.txt" with { type: "text" };
import score from "../help/score.txt" with { type: "text" };
import { Refusal } from "./refusal";

// Each command's help is its file in help/, and the flags a command takes are read from its
// usage lines there, so the help can't drift from what the command accepts.

export type CommandName =
  | "case"
  | "run"
  | "report"
  | "score"
  | "label"
  | "loop"
  | "runs"
  | "config";

type Synopsis = {
  /** After `awf-lab [-C {folder}] `, as `loop final {name} --budget {usd}`. */
  line: string;
  /** The flag that picks this synopsis over the command's others: its first one not in brackets, as `report --loop`. */
  mode?: string;
  /** The word after the command that picks this synopsis, as `case pin`'s `pin`. */
  verb?: string;
};

type Command = { name: CommandName; help: string; synopses: Synopsis[] };

const HELP: Record<CommandName, string> = {
  case: caseHelp,
  run,
  report,
  score,
  label,
  loop,
  runs,
  config: configHelp,
};

const PREFIX = /^(usage: | {7})awf-lab \[-C \{folder\}\] /;

/** The synopses of a command's help: its lines up to the first blank, each from `awf-lab`. */
export function synopsesOf(help: string): Synopsis[] {
  const lines: string[] = [];
  for (const raw of help.split("\n")) {
    if (raw.trim() === "") break;
    if (PREFIX.test(raw)) lines.push(raw.replace(PREFIX, ""));
    else lines[lines.length - 1] += ` ${raw.trim()}`;
  }
  return lines.map((line) => {
    const words = synopsisWords(line);
    const verb = /^[a-z]+$/.test(words[1] ?? "") ? words[1] : undefined;
    // A verb picks its synopsis; a flag it requires is no mode.
    const mode = verb ? undefined : words.find((word) => word.startsWith("--"));
    return { line, ...(mode ? { mode } : {}), ...(verb ? { verb } : {}) };
  });
}

/** A synopsis's words, a bracketed group kept whole. */
function synopsisWords(line: string): string[] {
  const words: string[] = [];
  let depth = 0;
  let word = "";
  for (const ch of line) {
    if (ch === " " && depth === 0) {
      if (word) words.push(word);
      word = "";
      continue;
    }
    if (ch === "[" || ch === "(") depth++;
    if (ch === "]" || ch === ")") depth--;
    word += ch;
  }
  if (word) words.push(word);
  return words;
}

const COMMANDS: Command[] = (Object.keys(HELP) as CommandName[]).map((name) => ({
  name,
  help: HELP[name],
  synopses: synopsesOf(HELP[name]),
}));

/** Words that read as a command but are not one, and what to run instead. */
const NOT_COMMANDS: Record<string, string> = {
  capture:
    'capture is case capture now: awf-lab case capture {id} (--good | --needs-work "{note}")',
  compare:
    "compare is grading.ts's, not a command: run --against {folder} or --vary {name}={a,b} makes the columns it compares",
};

/** Flags that are another flag's near miss, each naming the other. */
const NEAR: Record<string, string> = { "--case": "--cases", "--cases": "--case" };

const flagsOf = (line: string): string[] => line.match(/--[a-z-]+/g) ?? [];

/** Every flag the command takes, in any of its synopses. */
const flagsIn = (command: Command) =>
  new Set(command.synopses.flatMap(({ line }) => flagsOf(line)));

/** Flags every command takes. */
const EVERYWHERE = new Set(["-C", "--help"]);

/** Flags no command takes any more, and what took their place. */
const GONE: Record<string, string> = {
  "--config": "--config is gone: -C {folder} runs as if started in {folder}, as git -C does",
  "--final": "loop --final is loop final {name} now",
  "--patch": "loop --patch is loop patch {name} now",
  "--program":
    "--program is gone: a loop's brief is its entry's brief, in loops of evals/awf-lab.config.ts or the local file",
  "--proposer":
    "--proposer is gone: a loop's proposer is its entry's proposer, in loops of evals/awf-lab.config.ts or the local file",
  "--no-spread":
    "--no-spread is gone: spread: false in the loop's entry, in loops of evals/awf-lab.config.ts or the local file",
  "--rounds": "--rounds is now --tries: loop run {name} --tries {n}",
};

/** The loop's flags that are its entry's fields now, each with the field. */
const LOOP_ENTRY_FIELDS: Record<string, string> = {
  "--dataset": "dataset",
  "--cases": "cases",
  "--tags": "tags",
  "--trials": "trials",
  "--param": "params",
};

/** `awf-lab --help`. */
export const fullUsage = (): string => top.trimEnd();

/** `awf-lab {command} --help`; undefined if unknown. */
export const commandUsage = (name: string): string | undefined =>
  COMMANDS.find((c) => c.name === name)?.help.trimEnd();

/** The commands that take a flag, as `run's`, `run's and score's`. */
function owners(flag: string): string | undefined {
  const names = COMMANDS.flatMap((c) => {
    const verbs = c.synopses.filter((s) => s.verb && flagsOf(s.line).includes(flag));
    if (verbs.length > 0) return verbs.map((s) => `${c.name} ${s.verb}'s`);
    return flagsIn(c).has(flag) ? [`${c.name}'s`] : [];
  });
  if (names.length === 0) return undefined;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** How a flag is written in a synopsis: `--cases {a,b}`. */
const written = (flag: string) => {
  for (const { line } of COMMANDS.flatMap((c) => c.synopses)) {
    const found = line.match(new RegExp(`${flag} \\{[^}]*\\}`));
    if (found) return found[0];
  }
  return flag;
};

/**
 * Refuses a flag the command doesn't take where it is given, saying whose it is and, for a near
 * miss, the other. A command of several synopses takes the flags of the one its mode picks.
 */
export function refuseForeignFlags(name: string, given: readonly string[], verb?: string): void {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) return;
  if (name === "loop") {
    const field = given.find((flag) => Object.hasOwn(LOOP_ENTRY_FIELDS, flag));
    if (field) {
      throw new Refusal(
        `${field} is not an option of ${verb ? `loop ${verb}` : "loop"}: a loop's ${LOOP_ENTRY_FIELDS[field]} is its entry's, in loops of evals/awf-lab.config.ts or the local file`,
      );
    }
  }
  // A command of verbs takes the flags of its verb's synopsis; an unknown verb is its to refuse.
  const verbed = command.synopses.some((s) => s.verb !== undefined);
  const pool = verbed ? command.synopses.filter((s) => s.verb === verb) : command.synopses;
  if (pool.length === 0) return;
  const modes = pool.filter((s) => s.mode !== undefined && given.includes(s.mode));
  if (modes.length > 1) {
    throw new Refusal(`${modes.map((s) => s.mode).join(" and ")} do not go together`);
  }
  const synopsis = modes[0] ?? pool.find((s) => s.mode === undefined)!;
  const own = new Set(flagsOf(synopsis.line));
  const where = verbed ? `${name} ${verb}` : synopsis.mode ? `${name} ${synopsis.mode}` : name;
  for (const flag of given) {
    if (EVERYWHERE.has(flag) || own.has(flag)) continue;
    const otherVerb = verbed
      ? command.synopses.find((s) => flagsOf(s.line).includes(flag))?.verb
      : undefined;
    if (otherVerb) {
      throw new Refusal(
        `${flag} is not an option of ${where}: it is ${name} ${otherVerb}'s; ${where} is ${synopsis.line}`,
      );
    }
    if (flagsIn(command).has(flag)) {
      const other = command.synopses.find((s) => flagsOf(s.line).includes(flag))!;
      throw new Refusal(
        `${flag} is not an option of ${where}: it is ${name}'s ${other.mode ? `with ${other.mode}` : `without ${synopsis.mode}`}; ${where} is ${synopsis.line}`,
      );
    }
    const near = NEAR[flag];
    const whose = owners(flag);
    const hint =
      near && own.has(near)
        ? `${whose ? `${flag} is ${whose}; ` : ""}${name} takes ${written(near)}`
        : whose
          ? `it is ${whose}`
          : undefined;
    throw new Refusal(`${flag} is not an option of ${where}${hint ? `: ${hint}` : ""}`);
  }
}

/**
 * Refuses a flag no command takes, with the command's flag it is nearest, two edits or fewer
 * away.
 */
export function refuseUnknownFlag(flag: string, name: string | undefined): never {
  if (Object.hasOwn(GONE, flag)) throw new Refusal(GONE[flag]!);
  const command = name === undefined ? undefined : COMMANDS.find((c) => c.name === name);
  if (!command) throw new Refusal(`unknown option ${flag}; awf-lab --help lists the options`);
  const near = [...flagsIn(command), ...EVERYWHERE]
    .map((f) => [f, distance(flag, f)] as const)
    .filter(([, d]) => d <= 2)
    .sort((a, b) => a[1] - b[1])[0]?.[0];
  throw new Refusal(
    `unknown option ${flag} for ${name}${near ? `; did you mean ${near}?` : ";"} awf-lab ${name} --help lists its options`,
  );
}

/** The edits, inserting, removing or changing a character, that make `a` into `b`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

/** Whether a word is one of the commands. */
export const isCommand = (name: string): name is CommandName =>
  COMMANDS.some((c) => c.name === name);

/** Refuses a word that is not a command, with what to run instead when there is something. */
export function refuseNotCommand(name: string): void {
  if (Object.hasOwn(NOT_COMMANDS, name)) throw new Refusal(NOT_COMMANDS[name]!);
}

/**
 * What a command's help leaves out: a line for each flag its synopses name, and its exit codes.
 * `exits` is each command's, as the code means them.
 */
export function usageProblems(exits: (name: CommandName) => string[]): string[] {
  return COMMANDS.flatMap((command) => {
    const flat = command.help.replace(/\s+/g, " ");
    return [
      ...[...flagsIn(command), "-C"]
        .filter((flag) => !new RegExp(`^  ${flag}( |$)`, "m").test(command.help))
        .map((flag) => `${command.name}'s help has no line for ${flag}`),
      ...exits(command.name)
        .filter((exit) => !flat.includes(exit))
        .map((exit) => `${command.name}'s help leaves out exit ${exit}`),
    ];
  });
}
