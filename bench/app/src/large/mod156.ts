import { calc155 } from "./mod155"
export interface Node156 {
  id: number
  tag: string
  score: number
}

export type Formatter156 = (v: number) => string

export function calc156(x: number): number {
  const base: number = calc155(x) + 156
  return base
}

export function buildNode156(seed: number): Node156 {
  return { id: 156, tag: "large-156", score: calc156(seed) }
}
