#!/usr/bin/env node
// Test double of the OpenSSH client for scripts/_test_remote_browser.mjs.
// Understands the argv built by sshArgs() of scripts/remote-browser.mjs:
//   - reaches <host>:<-p> first (the fake "sshd" of the test), like ssh does;
//   - the identity file must exist; FAKE_SSH_DENY=1 refuses the key;
//   - -L 127.0.0.1:L:127.0.0.1:R listens on L and relays each connection to
//     127.0.0.1:R (the test machine plays the remote loopback), printing the
//     real ssh message when R does not answer;
//   - ExitOnForwardFailure: exits 255 when L is taken.
// It never reads the identity file's content.
import fs from 'node:fs';
import net from 'node:net';

const argv = process.argv.slice(2);
const opt = {};
let dest = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (['-F', '-i', '-p', '-L', '-o', '-l'].includes(a)) {
    const v = argv[++i];
    if (a === '-o') { const [k, ...r] = v.split('='); opt[`o:${k}`] = r.join('='); } else opt[a] = v;
  } else if (!a.startsWith('-')) dest = a;
}
const die = (msg) => { process.stderr.write(msg + '\n'); process.exit(255); };
const host = dest.split('@').pop();
const sshPort = Number(opt['-p'] || 22);

const probe = net.connect({ host, port: sshPort });
probe.setTimeout(3000, () => die(`ssh: connect to host ${host} port ${sshPort}: Connection timed out`));
probe.once('error', () => die(`ssh: connect to host ${host} port ${sshPort}: Connection refused`));
probe.once('connect', () => {
  probe.destroy();
  if (!fs.existsSync(opt['-i'])) die(`Warning: Identity file ${opt['-i']} not accessible: No such file or directory.\n${dest}: Permission denied (publickey).`);
  if (process.env.FAKE_SSH_DENY === '1') die(`${dest}: Permission denied (publickey).`);
  const [, lport, , rport] = opt['-L'].split(':');
  const srv = net.createServer((c) => {
    const up = net.connect({ host: '127.0.0.1', port: Number(rport) });
    up.once('connect', () => { c.pipe(up); up.pipe(c); });
    up.once('error', () => { process.stderr.write('channel 2: open failed: connect failed: Connection refused\n'); c.destroy(); });
    c.on('error', () => up.destroy());
  });
  srv.once('error', () => die(`bind [127.0.0.1]:${lport}: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: ${lport}\nCould not request local forwarding.`));
  srv.listen(Number(lport), '127.0.0.1');
});
