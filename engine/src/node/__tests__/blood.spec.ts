// Blood against the JavaScript it replaced (bloodReference.ts), on generated input.
import MagicString from 'magic-string'
import { beforeAll, describe, expect, test } from 'vitest'
import {
  ImportFlag,
  ModuleFlag,
  TextEdits,
  propagate,
  scanImports,
} from '../blood'
import { initEsModuleLexer, parseWithEsModuleLexer } from '../es-module-lexer'
import { propagateUpdates } from '../server/hmr'
import { analyzeImports, propagateUpdate, setDebugLog } from './bloodReference'

let seed = 1
/** A number below `n`. The same ones in every run. */
const below = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return (seed >> 8) % n
}
const pick = <T>(list: readonly T[]): T => list[below(list.length)]
const times = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i))

const loneSurrogates = ['\ud800', '\udc00', '\udfff\ud83d']

describe('HMR propagation', () => {
  const graph = () => {
    const nodes = times(1 + below(9), (i): any => ({
      id: below(12) ? `m${i}` : null,
      url: `/${i}`,
      importers: new Set(),
      acceptedHmrDeps: new Set(),
      acceptedHmrExports: below(6)
        ? null
        : new Set(['a', 'b'].slice(0, below(3))),
      importedBindings: below(3) ? null : new Map(),
      isSelfAccepting: pick([false, false, false, true, undefined]),
    }))
    times(below(2 * nodes.length + 1), () => {
      const [importer, imported] = [pick(nodes), pick(nodes)]
      imported.importers.add(importer)
      if (!below(5)) importer.acceptedHmrDeps.add(imported)
      if (imported.id) {
        importer.importedBindings?.set(
          imported.id,
          new Set(['a', 'b', 'c'].slice(0, below(4))),
        )
      }
    })
    const roots = [...new Set([pick(nodes), pick(nodes)])]
    return roots.slice(0, 1 + below(2))
  }

  test('same boundaries, dead ends and debug log', () => {
    const seen = { boundaries: 0, deadEnds: 0, loops: 0, notAnalyzed: 0 }
    for (let i = 0; i < 40000; i++) {
      const roots = graph()
      const wantLog: string[] = []
      setDebugLog((m) => wantLog.push(m))
      const traversed = new Set<any>()
      const want = roots.map((root) => {
        const boundaries: any[] = []
        const hasDeadEnd = propagateUpdate(root, traversed, boundaries)
        return { hasDeadEnd, boundaries }
      })
      const log: string[] = []
      const got = propagateUpdates(roots, (m: string) => log.push(m))
      const plain = (result: typeof got) =>
        result.map((r) => [
          r.hasDeadEnd,
          ...r.boundaries.map(
            (b) =>
              `${b.boundary.url} ${b.acceptedVia.url} ${b.isWithinCircularImport}`,
          ),
        ])
      expect(plain(got)).toStrictEqual(plain(want as typeof got))
      expect(log).toStrictEqual(wantLog)
      for (const r of want) {
        seen.boundaries += r.boundaries.length
        seen.deadEnds += +r.hasDeadEnd
      }
      for (const m of log) {
        if (m.includes('circular')) seen.loops++
        else seen.notAnalyzed++
      }
    }
    // the graphs were worth walking
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(1000)
  })

  test('a chain deeper than the JavaScript stack, and a wide loop', () => {
    const node = (i: number): any => ({
      id: `${i}`,
      url: `/${i}`,
      importers: new Set(),
      acceptedHmrDeps: new Set(),
      isSelfAccepting: false,
    })
    const chain = times(100_000, node)
    chain.forEach((n, i) => i && chain[i - 1].importers.add(n))
    expect(propagateUpdates([chain[0]])[0].hasDeadEnd).toBe(true)
    chain.at(-1)!.isSelfAccepting = true
    chain[0].importers.add(chain.at(-1))
    chain.at(-1)!.importers.add(chain[0])
    const log: string[] = []
    const [result] = propagateUpdates([chain[1]], (m: string) => log.push(m))
    expect(result.boundaries[0].isWithinCircularImport).toBe(true)
    expect(log[0].split(' -> ').length).toBeGreaterThan(3)
  })
})

describe('import analysis', () => {
  beforeAll(() => initEsModuleLexer())

  const space = () =>
    pick(['', '', '', ' ', '\n', '\t', '\u00a0', '\u2003', '\ufeff', '\u3000'])
  const text = () =>
    pick(['./a', './b.js', 'é', '😀', '\u2028', '', ...loneSurrogates])
  const quoted = () => {
    const q = pick([`'`, `"`, '`'])
    return q + text().replace('\u2028', q === '`' ? '\u2028' : 'x') + q
  }
  const template = () =>
    pick([
      () => `\`${text()}\``,
      () => `\`${text()}\${x}\``,
      () => `\`${text()}\n\``,
      () => `\`$\{${text() && 'y'}}\``,
      () => `\`}\${'{'}\``,
    ])()
  const comment = () =>
    pick([
      '',
      '',
      '/* @vite-ignore */',
      '/*@vite-ignore*/',
      '/*\n@vite-ignore\u00a0*/',
      '/* @vite-ignored */',
      '/* é */',
    ])
  const deps = () =>
    pick([
      () => quoted(),
      () => `[${times(below(4), () => space() + quoted()).join(',')}]`,
      () => `[${quoted()}, ${pick(['x', '1', quoted()])}]`,
      () => '',
      () => '() => {}',
      () => template(),
    ])()
  const statement = () =>
    pick([
      () => `import ${quoted().replace(/`/g, `'`)}\n`,
      () => `import { a } from './x.js'\n`,
      () => `import(${space()}${comment()}${space()}${quoted()}${space()})\n`,
      () => `import(${space()}${comment()}${space()}${template()}${space()})\n`,
      () => `import(${comment()}foo + ${quoted()})\n`,
      () => `import('a' + 'b')\n`,
      () => `import.meta.env.X\n`,
      () => `import.meta.url\n`,
      () => `import.meta.hot\n`,
      () => `import.meta.hot.dispose(() => {})\n`,
      () =>
        `import.meta.hot${pick(['', '?'])}.accept${space()}(${space()}${deps()}${space()}, cb)\n`,
      () => `import.meta.hot.acceptExports(${space()}${deps()})\n`,
      () => `// ${text()}\n`,
      () => `const s = '${text().replace('\u2028', '')}'\n`,
    ])()

  test('same findings', () => {
    const seen = { errors: 0, urls: 0, exports: 0, plain: 0, ignored: 0 }
    let parsed = 0
    for (let i = 0; i < 40000; i++) {
      const source = times(1 + below(6), statement).join('')
      let imports
      try {
        imports = parseWithEsModuleLexer(source)[0]
      } catch {
        continue
      }
      parsed++
      const got = scanImports(source, imports)
      const want = analyzeImports(source, imports)
      want.imports.forEach((w, j) => {
        const [flags, from, to] = got.imports.subarray(j * 3)
        const invalidAt = flags & ImportFlag.invalidAccept ? from : undefined
        if (!w || 'invalidAt' in w) {
          expect([source, j, invalidAt]).toStrictEqual([source, j, w?.invalidAt])
          if (w) seen.errors++
          return
        }
        expect([
          source,
          flags & ImportFlag.plainTemplate ? source.slice(from, to) : undefined,
          !!(flags & ImportFlag.isString),
          !!(flags & ImportFlag.viteIgnore),
        ]).toStrictEqual([source, w.plain, w.isString, w.ignore])
        if (w.plain !== undefined) seen.plain++
        if (w.ignore) seen.ignored++
      })
      // The transform fails, so nothing else is used.
      if (want.imports.some((w) => w && 'invalidAt' in w)) continue
      const accepted = { urls: [] as any[], exports: new Set<string>() }
      for (let j = 0; j < got.accepted.length; j += 4) {
        const [, isExport, start, end] = got.accepted.subarray(j, j + 4)
        const url = source.slice(start + 1, end - 1)
        if (isExport) accepted.exports.add(url)
        else accepted.urls.push({ url, start, end })
      }
      expect([source, accepted]).toStrictEqual([
        source,
        { urls: want.acceptedUrls, exports: want.acceptedExports },
      ])
      expect([source, got.flags]).toStrictEqual([
        source,
        (want.hasHMR ? ModuleFlag.hmr : 0) |
          (want.hasEnv ? ModuleFlag.env : 0) |
          (want.isSelfAccepting ? ModuleFlag.selfAccepting : 0) |
          (want.isPartiallySelfAccepting
            ? ModuleFlag.partiallySelfAccepting
            : 0),
      ])
      seen.urls += want.acceptedUrls.length
      seen.exports += want.acceptedExports.size
    }
    expect(parsed).toBeGreaterThan(20000)
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(300)
  })

  test('edits like MagicString, unpaired surrogates and refusals included', () => {
    const lines = ['c\n', '\r', '\r\n', '\u2028', '\u2029']
    const seen = { edited: 0, refused: 0 }
    for (let i = 0; i < 40000; i++) {
      const original = times(4 + below(12), () =>
        pick(['ab', pick(lines), 'é', '😀', ...loneSurrogates]),
      ).join('')
      const newText = () =>
        pick(['', 'X', 'é"', ...loneSurrogates]) + below(100)
      const at = () => below(original.length + 1)
      const edits = times(below(9), () => {
        const [start, end] = [at(), at()].sort((a, b) => a - b)
        const text = below(4) ? newText() : ''
        return pick<(s: MagicString | TextEdits) => void>([
          (s) => s.prepend(text),
          (s) => s.append(text),
          (s) => s.appendLeft(start, text),
          (s) => s.appendLeft(end, text),
          (s) => s.remove(start, end),
          ...times(4, () => (s: MagicString | TextEdits) => {
            if (start < end) s.overwrite(start, end, text, { contentOnly: true })
          }),
        ])
      })
      // What each edit throws, then the text. An edit that is refused does not stop the next.
      const result = (s: MagicString | TextEdits) => [
        ...edits.map((edit) => {
          try {
            edit(s)
          } catch (e) {
            return e.message as string
          }
        }),
        s.toString(),
      ]
      const want = result(new MagicString(original))
      const s = new TextEdits(original)
      expect(result(s)).toStrictEqual(want)
      if (!(i % 100)) expect(s.toString()).toBe(want.at(-1))
      if (want.filter(Boolean).length > 1) seen.refused++
      else if (edits.length) seen.edited++
    }
    expect(seen.edited).toBeGreaterThan(10000)
    expect(seen.refused).toBeGreaterThan(1000)
  })

  // Each took from seconds to minutes when its time grew with the square of the size.
  test('many edits in any order take little time', { timeout: 5000 }, () => {
    const n = 200_000
    const s = new TextEdits('ab'.repeat(n))
    // 131071 has no factor in common with n, so every place comes once
    for (let i = 0; i < n; i++) {
      const at = 2 * ((i * 131_071) % n)
      s.overwrite(at, at + 1, 'x')
    }
    expect(s.toString()).toBe('xb'.repeat(n))
  })

  test('many accepted deps in a long module take little time', () => {
    const text = `// ${'é'.repeat(400_000)}\n`
    const accept = `import.meta.hot.accept(['./a', './b'], cb);\n`
    const source = text + accept.repeat(20_000)
    const imports = parseWithEsModuleLexer(source)[0]
    const start = performance.now()
    const { accepted } = scanImports(source, imports)
    expect(performance.now() - start).toBeLessThan(1500)
    expect(accepted.length).toBe(4 * 40_000)
    expect(source.slice(accepted.at(-2), accepted.at(-1))).toBe(`'./b'`)
  })

  test('nested dynamic imports in a long module take little time', () => {
    const nested = `import(/* é */ './a.js' + import('./b.js'));\n`
    const source = `// ${'é'.repeat(400_000)}\n${nested.repeat(20_000)}`
    const imports = parseWithEsModuleLexer(source)[0]
    const start = performance.now()
    scanImports(source, imports)
    expect(performance.now() - start).toBeLessThan(1500)
  })
})

test('a trap in Blood is a clear error, and the next call works', () => {
  // the only module says that number 99 imports it
  expect(() => propagate([0], [0], [0, 1], [99 << 2], false)).toThrow(
    'Blood engine failed (propagate): unreachable',
  )
  expect(propagate([0], [0], [0, 0], [], false).roots[0].deadEnd).toBe(true)
})
