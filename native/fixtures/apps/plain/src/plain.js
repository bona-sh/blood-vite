// Plain JavaScript stays as it is, but for its imports.
import * as deep from '~lib/deep'
export * from './lib/one.mjs'
export { one as 'uno' } from "./lib/a b.ts"
const say = `import('./no.js')` // import './no.js'
export default () => [deep, say, /import '.\/x'/.test('')]
