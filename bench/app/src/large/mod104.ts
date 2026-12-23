import { calc103 } from "./mod103"
export interface Node104 {
  id: number
  tag: string
  score: number
}

export type Formatter104 = (v: number) => string

export function calc104(x: number): number {
  const base: number = calc103(x) + 104
  return base
}

export function buildNode104(seed: number): Node104 {
  return { id: 104, tag: "large-104", score: calc104(seed) }
}
