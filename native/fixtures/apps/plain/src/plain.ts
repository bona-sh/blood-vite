import './page.css'
import type { Only } from './lib/deep'
import { uni, } from '/src/lib/ünï.ts'
import dir from "./index-dir"
import raw from './notes.txt?raw'
import png, * as all from './assets/hero.png'
import text from './notes.txt?url'
import big from '@/big.svg'
import icon from '/favicon.svg'
import css from './page.css?inline'
import { type Deep, Deep as D } from "~lib/deep/index.js"
export { value } from './hot.js'
import './self'

enum Level { Low, High = 'high' }
declare const __APP__: string
const other = './self'
const lazy = () => import('./lib/a b')
const dyn = () => import(/* @vite-ignore */ other)
const far = () => import('https://example.invalid/x.js')
const tpl = () => import(`./self.ts`)
export const all_: Only = [uni, dir, raw, png, all, text, big, icon, css, new D<Only>('x'), lazy, dyn, far, tpl, Level.High, __APP__, import.meta.env, import.meta.env.BUILD, import.meta.env?.MODE, "import.meta.env.DEV"].join()
export type { Deep }
