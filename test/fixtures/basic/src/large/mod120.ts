import { calc119 } from "./mod119"
export interface Node120 {
  id: number
  tag: string
  score: number
}

export type Formatter120 = (v: number) => string

export function calc120(x: number): number {
  const base: number = calc119(x) + 120
  return base
}

export function buildNode120(seed: number): Node120 {
  return { id: 120, tag: "large-120", score: calc120(seed) }
}
