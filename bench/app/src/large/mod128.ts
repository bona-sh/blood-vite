import { calc127 } from "./mod127"
export interface Node128 {
  id: number
  tag: string
  score: number
}

export type Formatter128 = (v: number) => string

export function calc128(x: number): number {
  const base: number = calc127(x) + 128
  return base
}

export function buildNode128(seed: number): Node128 {
  return { id: 128, tag: "large-128", score: calc128(seed) }
}
