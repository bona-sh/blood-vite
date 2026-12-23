import { calc128 } from "./mod128"
export interface Node129 {
  id: number
  tag: string
  score: number
}

export type Formatter129 = (v: number) => string

export function calc129(x: number): number {
  const base: number = calc128(x) + 129
  return base
}

export function buildNode129(seed: number): Node129 {
  return { id: 129, tag: "large-129", score: calc129(seed) }
}
