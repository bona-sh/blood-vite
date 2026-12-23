import { calc27 } from "./mod27"
export interface Node28 {
  id: number
  tag: string
  score: number
}

export type Formatter28 = (v: number) => string

export function calc28(x: number): number {
  const base: number = calc27(x) + 28
  return base
}

export function buildNode28(seed: number): Node28 {
  return { id: 28, tag: "large-28", score: calc28(seed) }
}
