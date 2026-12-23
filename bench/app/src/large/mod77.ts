import { calc76 } from "./mod76"
export interface Node77 {
  id: number
  tag: string
  score: number
}

export type Formatter77 = (v: number) => string

export function calc77(x: number): number {
  const base: number = calc76(x) + 77
  return base
}

export function buildNode77(seed: number): Node77 {
  return { id: 77, tag: "large-77", score: calc77(seed) }
}
