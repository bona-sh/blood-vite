import { calc2 } from "./mod2"
export interface Node3 {
  id: number
  tag: string
  score: number
}

export type Formatter3 = (v: number) => string

export function calc3(x: number): number {
  const base: number = calc2(x) + 3
  return base
}

export function buildNode3(seed: number): Node3 {
  return { id: 3, tag: "large-3", score: calc3(seed) }
}
