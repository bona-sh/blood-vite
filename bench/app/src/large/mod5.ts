import { calc4 } from "./mod4"
export interface Node5 {
  id: number
  tag: string
  score: number
}

export type Formatter5 = (v: number) => string

export function calc5(x: number): number {
  const base: number = calc4(x) + 5
  return base
}

export function buildNode5(seed: number): Node5 {
  return { id: 5, tag: "large-5", score: calc5(seed) }
}
