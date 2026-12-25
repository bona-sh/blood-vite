# Notices

`src/diagnostics.rs` (`to_binding_error`) and `src/transform.rs` (the tsconfig cache and the order it is used in) follow code of [rolldown](https://github.com/rolldown/rolldown) v1.5.1, and `src/options.rs` its option names. `blood/probe/hook.blood` follows `rolldownDepPlugin.ts` of [Vite](https://github.com/vitejs/vite) v8.4.5, whose notice is in [`packages/blood-vite/NOTICE.md`](../../packages/blood-vite/NOTICE.md).

The built library also contains rolldown, oxc, oxc_resolver (MIT), lightningcss (MPL-2.0), mimalloc (MIT), grass_compiler (MIT), and the crates they need, all listed in `Cargo.lock`. The licenses of all bundled crates are shipped in `LICENSES.txt` alongside this notice.

## rolldown

MIT License

Copyright (c) 2024-present VoidZero Inc. & Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
