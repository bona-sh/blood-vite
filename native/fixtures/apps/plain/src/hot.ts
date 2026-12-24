import { crlf } from './lib/crlf'
export let value: number = crlf
if (import.meta.hot) {
  import.meta.hot.accept(['./lib/crlf', './lib/ünï.ts'], ([m]) => { value = m?.crlf ?? value })
  import.meta.hot.dispose(() => {})
}
