import { calc159 } from "./mod159"
export interface Node160 {
  id: number
  tag: string
  score: number
}

export type Formatter160 = (v: number) => string

export function calc160(x: number): number {
  const base: number = calc159(x) + 160
  return base
}

export function buildNode160(seed: number): Node160 {
  return { id: 160, tag: "large-160", score: calc160(seed) }
}
