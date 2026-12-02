/* Runs in the signed companion's private WebView. Only the current job crosses the guest boundary. */
async function runFreeSeekJob(host, legacy = false) {
  const base = new URL('./', location.href).href
  const path = file => new URL(file, base).href
  const vm = new V86({
    wasm_path: path(legacy ? 'v86-legacy.wasm' : 'v86.wasm'),
    wasm_fallback_path: path(legacy ? 'v86-legacy.wasm' : 'v86-fallback.wasm'),
    bios: { url: path('seabios.bin') }, vga_bios: { url: path('vgabios.bin') },
    bzimage: { url: path('kernel.bin') }, initrd: { url: path('initrd.bin') },
    memory_size: 320 * 1024 * 1024, vga_memory_size: 512 * 1024,
    filesystem: { basefs: path('fs.json'), baseurl: path('base/') },
    cmdline: 'console=ttyS0 rdinit=/init loglevel=3 tsc=reliable random.trust_cpu=on panic=-1',
    disable_keyboard: true, disable_mouse: true, disable_speaker: true, disable_jit: false,
    autostart: false,
  })
  let buffer = '', ready = false, finished = false
  const fail = () => { if (!finished) { finished = true; vm.stop(); host.fail('guest-failed') } }
  const readResult = async () => {
    const result = await vm.read_file('/job/result.zip')
    if (!result?.length || result.length > 40 * 1024 * 1024) throw Error('output-limit')
    for (let pos = 0; pos < result.length; pos += 49152) {
      const bytes = result.subarray(pos, pos + 49152)
      let text = ''
      for (const byte of bytes) text += String.fromCharCode(byte)
      host.write(pos, btoa(text))
    }
    finished = true
    await vm.stop()
    host.done(result.length)
  }
  vm.add_listener('serial0-output-byte', byte => {
    if (byte === 13) return
    if (byte !== 10) { buffer = (buffer + String.fromCharCode(byte)).slice(-1800); return }
    const line = buffer
    buffer = ''
    if (line.startsWith('FREESEEK_LOG ')) {
      try { host.log(new TextDecoder().decode(Uint8Array.from(atob(line.slice(13)),c=>c.charCodeAt(0)))) } catch { }
      return
    }
    if (/^FREESEEK_PHASE (packages|testing|executing|writing)$/.test(line)) { host.phase(line.slice(15)); return }
    if (host.trace) host.trace(line)
    if (line === 'FREESEEK_GUEST_READY' && !ready) {
      ready = true
      host.phase('running')
      ;(async () => {
        const res = await fetch(path('request.zip'))
        if (!res.ok) throw Error('missing-input')
        await vm.create_file('/job/request.zip', new Uint8Array(await res.arrayBuffer()))
        await vm.create_file('/job/entropy', crypto.getRandomValues(new Uint8Array(64)))
        await vm.create_file('/job/go', new Uint8Array([1]))
      })().catch(fail)
    }
    if (line === 'FREESEEK_JOB_FINISHED' && ready && !finished) readResult().catch(fail)
    if (line.includes('FS_BOOT_FAILED') || line.includes('Kernel panic')) fail()
  })
  vm.add_listener('emulator-ready', () => vm.run())
}
