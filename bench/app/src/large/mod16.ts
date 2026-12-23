import { calc15 } from "./mod15"
export interface Node16 {
  id: number
  tag: string
  score: number
}

export type Formatter16 = (v: number) => string

export function calc16(x: number): number {
  const base: number = calc15(x) + 16
  return base
}

export function buildNode16(seed: number): Node16 {
  return { id: 16, tag: "large-16", score: calc16(seed) }
}
