import { calc138 } from "./mod138"
export interface Node139 {
  id: number
  tag: string
  score: number
}

export type Formatter139 = (v: number) => string

export function calc139(x: number): number {
  const base: number = calc138(x) + 139
  return base
}

export function buildNode139(seed: number): Node139 {
  return { id: 139, tag: "large-139", score: calc139(seed) }
}
