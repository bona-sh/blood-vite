// Runs the parts of Vite that are written in Blood (engine/blood in the blood-vite repo, built to
// blood/engine.wasm). Calls are synchronous and reuse one block of memory, so nothing may keep a
// view of it. There is no JavaScript fallback: when Blood fails, so does what asked for it.
import fs from 'node:fs'
import path from 'node:path'
import { VITE_PACKAGE_DIR } from './constants'

interface Engine {
  memory: WebAssembly.Memory
  __wasm_call_ctors(): void
  blood_alloc(size: number, align: number): number
  blood_free(ptr: number, size: number): void
  vb_scan(...args: number[]): number
  vb_edits_start(...args: number[]): number
  vb_edit(...args: number[]): number
  vb_edits_pieces(...args: number[]): number
  vb_propagate(...args: number[]): number
}

let engine: Engine | undefined
let bytes: Buffer
let words: Uint32Array
let scratch = 0
let scratchSize = 0

function load(): Engine {
  const file = path.join(VITE_PACKAGE_DIR, 'blood/engine.wasm')
  let source: Buffer
  try {
    source = fs.readFileSync(file)
  } catch (cause) {
    throw new Error(`${file} is missing, install blood-vite again`, { cause })
  }
  const instance = new WebAssembly.Instance(new WebAssembly.Module(source))
  const loaded = instance.exports as unknown as Engine
  loaded.__wasm_call_ctors()
  scratch = scratchSize = 0
  return loaded
}

/** Memory for `size` bytes, 16-byte aligned. What the last call left there is gone. */
function reserve(engine: Engine, size: number): number {
  if (size > scratchSize) {
    if (scratch) engine.blood_free(scratch, scratchSize)
    scratchSize = Math.max(size, scratchSize * 2, 1 << 20)
    scratch = engine.blood_alloc(scratchSize, 16) >>> 0
    if (!scratch) throw new Error(`out of memory, ${size} bytes were needed`)
  }
  view(engine)
  return scratch
}

/** Growing the memory detaches the views. */
function view(engine: Engine) {
  if (bytes?.buffer !== engine.memory.buffer) {
    bytes = Buffer.from(engine.memory.buffer)
    words = new Uint32Array(engine.memory.buffer)
  }
}

const align = (n: number) => Math.ceil(n / 16) * 16

function enter<T>(name: string, run: (engine: Engine) => T): T {
  try {
    const answer = run((engine ??= load()))
    if (evidenceFile) recordEvidence(evidenceFile, name)
    return answer
  } catch (e) {
    // After a trap its memory cannot be trusted, so the next call starts afresh.
    engine = undefined
    throw new Error(`Blood engine failed (${name}): ${e.message}`, { cause: e })
  }
}

/**
 * One call into Blood. `run` gets the address of `inputSize` bytes to fill and, after them, of
 * room for `outWords` words. It answers how many words Blood wrote, or minus how many it needs.
 */
function call(
  name: string,
  inputSize: number,
  outWords: number,
  run: (engine: Engine, input: number, out: number, outWords: number) => number,
): Uint32Array {
  return enter(name, (engine) => {
    for (;;) {
      const input = reserve(engine, align(inputSize) + outWords * 4)
      const out = input + align(inputSize)
      const written = run(engine, input, out, outWords)
      if (written >= 0) {
        view(engine)
        return words.slice(out >> 2, (out >> 2) + written)
      }
      outWords = -written
    }
  })
}

// Reading process.env takes longer than most calls.
const evidenceFile = process.env.BLOOD_EVIDENCE
const recorded = new Set<string>()
/** Lets a test prove that Blood did the work: one line per process and kind of call. */
function recordEvidence(file: string, name: string) {
  if (recorded.has(name)) return
  recorded.add(name)
  fs.appendFileSync(file, `${process.pid} ${name}\n`)
}

// #region import analysis

const enum ImportType {
  static = 0,
  dynamic = 1,
  meta = 2,
}

export const enum ModuleFlag {
  hmr = 1,
  env = 2,
  selfAccepting = 4,
  partiallySelfAccepting = 8,
}

export const enum ImportFlag {
  /** a template literal without substitutions */
  plainTemplate = 1,
  viteIgnore = 2,
  isString = 4,
  /** of `import.meta`: what is given to its `hot.accept()` is not valid */
  invalidAccept = 8,
}

export interface ImportScan {
  /** ModuleFlag bits */
  flags: number
  /**
   * three words per import: ImportFlag bits, then the range inside a plain template literal or
   * the offset of what is not valid
   */
  imports: Uint32Array
  /** four words each: import index, 1 for acceptExports, start, end */
  accepted: Uint32Array
}

/** Everything import analysis reads out of the text of a module. */
export function scanImports(
  source: string,
  imports: readonly {
    type: string
    start: number
    end: number
    dynamicStart?: number
  }[],
): ImportScan {
  const n = imports.length
  const sourceSize = align(source.length * 3)
  const result = call(
    'scan',
    sourceSize + n * 16,
    1 + 3 * n + 64,
    (engine, input, out, outWords) => {
      // An unpaired surrogate becomes U+FFFD. That is one UTF-16 unit too, and nothing Blood
      // looks for, so the offsets it answers stay right.
      const size = bytes.write(source, input, 'utf8')
      const records = input + sourceSize
      let w = records >> 2
      for (const i of imports) {
        const isDynamic = i.type === 'dynamic'
        words[w++] = isDynamic
          ? ImportType.dynamic
          : i.type === 'import-meta'
            ? ImportType.meta
            : ImportType.static
        words[w++] = i.start
        words[w++] = i.end
        words[w++] = isDynamic ? i.dynamicStart! + 1 : 0
      }
      const isAscii = +(size === source.length)
      // prettier-ignore
      return engine.vb_scan(input, size, isAscii, records, n * 4, out, outWords)
    },
  )
  return {
    flags: result[0],
    imports: result.subarray(1, 1 + 3 * n),
    accepted: result.subarray(1 + 3 * n),
  }
}

const enum EditKind {
  prepend = 0,
  replace = 1,
  insert = 2,
  append = 3,
  remove = 4,
  /** a replace by nothing */
  clear = 5,
}

const isText = 0xffffffff
const lineEndRE = /\r\n?|[\n\u2028\u2029]/g

/** Memory in which Blood keeps what the edits of one text come down to. */
interface Block {
  engine: Engine
  at: number
  words: number
}

function newBlock(engine: Engine, words: number): Block {
  const at = engine.blood_alloc(words * 4, 16) >>> 0
  if (!at) throw new Error(`out of memory, ${words * 4} bytes were needed`)
  return { engine, at, words }
}

function growBlock(block: Block, words: number) {
  const { engine, at, words: before } = block
  Object.assign(block, newBlock(engine, Math.max(words, 2 * before)))
  view(engine)
  bytes.copyWithin(block.at, at, at + before * 4)
  engine.blood_free(at, before * 4)
}

function freeBlock({ engine: owner, at, words }: Block) {
  if (owner === engine) owner.blood_free(at, words * 4)
}

/** For edits that nobody asks the text of, because the transform failed. */
const abandoned = new FinalizationRegistry<Block>(freeBlock)

/** The part of MagicString that import analysis uses. */
export class TextEdits {
  private edits: {
    kind: EditKind
    start: number
    end: number
    text: string
  }[] = []
  private block: Block | undefined

  original: string

  constructor(original: string) {
    this.original = original
  }

  prepend(text: string): void {
    this.add(EditKind.prepend, 0, 0, text)
  }

  append(text: string): void {
    this.add(EditKind.append, 0, 0, text)
  }

  appendLeft(at: number, text: string): void {
    this.add(EditKind.insert, at, at, text)
  }

  /** Always `contentOnly`: text inserted before `start` stays. */
  overwrite(
    start: number,
    end: number,
    text: string,
    _options?: { contentOnly: true },
  ): void {
    if (!(start >= 0 && start < end && end <= this.original.length)) {
      throw new Error(`cannot overwrite the range ${start} to ${end}`)
    }
    this.add(text ? EditKind.replace : EditKind.clear, start, end, text)
  }

  remove(start: number, end: number): void {
    if (start !== end) this.add(EditKind.remove, start, end, '')
  }

  private add(kind: EditKind, start: number, end: number, text: string) {
    const refused = enter('edits', (engine) => {
      const block = this.open(engine)
      return this.tell(block, this.edits.push({ kind, start, end, text }) - 1)
    })
    // `import(import('./a.js'))` gets here, in Vite too.
    if (refused) throw this.refusal(refused)
  }

  /** The block with all edits so far in it. */
  private open(engine: Engine): Block {
    if (this.block?.engine !== engine) {
      this.close()
      const block = (this.block = newBlock(engine, 256))
      abandoned.register(this, block, this)
      engine.vb_edits_start(block.at, block.words, this.original.length)
      this.edits.forEach((_, i) => this.tell(block, i))
    }
    return this.block!
  }

  private close() {
    if (!this.block) return
    abandoned.unregister(this)
    freeBlock(this.block)
    this.block = undefined
  }

  /** Tells Blood about one edit. Answers where it needs a cut that cannot be made, if it does. */
  private tell(block: Block, i: number): Uint32Array | undefined {
    const { engine } = block
    const { kind, start, end } = this.edits[i]
    for (;;) {
      const out = reserve(engine, 12)
      // prettier-ignore
      const result = engine.vb_edit(block.at, block.words, kind, start, end, i, out, 3)
      if (result === 0) return
      view(engine)
      if (result > 0) return words.slice(out >> 2, (out >> 2) + result)
      growBlock(block, -result)
    }
  }

  /** The error of MagicString. */
  private refusal([at, start, end]: Uint32Array): Error {
    const { original } = this
    let line = 0
    let lineStart = 0
    for (const { 0: ending, index } of original.matchAll(lineEndRE)) {
      if (index + ending.length > at) break
      line++
      lineStart = index + ending.length
    }
    return new Error(
      `[MagicString] cannot split a chunk that has already been edited (${line}:${at - lineStart} – "${original.slice(start, end)}")`,
    )
  }

  toString(): string {
    const { original, edits } = this
    const result = call(
      'edits',
      0,
      2 * (3 * edits.length + 1),
      (engine, _, out, outWords) => {
        const block = this.open(engine)
        return engine.vb_edits_pieces(block.at, block.words, out, outWords)
      },
    )
    this.close()
    let code = ''
    for (let i = 0; i < result.length; i += 2) {
      const [a, b] = [result[i], result[i + 1]]
      code += a === isText ? edits[b].text : original.slice(a, b)
    }
    return code
  }
}

// #endregion

// #region HMR propagation

export const enum NodeFlag {
  notAnalyzed = 1,
  selfAccepting = 2,
  acceptsExports = 4,
}

export const enum EdgeFlag {
  accepts = 1,
  bindingsAccepted = 2,
}

export interface Propagation {
  /** one per root */
  roots: {
    deadEnd: boolean
    boundaries: { node: number; via: number; circular: boolean }[]
  }[]
  /**
   * What there is to log, in order. One node: it was not analyzed. More: they are an import
   * loop, first and last the same.
   */
  trace: number[][]
}

/**
 * Walks importers from `roots` to the modules that accept the update. The importers of node `i`
 * are `edges[offsets[i]]` to `edges[offsets[i + 1]]`, each a node index `<< 2` with EdgeFlag bits.
 */
export function propagate(
  roots: number[],
  flags: number[],
  offsets: number[],
  edges: number[],
  tracing: boolean,
): Propagation {
  const inputs = [roots, flags, offsets, edges]
  const inputWords = inputs.reduce((sum, input) => sum + input.length, 0)
  const result = call(
    'propagate',
    inputWords * 4,
    2 * roots.length + 3 * flags.length + 64,
    (engine, input, out, outWords) => {
      const args: number[] = []
      let at = input
      for (const list of inputs) {
        words.set(list, at >> 2)
        args.push(at, list.length)
        at += list.length * 4
      }
      return engine.vb_propagate(...args, +tracing, out, outWords)
    },
  )
  let at = 2 * roots.length
  const propagation: Propagation = { roots: [], trace: [] }
  for (let i = 0; i < roots.length; i++) {
    const boundaries = []
    for (let left = result[2 * i + 1]; left > 0; left--, at += 3) {
      boundaries.push({
        node: result[at],
        via: result[at + 1],
        circular: result[at + 2] === 1,
      })
    }
    propagation.roots.push({ deadEnd: result[2 * i] === 1, boundaries })
  }
  while (at < result.length) {
    const end = at + 1 + result[at]
    propagation.trace.push([...result.subarray(at + 1, end)])
    at = end
  }
  return propagation
}

// #endregion
