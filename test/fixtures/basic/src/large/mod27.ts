import { calc26 } from "./mod26"
export interface Node27 {
  id: number
  tag: string
  score: number
}

export type Formatter27 = (v: number) => string

export function calc27(x: number): number {
  const base: number = calc26(x) + 27
  return base
}

export function buildNode27(seed: number): Node27 {
  return { id: 27, tag: "large-27", score: calc27(seed) }
}
