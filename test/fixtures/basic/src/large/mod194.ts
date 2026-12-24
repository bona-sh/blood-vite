import { calc193 } from "./mod193"
export interface Node194 {
  id: number
  tag: string
  score: number
}

export type Formatter194 = (v: number) => string

export function calc194(x: number): number {
  const base: number = calc193(x) + 194
  return base
}

export function buildNode194(seed: number): Node194 {
  return { id: 194, tag: "large-194", score: calc194(seed) }
}
