import { calc77 } from "./mod77"
export interface Node78 {
  id: number
  tag: string
  score: number
}

export type Formatter78 = (v: number) => string

export function calc78(x: number): number {
  const base: number = calc77(x) + 78
  return base
}

export function buildNode78(seed: number): Node78 {
  return { id: 78, tag: "large-78", score: calc78(seed) }
}
