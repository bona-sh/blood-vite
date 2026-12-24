import { calc90 } from "./mod90"
export interface Node91 {
  id: number
  tag: string
  score: number
}

export type Formatter91 = (v: number) => string

export function calc91(x: number): number {
  const base: number = calc90(x) + 91
  return base
}

export function buildNode91(seed: number): Node91 {
  return { id: 91, tag: "large-91", score: calc91(seed) }
}
