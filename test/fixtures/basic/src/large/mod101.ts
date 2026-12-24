import { calc100 } from "./mod100"
export interface Node101 {
  id: number
  tag: string
  score: number
}

export type Formatter101 = (v: number) => string

export function calc101(x: number): number {
  const base: number = calc100(x) + 101
  return base
}

export function buildNode101(seed: number): Node101 {
  return { id: 101, tag: "large-101", score: calc101(seed) }
}
