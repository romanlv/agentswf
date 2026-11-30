// How long one liveness check takes: connect to a live socket and close, 1000 times in a row.
const path = `/tmp/awf-timing-${process.pid}.sock`;
const listener = Bun.listen({
  unix: path,
  socket: {
    data() {},
    open(s) {
      s.end();
    },
  },
});
const check = () =>
  new Promise<void>((resolve, reject) =>
    Bun.connect({
      unix: path,
      socket: {
        data() {},
        open(s) {
          s.end();
          resolve();
        },
        connectError(_s, e) {
          reject(e);
        },
      },
    }).catch(reject),
  );
const dead = `/tmp/awf-timing-dead-${process.pid}.sock`;
const times: number[] = [];
for (let i = 0; i < 1000; i++) {
  const t = performance.now();
  await check();
  times.push(performance.now() - t);
}
times.sort((a, b) => a - b);
const t = performance.now();
await Bun.connect({ unix: dead, socket: { data() {} } }).catch(() => {});
const missing = performance.now() - t;
console.log(
  `${process.platform}: live check median ${times[500]!.toFixed(3)} ms, p99 ${times[990]!.toFixed(3)} ms; missing socket ${missing.toFixed(3)} ms`,
);
listener.stop(true);

export {};
