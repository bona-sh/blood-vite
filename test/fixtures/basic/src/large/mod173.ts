import { calc172 } from "./mod172"
export interface Node173 {
  id: number
  tag: string
  score: number
}

export type Formatter173 = (v: number) => string

export function calc173(x: number): number {
  const base: number = calc172(x) + 173
  return base
}

export function buildNode173(seed: number): Node173 {
  return { id: 173, tag: "large-173", score: calc173(seed) }
}
