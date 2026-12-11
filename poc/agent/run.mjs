// Drives the spike. Build first:
//   cargo build --release   (with CARGO_TARGET_DIR=D:\passage-target)
//   node run.mjs
// Starts and stops only its own processes. Writes nothing to the registry.
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EXE = `${process.env.CARGO_TARGET_DIR || 'D:\\passage-target'}\\release\\agent-spike.exe`;

function ask(what) {
  const { status, stdout, stderr } = spawnSync(EXE, ['ask', what], { encoding: 'utf8', timeout: 5000 });
  if (status !== 0) return { reachable: false, error: stderr.trim() };
  const fields = Object.fromEntries(stdout.trim().split(' ').map((pair) => pair.split('=')));
  return { reachable: true, ...fields };
}
const taskkill = (...args) => spawnSync('taskkill', args, { encoding: 'utf8' });

if (ask('status').reachable) throw new Error('an agent is already running');

for (const [label, how, flags] of [
  ['window killed (a crash)', [], ['/F']],
  ['window and its child processes killed', [], ['/T', '/F']],
  ['started through a launcher, whole tree killed', ['launcher'], ['/T', '/F']],
]) {
  const window = spawn(EXE, ['window', ...how], { stdio: 'ignore' });
  await sleep(800);
  const before = ask('status');
  taskkill('/PID', String(window.pid), ...flags);
  await sleep(1500);
  const after = ask('status');
  console.log(JSON.stringify({
    case: label,
    startedOk: before.reachable,
    survived: after.reachable && after.pid === before.pid,
    keptWorking: after.reachable && Number(after.done) > Number(before.done),
    answeredByTheAgent: after.reachable && after['server-pid'] === after.pid,
    keepingAwakeAccepted: before['keeping-awake'],
  }));

  if (after.reachable) {
    const second = spawnSync(EXE, ['agent'], { encoding: 'utf8', timeout: 5000 });
    // Reading the pipe's permissions back, as the current user.
    const acl = spawnSync('powershell', ['-NoProfile', '-Command',
      "$p = New-Object IO.Pipes.NamedPipeClientStream('.', 'passage-spike', 'InOut'); $p.Connect(2000); " +
      "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
      "$r = $p.GetAccessControl().GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]); " +
      "'entries=' + $r.Count + ' onlyMe=' + (@($r | Where-Object { $_.IdentityReference.Value -ne $me }).Count -eq 0); $p.Dispose()"],
      { encoding: 'utf8', timeout: 20000 });
    const power = spawnSync('powercfg', ['/requests'], { encoding: 'utf8' });
    console.log(JSON.stringify({
      secondAgentRefused: second.status === 1,
      secondAgentError: second.stderr.trim(),
      pipeAccess: acl.stdout.trim() || acl.stderr.trim().split('\n')[0],
      powercfg: power.status === 0 ? 'listed' : 'needs an administrator',
    }));
    const quit = ask('quit');
    await sleep(500);
    console.log(JSON.stringify({ quitStopsIt: quit.reachable && !ask('status').reachable }));
  }
}
