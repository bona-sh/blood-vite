import { calc49 } from "./mod49"
export interface Node50 {
  id: number
  tag: string
  score: number
}

export type Formatter50 = (v: number) => string

export function calc50(x: number): number {
  const base: number = calc49(x) + 50
  return base
}

export function buildNode50(seed: number): Node50 {
  return { id: 50, tag: "large-50", score: calc50(seed) }
}
