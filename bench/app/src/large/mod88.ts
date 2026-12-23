import { calc87 } from "./mod87"
export interface Node88 {
  id: number
  tag: string
  score: number
}

export type Formatter88 = (v: number) => string

export function calc88(x: number): number {
  const base: number = calc87(x) + 88
  return base
}

export function buildNode88(seed: number): Node88 {
  return { id: 88, tag: "large-88", score: calc88(seed) }
}
