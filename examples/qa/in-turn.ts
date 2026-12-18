/**
 * Runs one piece of work after another, beside whatever else the workflow does. `failure` rejects with the
 * first error, so that racing it fails the run, as awaiting the work would.
 */
export function inTurn() {
  const { promise: failure, reject } = Promise.withResolvers<never>();
  let last: Promise<void> = Promise.resolve();
  return {
    failure,
    add(work: () => Promise<void>) {
      last = last.then(work);
      last.catch(reject);
    },
  };
}
