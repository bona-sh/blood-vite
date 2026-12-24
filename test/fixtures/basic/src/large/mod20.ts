import { calc19 } from "./mod19"
export interface Node20 {
  id: number
  tag: string
  score: number
}

export type Formatter20 = (v: number) => string

export function calc20(x: number): number {
  const base: number = calc19(x) + 20
  return base
}

export function buildNode20(seed: number): Node20 {
  return { id: 20, tag: "large-20", score: calc20(seed) }
}
