import { calc133 } from "./mod133"
export interface Node134 {
  id: number
  tag: string
  score: number
}

export type Formatter134 = (v: number) => string

export function calc134(x: number): number {
  const base: number = calc133(x) + 134
  return base
}

export function buildNode134(seed: number): Node134 {
  return { id: 134, tag: "large-134", score: calc134(seed) }
}
