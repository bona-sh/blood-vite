import { calc10 } from "./mod10"
export interface Node11 {
  id: number
  tag: string
  score: number
}

export type Formatter11 = (v: number) => string

export function calc11(x: number): number {
  const base: number = calc10(x) + 11
  return base
}

export function buildNode11(seed: number): Node11 {
  return { id: 11, tag: "large-11", score: calc11(seed) }
}
