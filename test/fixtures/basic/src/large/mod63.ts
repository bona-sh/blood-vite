import { calc62 } from "./mod62"
export interface Node63 {
  id: number
  tag: string
  score: number
}

export type Formatter63 = (v: number) => string

export function calc63(x: number): number {
  const base: number = calc62(x) + 63
  return base
}

export function buildNode63(seed: number): Node63 {
  return { id: 63, tag: "large-63", score: calc63(seed) }
}
