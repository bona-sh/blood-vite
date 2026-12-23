import { calc36 } from "./mod36"
export interface Node37 {
  id: number
  tag: string
  score: number
}

export type Formatter37 = (v: number) => string

export function calc37(x: number): number {
  const base: number = calc36(x) + 37
  return base
}

export function buildNode37(seed: number): Node37 {
  return { id: 37, tag: "large-37", score: calc37(seed) }
}
