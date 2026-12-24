import { calc125 } from "./mod125"
export interface Node126 {
  id: number
  tag: string
  score: number
}

export type Formatter126 = (v: number) => string

export function calc126(x: number): number {
  const base: number = calc125(x) + 126
  return base
}

export function buildNode126(seed: number): Node126 {
  return { id: 126, tag: "large-126", score: calc126(seed) }
}
