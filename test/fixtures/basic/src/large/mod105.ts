import { calc104 } from "./mod104"
export interface Node105 {
  id: number
  tag: string
  score: number
}

export type Formatter105 = (v: number) => string

export function calc105(x: number): number {
  const base: number = calc104(x) + 105
  return base
}

export function buildNode105(seed: number): Node105 {
  return { id: 105, tag: "large-105", score: calc105(seed) }
}
