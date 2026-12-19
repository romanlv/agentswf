/**
 * Runs one piece of work after another, beside whatever else the workflow does. `failure` rejects with the
 * first error, so that racing it fails the run, as awaiting the work would.
 */
export function inTurn() {
  const { promise: failure, reject } = Promise.withResolvers<never>();
  // Whoever awaits the work itself hears of its error there.
  failure.catch(() => {});
  let last: Promise<unknown> = Promise.resolve();
  return {
    failure,
    add<Done>(work: () => Promise<Done>): Promise<Done> {
      const done = last.then(work);
      last = done;
      done.catch(reject);
      return done;
    },
  };
}
