import { calc7 } from "./mod7"
export interface Node8 {
  id: number
  tag: string
  score: number
}

export type Formatter8 = (v: number) => string

export function calc8(x: number): number {
  const base: number = calc7(x) + 8
  return base
}

export function buildNode8(seed: number): Node8 {
  return { id: 8, tag: "large-8", score: calc8(seed) }
}
