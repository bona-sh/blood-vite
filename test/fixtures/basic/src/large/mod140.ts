import { calc139 } from "./mod139"
export interface Node140 {
  id: number
  tag: string
  score: number
}

export type Formatter140 = (v: number) => string

export function calc140(x: number): number {
  const base: number = calc139(x) + 140
  return base
}

export function buildNode140(seed: number): Node140 {
  return { id: 140, tag: "large-140", score: calc140(seed) }
}
