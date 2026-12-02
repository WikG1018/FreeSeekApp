// The companion has a separate JS entry point from the main app. Match Android 10's WebView parser.
const fs = require('node:fs')
const path = require('node:path')
const { transformSync, buildSync } = require('esbuild')
const root = process.argv[2]
require('node:child_process').execFileSync(process.execPath,[
  path.join(path.dirname(require.resolve('binaryen')), 'bin', 'wasm-opt'),
  path.join(root,'v86-fallback.wasm'),'--enable-bulk-memory','--enable-bulk-memory-opt',
  '--enable-nontrapping-float-to-int','--llvm-memory-copy-fill-lowering',
  '--llvm-nontrapping-fptoint-lowering','--signext-lowering','--strip-debug','-o',path.join(root,'v86-legacy.wasm'),
])
buildSync({entryPoints:[path.join(__dirname,'polyfills.js')],outfile:path.join(root,'compat.js'),bundle:true,platform:'browser',format:'iife',target:'chrome74',minify:true,legalComments:'inline'})
for (const name of ['libv86.js','guest.js','start.js']) {
  const target = path.join(root,name)
  const input = fs.readFileSync(target,'utf8')
  fs.writeFileSync(target,transformSync(input, {sourcefile:name, target:'chrome74', legalComments:'inline', minifyWhitespace:true}).code)
}
