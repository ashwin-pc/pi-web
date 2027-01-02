/** Anchored Unix process-group leader. stdout is forwarded with a raw-byte
 * completion barrier; IPC and stdout have no cross-descriptor ordering guarantee.
 * The anchor never voluntarily exits, including on forwarding errors. */
export const processGuardian = String.raw`
const {spawn} = require('node:child_process');
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
setInterval(() => {}, 1000);
const send = value => { try { if (process.connected) process.send(value, () => {}); } catch {} };
let bytes = 0, writes = 0, ended = false, exit, final = false, broken = false;
const native = spawn(process.argv[1], JSON.parse(process.argv[2]), {stdio:['pipe', 'pipe', 'inherit']});
const finish = () => {
  if (!final && !broken && exit && ended && writes === 0) {
    final = true; send({type:'native-exit', ...exit, stdoutBytes:bytes});
  }
};
const forwardingFailure = () => {
  if (broken) return; broken = true;
  native.stdout.pause(); send({type:'native-stdio-error'});
};
process.stdout.on('error', forwardingFailure);
native.stdout.on('error', forwardingFailure);
native.stdout.on('data', chunk => {
  if (broken) return;
  bytes += chunk.length;
  if (!Number.isSafeInteger(bytes)) { forwardingFailure(); return; }
  writes++;
  try {
    const writable = process.stdout.write(chunk, error => {
      writes--; if (error) forwardingFailure(); else finish();
    });
    if (!writable) native.stdout.pause();
  } catch { writes--; forwardingFailure(); }
});
process.stdout.on('drain', () => { if (!broken) native.stdout.resume(); });
native.stdout.once('end', () => { ended = true; finish(); });
const exiting = value => {
  if (exit) return; exit = value;
  send({type:'native-exiting', ...value}); finish();
};
native.once('error', () => exiting({launchError:true}));
native.once('exit', (code, signal) => exiting({code, signal}));
process.stdin.pipe(native.stdin);
native.stdin.on('error', () => {});
process.stdin.on('error', () => {});
process.on('disconnect', () => { try { process.kill(-process.pid, 'SIGKILL'); } catch {} });
`;
