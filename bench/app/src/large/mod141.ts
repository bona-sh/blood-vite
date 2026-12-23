import { calc140 } from "./mod140"
export interface Node141 {
  id: number
  tag: string
  score: number
}

export type Formatter141 = (v: number) => string

export function calc141(x: number): number {
  const base: number = calc140(x) + 141
  return base
}

export function buildNode141(seed: number): Node141 {
  return { id: 141, tag: "large-141", score: calc141(seed) }
}
