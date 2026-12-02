const host = {
  trace: value => { if (typeof FreeSeekJob.trace === 'function') FreeSeekJob.trace(value) },
  phase: value => FreeSeekJob.phase(value),
  log: value => { if (typeof FreeSeekJob.log === 'function') FreeSeekJob.log(value) },
  write: (offset, chunk) => FreeSeekJob.write(offset, chunk),
  done: length => FreeSeekJob.done(length),
  fail: reason => FreeSeekJob.fail(reason),
}
runFreeSeekJob(host, typeof WebAssembly.Tag !== 'function').catch(() => host.fail('guest-start-failed'))
