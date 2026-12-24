import { calc50 } from "./mod50"
export interface Node51 {
  id: number
  tag: string
  score: number
}

export type Formatter51 = (v: number) => string

export function calc51(x: number): number {
  const base: number = calc50(x) + 51
  return base
}

export function buildNode51(seed: number): Node51 {
  return { id: 51, tag: "large-51", score: calc51(seed) }
}
