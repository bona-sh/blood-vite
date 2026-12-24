import { calc130 } from "./mod130"
export interface Node131 {
  id: number
  tag: string
  score: number
}

export type Formatter131 = (v: number) => string

export function calc131(x: number): number {
  const base: number = calc130(x) + 131
  return base
}

export function buildNode131(seed: number): Node131 {
  return { id: 131, tag: "large-131", score: calc131(seed) }
}
