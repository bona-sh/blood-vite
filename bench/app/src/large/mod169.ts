import { calc168 } from "./mod168"
export interface Node169 {
  id: number
  tag: string
  score: number
}

export type Formatter169 = (v: number) => string

export function calc169(x: number): number {
  const base: number = calc168(x) + 169
  return base
}

export function buildNode169(seed: number): Node169 {
  return { id: 169, tag: "large-169", score: calc169(seed) }
}
