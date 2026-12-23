import { calc195 } from "./mod195"
export interface Node196 {
  id: number
  tag: string
  score: number
}

export type Formatter196 = (v: number) => string

export function calc196(x: number): number {
  const base: number = calc195(x) + 196
  return base
}

export function buildNode196(seed: number): Node196 {
  return { id: 196, tag: "large-196", score: calc196(seed) }
}
