import { calc72 } from "./mod72"
export interface Node73 {
  id: number
  tag: string
  score: number
}

export type Formatter73 = (v: number) => string

export function calc73(x: number): number {
  const base: number = calc72(x) + 73
  return base
}

export function buildNode73(seed: number): Node73 {
  return { id: 73, tag: "large-73", score: calc73(seed) }
}
