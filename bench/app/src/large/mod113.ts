import { calc112 } from "./mod112"
export interface Node113 {
  id: number
  tag: string
  score: number
}

export type Formatter113 = (v: number) => string

export function calc113(x: number): number {
  const base: number = calc112(x) + 113
  return base
}

export function buildNode113(seed: number): Node113 {
  return { id: 113, tag: "large-113", score: calc113(seed) }
}
