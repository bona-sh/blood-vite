import { calc88 } from "./mod88"
export interface Node89 {
  id: number
  tag: string
  score: number
}

export type Formatter89 = (v: number) => string

export function calc89(x: number): number {
  const base: number = calc88(x) + 89
  return base
}

export function buildNode89(seed: number): Node89 {
  return { id: 89, tag: "large-89", score: calc89(seed) }
}
