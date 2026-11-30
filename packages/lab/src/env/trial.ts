import type { Mock } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Mocks } from "./mock";
import { parseRoute, type RouteHandler } from "./routes";
import { type HttpRequest, shared } from "./state";

// biome-ignore lint/suspicious/noExplicitAny: a module's functions, of any signature.
type AnyFunction = (...args: any[]) => any;
// biome-ignore lint/suspicious/noExplicitAny: a class, faked only by name.
type AnyClass = abstract new (...args: any[]) => any;

/** The keys of `T` a fake may stand in for: its functions, and its classes by name. */
export type FakeableKeys<T> = {
  [K in keyof T]-?: T[K] extends AnyFunction | AnyClass ? K : never;
}[keyof T] &
  string;

/** A spy as `bun:test` makes it, typed as the function it stands in for. */
export type Spy<F> = F extends AnyFunction ? F & Mock<F> : F;

/** What `trial.mock` returns: each function's spy, by name. */
export type Spies<T> = { [K in FakeableKeys<T>]: Spy<T[K]> };

/** A stand-in typed as `T`, whose function members are spies. */
export type Faked<T> = T & { [K in FakeableKeys<T>]: Spy<T[K]> };

export type Routes = Record<string, RouteHandler>;

export type Trial<P extends Readonly<Record<string, string>> = Readonly<Record<string, string>>> = {
  /** The case's `input.json`, typed where it is read: `const input: { today: string } = trial.input`. `{}` without one. */
  // biome-ignore lint/suspicious/noExplicitAny: typed by the reader, as `JSON.parse` is.
  readonly input: any;
  /**
   * The built case folder: the data folder's `shared/`, or what the key's `shared` names of it,
   * and the case's `input/`, merged. The only place a trial reads `shared/`.
   */
  readonly dir: string;
  /** The trial's empty working folder, the run's `--cwd`. */
  readonly scratch: string;
  /** The code folder: your checkout, or the folder `--against` names. */
  readonly root: string;
  /**
   * The trial's parameters: each one `target.ts` declares, from its default, a dataset entry,
   * `--param` or `--vary`. Turn them into argv or a module to load; a value is always a string.
   */
  readonly params: P;
  /** A file of the case folder (`dir`), parsed as JSON. */
  // biome-ignore lint/suspicious/noExplicitAny: typed by the reader, as `JSON.parse` is.
  readJson<T = any>(name: string): T;
  /** A file of the case folder (`dir`), as text. */
  readText(name: string): string;
  /**
   * Replaces every function the module exports, as `jest.mock(path)` with no factory does, but a
   * function not faked throws when called instead of returning `undefined`, unless named in
   * `real`. Takes the imported module, not its path, so the fakes are typed. Classes stay real
   * unless faked by name. `name` is where the trial record keeps the fakes' calls,
   * `calls.{name}.{function}`; a name used twice is refused. Returns each function's `bun:test`
   * mock.
   */
  mock<M extends object>(
    name: string,
    module: M,
    fakes: { [K in FakeableKeys<M>]?: M[K] },
    options?: { real?: readonly string[] },
  ): Spies<M>;
  /**
   * A strict stand-in for an object a factory returns. `name` labels its refusals, and is where
   * the trial record keeps its calls; `fake`, then `fake2` and on, unless given.
   */
  fake<T extends object>(fakes: Partial<T>, options?: { name?: string }): Faked<T>;
  /** Answers the workflow's `fetch` from routes keyed `"{METHOD} {URL pattern}"`. */
  mockFetch: ((routes: Routes) => void) & {
    readonly requests: readonly HttpRequest[];
    /**
     * Lets this case's requests to one host, such as a live host its input names, through
     * to the real `fetch`, as `sandbox.network.code` does for every case. A host no route names; under the
     * lab's box, one the box's network reaches too, as it reaches only the dataset's.
     */
    allow(host: string): void;
  };
  /** Teardown, run after `evidence` even when the run fails, last given first. */
  cleanup(fn: () => unknown): void;
  /**
   * A precondition, in `setup`: what must hold before the workflow runs (the site answers, a name
   * is fresh). A falsy value or a throw errors the trial as the dataset's, code `precondition`, and
   * the workflow never runs; two in a row stop the run. Gives back what `check` returned.
   */
  require<T>(what: string, check: () => T | Promise<T>): Promise<T>;
};

export type TrialFolders = {
  dir: string;
  scratch: string;
  root: string;
  params: Record<string, string>;
};

export function makeTrial(folders: TrialFolders, mocks: Mocks, cleanups: (() => unknown)[]): Trial {
  const read = (name: string) => readFileSync(join(folders.dir, name), "utf8");
  const inputFile = join(folders.dir, "input.json");
  const input = existsSync(inputFile) ? JSON.parse(readFileSync(inputFile, "utf8")) : {};
  const state = shared();

  const http = (routes: Routes) => {
    if (!state.realFetch) {
      throw new Error("trial.mockFetch needs the lab's fetch preload: run the case with awf-lab");
    }
    const parsed = Object.entries(routes).map(([key, handler]) => parseRoute(key, handler));
    for (const route of parsed) {
      if (state.routes.some((each) => each.key === route.key)) {
        throw new Error(`trial.mockFetch: "${route.key}" is routed twice`);
      }
    }
    state.routes.push(...parsed);
  };
  Object.defineProperty(http, "requests", { get: () => state.requests });
  const allow = (host: string) => {
    if (!state.realFetch) {
      throw new Error(
        "trial.mockFetch.allow needs the lab's fetch preload: run the case with awf-lab",
      );
    }
    if (typeof host !== "string" || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host)) {
      throw new Error(
        `trial.mockFetch.allow takes a host name, such as tenant.example.com: got ${JSON.stringify(host)}`,
      );
    }
    if (state.routes.some((route) => route.hostname === host.toLowerCase())) {
      throw new Error(
        `trial.mockFetch.allow: ${host} has routes in this case, so it can't also go to the real fetch`,
      );
    }
    state.allowed.push(host.toLowerCase());
  };
  Object.assign(http, { allow });

  return {
    input,
    dir: folders.dir,
    scratch: folders.scratch,
    root: folders.root,
    params: Object.freeze({ ...folders.params }),
    readJson: (name) => JSON.parse(read(name)),
    readText: read,
    mock: (name, module, fakes, options) =>
      mocks.module(name, module, fakes as Record<string, unknown>, options) as never,
    fake: (fakes, options) => mocks.fake(fakes, options) as never,
    mockFetch: http as Trial["mockFetch"],
    cleanup: (fn) => {
      cleanups.push(fn);
    },
    require: (what, check) => {
      const checked = (async () => {
        if (state.phase !== "setup") {
          throw new CaseWiring(`trial.require("${what}") belongs in setup, not ${state.phase}`);
        }
        let value: Awaited<ReturnType<typeof check>>;
        try {
          value = await check();
        } catch (error) {
          throw failed(what, error instanceof Error ? error.message : String(error));
        }
        if (!value) throw failed(what);
        return value;
      })();
      // One not awaited still errors the trial, through `state.precondition`: never as an
      // unhandled rejection, which would end the process.
      checked.catch(() => {});
      return checked;
    },
  };

  function failed(what: string, message?: string): PreconditionFailed {
    const reason = `precondition "${what}" failed${message ? `: ${message}` : ""}`;
    state.precondition ??= reason;
    return new PreconditionFailed(reason);
  }
}

/** A precondition `trial.require` found failed. */
export class PreconditionFailed extends Error {}

/** `trial` used where it can't be: the dataset's to fix. */
export class CaseWiring extends Error {}
