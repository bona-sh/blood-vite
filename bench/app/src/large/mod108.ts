import { calc107 } from "./mod107"
export interface Node108 {
  id: number
  tag: string
  score: number
}

export type Formatter108 = (v: number) => string

export function calc108(x: number): number {
  const base: number = calc107(x) + 108
  return base
}

export function buildNode108(seed: number): Node108 {
  return { id: 108, tag: "large-108", score: calc108(seed) }
}
