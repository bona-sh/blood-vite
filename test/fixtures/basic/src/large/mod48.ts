import { calc47 } from "./mod47"
export interface Node48 {
  id: number
  tag: string
  score: number
}

export type Formatter48 = (v: number) => string

export function calc48(x: number): number {
  const base: number = calc47(x) + 48
  return base
}

export function buildNode48(seed: number): Node48 {
  return { id: 48, tag: "large-48", score: calc48(seed) }
}
