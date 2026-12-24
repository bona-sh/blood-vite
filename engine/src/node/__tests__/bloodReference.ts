// Vite 8.4.5's own code that Blood replaced, copied from server/hmr.ts and
// plugins/importAnalysis.ts. blood.spec.ts compares Blood with it.
/* eslint-disable */
import colors from 'picocolors'
import type { PropagationBoundary } from '../server/hmr'
import type { EnvironmentModuleNode } from '../server/moduleGraph'

type HasDeadEnd = string | boolean

let debugLog: (message: string) => void = () => {}
export function setDebugLog(log: (message: string) => void): void {
  debugLog = log
}

function areAllImportsAccepted(
  importedBindings: Set<string>,
  acceptedExports: Set<string>,
) {
  for (const binding of importedBindings) {
    if (!acceptedExports.has(binding)) {
      return false
    }
  }
  return true
}

export function propagateUpdate(
  node: EnvironmentModuleNode,
  traversedModules: Set<EnvironmentModuleNode>,
  boundaries: PropagationBoundary[],
  currentChain: EnvironmentModuleNode[] = [node],
): HasDeadEnd {
  if (traversedModules.has(node)) {
    return false
  }
  traversedModules.add(node)

  // #7561
  // if the imports of `node` have not been analyzed, then `node` has not
  // been loaded in the browser and we should stop propagation.
  if (node.id && node.isSelfAccepting === undefined) {
    debugLog(
      `[propagate update] stop propagation because not analyzed: ${colors.dim(
        node.id,
      )}`,
    )
    return false
  }

  if (node.isSelfAccepting) {
    // isSelfAccepting is only true for js and css
    const boundary = node as EnvironmentModuleNode & { type: 'js' | 'css' }
    boundaries.push({
      boundary,
      acceptedVia: boundary,
      isWithinCircularImport: isNodeWithinCircularImports(node, currentChain),
    })
    return false
  }

  // A partially accepted module with no importers is considered self accepting,
  // because the deal is "there are parts of myself I can't self accept if they
  // are used outside of me".
  // Also, the imported module (this one) must be updated before the importers,
  // so that they do get the fresh imported module when/if they are reloaded.
  if (node.acceptedHmrExports) {
    // acceptedHmrExports is only true for js and css
    const boundary = node as EnvironmentModuleNode & { type: 'js' | 'css' }
    boundaries.push({
      boundary,
      acceptedVia: boundary,
      isWithinCircularImport: isNodeWithinCircularImports(node, currentChain),
    })
  } else {
    if (!node.importers.size) {
      return true
    }
  }

  for (const importer of node.importers) {
    const subChain = [...currentChain, importer]

    if (importer.acceptedHmrDeps.has(node)) {
      // acceptedHmrDeps has value only for js and css
      const boundary = importer as EnvironmentModuleNode & {
        type: 'js' | 'css'
      }
      boundaries.push({
        boundary,
        acceptedVia: node,
        isWithinCircularImport: isNodeWithinCircularImports(importer, subChain),
      })
      continue
    }

    if (node.id && node.acceptedHmrExports && importer.importedBindings) {
      const importedBindingsFromNode = importer.importedBindings.get(node.id)
      if (
        importedBindingsFromNode &&
        areAllImportsAccepted(importedBindingsFromNode, node.acceptedHmrExports)
      ) {
        continue
      }
    }

    if (
      !currentChain.includes(importer) &&
      propagateUpdate(importer, traversedModules, boundaries, subChain)
    ) {
      return true
    }
  }
  return false
}

function isNodeWithinCircularImports(
  node: EnvironmentModuleNode,
  nodeChain: EnvironmentModuleNode[],
  currentChain: EnvironmentModuleNode[] = [node],
  traversedModules = new Set<EnvironmentModuleNode>(),
): boolean {
  // To help visualize how each parameter works, imagine this import graph:
  //
  // A -> B -> C -> ACCEPTED -> D -> E -> NODE
  //      ^--------------------------|
  //
  // ACCEPTED: the node that accepts HMR. the `node` parameter.
  // NODE    : the initial node that triggered this HMR.
  //
  // This function will return true in the above graph, which:
  // `node`         : ACCEPTED
  // `nodeChain`    : [NODE, E, D, ACCEPTED]
  // `currentChain` : [ACCEPTED, C, B]
  //
  // It works by checking if any `node` importers are within `nodeChain`, which
  // means there's an import loop with a HMR-accepted module in it.

  if (traversedModules.has(node)) {
    return false
  }
  traversedModules.add(node)

  for (const importer of node.importers) {
    // Node may import itself which is safe
    if (importer === node) continue

    // Check circular imports
    const importerIndex = nodeChain.indexOf(importer)
    if (importerIndex > -1) {
      // Log extra debug information so users can fix and remove the circular imports
      {
        // Following explanation above:
        // `importer`                    : E
        // `currentChain` reversed       : [B, C, ACCEPTED]
        // `nodeChain` sliced & reversed : [D, E]
        // Combined                      : [E, B, C, ACCEPTED, D, E]
        const importChain = [
          importer,
          ...currentChain.toReversed(),
          ...nodeChain.slice(importerIndex, -1).reverse(),
        ]
        debugLog(
          colors.yellow(`circular imports detected: `) +
            importChain.map((m) => colors.dim(m.url)).join(' -> '),
        )
      }
      return true
    }

    // Continue recursively
    if (!currentChain.includes(importer)) {
      const result = isNodeWithinCircularImports(
        importer,
        nodeChain,
        [...currentChain, importer],
        traversedModules,
      )
      if (result) return result
    }
  }
  return false
}

const whitespaceRE = /\s/

const enum LexerState {
  inCall,
  inSingleQuoteString,
  inDoubleQuoteString,
  inTemplateString,
  inArray,
}

function lexAcceptedHmrDeps(
  code: string,
  start: number,
  urls: Set<{ url: string; start: number; end: number }>,
): boolean {
  let state: LexerState = LexerState.inCall
  // the state can only be 2 levels deep so no need for a stack
  let prevState: LexerState = LexerState.inCall
  let currentDep: string = ''

  function addDep(index: number) {
    urls.add({
      url: currentDep,
      start: index - currentDep.length - 1,
      end: index + 1,
    })
    currentDep = ''
  }

  for (let i = start; i < code.length; i++) {
    const char = code.charAt(i)
    switch (state) {
      case LexerState.inCall:
      case LexerState.inArray:
        if (char === `'`) {
          prevState = state
          state = LexerState.inSingleQuoteString
        } else if (char === `"`) {
          prevState = state
          state = LexerState.inDoubleQuoteString
        } else if (char === '`') {
          prevState = state
          state = LexerState.inTemplateString
        } else if (whitespaceRE.test(char)) {
          continue
        } else {
          if (state === LexerState.inCall) {
            if (char === `[`) {
              state = LexerState.inArray
            } else {
              // reaching here means the first arg is neither a string literal
              // nor an Array literal (direct callback) or there is no arg
              // in both case this indicates a self-accepting module
              return true // done
            }
          } else {
            if (char === `]`) {
              return false // done
            } else if (char === ',') {
              continue
            } else {
              error(i)
            }
          }
        }
        break
      case LexerState.inSingleQuoteString:
        if (char === `'`) {
          addDep(i)
          if (prevState === LexerState.inCall) {
            // accept('foo', ...)
            return false
          } else {
            state = prevState
          }
        } else {
          currentDep += char
        }
        break
      case LexerState.inDoubleQuoteString:
        if (char === `"`) {
          addDep(i)
          if (prevState === LexerState.inCall) {
            // accept('foo', ...)
            return false
          } else {
            state = prevState
          }
        } else {
          currentDep += char
        }
        break
      case LexerState.inTemplateString:
        if (char === '`') {
          addDep(i)
          if (prevState === LexerState.inCall) {
            // accept('foo', ...)
            return false
          } else {
            state = prevState
          }
        } else if (char === '$' && code.charAt(i + 1) === '{') {
          error(i)
        } else {
          currentDep += char
        }
        break
      default:
        throw new Error('unknown import.meta.hot lexer state')
    }
  }
  return false
}

function lexAcceptedHmrExports(
  code: string,
  start: number,
  exportNames: Set<string>,
): boolean {
  const urls = new Set<{ url: string; start: number; end: number }>()
  lexAcceptedHmrDeps(code, start, urls)
  for (const { url } of urls) {
    exportNames.add(url)
  }
  return urls.size > 0
}

function error(pos: number) {
  throw Object.assign(new Error('invalid accept'), { pos })
}

const hasViteIgnoreRE = /\/\*\s*@vite-ignore\s*\*\//
const urlIsStringRE = /^(?:'.*'|".*"|`.*`)$/
const templateLiteralRE = /^\s*`(.*)`\s*$/

/** What the first half of the loop over `imports` found out, without the resolving. */
export function analyzeImports(source: string, imports: readonly any[]) {
  const found = {
    hasHMR: false,
    hasEnv: false,
    isSelfAccepting: false,
    isPartiallySelfAccepting: false,
    acceptedUrls: [] as { url: string; start: number; end: number }[],
    acceptedExports: new Set<string>(),
    imports: [] as (
      | undefined
      | { invalidAt: number }
      | { plain?: string; isString: boolean; ignore: boolean }
    )[],
  }
  for (const i of imports) {
    const { start, end } = i
    const rawUrl = source.slice(start, end)
    if (i.type === 'import-meta') {
      const index = found.imports.push(undefined) - 1
      const prop = source.slice(end, end + 4)
      if (prop === '.hot') {
        found.hasHMR = true
        const endHot = end + 4 + (source[end + 4] === '?' ? 1 : 0)
        if (source.slice(endHot, endHot + 7) !== '.accept') continue
        // In Vite an error here fails the callback for this import, the others go on.
        try {
          if (source.slice(endHot, endHot + 14) === '.acceptExports') {
            const from = source.indexOf('(', endHot + 14) + 1
            lexAcceptedHmrExports(source, from, found.acceptedExports)
            found.isPartiallySelfAccepting = true
          } else {
            const urls = new Set<any>()
            const from = source.indexOf('(', endHot + 7) + 1
            if (lexAcceptedHmrDeps(source, from, urls)) {
              found.isSelfAccepting = true
            }
            found.acceptedUrls.push(...urls)
          }
        } catch (e) {
          found.imports[index] = { invalidAt: e.pos }
        }
      } else if (prop === '.env') {
        found.hasEnv = true
      }
      continue
    }
    let plain: string | undefined
    if (
      templateLiteralRE.test(rawUrl) &&
      !(rawUrl.includes('${') && rawUrl.includes('}'))
    ) {
      plain = rawUrl.replace(templateLiteralRE, '$1')
    }
    found.imports.push({
      plain,
      isString: urlIsStringRE.test(rawUrl),
      ignore:
        i.type === 'dynamic' &&
        hasViteIgnoreRE.test(source.slice(i.dynamicStart + 1, end)),
    })
  }
  return found
}
