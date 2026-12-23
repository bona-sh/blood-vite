import { calc8 } from "./mod8"
export interface Node9 {
  id: number
  tag: string
  score: number
}

export type Formatter9 = (v: number) => string

export function calc9(x: number): number {
  const base: number = calc8(x) + 9
  return base
}

export function buildNode9(seed: number): Node9 {
  return { id: 9, tag: "large-9", score: calc9(seed) }
}
