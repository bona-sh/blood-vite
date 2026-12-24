# The native tools, for Blood

rolldown, oxc and lightningcss as a static library with a C ABI, and the Blood package `tools` that calls it. It only converts: what the tools decide stays in the tools, and what Vite decides in JavaScript is to be decided in Blood.

| | Version here | Vite 8.4.5 uses |
|---|---|---|
| rolldown, and its `viteResolvePlugin` | crates 1.5.1 | npm 1.5.1, tag `v1.5.1` |
| oxc | crates 0.163.0 | the same, in rolldown's `Cargo.lock` |
| oxc_resolver, oxc_sourcemap | crates 11.25.0 and 11.0.0 | the same |
| lightningcss | crate 1.0.0-alpha.72 | npm 1.33.0, published on the same day |
| es-module-lexer | none: oxc reads modules | npm 3.0.6 |
| Rust | 1.100.1 | the same, in rolldown's `rust-toolchain.toml` |

`Cargo.lock` started as rolldown's, and 276 of its 331 crates are the same version in both. The other 55 are this library, lightningcss and what they need, 18 of them another version of a crate that rolldown also has. One thing differs: rolldown builds with a patched `parking_lot_core`, and the crates.io one is used here.

## Build

You need rustup, cmake, clang and Blood 0.0.19. rustup gets the pinned Rust by itself.

```sh
native/rust/build.sh                    # about 4 minutes; PROFILE=quick for seconds after the first time
cd native/rust/blood && blood test
```

For Linux from a Mac it also needs [zig](https://ziglang.org/download/), for the C of mimalloc: `ZIG=/path/to/zig native/rust/build.sh x86_64-unknown-linux-gnu`, or `aarch64-unknown-linux-gnu`. Both go to `blood/lib/linux`: the last one built is the one that gets linked. The script refuses an archive without mimalloc in it, which is what the `ar` of macOS makes without a word.

Another Blood package uses it with `Dep { name: "tools", allow_ffi: true }`, and provides `tools.Native`. The calls:

| Blood | What it does | Vite's own |
|---|---|---|
| `Transformer.module` | TypeScript and JSX to JavaScript, with tsconfig, React Refresh and a source map; and/or the imports, exports and `import.meta` of the result | `transformWithOxc`, then es-module-lexer |
| `Transformer.modules` | the same for many files at once, on all cores | |
| `syntax_tree` | ESTree JSON, to read a config without running it | `parseSync` |
| `Resolver.resolve`, `.load` | resolving, and the modules made up for Node built-ins | `viteResolvePlugin` |
| `bundle` | rolldown, asking a Blood function to resolve, load and transform | `rolldown()` with plugins |
| `lightningcss` | for `css.transformer: 'lightningcss'` | `transform` |

A call can be made from any thread. It returns an owned value or fails with `tools.Failed`; a panic in Rust is a failure too.

## Is it the same as Vite?

`test/compare.mjs` runs the same input through Blood and through Vite 8.4.5 in Node:

```sh
npm ci --prefix native/rust/test
(cd native/rust/blood && blood build probe.main --release -o ../target/probe)
CORPUS=/path/to/transform-corpus node native/rust/test/compare.mjs
```

On macOS arm64, Linux arm64 and Linux x86-64 there are no differences in:

- 5012 transforms of the fixtures of `test/transform` and its corpus: code, map, tsconfig files, warnings, and for the 40 that fail, the message, place and frame
- the imports and exports of 5336 modules, against es-module-lexer
- 327 syntax trees, 469 resolves, 63 stylesheets
- the pre-bundled files of React, with the hook in `blood/probe/hook.blood`

Linux was Debian 13 in a container on a Mac, with the archives built on that Mac. The tests of the Blood package pass on macOS and Linux arm64. They did not run on x86-64: the Blood compiler does not start under Rosetta, so `probe` was built for x86-64 on arm64 and only the comparison ran. No real x86-64 machine and no glibc older than 2.41 was tried.

What to know when using it:

- **Positions are bytes** of the UTF-8 source, not UTF-16 units. A BOM counts, and Vite strips it first.
- **oxc is stricter than es-module-lexer.** `let a = ;` in a plain `.js` file is `Refused`, where Vite serves the file and lets the browser complain.
- es-module-lexer does not see the export in `@decorator export class A {}`. oxc does.
- `export *` and re-exports are listed as es-module-lexer lists them, and each import also has its names.
- **A stack overflow ends the process**, as it does in Vite. With 8 MB of stack it takes some 8,000 nested calls. A chain like `1+1+1..` gets to about 18,800 here and 84,000 in Vite, because the compiler gave the same function of oxc a larger frame.
- A resolver remembers what it read. Call `clear` when files come, go, or a package.json changes. The same for a transformer and tsconfig files.
- A trap in a bundle hook ends the process.

## What it costs

On an M4 Max with macOS, release build, from three runs of `test/bench.mjs` while other work kept the machine busy (load 23 to 26 on 16 cores). Each time is the best of 20 or 30 rounds, so read them as "about". The input is the 576 `.ts` and `.tsx` files of the corpus that Vite can transform, 5.7 KB on average.

| | Here | In Node, as Vite does it |
|---|---|---|
| a call that does nothing | under 1 ns | |
| transform, source map, imports and exports, per file | 66 to 74 us | 67 to 85 us |
| transform and source map, per file | 58 to 63 us | |
| transform only, per file | 44 to 47 us | |
| imports and exports of JavaScript, per file | 10 us | 7.5 to 9 us |
| all 576 files in one `modules` batch | 7 to 9 ms | |
| all 576 files, one call each from Blood's threads | 13 ms | |
| resolve a package, or a relative file, seen before | 1.1 us, 0.5 us | |
| syntax tree of a small config | 11 to 13 us | |
| the first transform of a process | 0.2 to 1.1 ms | |

The work is the same as in Node because the tools are the same: Blood saves starting Node, not transforming.

- **Start**: the library is linked in, so there is nothing to load. A program with it starts in 1.9 ms and an empty Blood program in 1.6 ms, both with the cost of starting them from Node.
- **Memory**: 1.9 MB for a program that has not used it yet, against 1.5 MB for the empty one. One thread that transforms all the files peaks at 17 MB, and at 20 MB after doing it 50 times, so nothing of size leaks. The bundler and many threads take more; that was not measured.
- **Size**: the archive is 38 MB on macOS, 58 MB for Linux arm64 and 60 MB for x86-64. The linker takes what is used: `bench`, which does not bundle, is 9.5 MB (8.2 and 9.3 MB on Linux), and `probe`, which uses everything, is 25.8 MB (20.6 and 23.6 MB). An empty Blood program is 0.1 MB.

```sh
(cd native/rust/blood && blood build bench.main --release -o ../target/bench)
CORPUS=/path/to/transform-corpus node native/rust/test/bench.mjs
```
