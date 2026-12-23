import { calc169 } from "./mod169"
export interface Node170 {
  id: number
  tag: string
  score: number
}

export type Formatter170 = (v: number) => string

export function calc170(x: number): number {
  const base: number = calc169(x) + 170
  return base
}

export function buildNode170(seed: number): Node170 {
  return { id: 170, tag: "large-170", score: calc170(seed) }
}
