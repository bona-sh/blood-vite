import { calc23 } from "./mod23"
export interface Node24 {
  id: number
  tag: string
  score: number
}

export type Formatter24 = (v: number) => string

export function calc24(x: number): number {
  const base: number = calc23(x) + 24
  return base
}

export function buildNode24(seed: number): Node24 {
  return { id: 24, tag: "large-24", score: calc24(seed) }
}
