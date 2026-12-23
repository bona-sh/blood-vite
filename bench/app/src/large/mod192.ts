import { calc191 } from "./mod191"
export interface Node192 {
  id: number
  tag: string
  score: number
}

export type Formatter192 = (v: number) => string

export function calc192(x: number): number {
  const base: number = calc191(x) + 192
  return base
}

export function buildNode192(seed: number): Node192 {
  return { id: 192, tag: "large-192", score: calc192(seed) }
}
