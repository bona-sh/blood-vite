import { calc24 } from "./mod24"
export interface Node25 {
  id: number
  tag: string
  score: number
}

export type Formatter25 = (v: number) => string

export function calc25(x: number): number {
  const base: number = calc24(x) + 25
  return base
}

export function buildNode25(seed: number): Node25 {
  return { id: 25, tag: "large-25", score: calc25(seed) }
}
