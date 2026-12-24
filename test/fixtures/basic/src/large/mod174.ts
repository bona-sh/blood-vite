import { calc173 } from "./mod173"
export interface Node174 {
  id: number
  tag: string
  score: number
}

export type Formatter174 = (v: number) => string

export function calc174(x: number): number {
  const base: number = calc173(x) + 174
  return base
}

export function buildNode174(seed: number): Node174 {
  return { id: 174, tag: "large-174", score: calc174(seed) }
}
