// Rspack expands a standalone import.meta.url into the build machine's file URL.
// QuickJS receives its WASM URL from the app. Preserve new URL(..., import.meta.url)
// so Rspack still emits the WASM assets for both versions of the browser runtime.
module.exports = function quickJsBrowserBase(source) {
  return source.replace(/=\s*import\.meta\.url\b/g, '=self.location.href')
}
