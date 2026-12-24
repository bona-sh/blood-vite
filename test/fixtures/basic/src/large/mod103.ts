import { calc102 } from "./mod102"
export interface Node103 {
  id: number
  tag: string
  score: number
}

export type Formatter103 = (v: number) => string

export function calc103(x: number): number {
  const base: number = calc102(x) + 103
  return base
}

export function buildNode103(seed: number): Node103 {
  return { id: 103, tag: "large-103", score: calc103(seed) }
}
