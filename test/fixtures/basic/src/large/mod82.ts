import { calc81 } from "./mod81"
export interface Node82 {
  id: number
  tag: string
  score: number
}

export type Formatter82 = (v: number) => string

export function calc82(x: number): number {
  const base: number = calc81(x) + 82
  return base
}

export function buildNode82(seed: number): Node82 {
  return { id: 82, tag: "large-82", score: calc82(seed) }
}
