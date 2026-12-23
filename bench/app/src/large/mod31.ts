import { calc30 } from "./mod30"
export interface Node31 {
  id: number
  tag: string
  score: number
}

export type Formatter31 = (v: number) => string

export function calc31(x: number): number {
  const base: number = calc30(x) + 31
  return base
}

export function buildNode31(seed: number): Node31 {
  return { id: 31, tag: "large-31", score: calc31(seed) }
}
