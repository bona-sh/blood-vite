import { calc29 } from "./mod29"
export interface Node30 {
  id: number
  tag: string
  score: number
}

export type Formatter30 = (v: number) => string

export function calc30(x: number): number {
  const base: number = calc29(x) + 30
  return base
}

export function buildNode30(seed: number): Node30 {
  return { id: 30, tag: "large-30", score: calc30(seed) }
}
