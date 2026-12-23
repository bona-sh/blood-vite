import { calc91 } from "./mod91"
export interface Node92 {
  id: number
  tag: string
  score: number
}

export type Formatter92 = (v: number) => string

export function calc92(x: number): number {
  const base: number = calc91(x) + 92
  return base
}

export function buildNode92(seed: number): Node92 {
  return { id: 92, tag: "large-92", score: calc92(seed) }
}
