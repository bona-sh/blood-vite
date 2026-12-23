import { calc82 } from "./mod82"
export interface Node83 {
  id: number
  tag: string
  score: number
}

export type Formatter83 = (v: number) => string

export function calc83(x: number): number {
  const base: number = calc82(x) + 83
  return base
}

export function buildNode83(seed: number): Node83 {
  return { id: 83, tag: "large-83", score: calc83(seed) }
}
