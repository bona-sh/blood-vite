import { calc60 } from "./mod60"
export interface Node61 {
  id: number
  tag: string
  score: number
}

export type Formatter61 = (v: number) => string

export function calc61(x: number): number {
  const base: number = calc60(x) + 61
  return base
}

export function buildNode61(seed: number): Node61 {
  return { id: 61, tag: "large-61", score: calc61(seed) }
}
