import { calc85 } from "./mod85"
export interface Node86 {
  id: number
  tag: string
  score: number
}

export type Formatter86 = (v: number) => string

export function calc86(x: number): number {
  const base: number = calc85(x) + 86
  return base
}

export function buildNode86(seed: number): Node86 {
  return { id: 86, tag: "large-86", score: calc86(seed) }
}
