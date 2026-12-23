import { calc5 } from "./mod5"
export interface Node6 {
  id: number
  tag: string
  score: number
}

export type Formatter6 = (v: number) => string

export function calc6(x: number): number {
  const base: number = calc5(x) + 6
  return base
}

export function buildNode6(seed: number): Node6 {
  return { id: 6, tag: "large-6", score: calc6(seed) }
}
