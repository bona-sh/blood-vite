import { calc58 } from "./mod58"
export interface Node59 {
  id: number
  tag: string
  score: number
}

export type Formatter59 = (v: number) => string

export function calc59(x: number): number {
  const base: number = calc58(x) + 59
  return base
}

export function buildNode59(seed: number): Node59 {
  return { id: 59, tag: "large-59", score: calc59(seed) }
}
