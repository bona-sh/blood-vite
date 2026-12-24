import { calc86 } from "./mod86"
export interface Node87 {
  id: number
  tag: string
  score: number
}

export type Formatter87 = (v: number) => string

export function calc87(x: number): number {
  const base: number = calc86(x) + 87
  return base
}

export function buildNode87(seed: number): Node87 {
  return { id: 87, tag: "large-87", score: calc87(seed) }
}
