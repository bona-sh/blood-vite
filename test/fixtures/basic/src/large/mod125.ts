import { calc124 } from "./mod124"
export interface Node125 {
  id: number
  tag: string
  score: number
}

export type Formatter125 = (v: number) => string

export function calc125(x: number): number {
  const base: number = calc124(x) + 125
  return base
}

export function buildNode125(seed: number): Node125 {
  return { id: 125, tag: "large-125", score: calc125(seed) }
}
