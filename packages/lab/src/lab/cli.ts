import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { captureCommand, casePin, label } from "./capture-command";
import { caseCheck } from "./check-command";
import {
  type CasesEnvironment,
  type Context,
  type Options,
  relativePaths,
  workspaceOf,
} from "./command-context";
import { config } from "./config-command";
import { TARGET_FILE } from "./eval-files";
import { gitTop } from "./git";
import { loopCommand, loopReport } from "./loop-command";
import { Refusal } from "./refusal";
import { report } from "./report-command";
import { run } from "./run-command";
import { runs } from "./runs-command";
import { newCase } from "./scaffold";
import { score } from "./score-command";
import {
  commandUsage,
  fullUsage,
  isCommand,
  refuseForeignFlags,
  refuseNotCommand,
  refuseUnknownFlag,
} from "./usage";
import { codeFolderOf, findEvals, inside } from "./workspace";

function parse(argv: readonly string[]): {
  command?: string;
  names: string[];
  options: Options;
  /** The flags given, each once, as written; `-h` as `--help`. */
  flags: string[];
  /** Flags no command takes, in the order given. */
  unknown: string[];
} {
  const options: Options = {
    failed: false,
    yes: false,
    dryRun: false,
    json: false,
    help: false,
    against: [],
    param: [],
    limit: [],
    vary: [],
    fresh: false,
    holdout: false,
    clear: false,
    md: false,
    good: false,
    replace: false,
    new: false,
  };
  const positional: string[] = [];
  const flags = new Set<string>();
  const unknown: string[] = [];
  const rest = [...argv];
  const value = (flag: string) => {
    const next = rest.shift();
    if (next === undefined || next.startsWith("--") || next === "-C" || next === "-h") {
      throw new Refusal(`${flag} needs a value`);
    }
    return next;
  };
  while (rest.length > 0) {
    const arg = rest.shift()!;
    if (arg.startsWith("-")) flags.add(arg === "-h" ? "--help" : arg);
    switch (arg) {
      case "-C":
        options.folder = value(arg);
        break;
      case "--dataset":
        options.dataset = value(arg);
        break;
      case "--cases":
        options.cases = value(arg)
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
        break;
      case "--failed":
        options.failed = true;
        break;
      case "--trials": {
        const text = value(arg);
        if (!/^[1-9][0-9]*$/.test(text)) throw new Refusal("--trials is a whole number from 1");
        options.trials = Number(text);
        break;
      }
      case "--against":
        options.against.push(value(arg));
        break;
      case "--tags":
        options.tags = value(arg)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        break;
      case "--md":
        options.md = true;
        break;
      case "--holdout":
        options.holdout = true;
        break;
      case "--clear":
        options.clear = true;
        break;
      case "--fresh":
        options.fresh = true;
        break;
      case "--param":
        options.param.push(value(arg));
        break;
      case "--vary":
        options.vary.push(value(arg));
        break;
      case "--limit":
        options.limit.push(value(arg));
        break;
      case "--case":
        options.case = value(arg);
        break;
      case "--yes":
        options.yes = true;
        break;
      case "--good":
        options.good = true;
        break;
      case "--needs-work":
        options.needsWork = value(arg);
        break;
      case "--grader":
        options.grader = value(arg);
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--json":
        options.json = true;
        break;
      case "--budget": {
        const text = value(arg);
        const usd = Number(text);
        if (!/^[0-9]+(\.[0-9]+)?$/.test(text) || !(usd > 0)) {
          throw new Refusal("--budget is US dollars, more than 0, such as 5 or 2.50");
        }
        options.budget = usd;
        break;
      }
      case "--tries": {
        const text = value(arg);
        if (!/^[1-9][0-9]*$/.test(text)) throw new Refusal("--tries is a whole number from 1");
        options.tries = Number(text);
        break;
      }
      case "--allowance": {
        const text = value(arg);
        if (text === "off") options.allowance = "off";
        else if (/^[0-9]+$/.test(text) && Number(text) >= 1 && Number(text) <= 100) {
          options.allowance = Number(text);
        } else throw new Refusal("--allowance is a percent from 1 to 100, or off");
        break;
      }
      case "--concurrency": {
        const text = value(arg);
        if (!/^[1-9][0-9]*$/.test(text)) {
          throw new Refusal("--concurrency is a whole number from 1");
        }
        options.concurrency = Number(text);
        break;
      }
      case "--loop":
        options.loop = value(arg);
        break;
      case "--replace":
        options.replace = true;
        break;
      case "--new":
        options.new = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        if (arg.startsWith("-")) unknown.push(arg);
        else positional.push(arg);
    }
  }
  const [command, ...names] = positional;
  return { ...(command ? { command } : {}), names, options, flags: [...flags], unknown };
}

/** The command line: the commands in `usage.ts`. */
export async function runCases(
  argv: readonly string[],
  environment: CasesEnvironment = {},
): Promise<number> {
  const stdout = environment.stdout ?? ((text) => console.log(text));
  const stderr = environment.stderr ?? ((text) => void process.stderr.write(`${text}\n`));
  try {
    const { command, names, options, flags, unknown } = parse(argv);
    if (command === "help" || (!command && options.help && unknown.length === 0)) {
      stdout(fullUsage());
      return 0;
    }
    if (!command) {
      if (unknown.length > 0) refuseUnknownFlag(unknown[0]!, undefined);
      stderr(`awf-lab needs a command:\n${fullUsage()}`);
      return 2;
    }
    refuseNotCommand(command);
    if (!isCommand(command)) {
      throw new Refusal(`unknown command ${command}; awf-lab --help lists them`);
    }
    if (unknown.length > 0) refuseUnknownFlag(unknown[0]!, command);
    if (options.help) {
      stdout(commandUsage(command)!);
      return 0;
    }
    refuseForeignFlags(
      command,
      flags,
      command === "case" || command === "loop" ? names[0] : undefined,
    );
    const verbs = command === "loop" ? 2 : command === "case" ? 1 : 0;
    const context: Context = {
      command: [command, ...names.slice(0, verbs)].join(" "),
      cwd: folderOf(environment.cwd ?? process.cwd(), options.folder),
      home: environment.home ?? homedir(),
      options,
      environment,
      stdout,
      stderr,
    };
    switch (command) {
      case "case":
        return await caseCommand(context, names);
      case "run":
        if (names.length > 0) {
          if (names.length === 1 && namesDataset(context, names[0]!)) {
            throw new Refusal(
              `run takes no words, only flags; ${names[0]} is a dataset: awf-lab run --dataset ${names[0]}`,
            );
          }
          throw new Refusal(
            `run takes no words, only flags; got ${names.join(" ")}: --cases {a,b} picks cases, --dataset {name} a dataset`,
          );
        }
        return (await run(context)).exit;
      case "report":
        if (options.loop !== undefined) {
          if (names.length > 0) {
            throw new Refusal(`report --loop takes no run; got ${names.join(" ")}`);
          }
          return loopReport(context, options.loop);
        }
        return await report(context, names);
      case "score":
        return await score(context, names);
      case "runs":
        if (names.length > 0) throw new Refusal(`runs takes no words; got ${names.join(" ")}`);
        return runs(context);
      case "label":
        return label(context, names);
      case "loop":
        return await loopCommand(context, names);
      case "config":
        if (names.length > 0) throw new Refusal(`config takes no words; got ${names.join(" ")}`);
        return config(context);
    }
  } catch (error) {
    if (error instanceof Refusal) {
      stderr(`awf-lab: ${relativePaths(environment.cwd ?? process.cwd(), error.message)}`);
      return 2;
    }
    stderr(`awf-lab: ${(error as Error).message}`);
    return 4;
  }
}

const CASE_VERBS = ["new", "capture", "pin", "check"];

/** Whether a stray word of `run` is a dataset's name, so the refusal can give the flag. */
function namesDataset(context: Context, word: string): boolean {
  try {
    return workspaceOf(context).datasets.some((d) => d.name === word);
  } catch {
    return false;
  }
}

/** `-C {folder}`: the folder the command runs as if started in, as `git -C` does. */
function folderOf(cwd: string, given: string | undefined): string {
  if (given === undefined) return cwd;
  const folder = resolve(cwd, given);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw new Refusal(`-C ${given}: no such folder`);
  }
  return realpathSync(folder);
}

/** Where a first `evals/` goes: the code folder, so its imports resolve; else the repository's top. */
function newEvalsHome(cwd: string): string {
  const top = gitTop(cwd);
  const code = codeFolderOf(resolve(cwd));
  if (existsSync(join(code, "node_modules", "agentswf")) && (!top || inside(top, code)))
    return code;
  return top ?? cwd;
}

async function caseCommand(context: Context, names: readonly string[]): Promise<number> {
  const [verb, ...rest] = names;
  if (verb === "capture") return await captureCommand(context, rest);
  if (verb === "pin") return await casePin(context, rest);
  if (verb === "check") return await caseCheck(context, rest);
  if (verb !== "new") {
    throw new Refusal(
      `case takes ${CASE_VERBS.join(", ")}${verb ? `, not ${verb}` : ""}: awf-lab case --help lists them`,
    );
  }
  const [address, ...extra] = rest;
  if (!address) throw new Refusal("case new needs a {dataset}/{case}");
  if (extra.length > 0) {
    throw new Refusal(
      `case new takes one {dataset}/{case}; got ${extra.length + 1} words: ${[address, ...extra].join(" ")}`,
    );
  }
  const found = findEvals(context.cwd);
  const evals = found ?? join(newEvalsHome(context.cwd), "evals");
  const made = newCase(evals, address, found ? workspaceOf(context) : undefined);
  const shown = (file: string) => relative(context.cwd, file) || file;
  for (const file of made.written) context.stdout(`wrote ${shown(file)}`);
  for (const dir of made.made) context.stdout(`made ${shown(dir)}/`);
  const home = dirname(evals);
  if (!found && realpathSync(home) !== realpathSync(context.cwd)) {
    context.stdout(
      `evals/ is in ${shown(home)}/; to keep cases beside this workflow, make evals/ here first`,
    );
  }
  const targetScript = made.written.find((file) => basename(file) === TARGET_FILE);
  context.stdout(
    targetScript
      ? `next: fill ${shown(targetScript)} and delete its first line, then the case's input/ and its key's expect, and remove the key's draft: true`
      : `case ${shown(made.caseDir)}: fill its input/ and key.md, then remove the key's draft: true`,
  );
  return 0;
}
