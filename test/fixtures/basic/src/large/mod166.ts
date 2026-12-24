import { calc165 } from "./mod165"
export interface Node166 {
  id: number
  tag: string
  score: number
}

export type Formatter166 = (v: number) => string

export function calc166(x: number): number {
  const base: number = calc165(x) + 166
  return base
}

export function buildNode166(seed: number): Node166 {
  return { id: 166, tag: "large-166", score: calc166(seed) }
}
