import { calc188 } from "./mod188"
export interface Node189 {
  id: number
  tag: string
  score: number
}

export type Formatter189 = (v: number) => string

export function calc189(x: number): number {
  const base: number = calc188(x) + 189
  return base
}

export function buildNode189(seed: number): Node189 {
  return { id: 189, tag: "large-189", score: calc189(seed) }
}
