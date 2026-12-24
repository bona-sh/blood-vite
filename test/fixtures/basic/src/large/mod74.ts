import { calc73 } from "./mod73"
export interface Node74 {
  id: number
  tag: string
  score: number
}

export type Formatter74 = (v: number) => string

export function calc74(x: number): number {
  const base: number = calc73(x) + 74
  return base
}

export function buildNode74(seed: number): Node74 {
  return { id: 74, tag: "large-74", score: calc74(seed) }
}
